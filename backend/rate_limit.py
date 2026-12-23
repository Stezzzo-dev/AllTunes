"""Small in-memory token-bucket limiter for the single-process AllTunes backend.

Buckets are keyed by rule and client key. They reset on restart, which is fine
for one local Flask process and for one Gunicorn worker on Render. Old keys are
evicted so a stream of new client addresses cannot grow memory without bound.
"""

import math
import threading
import time
from collections import OrderedDict


class RateLimitRule:
    """One token bucket rule: a burst size and a steady per-minute refill."""

    def __init__(self, burst, per_minute):
        self.capacity = float(burst)
        self.refill_per_second = float(per_minute) / 60.0
        if self.capacity < 1.0 or self.refill_per_second <= 0.0:
            raise ValueError("Rate limit burst must be at least 1 and per-minute must be positive.")


class TokenBucketRateLimiter:
    """Thread-safe buckets grouped by rule name and client key."""

    def __init__(self, rules, max_buckets=4096):
        if not rules:
            raise ValueError("At least one rate-limit rule is required.")
        self.rules = {name: rule for name, rule in rules.items()}
        self.max_buckets = max(1, int(max_buckets))
        self._buckets = {name: OrderedDict() for name in self.rules}
        self._lock = threading.Lock()

    def consume(self, rule_name, client_key, cost=1.0, now=None):
        """Take tokens from a bucket. Return (allowed, retry_after_seconds)."""
        rule = self.rules[rule_name]
        if cost <= 0:
            raise ValueError("Rate limit cost must be positive.")
        # A cost larger than a deliberately small test/configured bucket still
        # fits: it simply empties the bucket instead of raising at request time.
        cost = min(float(cost), rule.capacity)
        current = time.monotonic() if now is None else float(now)
        key = str(client_key or "unknown")[:128]
        buckets = self._buckets[rule_name]
        with self._lock:
            bucket = buckets.get(key)
            if bucket is None:
                tokens, updated = rule.capacity, current
            else:
                tokens, updated = bucket
                tokens = min(rule.capacity, tokens + max(0.0, current - updated) * rule.refill_per_second)
                updated = max(updated, current)
            if tokens >= cost:
                tokens -= cost
                retry_after = 0
                allowed = True
            else:
                retry_after = max(1, math.ceil((cost - tokens) / rule.refill_per_second))
                allowed = False
            buckets[key] = (tokens, updated)
            buckets.move_to_end(key)
            while len(buckets) > self.max_buckets:
                buckets.popitem(last=False)
        return allowed, retry_after

    def bucket_count(self, rule_name):
        with self._lock:
            return len(self._buckets[rule_name])

    def reset(self):
        with self._lock:
            for buckets in self._buckets.values():
                buckets.clear()
