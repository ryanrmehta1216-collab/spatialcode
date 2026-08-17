"""Eval corpus: Python — construct-rich sample for the robustness harness."""

import json
import logging
import os
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)


@dataclass
class RateLimit:
    """Token-bucket rate limiter with refill."""

    capacity: float
    refill_per_second: float = 1.0
    tokens: float = field(default_factory=lambda: 0.0)
    last_refill: float = field(default_factory=time.monotonic)

    def allow(self, cost: float = 1.0) -> bool:
        now = time.monotonic()
        elapsed = now - self.last_refill
        self.tokens = min(self.capacity, self.tokens + elapsed * self.refill_per_second)
        self.last_refill = now
        if self.tokens < cost:
            return False
        self.tokens -= cost
        return True


class DeadLetterQueue:
    """Retries failed messages with exponential backoff."""

    def __init__(self, max_retries: int = 3, base_delay: float = 0.5):
        self.max_retries = max_retries
        self.base_delay = base_delay
        self._queue: deque = deque()
        self._attempts: Dict[str, int] = {}

    def push(self, message_id: str, payload: Dict[str, Any]) -> None:
        self._queue.append((message_id, payload))
        self._attempts[message_id] = 0
        logger.info("queued message %s", message_id)

    def drain(self) -> List[Dict[str, Any]]:
        delivered: List[Dict[str, Any]] = []
        while self._queue:
            message_id, payload = self._queue.popleft()
            attempt = self._attempts.get(message_id, 0) + 1
            self._attempts[message_id] = attempt
            if attempt >= self.max_retries:
                logger.warning("dropping message %s after %s attempts", message_id, attempt)
                continue
            if self._deliver(payload):
                delivered.append(payload)
                self._attempts.pop(message_id, None)
            else:
                delay = self.base_delay * (2 ** attempt)
                time.sleep(delay)
                self._queue.append((message_id, payload))
        return delivered

    @staticmethod
    def _deliver(payload: Dict[str, Any]) -> bool:
        return bool(payload.get("ok"))


def parse_config(path: str) -> Dict[str, Any]:
    """Load and validate a JSON config file."""
    try:
        with open(path, "r", encoding="utf-8") as handle:
            config = json.load(handle)
    except FileNotFoundError:
        logger.error("config file missing: %s", path)
        return {}
    except json.JSONDecodeError as exc:
        logger.error("invalid json in %s: %s", path, exc)
        return {}
    if not isinstance(config, dict):
        return {}
    return config


def process_batch(items: List[Dict[str, Any]], limiter: RateLimit) -> List[Dict[str, Any]]:
    results = []
    for item in items:
        if not limiter.allow():
            time.sleep(0.05)
            continue
        name = item.get("name", "unnamed")
        if name.startswith("skip_"):
            continue
        elif name == "stop":
            break
        else:
            results.append(item)
    return results


def summarize(scores: List[float]) -> Dict[str, float]:
    if not scores:
        return {"min": 0.0, "max": 0.0, "mean": 0.0, "total": 0.0}
    total = sum(scores)
    return {
        "min": min(scores),
        "max": max(scores),
        "mean": total / len(scores),
        "total": total,
    }


def compute_stats(values: List[int]) -> Optional[Dict[str, int]]:
    """Aggregate statistics, or None for empty input."""
    if len(values) == 0:
        return None
    squares = [v * v for v in values]
    return {
        "count": len(values),
        "sum": sum(values),
        "sum_of_squares": sum(squares),
    }


def main() -> int:
    config = parse_config(os.path.join(os.getcwd(), "config.json"))
    limiter = RateLimit(capacity=config.get("rate", 10.0))
    dq = DeadLetterQueue(max_retries=config.get("max_retries", 2))
    batch = [
        {"name": "alpha", "ok": True, "score": 9.5},
        {"name": "skip_beta", "ok": True, "score": 2.0},
        {"name": "gamma", "ok": False, "score": 4.25},
    ]
    for message in batch:
        dq.push(message["name"], message)
    delivered = dq.drain()
    kept = process_batch(delivered, limiter)
    stats = summarize([float(k.get("score", 0)) for k in kept])
    logger.info("kept %s items, mean score %s", len(kept), stats["mean"])
    return 0 if len(kept) > 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
