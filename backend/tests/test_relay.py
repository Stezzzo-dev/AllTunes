"""Regression tests for the audio relay.

Run from the project root:
    backend/.venv/Scripts/python.exe -m unittest discover -s backend/tests -v

No network access is used. The resolver and upstream HTTP session are replaced
with small fakes that model range responses, expiry, and upstream failures.
"""

import sys
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

import requests

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app as backend  # noqa: E402

VIDEO_ID = "dQw4w9WgXcQ"


class FakeResponse:
    """Minimal stand-in for a streaming requests.Response."""

    def __init__(self, status_code=206, body=b"", headers=None, error_before=None, error_after=None):
        self.status_code = status_code
        self._body = body
        self.headers = headers or {}
        self._error_before = error_before
        self._error_after = error_after
        self.closed = False

    def iter_content(self, chunk_size=65536):
        if self._error_before is not None:
            raise self._error_before
        for offset in range(0, len(self._body), chunk_size):
            yield self._body[offset:offset + chunk_size]
        if self._error_after is not None:
            raise self._error_after

    def close(self):
        self.closed = True


class FakeSession:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def get(self, url, **kwargs):
        self.calls.append({"url": url, **kwargs})
        if not self.responses:
            raise AssertionError("Unexpected upstream request")
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def stream_info(**overrides):
    info = {
        "videoId": VIDEO_ID,
        "url": "https://example.invalid/videoplayback?expire=9999999999&sig=secret-token",
        "client": "IOS_PRODUCER",
        "userAgent": "test-agent",
        "mimeType": "audio/mp4",
        "itag": 140,
        "bitrate": 128000,
        "audioQuality": "AUDIO_QUALITY_MEDIUM",
        "contentLength": 10000,
        "expiresAt": 9999999999,
    }
    info.update(overrides)
    return info


def range_headers(content_range="bytes 0-1023/10000", length="1024", content_type="audio/mp4"):
    return {
        "Content-Type": content_type,
        "Content-Length": str(length),
        "Content-Range": content_range,
    }


@contextmanager
def patched_relay(responses, resolve_side_effect=None):
    session = FakeSession(responses)
    if resolve_side_effect is None:
        resolve = mock.Mock(return_value=stream_info())
    elif isinstance(resolve_side_effect, list):
        resolve = mock.Mock(side_effect=resolve_side_effect)
    else:
        resolve = mock.Mock(side_effect=resolve_side_effect)
    with mock.patch.object(backend, "_resolve_stream", resolve), \
            mock.patch.object(backend, "_http_session", return_value=session), \
            mock.patch.object(backend, "_invalidate_stream") as invalidate:
        yield session, resolve, invalidate


class AudioRelayTest(unittest.TestCase):
    def setUp(self):
        backend.app.config["TESTING"] = False
        backend.app.config["PROPAGATE_EXCEPTIONS"] = False
        self.client = backend.app.test_client()

    # ---- valid ranges and full file ----

    def test_range_request_streams_206_with_headers(self):
        expected = b"a" * 1024
        upstream = FakeResponse(206, expected, range_headers())
        with patched_relay([upstream], resolve_side_effect=[stream_info()]) as (session, _, _):
            response = self.client.get(
                f"/api/ytmusic/audio/{VIDEO_ID}",
                headers={"Range": "bytes=0-1023"},
            )
            body = response.get_data()
        self.assertEqual(response.status_code, 206)
        self.assertEqual(body, expected)
        self.assertEqual(response.headers["Content-Type"], "audio/mp4")
        self.assertEqual(response.headers["Content-Range"], "bytes 0-1023/10000")
        self.assertEqual(response.headers["Content-Length"], "1024")
        self.assertEqual(response.headers["Accept-Ranges"], "bytes")
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(session.calls[0]["headers"]["Range"], "bytes=0-1023")
        self.assertTrue(upstream.closed)

    def test_open_ended_browser_range_is_bounded_to_one_chunk(self):
        body = b"b" * 32
        upstream = FakeResponse(206, body, range_headers("bytes 0-1048575/3449447", "1048576"))
        with patched_relay([upstream], resolve_side_effect=[stream_info(contentLength=3449447)]) as (session, _, _):
            response = self.client.get(
                f"/api/ytmusic/audio/{VIDEO_ID}",
                headers={"Range": "bytes=0-"},
            )
            received = response.get_data()
        self.assertEqual(response.status_code, 206)
        self.assertEqual(received, body)
        self.assertEqual(session.calls[0]["headers"]["Range"], "bytes=0-1048575")

    def test_suffix_range_maps_to_explicit_tail(self):
        body = b"c" * 500
        upstream = FakeResponse(206, body, range_headers("bytes 3448947-3449446/3449447", "500"))
        with patched_relay([upstream], resolve_side_effect=[stream_info(contentLength=3449447)]) as (session, _, _):
            response = self.client.get(
                f"/api/ytmusic/audio/{VIDEO_ID}",
                headers={"Range": "bytes=-500"},
            )
            received = response.get_data()
        self.assertEqual(response.status_code, 206)
        self.assertEqual(len(received), 500)
        self.assertEqual(session.calls[0]["headers"]["Range"], "bytes=3448947-3449446")

    def test_iphone_initial_two_byte_range(self):
        upstream = FakeResponse(206, b"ft", range_headers("bytes 0-1/3449447", "2"))
        with patched_relay([upstream], resolve_side_effect=[stream_info(contentLength=3449447)]) as (session, _, _):
            response = self.client.get(
                f"/api/ytmusic/audio/{VIDEO_ID}",
                headers={"Range": "bytes=0-1"},
            )
            body = response.get_data()
        self.assertEqual(response.status_code, 206)
        self.assertEqual(body, b"ft")
        self.assertEqual(response.headers["Content-Range"], "bytes 0-1/3449447")
        self.assertEqual(session.calls[0]["headers"]["Range"], "bytes=0-1")

    def test_range_end_is_clamped_to_track_length(self):
        upstream = FakeResponse(206, b"d" * 100, range_headers("bytes 900-999/1000", "100"))
        with patched_relay([upstream], resolve_side_effect=[stream_info(contentLength=1000)]) as (session, _, _):
            response = self.client.get(
                f"/api/ytmusic/audio/{VIDEO_ID}",
                headers={"Range": "bytes=900-99999"},
            )
        self.assertEqual(response.status_code, 206)
        self.assertEqual(session.calls[0]["headers"]["Range"], "bytes=900-999")

    def test_unsatisfiable_range_returns_416_without_upstream_call(self):
        with patched_relay([], resolve_side_effect=[stream_info(contentLength=1000)]) as (session, _, _):
            response = self.client.get(
                f"/api/ytmusic/audio/{VIDEO_ID}",
                headers={"Range": "bytes=1000-"},
            )
        self.assertEqual(response.status_code, 416)
        self.assertEqual(response.json["error"], "Requested range is not satisfiable.")
        self.assertEqual(response.headers["Content-Range"], "bytes */1000")
        self.assertEqual(session.calls, [])

    def test_invalid_video_id_is_400_json(self):
        response = self.client.get("/api/ytmusic/audio/not-valid")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json["error"], "Invalid video id.")

    def test_full_request_returns_200_whole_track_in_chunks(self):
        headers_1 = range_headers("bytes 0-3/10", "4")
        headers_2 = range_headers("bytes 4-7/10", "4")
        headers_3 = range_headers("bytes 8-9/10", "2")
        upstreams = [
            FakeResponse(206, b"abcd", headers_1),
            FakeResponse(206, b"efgh", headers_2),
            FakeResponse(206, b"ij", headers_3),
        ]
        with mock.patch.object(backend, "YTMUSIC_RELAY_CHUNK", 4):
            with patched_relay(upstreams, resolve_side_effect=[stream_info(contentLength=10)]) as (session, _, _):
                response = self.client.get(f"/api/ytmusic/audio/{VIDEO_ID}")
                body = response.get_data()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(body, b"abcdefghij")
        self.assertEqual(response.headers["Content-Length"], "10")
        self.assertNotIn("Content-Range", response.headers)
        self.assertEqual(response.headers["Accept-Ranges"], "bytes")
        self.assertEqual(response.headers["Content-Type"], "audio/mp4")
        self.assertEqual(
            [call["headers"]["Range"] for call in session.calls],
            ["bytes=0-3", "bytes=4-7", "bytes=8-9"],
        )
        self.assertTrue(all(item.closed for item in upstreams))

    # ---- expired URLs and upstream failures ----

    def test_403_refreshes_expired_url_and_streams(self):
        old_info = stream_info(url="https://example.invalid/old?expire=1&sig=secret-old")
        new_info = stream_info(url="https://example.invalid/new?expire=2&sig=secret-new")
        responses = [
            FakeResponse(403),
            FakeResponse(206, b"fresh", range_headers("bytes 0-4/10000", "5")),
        ]
        with self.assertLogs(backend.app.logger, level="INFO") as logs:
            with patched_relay(responses, resolve_side_effect=[old_info, new_info]) as (session, resolve, invalidate):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-4"},
                )
                body = response.get_data()
        self.assertEqual(response.status_code, 206)
        self.assertEqual(body, b"fresh")
        self.assertEqual(resolve.call_args_list[1], mock.call(VIDEO_ID, force=True))
        invalidate.assert_called_once_with(VIDEO_ID)
        self.assertEqual(session.calls[0]["url"], old_info["url"])
        self.assertEqual(session.calls[1]["url"], new_info["url"])
        joined = "\n".join(logs.output)
        self.assertIn("refreshing expired stream", joined)
        self.assertNotIn("secret-old", joined)
        self.assertNotIn("secret-new", joined)

    def test_second_410_returns_502_json_not_500(self):
        old_info = stream_info(url="https://example.invalid/old?expire=1&sig=secret-old")
        new_info = stream_info(url="https://example.invalid/new?expire=2&sig=secret-new")
        responses = [FakeResponse(410), FakeResponse(410)]
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay(responses, resolve_side_effect=[old_info, new_info]) as (session, resolve, invalidate):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.content_type, "application/json")
        self.assertEqual(response.json["code"], "stream_blocked")
        self.assertIn("HTTP 410", response.json["error"])
        self.assertIn("video player", response.json["error"])
        self.assertEqual(len(session.calls), 2)
        self.assertEqual(resolve.call_count, 2)
        invalidate.assert_called_once_with(VIDEO_ID)
        self.assertNotIn("secret", "\n".join(logs.output))

    def test_upstream_429_returns_502_json(self):
        upstream = FakeResponse(429)
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([upstream], resolve_side_effect=[stream_info()]) as (session, _, _):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.content_type, "application/json")
        self.assertEqual(response.json["code"], "stream_blocked")
        self.assertIn("HTTP 429", response.json["error"])
        self.assertIn("Retry", response.json["error"])
        self.assertEqual(len(session.calls), 1)
        self.assertTrue(upstream.closed)
        self.assertIn("upstream_status=429", "\n".join(logs.output))

    def test_upstream_500_returns_502_json(self):
        upstream = FakeResponse(500)
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([upstream], resolve_side_effect=[stream_info()]) as (session, _, _):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json["code"], "stream_blocked")
        self.assertIn("failed (HTTP 500)", response.json["error"])
        self.assertIn("Retry", response.json["error"])
        self.assertEqual(len(session.calls), 1)
        self.assertTrue(upstream.closed)
        self.assertIn("upstream_status=500", "\n".join(logs.output))

    def test_upstream_timeout_returns_502_json_without_leaking_url(self):
        error = requests.Timeout("timed out connecting to https://example.invalid/videoplayback?sig=secret-timeout")
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([error], resolve_side_effect=[stream_info()]) as (session, _, _):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json["code"], "stream_timeout")
        self.assertIn("did not answer in time", response.json["error"])
        self.assertIn("Retry", response.json["error"])
        self.assertEqual(len(session.calls), 1)
        joined = "\n".join(logs.output)
        self.assertIn("upstream timeout", joined)
        self.assertIn("error=timeout", joined)
        self.assertNotIn("secret-timeout", joined)
        self.assertNotIn("example.invalid", joined)

    def test_upstream_connection_error_returns_502_json_without_leaking_url(self):
        error = requests.ConnectionError("Max retries exceeded with url: /videoplayback?sig=secret-connection")
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([error], resolve_side_effect=[stream_info()]) as (session, _, _):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json["code"], "upstream_unreachable")
        self.assertIn("Could not reach the audio server", response.json["error"])
        self.assertIn("Retry", response.json["error"])
        self.assertEqual(len(session.calls), 1)
        joined = "\n".join(logs.output)
        self.assertIn("upstream request failed", joined)
        self.assertIn("error=connection_error", joined)
        self.assertNotIn("secret-connection", joined)

    # ---- read failures during streaming ----

    def test_read_failure_before_first_chunk_returns_json_502_not_500(self):
        error = requests.exceptions.ChunkedEncodingError(
            "Connection broken: IncompleteRead(0 bytes read, 1 more expected) "
            "https://example.invalid/videoplayback?sig=secret-read"
        )
        upstream = FakeResponse(206, range_headers("bytes 0-0/10000", "1"), error_before=error)
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([upstream], resolve_side_effect=[stream_info()]):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.content_type, "application/json")
        self.assertEqual(response.json["code"], "stream_interrupted")
        self.assertIn("stopped before sending audio", response.json["error"])
        self.assertIn("Retry", response.json["error"])
        self.assertTrue(upstream.closed)
        joined = "\n".join(logs.output)
        self.assertIn("phase=first_chunk", joined)
        self.assertIn("error=chunked_encoding_error", joined)
        self.assertNotIn("Traceback", joined)
        self.assertNotIn("secret-read", joined)
        self.assertNotIn("example.invalid", joined)

    def test_empty_upstream_body_returns_502_json(self):
        upstream = FakeResponse(206, b"", range_headers("bytes 0-0/10000", "1"))
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([upstream], resolve_side_effect=[stream_info()]):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json["code"], "stream_interrupted")
        self.assertIn("sent no audio", response.json["error"])
        self.assertTrue(upstream.closed)
        self.assertIn("empty body", "\n".join(logs.output))

    def test_read_failure_after_first_chunk_ends_response_cleanly(self):
        error = requests.exceptions.ChunkedEncodingError(
            "Connection broken: IncompleteRead(100 more bytes expected) sig=secret-mid"
        )
        upstream = FakeResponse(
            206,
            b"first-chunk",
            range_headers("bytes 0-1023/10000", "1024"),
            error_after=error,
        )
        with self.assertLogs(backend.app.logger, level="WARNING") as logs:
            with patched_relay([upstream], resolve_side_effect=[stream_info()]):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-1023"},
                )
                body = response.get_data()
        self.assertEqual(response.status_code, 206)
        self.assertEqual(body, b"first-chunk")
        self.assertTrue(upstream.closed)
        joined = "\n".join(logs.output)
        self.assertIn("stream interrupted", joined)
        self.assertIn("error=chunked_encoding_error", joined)
        self.assertNotIn("Traceback", joined)
        self.assertNotIn("secret-mid", joined)

    def test_full_file_stops_cleanly_if_later_chunk_returns_502(self):
        headers_1 = range_headers("bytes 0-3/10", "4")
        upstreams = [
            FakeResponse(206, b"abcd", headers_1),
            FakeResponse(500),
        ]
        with mock.patch.object(backend, "YTMUSIC_RELAY_CHUNK", 4):
            with self.assertLogs(backend.app.logger, level="WARNING") as logs:
                with patched_relay(upstreams, resolve_side_effect=[stream_info(contentLength=10)]):
                    response = self.client.get(f"/api/ytmusic/audio/{VIDEO_ID}")
                    body = response.get_data()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(body, b"abcd")
        self.assertTrue(all(item.closed for item in upstreams))
        joined = "\n".join(logs.output)
        self.assertIn("full stream stopped", joined)
        self.assertIn("upstream_status=500", joined)

    # ---- unexpected errors still return JSON when possible ----

    def test_unexpected_error_returns_json_500_and_logs_traceback(self):
        with self.assertLogs(backend.app.logger, level="ERROR") as logs:
            with mock.patch.object(backend, "_resolve_stream", side_effect=RuntimeError("boom")):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.content_type, "application/json")
        self.assertEqual(response.json["code"], "internal_error")
        self.assertIn("Press Retry", response.json["error"])
        joined = "\n".join(logs.output)
        self.assertIn("Traceback", joined)
        self.assertIn("RuntimeError: boom", joined)

    # ---- resolver failures ----

    def test_player_timeout_returns_503_stream_blocked(self):
        with mock.patch.object(backend, "_cache_get", return_value=None), \
                mock.patch.object(backend, "_get_visitor_data", return_value="visitor"), \
                mock.patch.object(backend, "_request_player", side_effect=requests.Timeout("secret-url")) as request_player:
            with self.assertLogs(backend.app.logger, level="WARNING") as logs:
                with self.assertRaises(backend.YtMusicProblem) as caught:
                    backend._resolve_stream(VIDEO_ID)
        error = caught.exception
        self.assertEqual(error.status, 503)
        self.assertEqual(error.extra["code"], "stream_blocked")
        self.assertIn("Player request timed out", error.message)
        self.assertEqual(request_player.call_count, len(backend._PLAYER_CLIENTS))
        self.assertTrue(all(entry["error"] == "Player request timed out." for entry in error.extra["tried"]))
        joined = "\n".join(logs.output)
        self.assertIn("player request failed", joined)
        self.assertIn("error=timeout", joined)
        self.assertIn("stream resolve failed", joined)
        self.assertNotIn("secret-url", joined)

    def test_player_http_errors_return_503_stream_blocked(self):
        for status in (429, 500):
            with self.subTest(status=status):
                upstream = requests.Response()
                upstream.status_code = status
                error = requests.HTTPError(
                    f"{status} Server Error for url: https://example.invalid/player?sig=secret-player",
                    response=upstream,
                )
                with mock.patch.object(backend, "_cache_get", return_value=None), \
                        mock.patch.object(backend, "_get_visitor_data", return_value="visitor"), \
                        mock.patch.object(backend, "_request_player", side_effect=error) as request_player:
                    with self.assertLogs(backend.app.logger, level="WARNING") as logs:
                        with self.assertRaises(backend.YtMusicProblem) as caught:
                            backend._resolve_stream(VIDEO_ID)
                problem = caught.exception
                self.assertEqual(problem.status, 503)
                self.assertEqual(problem.extra["code"], "stream_blocked")
                self.assertIn(f"Player request failed (HTTP {status})", problem.message)
                self.assertEqual(request_player.call_count, len(backend._PLAYER_CLIENTS))
                joined = "\n".join(logs.output)
                self.assertIn(f"error=http_error_{status}", joined)
                self.assertNotIn("secret-player", joined)

    def test_unavailable_stream_returns_503_stream_blocked(self):
        unavailable = {"playabilityStatus": {"status": "ERROR", "reason": "Video unavailable"}}
        with mock.patch.object(backend, "_cache_get", return_value=None), \
                mock.patch.object(backend, "_get_visitor_data", return_value="visitor"), \
                mock.patch.object(backend, "_request_player", return_value=unavailable):
            with self.assertLogs(backend.app.logger, level="WARNING") as logs:
                with self.assertRaises(backend.YtMusicProblem) as caught:
                    backend._resolve_stream(VIDEO_ID)
        problem = caught.exception
        self.assertEqual(problem.status, 503)
        self.assertEqual(problem.extra["code"], "stream_blocked")
        self.assertEqual(problem.message, "AllTunes could not stream this track: Video unavailable.")
        self.assertEqual(len(problem.extra["tried"]), len(backend._PLAYER_CLIENTS))
        self.assertIn("stream resolve failed", "\n".join(logs.output))

    def test_player_timeout_on_audio_route_returns_503_json(self):
        with mock.patch.object(backend, "_cache_get", return_value=None), \
                mock.patch.object(backend, "_get_visitor_data", return_value="visitor"), \
                mock.patch.object(backend, "_request_player", side_effect=requests.Timeout("secret")):
            with self.assertLogs(backend.app.logger, level="WARNING"):
                response = self.client.get(
                    f"/api/ytmusic/audio/{VIDEO_ID}",
                    headers={"Range": "bytes=0-0"},
                )
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.content_type, "application/json")
        self.assertEqual(response.json["code"], "stream_blocked")
        self.assertIn("Player request timed out", response.json["error"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
