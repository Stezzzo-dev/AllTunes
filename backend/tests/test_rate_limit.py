"""Regression tests for the API token-bucket rate limiter.

Run from the project root:
    backend/.venv/Scripts/python.exe -m unittest discover -s backend/tests -p "test_*.py"
"""

import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app as backend  # noqa: E402
from rate_limit import RateLimitRule, TokenBucketRateLimiter  # noqa: E402


class TokenBucketTests(unittest.TestCase):
    def test_burst_is_allowed_then_refill_restores_one_token(self):
        limiter = TokenBucketRateLimiter({"search": RateLimitRule(2, 60)})
        self.assertEqual(limiter.consume("search", "client", now=1000.0), (True, 0))
        self.assertEqual(limiter.consume("search", "client", now=1000.0), (True, 0))
        self.assertEqual(limiter.consume("search", "client", now=1000.0), (False, 1))
        self.assertEqual(limiter.consume("search", "client", now=1001.0), (True, 0))

    def test_weighted_cost_waits_for_enough_tokens(self):
        limiter = TokenBucketRateLimiter({"audio": RateLimitRule(4, 60)})
        self.assertEqual(limiter.consume("audio", "client", cost=3, now=100.0), (True, 0))
        self.assertEqual(limiter.consume("audio", "client", cost=3, now=100.0), (False, 2))
        self.assertEqual(limiter.consume("audio", "client", cost=3, now=102.0), (True, 0))

    def test_parallel_consumers_do_not_over_admit(self):
        limiter = TokenBucketRateLimiter({"search": RateLimitRule(5, 60)})

        def take(_):
            return limiter.consume("search", "client", now=100.0)[0]

        with ThreadPoolExecutor(max_workers=12) as pool:
            results = list(pool.map(take, range(24)))
        self.assertEqual(sum(results), 5)

    def test_bucket_table_is_bounded(self):
        limiter = TokenBucketRateLimiter({"search": RateLimitRule(1, 60)}, max_buckets=3)
        for index in range(10):
            limiter.consume("search", f"ip-{index}", now=0.0)
        self.assertEqual(limiter.bucket_count("search"), 3)

    def test_reset_clears_buckets(self):
        limiter = TokenBucketRateLimiter({"search": RateLimitRule(1, 60)})
        limiter.consume("search", "client", now=0.0)
        limiter.reset()
        self.assertEqual(limiter.bucket_count("search"), 0)
        self.assertTrue(limiter.consume("search", "client", now=0.0)[0])


class ApiRateLimitTests(unittest.TestCase):
    def setUp(self):
        original_limiter = backend._rate_limiter
        original_enabled = backend.RATE_LIMIT_ENABLED
        backend.RATE_LIMIT_ENABLED = True
        backend._rate_limiter = TokenBucketRateLimiter({
            "search": RateLimitRule(2, 60),
            "audio": RateLimitRule(4, 60),
            "status": RateLimitRule(3, 60),
        })
        self.client = backend.app.test_client()

        def restore():
            backend._rate_limiter = original_limiter
            backend.RATE_LIMIT_ENABLED = original_enabled
            original_limiter.reset()

        self.addCleanup(restore)

    def test_search_limit_returns_429_json_and_retry_after(self):
        headers = {"X-Forwarded-For": "203.0.113.10"}
        for _ in range(2):
            response = self.client.get("/api/search?q=", headers=headers)
            self.assertEqual(response.status_code, 200)
        limited = self.client.get("/api/search?q=", headers=headers)
        self.assertEqual(limited.status_code, 429)
        body = limited.get_json()
        self.assertEqual(body["code"], "rate_limited")
        self.assertIn("Too many searches", body["error"])
        self.assertGreaterEqual(body["retryAfter"], 1)
        self.assertEqual(limited.headers["Retry-After"], str(body["retryAfter"]))
        self.assertEqual(limited.headers["Cache-Control"], "no-store")
        self.assertEqual(limited.headers["X-Frame-Options"], "DENY")
        self.assertEqual(limited.headers["X-Content-Type-Options"], "nosniff")

    def test_audio_and_search_limits_are_independent(self):
        audio_headers = {"X-Forwarded-For": "203.0.113.20", "Range": "bytes=0-0"}
        for _ in range(4):
            response = self.client.get("/api/ytmusic/audio/bad-id", headers=audio_headers)
            self.assertEqual(response.status_code, 400)
        limited = self.client.get("/api/ytmusic/audio/bad-id", headers=audio_headers)
        self.assertEqual(limited.status_code, 429)
        self.assertIn("too many audio requests", limited.get_json()["error"])
        search = self.client.get("/api/search?q=", headers={"X-Forwarded-For": "203.0.113.20"})
        self.assertEqual(search.status_code, 200)
        health = self.client.get("/api/health", headers={"X-Forwarded-For": "203.0.113.20"})
        self.assertEqual(health.status_code, 200)

    def test_full_audio_request_costs_four_tokens(self):
        headers = {"X-Forwarded-For": "203.0.113.30"}
        first = self.client.get("/api/ytmusic/audio/bad-id", headers=headers)
        self.assertEqual(first.status_code, 400)
        limited = self.client.get(
            "/api/ytmusic/audio/bad-id",
            headers={**headers, "Range": "bytes=0-0"},
        )
        self.assertEqual(limited.status_code, 429)
        self.assertGreaterEqual(int(limited.headers["Retry-After"]), 1)

    def test_ipv6_addresses_in_same_64_prefix_share_a_bucket(self):
        for address in ("2001:db8:1:2::1", "2001:db8:1:2::abcd"):
            response = self.client.get("/api/search?q=", headers={"X-Forwarded-For": address})
            self.assertEqual(response.status_code, 200)
        limited = self.client.get("/api/search?q=", headers={"X-Forwarded-For": "2001:db8:1:2::99"})
        self.assertEqual(limited.status_code, 429)
        other_prefix = self.client.get("/api/search?q=", headers={"X-Forwarded-For": "2001:db8:1:3::1"})
        self.assertEqual(other_prefix.status_code, 200)

    def test_status_endpoints_have_their_own_limit(self):
        for _ in range(3):
            response = self.client.get("/api/health")
            self.assertEqual(response.status_code, 200)
        limited = self.client.get("/api/health")
        self.assertEqual(limited.status_code, 429)
        self.assertIn("Too many status requests", limited.get_json()["error"])
        search = self.client.get("/api/search?q=")
        self.assertEqual(search.status_code, 200)


if __name__ == "__main__":
    unittest.main()
