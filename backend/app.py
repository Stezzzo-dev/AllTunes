import gzip
import ipaddress
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from importlib.metadata import PackageNotFoundError, version as package_version
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, request, send_file, stream_with_context
from flask_cors import CORS
from markupsafe import escape as html_escape
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.serving import WSGIRequestHandler

from rate_limit import RateLimitRule, TokenBucketRateLimiter

load_dotenv()
app = Flask(__name__)
app.logger.setLevel(logging.INFO)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

# Production hosting: when frontend/dist exists (Docker build or
# `npm run build` in frontend/), Flask serves the website, PWA files, API, and
# audio relay from one HTTPS origin. Local dev keeps using Vite on port 5173,
# which proxies /api here.
BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIST = Path(os.getenv("FRONTEND_DIST", str(BASE_DIR.parent / "frontend" / "dist"))).resolve()
SITE_URL = os.getenv("SITE_URL", "").strip().rstrip("/")
RENDER_EXTERNAL_URL = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
# Flask adds the charset for text/* and JSON types, so pass the bare MIME type.
FRONTEND_MIME_TYPES = {
    ".css": "text/css",
    ".html": "text/html",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript",
    ".json": "application/json",
    ".mjs": "text/javascript",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
    ".webmanifest": "application/manifest+json",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".xml": "application/xml",
}

FRONTEND_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "FRONTEND_ORIGINS",
        "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5174,http://localhost:5174",
    ).split(",")
    if origin.strip()
]
CORS(app, resources={r"/api/*": {"origins": FRONTEND_ORIGINS}})


# ---- API rate limits ----
# Flask listens only on loopback. Tailscale Funnel and Render's proxy replace
# X-Forwarded-For with the public client address; ProxyFix takes the right-most
# entry, so a public client cannot choose or append its own bucket key. The
# buckets are in memory: one Flask process here and one Gunicorn worker on
# Render. Limits are per client address; normal search and playback stay well
# below them, while repeated automated calls receive HTTP 429 with Retry-After.
def _rate_limit_number(name, default):
    try:
        value = float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        value = float(default)
    return max(1.0, value)


RATE_LIMIT_ENABLED = os.getenv("RATE_LIMIT_ENABLED", "1").strip().lower() not in {"0", "false", "no", "off"}
_RATE_LIMIT_FULL_AUDIO_COST = 4.0
_RATE_LIMIT_MESSAGES = {
    "search": "Too many searches or music lookups from this connection. Wait a moment and try again.",
    "audio": "AllTunes is receiving too many audio requests from this connection. Wait a moment, then press Retry, or use the video player.",
    "status": "Too many status requests from this connection. Wait a moment and try again.",
}
_rate_limiter = TokenBucketRateLimiter({
    "search": RateLimitRule(
        _rate_limit_number("RATE_LIMIT_SEARCH_BURST", 40),
        _rate_limit_number("RATE_LIMIT_SEARCH_PER_MINUTE", 30),
    ),
    "audio": RateLimitRule(
        _rate_limit_number("RATE_LIMIT_AUDIO_BURST", 80),
        _rate_limit_number("RATE_LIMIT_AUDIO_PER_MINUTE", 60),
    ),
    "status": RateLimitRule(
        _rate_limit_number("RATE_LIMIT_STATUS_BURST", 120),
        _rate_limit_number("RATE_LIMIT_STATUS_PER_MINUTE", 120),
    ),
})


def _rate_limit_scope(path):
    if path.startswith("/api/ytmusic/audio/"):
        return "audio"
    if path in {"/api/search", "/api/ytmusic/search", "/api/ytmusic/trending"} or path.startswith((
        "/api/ytmusic/artist/",
        "/api/ytmusic/collection/",
        "/api/ytmusic/library/",
        "/api/ytmusic/stream/",
    )):
        return "search"
    if path in {"/api/health", "/api/ytmusic/status"}:
        return "status"
    return None


def _rate_limit_client_key():
    address = (request.remote_addr or "").strip()
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return (address or "unknown")[:64]
    if isinstance(parsed, ipaddress.IPv6Address):
        if parsed.ipv4_mapped is not None:
            return str(parsed.ipv4_mapped)
        # One IPv6 subscriber usually controls a /64, so rotating addresses in
        # that prefix must not create a fresh bucket for every request.
        return str(ipaddress.ip_network(f"{parsed}/64", strict=False))
    return str(parsed)


@app.before_request
def enforce_rate_limits():
    if not RATE_LIMIT_ENABLED or request.method == "OPTIONS":
        return None
    scope = _rate_limit_scope(request.path)
    if scope is None:
        return None
    cost = 1.0
    if scope == "audio" and not (request.headers.get("Range") or "").strip():
        # One full-file request relays several 1 MiB upstream ranges.
        cost = _RATE_LIMIT_FULL_AUDIO_COST
    allowed, retry_after = _rate_limiter.consume(scope, _rate_limit_client_key(), cost=cost)
    if allowed:
        return None
    response = jsonify({
        "error": _RATE_LIMIT_MESSAGES[scope],
        "code": "rate_limited",
        "retryAfter": retry_after,
    })
    response.status_code = 429
    response.headers["Retry-After"] = str(retry_after)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Content-Security-Policy", "frame-ancestors 'none'")
    if request.is_secure:
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    return response


# ---- Response compression and public API caching ----
# Tailscale Funnel passes Flask responses through without adding compression,
# so the home server gzips its own text assets and JSON. Audio relay responses
# have a non-text MIME type and are never compressed; range responses are
# excluded explicitly so byte ranges stay exact.
_GZIP_MIN_BYTES = 1024
_GZIP_MIMETYPES = frozenset({
    "application/javascript",
    "application/json",
    "application/manifest+json",
    "image/svg+xml",
    "text/css",
    "text/html",
    "text/javascript",
    "text/plain",
})
_PUBLIC_API_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=240"


def _accepts_gzip(value):
    explicit = None
    wildcard = None
    for part in (value or "").lower().split(","):
        tokens = [token.strip() for token in part.split(";")]
        coding = tokens[0] if tokens else ""
        if coding not in {"gzip", "*"}:
            continue
        quality = 1.0
        for param in tokens[1:]:
            if param.startswith("q="):
                try:
                    quality = float(param[2:])
                except ValueError:
                    quality = 0.0
        if coding == "gzip":
            explicit = quality
        else:
            wildcard = quality
    if explicit is not None:
        return explicit > 0
    return bool(wildcard and wildcard > 0)


def _add_vary(response, token):
    existing = [value.strip() for value in (response.headers.get("Vary") or "").split(",") if value.strip()]
    if token.lower() not in {value.lower() for value in existing}:
        existing.append(token)
        response.headers["Vary"] = ", ".join(existing)


def _api_cache_control(path):
    if path in {"/api/search", "/api/ytmusic/search", "/api/ytmusic/trending"} or path.startswith((
        "/api/ytmusic/artist/",
        "/api/ytmusic/collection/",
    )):
        return _PUBLIC_API_CACHE_CONTROL
    return None


@app.after_request
def compress_and_cache_response(response):
    if request.method == "GET" and response.status_code == 200 and response.mimetype in _GZIP_MIMETYPES:
        _add_vary(response, "Accept-Encoding")
        if (
            not response.headers.get("Content-Encoding")
            and not response.headers.get("Content-Range")
            and _accepts_gzip(request.headers.get("Accept-Encoding", ""))
        ):
            response.direct_passthrough = False
            data = response.get_data()
            if len(data) >= _GZIP_MIN_BYTES:
                compressed = gzip.compress(data, compresslevel=6, mtime=0)
                if len(compressed) < len(data):
                    response.set_data(compressed)
                    response.headers["Content-Encoding"] = "gzip"
    if (
        request.method == "GET"
        and response.status_code == 200
        and response.mimetype == "application/json"
        and "Cache-Control" not in response.headers
    ):
        cache_control = _api_cache_control(request.path)
        if cache_control:
            response.headers["Cache-Control"] = cache_control
    return response


YOUTUBE_API_KEY = os.getenv("YOUTUBE_API_KEY", "").strip()

# ---------------------------------------------------------------------------
# YouTube Music (Innertube) provider
#
# Metadata uses ytmusicapi. Without an auth file it runs as an anonymous
# public browser session, so no credentials are needed for search, artists,
# albums, playlists, and streaming. An optional browser auth file
# (YTMUSIC_AUTH_FILE, created with `ytmusicapi browser`) unlocks the library
# endpoints and signed-in metadata. The same session headers are sent to
# Innertube player requests only, for optional signed-in streaming.
#
# Streaming resolves an audio-only format through the Innertube player
# endpoint. IOS_PRODUCER returns direct audio URLs without n-sig decoding,
# so it is tried first (see _PLAYER_CLIENTS). YouTube's audio CDN only sends
# CORS headers for youtube.com origins, so the backend relays the stream with
# byte-range support. That lets the frontend HTML5 audio element route it
# through the Sound Engine.
# ---------------------------------------------------------------------------
YTMUSIC_ENABLED = os.getenv("YTMUSIC_ENABLED", "1").strip().lower() not in {"0", "false", "no", "off"}
YTMUSIC_AUTH_FILE = os.getenv("YTMUSIC_AUTH_FILE", "").strip()
YTMUSIC_WEB_BASE = "https://music.youtube.com"
YTMUSIC_SEARCH_LIMIT = 20
YTMUSIC_ARTIST_TRACK_LIMIT = 20
YTMUSIC_COLLECTION_TRACK_LIMIT = 50
YTMUSIC_PLAYER_ENDPOINT = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"
YTMUSIC_STREAM_CACHE_MAX = 24
YTMUSIC_STREAM_CACHE_MARGIN = 120
YTMUSIC_TRENDING_CACHE_SECONDS = 300
YTMUSIC_SEARCH_CACHE_SECONDS = 180
YTMUSIC_DETAIL_CACHE_SECONDS = 300
YTMUSIC_METADATA_CACHE_MAX = 128
# The audio CDN refuses open-ended ranges and ranges larger than 1 MiB.
YTMUSIC_RELAY_CHUNK = 1024 * 1024

try:
    from ytmusicapi import YTMusic
    try:
        YTMUSIC_VERSION = package_version("ytmusicapi")
    except PackageNotFoundError:
        YTMUSIC_VERSION = ""
    YTMUSIC_AVAILABLE = True
except Exception:
    YTMusic = None
    YTMUSIC_VERSION = ""
    YTMUSIC_AVAILABLE = False

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
BROWSE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,100}$")

_IOS_PRODUCER_UA = "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)"
_VISIONOS_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
_ANDROID_UA = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip"
_IOS_UA = "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)"

# The Innertube web clients return signatureCipher URLs that need JavaScript
# player decoding. The ANDROID and IOS app clients return direct audio URLs,
# but since August 2026 YouTube's GVS edge cuts URLs without a PO token off at
# about 1 MiB of media, then answers 403. On some networks VISIONOS is capped
# the same way. IOS_PRODUCER returns direct AAC URLs that serve the whole
# file and any byte range without a PO token or n-sig decoding, so it is tried
# first. VISIONOS (with visitorData) is next, then ANDROID and IOS last.
_PLAYER_CLIENTS = [
    {
        "name": "IOS_PRODUCER",
        "user_agent": _IOS_PRODUCER_UA,
        "client": {
            "clientName": "IOS_PRODUCER",
            "clientVersion": "0.147.945",
            "deviceMake": "Apple",
            "deviceModel": "iPhone16,2",
            "osName": "iPhone",
            "osVersion": "18.3.2.22D82",
            "hl": "en",
            "gl": "US",
            "userAgent": _IOS_PRODUCER_UA,
        },
        "headers": {
            "User-Agent": _IOS_PRODUCER_UA,
            "X-Youtube-Client-Name": "92",
            "X-Youtube-Client-Version": "0.147.945",
        },
    },
    {
        "name": "VISIONOS",
        "needs_visitor": True,
        "user_agent": _VISIONOS_UA,
        "client": {
            "clientName": "VISIONOS",
            "clientVersion": "1.02",
            "deviceMake": "Apple",
            "deviceModel": "RealityDevice17,1",
            "osName": "visionOS",
            "osVersion": "26.5.23O471",
            "hl": "en",
            "gl": "US",
            "userAgent": _VISIONOS_UA,
        },
        "headers": {
            "User-Agent": _VISIONOS_UA,
            "X-Youtube-Client-Name": "101",
            "X-Youtube-Client-Version": "1.02",
        },
    },
    {
        "name": "ANDROID",
        "user_agent": _ANDROID_UA,
        "client": {
            "clientName": "ANDROID",
            "clientVersion": "20.10.38",
            "androidSdkVersion": 34,
            "osName": "Android",
            "osVersion": "14",
            "hl": "en",
            "gl": "US",
            "userAgent": _ANDROID_UA,
        },
        "headers": {
            "User-Agent": _ANDROID_UA,
            "X-Youtube-Client-Name": "3",
            "X-Youtube-Client-Version": "20.10.38",
        },
    },
    {
        "name": "IOS",
        "user_agent": _IOS_UA,
        "client": {
            "clientName": "IOS",
            "clientVersion": "20.10.4",
            "deviceMake": "Apple",
            "deviceModel": "iPhone16,2",
            "osName": "iPhone",
            "osVersion": "18.1.0.22B83",
            "hl": "en",
            "gl": "US",
            "userAgent": _IOS_UA,
        },
        "headers": {
            "User-Agent": _IOS_UA,
            "X-Youtube-Client-Name": "5",
            "X-Youtube-Client-Version": "20.10.4",
        },
    },
]

_ytmusic_client = None
_ytmusic_client_mode = None
_ytmusic_client_lock = threading.Lock()
_shared_http_session = None
_http_session_lock = threading.Lock()
_stream_cache = {}
_stream_cache_lock = threading.Lock()
_trending_state = {}
_trending_lock = threading.Lock()
_visitor_state = {"value": "", "expires": 0.0}
_visitor_lock = threading.Lock()


class YtMusicProblem(Exception):
    def __init__(self, message, status=502, **extra):
        super().__init__(message)
        self.message = message
        self.status = status
        self.extra = extra


@app.errorhandler(YtMusicProblem)
def handle_ytmusic_problem(error):
    payload = {"error": error.message}
    payload.update({key: value for key, value in error.extra.items() if value not in (None, "", [], {})})
    return jsonify(payload), error.status


@app.errorhandler(500)
def handle_internal_error(error):
    # API clients expect JSON. Flask has already logged the traceback to the
    # server log; keep the status at 500 and return an actionable message.
    if request.path == "/api" or request.path.startswith("/api/"):
        return jsonify({
            "error": "AllTunes hit an internal error. Press Retry, or use the video player.",
            "code": "internal_error",
        }), 500
    return error.get_response()


class _TimeoutSession(requests.Session):
    """Requests session with finite timeouts and connection pooling."""

    def __init__(self, timeout=(8, 15), pool_maxsize=16):
        super().__init__()
        self._default_timeout = timeout
        adapter = requests.adapters.HTTPAdapter(pool_connections=4, pool_maxsize=pool_maxsize)
        self.mount("https://", adapter)
        self.mount("http://", adapter)

    def request(self, method, url, **kwargs):
        kwargs.setdefault("timeout", self._default_timeout)
        return super().request(method, url, **kwargs)


class _ResponseCache:
    """Small bounded in-memory TTL cache for public metadata responses."""

    def __init__(self, ttl, maxsize):
        self.ttl = float(ttl)
        self.maxsize = int(maxsize)
        self._items = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key):
        now = time.time()
        with self._lock:
            entry = self._items.get(key)
            if not entry:
                return None
            expires_at, value = entry
            if expires_at <= now:
                self._items.pop(key, None)
                return None
            self._items.move_to_end(key)
            return value

    def put(self, key, value):
        with self._lock:
            self._items[key] = (time.time() + self.ttl, value)
            self._items.move_to_end(key)
            while len(self._items) > self.maxsize:
                self._items.popitem(last=False)


def _http_session():
    # The local Flask server handles each request on a new thread. One shared
    # session keeps the upstream TCP/TLS connection pools alive across requests
    # instead of paying a new handshake for every byte range and search.
    global _shared_http_session
    session = _shared_http_session
    if session is None:
        with _http_session_lock:
            if _shared_http_session is None:
                _shared_http_session = _TimeoutSession(timeout=(8, 15))
            session = _shared_http_session
    return session


def _cached_json(cache, key, payload):
    cache.put(key, payload)
    return jsonify(payload)


_search_cache = _ResponseCache(YTMUSIC_SEARCH_CACHE_SECONDS, YTMUSIC_METADATA_CACHE_MAX)
_detail_cache = _ResponseCache(YTMUSIC_DETAIL_CACHE_SECONDS, YTMUSIC_METADATA_CACHE_MAX)


def _ytmusic_auth_mode():
    if YTMUSIC_AUTH_FILE and os.path.isfile(YTMUSIC_AUTH_FILE):
        return "browser"
    return "none"


def _get_ytmusic():
    if not YTMUSIC_AVAILABLE:
        raise YtMusicProblem(
            "ytmusicapi is not installed in the backend environment. Run pip install -r backend/requirements.txt and restart Flask.",
            503,
        )
    if not YTMUSIC_ENABLED:
        raise YtMusicProblem(
            "Music is switched off on the backend. Set YTMUSIC_ENABLED=1 in backend/.env and restart Flask.",
            503,
        )
    global _ytmusic_client, _ytmusic_client_mode
    auth_mode = _ytmusic_auth_mode()
    client = _ytmusic_client
    if client is not None and _ytmusic_client_mode == auth_mode:
        return client
    session = _http_session()
    with _ytmusic_client_lock:
        if _ytmusic_client is not None and _ytmusic_client_mode == auth_mode:
            return _ytmusic_client
        try:
            if auth_mode == "browser":
                # Browser-cookie style auth file made with `ytmusicapi browser`.
                client = YTMusic(YTMUSIC_AUTH_FILE, language="en", requests_session=session)
            else:
                # Unauthenticated public Innertube session: no account or cookies needed.
                client = YTMusic(language="en", requests_session=session)
        except Exception as error:
            detail = str(error).strip()[:160]
            raise YtMusicProblem(f"Could not start the music session. {detail}".strip(), 503)
        _ytmusic_client = client
        _ytmusic_client_mode = auth_mode
        return client


def _run_ytmusic(action, default_message):
    try:
        return action()
    except YtMusicProblem:
        raise
    except requests.RequestException:
        raise YtMusicProblem("Could not reach the music service. Check your internet connection and try again.", 502)
    except Exception as error:
        detail = " ".join(str(error).split())[:180]
        message = f"{default_message} {detail}".strip() if detail else default_message
        raise YtMusicProblem(message, 502)


# ---- Normalizers: ytmusicapi data -> AllTunes JSON ----


def _clean_query(value, limit=120):
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())[:limit]


def _pick_thumbnail(thumbnails):
    items = [
        item for item in (thumbnails or [])
        if isinstance(item, dict) and str(item.get("url", "")).startswith("https://")
    ]
    if not items:
        return ""
    items.sort(key=lambda item: int(item.get("width") or 0))
    for item in items:
        if int(item.get("width") or 0) >= 300:
            return item["url"]
    return items[-1]["url"]


def _parse_duration(value):
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return max(0, int(value))
    if isinstance(value, str) and ":" in value:
        try:
            total = 0
            for part in value.split(":"):
                total = total * 60 + int(float(part))
            return max(0, total)
        except ValueError:
            return 0
    return 0


def _parse_count(value):
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return max(0, int(value))
    if not isinstance(value, str):
        return 0
    text = value.strip().replace(",", "")
    multiplier = 1
    lowered = text.lower()
    if lowered.endswith("k"):
        multiplier, text = 1000, text[:-1]
    elif lowered.endswith("m"):
        multiplier, text = 1_000_000, text[:-1]
    elif lowered.endswith("b"):
        multiplier, text = 1_000_000_000, text[:-1]
    try:
        return max(0, int(float(text) * multiplier))
    except ValueError:
        return 0


def _artist_refs(item):
    refs = []
    for artist in item.get("artists") or []:
        if isinstance(artist, dict) and artist.get("name"):
            refs.append({"name": str(artist["name"]).strip(), "id": str(artist.get("id") or "").strip()})
    if not refs:
        single = item.get("artist")
        if isinstance(single, dict):
            if single.get("name"):
                refs.append({"name": str(single["name"]).strip(), "id": str(single.get("id") or "").strip()})
        elif isinstance(single, str) and single.strip():
            refs.append({"name": single.strip(), "id": ""})
    return refs


def _album_fields(item, fallback_album="", fallback_album_id=""):
    album = item.get("album")
    name, album_id = "", ""
    if isinstance(album, dict):
        name = str(album.get("name") or "").strip()
        album_id = str(album.get("id") or "").strip()
    elif isinstance(album, str):
        name = album.strip()
    if not name:
        name = fallback_album or ""
    if not album_id:
        album_id = fallback_album_id or ""
    if not album_id.startswith("MPREb_"):
        album_id = ""
    return name, album_id


def _normalize_track(item, fallback_album="", fallback_album_id="", fallback_thumbnail="", fallback_artists=None):
    if not isinstance(item, dict):
        return None
    video_id = str(item.get("videoId") or "").strip()
    if not VIDEO_ID_RE.match(video_id):
        return None
    if item.get("isAvailable") is False:
        return None
    title = str(item.get("title") or "").strip()
    if not title:
        return None
    artists = _artist_refs(item) or list(fallback_artists or [])
    channel = ", ".join(dict.fromkeys(a["name"] for a in artists if a.get("name"))) or "AllTunes"
    first_artist = next((a for a in artists if a.get("id")), None)
    duration = item.get("duration_seconds")
    if duration is None:
        duration = _parse_duration(item.get("duration"))
    duration = _parse_duration(duration)
    album, album_id = _album_fields(item, fallback_album, fallback_album_id)
    return {
        "videoId": video_id,
        "title": title,
        "channel": channel,
        "thumbnail": _pick_thumbnail(item.get("thumbnails")) or fallback_thumbnail or "",
        "duration": duration,
        "album": album,
        "albumId": album_id,
        "artistId": first_artist["id"] if first_artist else "",
        "artistName": first_artist["name"] if first_artist else "",
        "url": f"{YTMUSIC_WEB_BASE}/watch?v={video_id}",
    }


def _normalize_artist(item, fallback_name="", fallback_avatar="", fallback_followers=0):
    if not isinstance(item, dict):
        return None
    artist_id = str(item.get("channelId") or item.get("browseId") or "").strip()
    name = str(item.get("artist") or item.get("name") or fallback_name or "").strip()
    if not artist_id or not BROWSE_ID_RE.match(artist_id) or not name:
        return None
    followers = _parse_count(item.get("subscribers"))
    if followers <= 0:
        followers = _parse_count(item.get("monthlyListeners"))
    if followers <= 0:
        followers = max(0, int(fallback_followers or 0))
    return {
        "artistId": artist_id,
        "name": name,
        "avatar": _pick_thumbnail(item.get("thumbnails")) or fallback_avatar or "",
        "followers": followers,
        "url": f"{YTMUSIC_WEB_BASE}/channel/{artist_id}",
    }


def _playlist_browse_id(playlist_id):
    value = str(playlist_id or "").strip()
    if not value:
        return ""
    if value.startswith("VL"):
        return value
    if BROWSE_ID_RE.match(value):
        return f"VL{value}"
    return ""


def _normalize_collection(item, kind="playlist"):
    if not isinstance(item, dict):
        return None
    if kind == "album":
        collection_id = str(item.get("browseId") or "").strip()
        name = str(item.get("title") or "").strip()
        if not collection_id or not BROWSE_ID_RE.match(collection_id) or not name:
            return None
        artists = _artist_refs(item)
        channel = ", ".join(dict.fromkeys(a["name"] for a in artists if a.get("name"))) or "AllTunes"
        artist = next((a for a in artists if a.get("id")), None)
        audio_playlist = str(item.get("audioPlaylistId") or item.get("playlistId") or "").strip()
        count = item.get("trackCount")
        return {
            "playlistId": collection_id,
            "name": name,
            "channel": channel,
            "artistId": artist["id"] if artist else "",
            "thumbnail": _pick_thumbnail(item.get("thumbnails")),
            "trackCount": int(count) if isinstance(count, (int, float)) and not isinstance(count, bool) and count > 0 else None,
            "typeLabel": str(item.get("type") or "Album").strip() or "Album",
            "isAlbum": True,
            "year": str(item.get("year") or "").strip(),
            "description": str(item.get("description") or "").strip()[:400],
            "url": f"{YTMUSIC_WEB_BASE}/playlist?list={audio_playlist}" if audio_playlist else "",
        }

    collection_id = str(item.get("browseId") or "").strip()
    if not collection_id:
        collection_id = _playlist_browse_id(item.get("playlistId"))
    name = str(item.get("title") or "").strip()
    if not collection_id or not BROWSE_ID_RE.match(collection_id) or not name:
        return None
    author = item.get("author") or item.get("owner")
    artist_id = ""
    if isinstance(author, dict):
        channel = str(author.get("name") or "").strip()
        artist_id = str(author.get("id") or "").strip()
    else:
        channel = str(author or "").strip()
    if not artist_id and isinstance(item.get("authorId"), str):
        artist_id = item["authorId"].strip()
    count = item.get("trackCount")
    if count is None:
        count = item.get("itemCount")
    list_id = collection_id[2:] if collection_id.startswith("VL") else collection_id
    return {
        "playlistId": collection_id,
        "name": name,
        "channel": channel or "AllTunes",
        "artistId": artist_id,
        "thumbnail": _pick_thumbnail(item.get("thumbnails")),
        "trackCount": int(count) if isinstance(count, (int, float)) and not isinstance(count, bool) and count > 0 else None,
        "typeLabel": "Playlist",
        "isAlbum": False,
        "year": str(item.get("year") or "").strip(),
        "description": str(item.get("description") or "").strip()[:400],
        "url": f"{YTMUSIC_WEB_BASE}/playlist?list={list_id}",
    }


# ---- Existing YouTube Data API search (embedded iframe provider) ----


@app.get("/api/health")
def health():
    return jsonify({
        "ok": True,
        "youtube_configured": bool(YOUTUBE_API_KEY),
        "ytmusic": {
            "enabled": bool(YTMUSIC_ENABLED and YTMUSIC_AVAILABLE),
            "available": YTMUSIC_AVAILABLE,
            "version": YTMUSIC_VERSION,
            "auth": _ytmusic_auth_mode(),
        },
    })


@app.get("/api/search")
def search():
    q = _clean_query(request.args.get("q", ""))
    if not q:
        return jsonify({"items": [], "message": "Enter a search term."})
    if not YOUTUBE_API_KEY:
        return jsonify({
            "error": "Video search is not configured.",
            "help": "Copy backend/.env.example to backend/.env and add your video search API key."
        }), 503
    cache_key = ("videos", q.casefold())
    cached = _search_cache.get(cache_key)
    if cached is not None:
        return jsonify(cached)

    params = {
        "part": "snippet",
        "q": q + " music",
        "type": "video",
        "videoEmbeddable": "true",
        "maxResults": 12,
        "safeSearch": "moderate",
        "key": YOUTUBE_API_KEY,
    }
    try:
        response = _http_session().get(
            "https://www.googleapis.com/youtube/v3/search",
            params=params,
            timeout=12,
        )
        response.raise_for_status()
        data = response.json()
        items = []
        for result in data.get("items", []):
            video_id = result.get("id", {}).get("videoId")
            snippet = result.get("snippet", {})
            if not video_id:
                continue
            thumbnails = snippet.get("thumbnails", {})
            thumbnail = (
                thumbnails.get("high", {}).get("url")
                or thumbnails.get("medium", {}).get("url")
                or thumbnails.get("default", {}).get("url")
            )
            items.append({
                "id": video_id,
                "title": snippet.get("title", "Untitled"),
                "channel": snippet.get("channelTitle", "Unknown channel"),
                "thumbnail": thumbnail,
                "publishedAt": snippet.get("publishedAt"),
                "url": f"https://www.youtube.com/watch?v={video_id}",
            })
        return _cached_json(_search_cache, cache_key, {
            "items": items,
            "nextPageToken": data.get("nextPageToken"),
        })
    except requests.HTTPError:
        try:
            detail = response.json().get("error", {}).get("message", "Video search request failed.")
        except Exception:
            detail = "Video search request failed."
        return jsonify({"error": detail}), response.status_code
    except requests.RequestException:
        return jsonify({"error": "Could not reach the video search service. Check your internet connection and try again."}), 502


# ---- YouTube Music (Innertube) metadata endpoints ----


@app.get("/api/ytmusic/status")
def ytmusic_status():
    return jsonify({
        "enabled": bool(YTMUSIC_ENABLED and YTMUSIC_AVAILABLE),
        "backendEnabled": bool(YTMUSIC_ENABLED),
        "available": bool(YTMUSIC_AVAILABLE),
        "version": YTMUSIC_VERSION,
        "authMode": _ytmusic_auth_mode(),
        "libraryAuth": _ytmusic_auth_mode() == "browser",
        "signedInStreaming": _ytmusic_auth_mode() == "browser",
        "streaming": "Flask audio relay at /api/ytmusic/audio/<videoId>; Innertube clients in order: IOS_PRODUCER (direct AAC, full-file ranges), VISIONOS (with visitorData), ANDROID, IOS. A browser auth file adds the signed-in session headers to player requests.",
    })


def _ytmusic_trending_items(chart):
    now = time.time()
    with _trending_lock:
        cached = _trending_state.get(chart)
        if cached and cached["expires"] > now:
            return list(cached["items"])
    client = _get_ytmusic()

    def collect():
        # YouTube Music Charts has global daily and Top 100 video playlists.
        # Their entries include durations, so Home rows show full metadata.
        charts = client.get_charts("ZZ") or {}
        chart_videos = [
            video for video in charts.get("videos") or []
            if isinstance(video, dict) and video.get("playlistId")
        ]
        prefix = "top 100" if chart == "top" else "daily top"
        chosen = next(
            (video for video in chart_videos if str(video.get("title") or "").strip().lower().startswith(prefix)),
            None,
        )
        if chosen is None and chart_videos:
            chosen = chart_videos[1] if chart == "top" and len(chart_videos) > 1 else chart_videos[0]
        entries = []
        if chosen:
            playlist = client.get_playlist(chosen["playlistId"], limit=20) or {}
            entries = list(playlist.get("tracks") or [])
        if not entries:
            # Premium sessions return daily/weekly chart carousels instead of "videos".
            extra = charts.get("daily") if chart == "daily" else charts.get("weekly")
            if isinstance(extra, list) and extra and isinstance(extra[0], dict) and extra[0].get("playlistId"):
                playlist = client.get_playlist(extra[0]["playlistId"], limit=20) or {}
                entries = list(playlist.get("tracks") or [])
        if not entries:
            # Fallback: the "Trending songs for you" shelf on the YouTube Music home page.
            home = client.get_home(limit=20) or []
            for shelf in home:
                if not isinstance(shelf, dict):
                    continue
                title = str(shelf.get("title") or "").strip().lower()
                if title.startswith("trending songs"):
                    entries = list(shelf.get("contents") or [])
                    break
        return entries

    raw_entries = _run_ytmusic(collect, "Could not load trending songs.")
    items = []
    seen = set()
    for entry in raw_entries:
        track = _normalize_track(entry)
        if not track or track["videoId"] in seen:
            continue
        seen.add(track["videoId"])
        items.append(track)
        if len(items) >= 20:
            break
    if items:
        with _trending_lock:
            _trending_state[chart] = {"items": items, "expires": now + YTMUSIC_TRENDING_CACHE_SECONDS}
    return list(items)


@app.get("/api/ytmusic/trending")
def ytmusic_trending():
    chart = (request.args.get("chart") or "daily").strip().lower()
    if chart not in {"daily", "top"}:
        chart = "daily"
    try:
        limit = int(request.args.get("limit", "8"))
    except (TypeError, ValueError):
        limit = 8
    limit = max(1, min(20, limit))
    items = _ytmusic_trending_items(chart)
    return jsonify({"items": items[:limit], "chart": chart, "source": "AllTunes Charts"})


@app.get("/api/ytmusic/search")
def ytmusic_search():
    query = _clean_query(request.args.get("q", ""))
    if not query:
        return jsonify({"items": [], "message": "Enter a search term."})
    kind = (request.args.get("type") or "songs").strip().lower()
    if kind not in {"songs", "artists", "albums", "playlists", "collections"}:
        raise YtMusicProblem("Unknown search type. Use songs, artists, albums, playlists, or collections.", 400)
    cache_key = (kind, query.casefold())
    cached = _search_cache.get(cache_key)
    if cached is not None:
        return jsonify(cached)
    client = _get_ytmusic()

    if kind == "songs":
        raw = _run_ytmusic(
            lambda: client.search(query, filter="songs", limit=YTMUSIC_SEARCH_LIMIT),
            "Search failed.",
        )
        items = []
        for entry in (raw or [])[:YTMUSIC_SEARCH_LIMIT]:
            track = _normalize_track(entry)
            if track:
                items.append(track)
        return _cached_json(_search_cache, cache_key, {"items": items})

    if kind == "artists":
        raw = _run_ytmusic(
            lambda: client.search(query, filter="artists", limit=8),
            "Artist search failed.",
        )
        items = [artist for artist in (_normalize_artist(entry) for entry in (raw or [])[:8]) if artist][:4]
        return _cached_json(_search_cache, cache_key, {"items": items})

    if kind == "albums":
        raw = _run_ytmusic(
            lambda: client.search(query, filter="albums", limit=6),
            "Album search failed.",
        )
        items = [album for album in (_normalize_collection(entry, "album") for entry in (raw or [])[:6]) if album][:4]
        return _cached_json(_search_cache, cache_key, {"items": items})

    if kind == "playlists":
        raw = _run_ytmusic(
            lambda: client.search(query, filter="playlists", limit=6),
            "Playlist search failed.",
        )
        items = [playlist for playlist in (_normalize_collection(entry, "playlist") for entry in (raw or [])[:6]) if playlist][:4]
        return _cached_json(_search_cache, cache_key, {"items": items})

    if kind == "collections":
        items = []
        try:
            albums_raw = client.search(query, filter="albums", limit=4) or []
        except Exception:
            albums_raw = []
        try:
            playlists_raw = client.search(query, filter="playlists", limit=4) or []
        except Exception:
            playlists_raw = []
        if not albums_raw and not playlists_raw:
            # Retry once so a network or session error still reports clearly.
            _run_ytmusic(
                lambda: client.search(query, filter="albums", limit=4),
                "Search failed.",
            )
        albums = [album for album in (_normalize_collection(entry, "album") for entry in albums_raw[:4]) if album]
        playlists = [playlist for playlist in (_normalize_collection(entry, "playlist") for entry in playlists_raw[:4]) if playlist]
        items = albums[:3] + playlists[:3]
        return _cached_json(_search_cache, cache_key, {"items": items})

    raise YtMusicProblem("Unknown search type. Use songs, artists, albums, playlists, or collections.", 400)


@app.get("/api/ytmusic/artist/<browse_id>")
def ytmusic_artist(browse_id):
    if not BROWSE_ID_RE.match(browse_id or ""):
        raise YtMusicProblem("Invalid artist id.", 400)
    cache_key = ("artist", browse_id)
    cached = _detail_cache.get(cache_key)
    if cached is not None:
        return jsonify(cached)
    client = _get_ytmusic()
    raw = _run_ytmusic(
        lambda: client.get_artist(browse_id),
        "Could not load this artist.",
    )
    if not isinstance(raw, dict) or not (raw.get("name") or raw.get("channelId")):
        raise YtMusicProblem("This artist is not available.", 404)

    artist = _normalize_artist(raw, fallback_name="Artist") or {
        "artistId": browse_id,
        "name": "Artist",
        "avatar": "",
        "followers": 0,
        "url": f"{YTMUSIC_WEB_BASE}/channel/{browse_id}",
    }
    # Keep the requested id as the canonical artist id so rows, cards, and
    # detail pages agree. The raw channelId is only used for the profile link.
    raw_channel_id = str(raw.get("channelId") or "").strip()
    artist["artistId"] = browse_id
    if raw_channel_id and BROWSE_ID_RE.match(raw_channel_id):
        artist["url"] = f"{YTMUSIC_WEB_BASE}/channel/{raw_channel_id}"
    artist["bio"] = str(raw.get("description") or "").strip()[:400]
    avatar = artist.get("avatar") or ""
    artist_ref = [{"name": artist.get("name") or "Artist", "id": artist["artistId"]}]

    raw_tracks = []
    songs_block = raw.get("songs") or {}
    songs_playlist_id = songs_block.get("browseId")
    if songs_playlist_id:
        try:
            songs_playlist = client.get_playlist(songs_playlist_id, limit=YTMUSIC_ARTIST_TRACK_LIMIT)
            raw_tracks = (songs_playlist or {}).get("tracks") or []
        except Exception:
            raw_tracks = []
    if not raw_tracks:
        raw_tracks = songs_block.get("results") or []

    tracks = []
    seen_tracks = set()
    for entry in raw_tracks:
        track = _normalize_track(entry, fallback_thumbnail=avatar, fallback_artists=artist_ref)
        if not track or track["videoId"] in seen_tracks:
            continue
        seen_tracks.add(track["videoId"])
        tracks.append(track)
        if len(tracks) >= YTMUSIC_ARTIST_TRACK_LIMIT:
            break

    collections = []
    seen_collections = set()
    for section in ("albums", "singles"):
        block = raw.get(section) or {}
        for entry in block.get("results") or []:
            if not isinstance(entry, dict):
                continue
            default_type = "Single" if section == "singles" else "Album"
            album_entry = {
                **entry,
                "artists": entry.get("artists") or artist_ref,
                "type": entry.get("type") or default_type,
            }
            collection = _normalize_collection(album_entry, "album")
            if not collection or collection["playlistId"] in seen_collections:
                continue
            collection["channel"] = collection["channel"] or artist.get("name") or "Artist"
            collection["thumbnail"] = collection["thumbnail"] or avatar
            seen_collections.add(collection["playlistId"])
            collections.append(collection)
            if len(collections) >= 16:
                break
        if len(collections) >= 16:
            break

    artist["trackCount"] = len(tracks)
    payload = {"artist": artist, "tracks": tracks, "collections": collections}
    _detail_cache.put(cache_key, payload)
    return jsonify(payload)


@app.get("/api/ytmusic/collection/<collection_id>")
def ytmusic_collection(collection_id):
    if not BROWSE_ID_RE.match(collection_id or ""):
        raise YtMusicProblem("Invalid album or playlist id.", 400)
    cache_key = ("collection", collection_id)
    cached = _detail_cache.get(cache_key)
    if cached is not None:
        return jsonify(cached)
    client = _get_ytmusic()
    is_album = collection_id.startswith("MPREb_")

    if is_album:
        raw = _run_ytmusic(
            lambda: client.get_album(collection_id),
            "Could not load this album.",
        )
        if not isinstance(raw, dict) or not raw.get("title"):
            raise YtMusicProblem("This album is not available.", 404)
        collection = _normalize_collection({**raw, "browseId": collection_id}, "album")
        if not collection:
            raise YtMusicProblem("This album is not available.", 404)
        raw_tracks = raw.get("tracks") or []
        total = raw.get("trackCount")
        total = int(total) if isinstance(total, (int, float)) and not isinstance(total, bool) and total > 0 else len(raw_tracks)
        fallback_artists = [
            {"name": str(artist.get("name") or "").strip(), "id": str(artist.get("id") or "").strip()}
            for artist in raw.get("artists") or []
            if isinstance(artist, dict) and artist.get("name")
        ]
        tracks = []
        for entry in raw_tracks[:YTMUSIC_COLLECTION_TRACK_LIMIT]:
            track = _normalize_track(
                entry,
                fallback_album=collection["name"],
                fallback_album_id=collection_id,
                fallback_thumbnail=collection["thumbnail"],
                fallback_artists=fallback_artists,
            )
            if track:
                tracks.append(track)
        payload = {
            "collection": collection,
            "tracks": tracks,
            "totalTracks": total,
            "limited": total > len(tracks),
        }
        _detail_cache.put(cache_key, payload)
        return jsonify(payload)

    raw = _run_ytmusic(
        lambda: client.get_playlist(collection_id, limit=YTMUSIC_COLLECTION_TRACK_LIMIT),
        "Could not load this playlist.",
    )
    if not isinstance(raw, dict) or not raw.get("title"):
        raise YtMusicProblem("This playlist is not available.", 404)
    collection = _normalize_collection({**raw, "browseId": raw.get("browseId") or collection_id}, "playlist")
    if not collection:
        raise YtMusicProblem("This playlist is not available.", 404)
    collection["playlistId"] = collection_id
    raw_tracks = raw.get("tracks") or []
    total = raw.get("trackCount")
    total = int(total) if isinstance(total, (int, float)) and not isinstance(total, bool) and total > 0 else len(raw_tracks)
    tracks = []
    for entry in raw_tracks[:YTMUSIC_COLLECTION_TRACK_LIMIT]:
        track = _normalize_track(entry, fallback_thumbnail=collection["thumbnail"])
        if track:
            tracks.append(track)
    collection["trackCount"] = total
    payload = {
        "collection": collection,
        "tracks": tracks,
        "totalTracks": total,
        "limited": total > len(tracks),
    }
    _detail_cache.put(cache_key, payload)
    return jsonify(payload)


@app.get("/api/ytmusic/library/<section>")
def ytmusic_library(section):
    section = (section or "").strip().lower()
    if section not in {"songs", "albums", "artists", "playlists"}:
        raise YtMusicProblem("Unknown library section. Use songs, albums, artists, or playlists.", 404)
    if _ytmusic_auth_mode() != "browser":
        raise YtMusicProblem(
            "Music library needs a signed-in session. Create a browser auth file with `ytmusicapi browser` and set YTMUSIC_AUTH_FILE in backend/.env, then restart Flask. Search, artists, albums, playlists, and streaming work without it.",
            403,
            needsAuth=True,
        )
    client = _get_ytmusic()
    if section == "songs":
        raw = _run_ytmusic(lambda: client.get_library_songs(limit=50), "Could not load your library songs.")
        items = [track for track in (_normalize_track(entry) for entry in (raw or [])) if track]
    elif section == "albums":
        raw = _run_ytmusic(lambda: client.get_library_albums(limit=50), "Could not load your library albums.")
        items = [album for album in (_normalize_collection(entry, "album") for entry in (raw or [])) if album]
    elif section == "artists":
        raw = _run_ytmusic(lambda: client.get_library_artists(limit=50), "Could not load your library artists.")
        items = [artist for artist in (_normalize_artist(entry) for entry in (raw or [])) if artist]
    else:
        raw = _run_ytmusic(lambda: client.get_library_playlists(limit=50), "Could not load your library playlists.")
        items = [playlist for playlist in (_normalize_collection(entry, "playlist") for entry in (raw or [])) if playlist]
    return jsonify({"section": section, "items": items})


# ---- YouTube Music (Innertube) stream resolution and audio relay ----


def _cache_get(video_id):
    now = time.time()
    with _stream_cache_lock:
        entry = _stream_cache.get(video_id)
        if entry and entry["expiresAt"] - YTMUSIC_STREAM_CACHE_MARGIN > now:
            return dict(entry)
        if entry:
            _stream_cache.pop(video_id, None)
    return None


def _cache_put(video_id, info):
    now = time.time()
    expires_at = info["expiresAt"]
    ttl = max(60.0, min(expires_at - now - YTMUSIC_STREAM_CACHE_MARGIN, 6 * 3600.0))
    with _stream_cache_lock:
        _stream_cache[video_id] = {**info, "expiresAt": now + ttl}
        while len(_stream_cache) > YTMUSIC_STREAM_CACHE_MAX:
            oldest = min(_stream_cache, key=lambda key: _stream_cache[key]["expiresAt"])
            _stream_cache.pop(oldest, None)


def _invalidate_stream(video_id):
    with _stream_cache_lock:
        _stream_cache.pop(video_id, None)


# VISIONOS needs a visitorData value to clear YouTube's bot check. ytmusicapi
# already holds one in its anonymous session headers; otherwise read it from
# the YouTube Music home page. Cached for a few hours.
def _get_visitor_data():
    now = time.time()
    with _visitor_lock:
        if _visitor_state["value"] and _visitor_state["expires"] > now:
            return _visitor_state["value"]
    value = ""
    try:
        headers = getattr(_get_ytmusic(), "base_headers", None)
        if headers:
            value = str(headers.get("X-Goog-Visitor-Id") or "").strip()
    except Exception:
        value = ""
    if not value:
        try:
            response = _http_session().get(
                "https://music.youtube.com/",
                headers={"User-Agent": _VISIONOS_UA, "Accept-Language": "en-US,en;q=0.9"},
                timeout=(8, 15),
            )
            if response.ok:
                match = re.search(r'"VISITOR_DATA"\s*:\s*"([^"]+)"', response.text)
                if match:
                    value = match.group(1)
        except requests.RequestException:
            value = ""
    if value:
        with _visitor_lock:
            _visitor_state["value"] = value
            _visitor_state["expires"] = now + 6 * 3600
    return value


def _player_auth_headers():
    """Session headers from a signed-in browser auth file, for player requests only.

    ytmusicapi browser auth is the supported sign-in path on the server. When
    YTMUSIC_AUTH_FILE is set, the same user session is sent to the Innertube
    player so YouTube can apply the account's own playback permissions. The
    file stays on the server; headers are never returned to clients.
    """
    if _ytmusic_auth_mode() != "browser":
        return {}
    try:
        base = getattr(_get_ytmusic(), "base_headers", None) or {}
    except YtMusicProblem:
        return {}
    wanted = {"cookie", "x-goog-authuser", "x-goog-visitor-id"}
    picked = {}
    for key, value in base.items():
        if str(key).lower() not in wanted:
            continue
        text = str(value or "").strip()
        if text and "\n" not in text and "\r" not in text:
            picked[key] = text
    return picked


def _request_player(video_id, spec, visitor_data=""):
    headers = {
        "Content-Type": "application/json",
        "Origin": "https://www.youtube.com",
        "Referer": "https://www.youtube.com/",
    }
    headers.update(spec["headers"])
    headers.update(_player_auth_headers())
    client = dict(spec["client"])
    if spec.get("needs_visitor") and visitor_data:
        client["visitorData"] = visitor_data
        headers["X-Goog-Visitor-Id"] = visitor_data
    payload = {
        "context": {"client": client, "user": {}},
        "videoId": video_id,
        "contentCheckOk": True,
        "racyCheckOk": True,
        "playbackContext": {"contentPlaybackContext": {"html5Preference": "HTML5_PREF_WANTS"}},
    }
    response = _http_session().post(YTMUSIC_PLAYER_ENDPOINT, json=payload, headers=headers, timeout=(8, 20))
    response.raise_for_status()
    return response.json()


def _select_audio_format(streaming):
    audio = []
    for fmt in streaming.get("adaptiveFormats") or []:
        if not isinstance(fmt, dict):
            continue
        mime = str(fmt.get("mimeType") or "")
        if mime.startswith("audio/"):
            audio.append(fmt)
    direct = [fmt for fmt in audio if isinstance(fmt.get("url"), str) and fmt["url"].startswith("https://")]
    if not direct:
        return None, bool(audio)

    def score(fmt):
        mime = str(fmt.get("mimeType") or "")
        # Prefer AAC in MP4 first: it plays in every major browser (webm/Opus does not play in Safari).
        return (1 if mime.startswith("audio/mp4") else 0, int(fmt.get("bitrate") or 0))

    direct.sort(key=score, reverse=True)
    return direct[0], False


def _error_label(error):
    """Short, safe error name for logs. Never includes URLs, headers, or cookies."""
    if isinstance(error, requests.Timeout):
        return "timeout"
    if isinstance(error, requests.HTTPError):
        response = getattr(error, "response", None)
        status = getattr(response, "status_code", None)
        return f"http_error_{status}" if status else "http_error"
    if isinstance(error, requests.exceptions.ChunkedEncodingError):
        return "chunked_encoding_error"
    if isinstance(error, requests.ConnectionError):
        return "connection_error"
    return type(error).__name__


def _player_error_text(error):
    if isinstance(error, requests.Timeout):
        return "Player request timed out."
    if isinstance(error, requests.HTTPError):
        status = getattr(getattr(error, "response", None), "status_code", None)
        return f"Player request failed (HTTP {status})." if status else "Player request failed."
    return "Could not reach the player service."


def _safe_range_label(value):
    return re.sub(r"[^0-9A-Za-z=,\- ]", "", str(value or ""))[:60]


def _safe_tried_summary(tried):
    parts = []
    for entry in tried:
        name = str(entry.get("client") or "?")[:24]
        state = str(entry.get("status") or entry.get("error") or "unknown")[:48]
        parts.append(f"{name}:{state}")
    return ",".join(parts)[:300]


def _resolve_stream(video_id, force=False):
    if not VIDEO_ID_RE.match(video_id or ""):
        raise YtMusicProblem("Invalid video id.", 400)
    if not YTMUSIC_ENABLED:
        raise YtMusicProblem(
            "Music streaming is switched off on the backend. Set YTMUSIC_ENABLED=1 in backend/.env and restart Flask.",
            503,
        )
    if not force:
        cached = _cache_get(video_id)
        if cached:
            return cached

    tried = []
    for spec in _PLAYER_CLIENTS:
        visitor_data = _get_visitor_data() if spec.get("needs_visitor") else ""
        try:
            data = _request_player(video_id, spec, visitor_data)
        except requests.RequestException as error:
            app.logger.warning(
                "ytmusic player request failed video=%s client=%s error=%s",
                video_id, spec["name"], _error_label(error),
            )
            tried.append({"client": spec["name"], "error": _player_error_text(error)})
            continue
        status = data.get("playabilityStatus") if isinstance(data, dict) else {}
        status = status if isinstance(status, dict) else {}
        state = str(status.get("status") or "")
        reason = str(status.get("reason") or "").strip()
        if state != "OK":
            tried.append({
                "client": spec["name"],
                "status": state or "UNKNOWN",
                "reason": reason or "The player did not return a playable response.",
            })
            continue
        streaming = data.get("streamingData") if isinstance(data.get("streamingData"), dict) else {}
        fmt, ciphered_only = _select_audio_format(streaming)
        if not fmt:
            tried.append({
                "client": spec["name"],
                "status": "OK",
                "error": (
                    "The player response returned audio only as signatureCipher URLs (n-sig decoding needed)."
                    if ciphered_only
                    else "The player response had no audio-only formats."
                ),
            })
            continue

        url = fmt["url"]
        query = parse_qs(urlparse(url).query)
        expires_at = None
        expire_values = query.get("expire") or []
        if expire_values:
            try:
                expires_at = float(expire_values[0])
            except (TypeError, ValueError):
                expires_at = None
        if not expires_at:
            try:
                expires_at = time.time() + float(streaming.get("expiresInSeconds") or 0)
            except (TypeError, ValueError):
                expires_at = time.time() + 6 * 3600
        if expires_at <= time.time():
            expires_at = time.time() + 6 * 3600

        content_length = fmt.get("contentLength")
        info = {
            "videoId": video_id,
            "url": url,
            "client": spec["name"],
            "userAgent": spec["user_agent"],
            "mimeType": str(fmt.get("mimeType") or "audio/mp4"),
            "itag": fmt.get("itag"),
            "bitrate": int(fmt.get("bitrate") or 0),
            "audioQuality": str(fmt.get("audioQuality") or ""),
            "contentLength": int(content_length) if str(content_length or "").isdigit() else 0,
            "expiresAt": expires_at,
        }
        _cache_put(video_id, info)
        return info

    detail = ""
    for entry in tried:
        candidate = entry.get("reason") or entry.get("error") or ""
        if candidate:
            detail = candidate
            break
    if not detail:
        detail = "No playable audio stream was returned"
    detail = detail.rstrip(".")
    app.logger.warning(
        "ytmusic stream resolve failed video=%s clients=%s",
        video_id, _safe_tried_summary(tried),
    )
    raise YtMusicProblem(
        f"AllTunes could not stream this track: {detail}.",
        503,
        code="stream_blocked",
        tried=tried,
    )


@app.get("/api/ytmusic/stream/<video_id>")
def ytmusic_stream(video_id):
    info = _resolve_stream(video_id)
    return jsonify({
        "ok": True,
        "videoId": video_id,
        "client": info["client"],
        "mimeType": info["mimeType"],
        "itag": info["itag"],
        "bitrate": info["bitrate"],
        "audioQuality": info["audioQuality"],
        "expiresInSeconds": max(0, int(info["expiresAt"] - time.time())),
        "streamUrl": f"/api/ytmusic/audio/{video_id}",
    })


def _upstream_headers(info, upstream_range):
    return {
        "User-Agent": info["userAgent"],
        "Accept-Encoding": "identity",
        "Origin": "https://www.youtube.com",
        "Range": upstream_range,
    }


def _open_upstream(video_id, info, upstream_range, client_range):
    """Open one upstream byte range. Refresh an expired URL once and return (response, info)."""
    for attempt in range(2):
        try:
            upstream = _http_session().get(
                info["url"],
                headers=_upstream_headers(info, upstream_range),
                stream=True,
                timeout=(10, 30),
            )
        except requests.Timeout as error:
            app.logger.warning(
                "audio relay upstream timeout video=%s client=%s attempt=%s range=%s error=%s",
                video_id, info.get("client"), attempt + 1, upstream_range, _error_label(error),
            )
            raise YtMusicProblem(
                "The audio server did not answer in time. Press Retry, or use the video player.",
                502,
                code="stream_timeout",
            )
        except requests.RequestException as error:
            app.logger.warning(
                "audio relay upstream request failed video=%s client=%s attempt=%s range=%s error=%s",
                video_id, info.get("client"), attempt + 1, upstream_range, _error_label(error),
            )
            raise YtMusicProblem(
                "Could not reach the audio server. Press Retry, or use the video player.",
                502,
                code="upstream_unreachable",
            )

        status = upstream.status_code
        if status in (403, 410) and attempt == 0:
            # Signed stream URLs expire. Resolve a fresh one once and retry.
            upstream.close()
            app.logger.info(
                "audio relay refreshing expired stream video=%s client=%s upstream_status=%s client_range=%s",
                video_id, info.get("client"), status, client_range,
            )
            _invalidate_stream(video_id)
            info = _resolve_stream(video_id, force=True)
            continue
        if status not in (200, 206):
            upstream.close()
            app.logger.warning(
                "audio relay upstream refused video=%s client=%s upstream_status=%s upstream_range=%s client_range=%s",
                video_id, info.get("client"), status, upstream_range, client_range,
            )
            if status == 429:
                message = "The audio server is busy (HTTP 429). Wait a moment, then press Retry, or use the video player."
            elif status >= 500:
                message = f"The audio server failed (HTTP {status}). Press Retry, or use the video player."
            else:
                message = f"The audio server refused the stream (HTTP {status}). Try the video player instead."
            raise YtMusicProblem(message, 502, code="stream_blocked")
        return upstream, info

    # The loop always returns or raises. This guard keeps a failed retry a 502, never a 500.
    raise YtMusicProblem("The audio server refused the stream. Try the video player instead.", 502, code="stream_blocked")


@app.route("/api/ytmusic/audio/<video_id>", methods=["GET"])
def ytmusic_audio(video_id):
    if not VIDEO_ID_RE.match(video_id or ""):
        raise YtMusicProblem("Invalid video id.", 400)
    range_header = (request.headers.get("Range") or "").strip()
    client_range = _safe_range_label(range_header) or "full"
    try:
        info = _resolve_stream(video_id)
    except YtMusicProblem as error:
        app.logger.info(
            "audio relay resolve failed video=%s status=%s code=%s",
            video_id, error.status, error.extra.get("code", ""),
        )
        raise

    total = int(info.get("contentLength") or 0)
    full_file = not range_header and total > 0
    client_status = None
    if full_file:
        # No Range header: send the whole track as HTTP 200. The audio CDN
        # refuses ranges larger than 1 MiB, so fetch it in bounded chunks.
        client_status = 200
        upstream_ranges = [
            f"bytes={offset}-{min(offset + YTMUSIC_RELAY_CHUNK, total) - 1}"
            for offset in range(0, total, YTMUSIC_RELAY_CHUNK)
        ]
    else:
        # Turn the client's range (often open-ended "bytes=0-" from a browser
        # media element) into a bounded range the audio CDN accepts. Suffix
        # ranges ("bytes=-500") pass through, capped to one relay chunk.
        suffix_match = re.match(r"^bytes=-(\d+)$", range_header)
        if suffix_match:
            suffix_size = max(1, int(suffix_match.group(1)))
            if total:
                # The CDN refuses suffix ranges, so ask for the explicit tail.
                suffix_size = min(suffix_size, total, YTMUSIC_RELAY_CHUNK)
                upstream_range = f"bytes={total - suffix_size}-{total - 1}"
            else:
                upstream_range = f"bytes=0-{min(suffix_size, YTMUSIC_RELAY_CHUNK) - 1}"
        else:
            match = re.match(r"^bytes=(\d+)-(\d*)$", range_header)
            # Treat an overlong number as malformed instead of calling int() on it.
            if match and (len(match.group(1)) > 15 or len(match.group(2) or "") > 15):
                match = None
            start = int(match.group(1)) if match else 0
            requested_end = int(match.group(2)) if match and match.group(2) else None
            if total and start >= total:
                response = jsonify({"error": "Requested range is not satisfiable."})
                response.status_code = 416
                response.headers["Content-Range"] = f"bytes */{total}"
                return response
            max_end = start + YTMUSIC_RELAY_CHUNK - 1
            if total:
                max_end = min(max_end, total - 1)
            end = max_end if requested_end is None else min(requested_end, max_end)
            if end < start:
                end = start
            upstream_range = f"bytes={start}-{end}"
        upstream_ranges = [upstream_range]

    upstream, info = _open_upstream(video_id, info, upstream_ranges[0], client_range)
    chunks = upstream.iter_content(chunk_size=64 * 1024)
    expected_length = upstream.headers.get("Content-Length")
    expected_bytes = int(expected_length) if str(expected_length or "").isdigit() else 0
    try:
        # Read the first chunk before sending headers. If this fails, the relay
        # can still return a structured 502 instead of a bare HTTP 500 page.
        first_chunk = b""
        for chunk in chunks:
            if chunk:
                first_chunk = chunk
                break
    except Exception as error:
        upstream.close()
        app.logger.warning(
            "audio relay upstream read failed video=%s client=%s phase=first_chunk error=%s cause=%s",
            video_id,
            info.get("client"),
            _error_label(error),
            _error_label(error.__cause__) if error.__cause__ is not None else "none",
        )
        raise YtMusicProblem(
            "The audio server stopped before sending audio. Press Retry, or use the video player.",
            502,
            code="stream_interrupted",
        )
    if not first_chunk and expected_bytes > 0:
        upstream.close()
        app.logger.warning(
            "audio relay upstream sent an empty body video=%s client=%s expected_bytes=%s",
            video_id, info.get("client"), expected_bytes,
        )
        raise YtMusicProblem(
            "The audio server sent no audio. Press Retry, or use the video player.",
            502,
            code="stream_interrupted",
        )

    if full_file:
        response_headers = {
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
            "Content-Type": info["mimeType"],
            "Content-Length": str(total),
        }
        upstream_status = 200
    else:
        response_headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
        for name in ("Content-Type", "Content-Length", "Content-Range"):
            value = upstream.headers.get(name)
            if value:
                response_headers[name] = value
        response_headers.setdefault("Content-Type", info["mimeType"])
        upstream_status = client_status or upstream.status_code

    # If the CDN ignores Range and sends the whole file as HTTP 200, do not ask
    # for more chunks after it.
    remaining_ranges = [] if (full_file and upstream.status_code == 200) else upstream_ranges[1:]
    stream_info = info

    def relay():
        nonlocal stream_info
        try:
            if first_chunk:
                yield first_chunk
            for chunk in chunks:
                if chunk:
                    yield chunk
        except Exception as error:
            # Headers are already sent. Log the failure and end the body; HTTP
            # clients see a short read and can retry with a byte range.
            app.logger.warning(
                "audio relay stream interrupted video=%s client=%s phase=first_range error=%s",
                video_id, stream_info.get("client"), _error_label(error),
            )
            return
        finally:
            upstream.close()

        for next_range in remaining_ranges:
            try:
                next_upstream, stream_info = _open_upstream(video_id, stream_info, next_range, client_range)
            except YtMusicProblem as error:
                app.logger.warning(
                    "audio relay full stream stopped video=%s client=%s next_range=%s code=%s",
                    video_id, stream_info.get("client"), next_range, error.extra.get("code", "upstream_error"),
                )
                return
            try:
                for chunk in next_upstream.iter_content(chunk_size=64 * 1024):
                    if chunk:
                        yield chunk
            except Exception as error:
                app.logger.warning(
                    "audio relay stream interrupted video=%s client=%s next_range=%s error=%s",
                    video_id, stream_info.get("client"), next_range, _error_label(error),
                )
                return
            finally:
                next_upstream.close()

    return Response(stream_with_context(relay()), status=upstream_status, headers=response_headers)


# ---- Production website hosting (single origin) ----


def _frontend_dist():
    try:
        if (FRONTEND_DIST / "index.html").is_file():
            return FRONTEND_DIST
    except OSError:
        pass
    return None


def _safe_frontend_file(dist, path):
    try:
        candidate = (dist / path).resolve()
        candidate.relative_to(dist)
    except (OSError, ValueError):
        return None
    return candidate if candidate.is_file() else None


def _frontend_cache_control(path):
    if path.startswith("assets/"):
        # Vite puts a content hash in every asset file name.
        return "public, max-age=31536000, immutable"
    if path in {"sw.js", "manifest.webmanifest", "index.html"}:
        return "no-cache"
    return "public, max-age=86400"


def _site_base_url():
    if SITE_URL:
        return SITE_URL
    if RENDER_EXTERNAL_URL.startswith(("https://", "http://")):
        return RENDER_EXTERNAL_URL
    # Render and other proxies send X-Forwarded-Proto; ProxyFix applies it here.
    return request.url_root.rstrip("/")


SPA_TITLE = "AllTunes — Music discovery"
SPA_DESCRIPTION = (
    "AllTunes is a free music website and installable app. Search millions of songs, "
    "follow charts and artists, build playlists, and keep music playing in the background."
)


def _clean_spa_text(value, limit=120):
    text = re.sub(r"\s+", " ", value or "").strip()
    return text[:limit].strip()


def _spa_page_metadata(page_path):
    """Title and description for server-rendered deep links and social crawlers."""
    path = (page_path or "").strip("/")
    segments = path.split("/") if path else []
    if len(segments) == 2 and segments[0] in {"artist", "album"} and re.fullmatch(r"[A-Za-z0-9_-]{1,120}", segments[1]):
        kind = segments[0]
        name = _clean_spa_text(request.args.get("name", ""), 80) or ("Artist" if kind == "artist" else "Album")
        if kind == "artist":
            return f"{name} — AllTunes", f"Listen to {name} on AllTunes. Explore top songs, albums, and more."
        return f"{name} — AllTunes", f"Listen to {name} on AllTunes. See the full track list and play it in your browser."
    if path == "search":
        q = _clean_spa_text(request.args.get("q", ""), 60)
        if q:
            return f"“{q}” — Search — AllTunes", f"Search results for “{q}” on AllTunes. Find songs, artists, albums, and videos."
        return "Search music — AllTunes", "Search songs, artists, albums, and videos on AllTunes. Play in your browser or install the app."
    if path == "library":
        return "Your Library — AllTunes", "Your liked songs and playlists on AllTunes, stored on this device."
    if path == "stats":
        return "Listening Stats — AllTunes", "Your listening time, top artists, and top tracks on AllTunes."
    return SPA_TITLE, SPA_DESCRIPTION


def _render_spa_html(dist, page_path=None):
    template = (dist / "index.html").read_text(encoding="utf-8")
    base = _site_base_url()
    path = (request.path if page_path is None else page_path).strip("/")
    page_url = f"{base}/{quote(path, safe='/')}" if path else f"{base}/"
    title, description = _spa_page_metadata(path)
    title_html = str(html_escape(title))
    description_html = str(html_escape(description))
    rendered = (
        template
        .replace("__PAGE_TITLE__", title_html)
        .replace("__PAGE_DESCRIPTION__", description_html)
        .replace("__SITE_URL__", str(html_escape(base)))
        .replace("__PAGE_URL__", str(html_escape(page_url)))
    )
    # Vite fills the default title/description at build time when SITE_URL is
    # set, so replace those strings too for deep links. Vite leaves
    # __PAGE_URL__ in production builds; Flask replaces it above per request.
    if title != SPA_TITLE:
        rendered = rendered.replace(SPA_TITLE, title_html)
    if description != SPA_DESCRIPTION:
        rendered = rendered.replace(SPA_DESCRIPTION, description_html)
    return rendered


@app.get("/", defaults={"path": ""})
@app.get("/<path:path>")
def serve_frontend(path):
    # Unknown API routes stay JSON errors instead of returning the app shell.
    if path == "api" or path.startswith("api/"):
        return jsonify({"error": "Not found."}), 404

    dist = _frontend_dist()
    if dist is None:
        return jsonify({"error": "Not found."}), 404

    if path and path != "index.html":
        candidate = _safe_frontend_file(dist, path)
        if candidate is not None:
            response = send_file(
                candidate,
                mimetype=FRONTEND_MIME_TYPES.get(candidate.suffix.lower()),
                conditional=True,
            )
            response.headers["Cache-Control"] = _frontend_cache_control(path)
            if path == "sw.js":
                response.headers["Service-Worker-Allowed"] = "/"
            return response
        # A missing file (for example a stale JS chunk) is a real 404, not HTML.
        if "." in path.rsplit("/", 1)[-1]:
            return jsonify({"error": "Not found."}), 404

    try:
        html = _render_spa_html(dist, "" if path == "index.html" else None)
    except OSError:
        return jsonify({"error": "The website build is not available. Run npm run build in frontend/."}), 503
    return Response(html, status=200, mimetype="text/html", headers={"Cache-Control": "no-cache"})


class _AllTunesRequestHandler(WSGIRequestHandler):
    """Do not expose the server or Python version in the Server header."""

    def version_string(self):
        return "AllTunes"


if __name__ == "__main__":
    debug = os.getenv("FLASK_DEBUG", "1").strip().lower() not in {"0", "false", "no", "off"}
    app.run(
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "5000")),
        debug=debug,
        request_handler=_AllTunesRequestHandler,
    )
