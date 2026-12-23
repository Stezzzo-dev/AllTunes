"""Regression tests for response compression, cache headers, and range safety.

Run from the project root:
    backend/.venv/Scripts/python.exe -m unittest discover -s backend/tests -p "test_*.py"
"""

import gzip
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

from flask import Response

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app as backend  # noqa: E402


class CompressionAndCacheTests(unittest.TestCase):
    def setUp(self):
        original_limiter = backend._rate_limiter
        original_enabled = backend.RATE_LIMIT_ENABLED
        backend.RATE_LIMIT_ENABLED = False
        self.addCleanup(lambda: setattr(backend, "RATE_LIMIT_ENABLED", original_enabled))
        self.addCleanup(lambda: setattr(backend, "_rate_limiter", original_limiter))

        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        dist = Path(self.temp_dir.name)
        (dist / "assets").mkdir()
        padding = "<!-- " + ("AllTunes performance test content. " * 60) + " -->"
        (dist / "index.html").write_text(
            "<!doctype html><html><head>"
            + padding
            + "<link rel=\"stylesheet\" href=\"/assets/app.css\">"
            "<script type=\"module\" src=\"/assets/app.js\"></script>"
            "</head><body><div id=\"root\"></div></body></html>",
            encoding="utf-8",
        )
        self.css_body = (".hero { color: white; }\n" * 120).encode("utf-8")
        self.js_body = ("export const value = 1;\n" * 160).encode("utf-8")
        (dist / "assets" / "app.css").write_bytes(self.css_body)
        (dist / "assets" / "app.js").write_bytes(self.js_body)
        self.dist_patch = mock.patch.object(backend, "FRONTEND_DIST", dist)
        self.dist_patch.start()
        self.addCleanup(self.dist_patch.stop)
        self.client = backend.app.test_client()

    def test_html_and_static_assets_are_gzipped_and_decode_identically(self):
        plain = self.client.get("/", headers={"Accept-Encoding": "identity"})
        zipped = self.client.get("/", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(plain.status_code, 200)
        self.assertEqual(zipped.status_code, 200)
        self.assertNotIn("Content-Encoding", plain.headers)
        self.assertEqual(zipped.headers["Content-Encoding"], "gzip")
        self.assertIn("Accept-Encoding", zipped.headers.get("Vary", ""))
        self.assertEqual(gzip.decompress(zipped.data), plain.data)
        self.assertLess(len(zipped.data), len(plain.data))

        js_plain = self.client.get("/assets/app.js", headers={"Accept-Encoding": "identity"})
        js_zipped = self.client.get("/assets/app.js", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(js_plain.data, self.js_body)
        self.assertEqual(js_zipped.headers["Content-Encoding"], "gzip")
        self.assertEqual(gzip.decompress(js_zipped.data), self.js_body)
        self.assertLess(len(js_zipped.data), len(js_plain.data))
        self.assertIn("immutable", js_zipped.headers["Cache-Control"])
        self.assertIn("Accept-Encoding", js_zipped.headers.get("Vary", ""))

        css_zipped = self.client.get("/assets/app.css", headers={"Accept-Encoding": "br, gzip;q=0.5"})
        self.assertEqual(css_zipped.headers["Content-Encoding"], "gzip")
        self.assertEqual(gzip.decompress(css_zipped.data), self.css_body)

    def test_clients_without_gzip_receive_an_identity_body(self):
        for header in ("identity", "gzip;q=0", "br"):
            response = self.client.get("/assets/app.js", headers={"Accept-Encoding": header})
            self.assertNotIn("Content-Encoding", response.headers, header)
            self.assertEqual(response.data, self.js_body, header)

    def test_accepts_gzip_parser_handles_quality_and_wildcard(self):
        self.assertFalse(backend._accepts_gzip(""))
        self.assertFalse(backend._accepts_gzip("br, deflate"))
        self.assertFalse(backend._accepts_gzip("gzip;q=0, *;q=1"))
        self.assertTrue(backend._accepts_gzip("br, gzip;q=0.5"))
        self.assertTrue(backend._accepts_gzip("*"))
        self.assertTrue(backend._accepts_gzip("gzip;q=0.001"))

    def test_small_public_json_gets_cache_header_but_not_gzip(self):
        response = self.client.get("/api/search?q=", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("Content-Encoding", response.headers)
        self.assertLess(len(response.data), backend._GZIP_MIN_BYTES)
        self.assertEqual(response.headers["Cache-Control"], backend._PUBLIC_API_CACHE_CONTROL)
        self.assertIn("Accept-Encoding", response.headers.get("Vary", ""))

        health = self.client.get("/api/health", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(health.status_code, 200)
        self.assertNotIn("Cache-Control", health.headers)

    def test_public_cache_control_is_limited_to_public_metadata(self):
        for path in (
            "/api/search",
            "/api/ytmusic/search",
            "/api/ytmusic/trending",
            "/api/ytmusic/artist/UC123",
            "/api/ytmusic/collection/MPREb_123",
        ):
            self.assertEqual(backend._api_cache_control(path), backend._PUBLIC_API_CACHE_CONTROL, path)
        for path in ("/api/health", "/api/ytmusic/status", "/api/ytmusic/library/liked", "/api/ytmusic/stream/abc"):
            self.assertIsNone(backend._api_cache_control(path), path)

    def test_range_and_audio_responses_are_never_gzipped(self):
        with backend.app.test_request_context(
            "/assets/app.css",
            headers={"Accept-Encoding": "gzip", "Range": "bytes=0-15"},
        ):
            partial = Response(
                self.css_body[:16],
                status=206,
                mimetype="text/css",
                headers={"Content-Range": "bytes 0-15/1000"},
            )
            result = backend.compress_and_cache_response(partial)
            self.assertEqual(result.status_code, 206)
            self.assertNotIn("Content-Encoding", result.headers)
            self.assertEqual(result.data, self.css_body[:16])

        with backend.app.test_request_context(
            "/api/ytmusic/audio/video123",
            headers={"Accept-Encoding": "gzip"},
        ):
            audio = Response(b"a" * 4096, status=200, mimetype="audio/mp4", headers={"Cache-Control": "no-store"})
            result = backend.compress_and_cache_response(audio)
            self.assertNotIn("Content-Encoding", result.headers)
            self.assertEqual(result.headers["Cache-Control"], "no-store")
            self.assertEqual(result.data, b"a" * 4096)


class FakeSearchResponse:
    def __init__(self, data):
        self._data = data
        self.status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        return self._data


class FakeSearchSession:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def get(self, url, **kwargs):
        self.calls.append({"url": url, **kwargs})
        return self.response


class SearchCacheAndConnectionTests(unittest.TestCase):
    def setUp(self):
        original_enabled = backend.RATE_LIMIT_ENABLED
        backend.RATE_LIMIT_ENABLED = False
        self.addCleanup(lambda: setattr(backend, "RATE_LIMIT_ENABLED", original_enabled))
        self.client = backend.app.test_client()

    def test_http_session_is_shared_between_request_threads(self):
        first = backend._http_session()
        with ThreadPoolExecutor(max_workers=1) as pool:
            second = pool.submit(backend._http_session).result()
        self.assertIs(first, second)

    def test_ytmusic_client_is_shared_between_request_threads(self):
        session = object()
        created = []

        class FakeYTMusic:
            def __init__(self, *args, **kwargs):
                created.append((args, kwargs))

        with mock.patch.object(backend, "YTMusic", FakeYTMusic), \
                mock.patch.object(backend, "YTMUSIC_AVAILABLE", True), \
                mock.patch.object(backend, "YTMUSIC_ENABLED", True), \
                mock.patch.object(backend, "YTMUSIC_AUTH_FILE", ""), \
                mock.patch.object(backend, "_ytmusic_client", None), \
                mock.patch.object(backend, "_ytmusic_client_mode", None), \
                mock.patch.object(backend, "_http_session", return_value=session):
            first = backend._get_ytmusic()
            with ThreadPoolExecutor(max_workers=1) as pool:
                second = pool.submit(backend._get_ytmusic).result()
        self.assertIs(first, second)
        self.assertEqual(len(created), 1)
        self.assertIs(created[0][1]["requests_session"], session)

    def test_video_search_reuses_cached_response(self):
        payload = {
            "items": [{
                "id": {"videoId": "abc12345678"},
                "snippet": {
                    "title": "Phase 10 search",
                    "channelTitle": "AllTunes Test",
                    "thumbnails": {"default": {"url": "https://example.invalid/thumb.jpg"}},
                    "publishedAt": "2026-01-01T00:00:00Z",
                },
            }],
            "nextPageToken": "next-token",
        }
        session = FakeSearchSession(FakeSearchResponse(payload))
        with mock.patch.object(backend, "_http_session", return_value=session), \
                mock.patch.object(backend, "YOUTUBE_API_KEY", "test-key"), \
                mock.patch.object(backend, "_search_cache", backend._ResponseCache(180, 128)):
            first = self.client.get("/api/search?q=phase10%20cache%20probe")
            second = self.client.get("/api/search?q=phase10%20cache%20probe")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.get_json(), second.get_json())
        self.assertEqual(len(session.calls), 1)
        self.assertEqual(session.calls[0]["params"]["q"], "phase10 cache probe music")
        self.assertEqual(first.headers["Cache-Control"], backend._PUBLIC_API_CACHE_CONTROL)


if __name__ == "__main__":
    unittest.main()
