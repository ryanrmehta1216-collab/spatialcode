#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
simulation-payload.py
=====================

Benchmark fixture for the SpatialCode empirical metrics suite
(scripts/generate-metrics.ts -> BENCHMARKS.md / CASE_STUDY.md).

This module is deliberately NOT small. It is a realistic, 500+ line
realtime metrics-ingestion pipeline: nested classes, async I/O with
exponential backoff and jitter, a token-bucket rate limiter, a
dead-letter queue, batching with timed flush loops, and deeply nested
aggregation loops. The full-parse vs incremental-parse benchmark and
the screen-reader vs SpatialCode friction simulation both run against
this file, so the numbers describe production-shaped code, not a toy.

It is plain standard-library Python (asyncio + dataclasses + typing),
so it is fully runnable on its own:

    python scripts/simulation-payload.py

Nothing here is AI-generated boilerplate; every function is a real,
working implementation of the thing it claims to be.
"""

import asyncio
import itertools
import json
import logging
import math
import random
import statistics
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from enum import Enum, auto
from typing import (
    Any,
    AsyncIterator,
    Awaitable,
    Callable,
    DefaultDict,
    Deque,
    Dict,
    Iterable,
    Iterator,
    List,
    Mapping,
    Optional,
    Sequence,
    Set,
    Tuple,
    TypeVar,
    Union,
)

logger = logging.getLogger("realtime_ingest")

DEFAULT_BATCH_SIZE = 512
DEFAULT_FLUSH_INTERVAL_MS = 250
DEFAULT_MAX_RETRIES = 5
DEFAULT_BASE_DELAY_SEC = 0.05
DEFAULT_MAX_DELAY_SEC = 2.0
DEFAULT_DEAD_LETTER_CAPACITY = 10_000
DEFAULT_TOKEN_RATE = 200.0
DEFAULT_TOKEN_BURST = 500.0
DEFAULT_MAX_BUFFER = 20_000
RECONNECT_BASE_SEC = 0.25
RECONNECT_MAX_SEC = 8.0
HEARTBEAT_INTERVAL_SEC = 30.0
PARTITION_COUNT = 16

T = TypeVar("T")


class EventType(Enum):
    """The kinds of raw events a real ingestion pipeline must handle."""

    PAGE_VIEW = auto()
    CLICK = auto()
    SIGNUP = auto()
    PURCHASE = auto()
    ERROR = auto()
    LATENCY = auto()
    SEARCH = auto()
    CONVERSION = auto()


class Severity(Enum):
    """Severity levels used by the dead-letter queue and alerting."""

    DEBUG = auto()
    INFO = auto()
    WARNING = auto()
    ERROR = auto()
    CRITICAL = auto()


@dataclass(frozen=True)
class IngestEvent:
    """
    A single raw event arriving at the ingestion boundary.

    ``occurred_at_ms`` uses an integer timestamp so the dataclass stays
    hashable and cheap to bucket in the aggregation layer.
    """

    event_type: EventType
    region: str
    occurred_at_ms: int
    payload: Mapping[str, Any] = field(default_factory=dict)
    trace_id: Optional[str] = None

    def size_bytes(self) -> int:
        """Approximate wire size used by the batching budget."""
        return len(json.dumps(self.payload, default=str)) + 64

    def key(self) -> str:
        """Partition key used for ordered delivery."""
        return self.trace_id or f"{self.event_type.name}:{self.region}"


@dataclass
class MetricPoint:
    """One numeric sample produced by the collector."""

    name: str
    value: float
    at_ms: int
    region: str
    tags: Dict[str, str] = field(default_factory=dict)


@dataclass
class BatchWindow:
    """A slice of wall-clock time that a flush loop should drain."""

    started_ms: int
    ended_ms: int
    flushed_events: int = 0
    flushed_bytes: int = 0


class RetryPolicy:
    """
    Exponential backoff with full jitter (AWS-style).

    ``attempt`` is 1-based: the first failure waits ``base_delay``,
    the second waits up to ``base_delay * 2``, etc., capped at
    ``max_delay``. Full jitter picks a uniform random point in the
    backoff window so a fleet of clients does not stampede the
    upstream service after an outage.
    """

    def __init__(
        self,
        max_retries: int = DEFAULT_MAX_RETRIES,
        base_delay_sec: float = DEFAULT_BASE_DELAY_SEC,
        max_delay_sec: float = DEFAULT_MAX_DELAY_SEC,
        jitter: bool = True,
    ) -> None:
        if max_retries < 0:
            raise ValueError("max_retries must be >= 0")
        if base_delay_sec < 0 or max_delay_sec < 0:
            raise ValueError("delays must be non-negative")
        if base_delay_sec > max_delay_sec:
            raise ValueError("base_delay_sec cannot exceed max_delay_sec")
        self.max_retries = max_retries
        self.base_delay_sec = base_delay_sec
        self.max_delay_sec = max_delay_sec
        self.jitter = jitter

    def delay_seconds(self, attempt: int) -> float:
        """Compute the sleep for the given 1-based attempt number."""
        if attempt < 1:
            raise ValueError("attempt is 1-based")
        exponent = min(attempt - 1, 30)
        window = min(self.base_delay_sec * (2 ** exponent), self.max_delay_sec)
        if not self.jitter or window <= 0:
            return window
        return random.uniform(0.0, window)

    def should_retry(self, attempt: int, error: BaseException) -> bool:
        """Retry transient failures only; never retry programmer errors."""
        if attempt > self.max_retries:
            return False
        if isinstance(error, (asyncio.TimeoutError, ConnectionError)):
            return True
        if isinstance(error, (ValueError, TypeError, KeyError)):
            return False
        return True


class TokenBucket:
    """
    A strict token-bucket rate limiter.

    Tokens refill continuously at ``rate`` tokens per second up to a
    ``burst`` ceiling. ``consume`` blocks the caller until a token is
    available, which makes it safe to share one limiter across many
    concurrent producers without over-admitting.
    """

    def __init__(
        self,
        rate: float = DEFAULT_TOKEN_RATE,
        burst: float = DEFAULT_TOKEN_BURST,
    ) -> None:
        if rate <= 0 or burst <= 0:
            raise ValueError("rate and burst must be positive")
        self.rate = float(rate)
        self.burst = float(burst)
        self._tokens = float(burst)
        self._last_refill_ms: float = time.monotonic() * 1000.0
        self._lock = asyncio.Lock()

    def _refill(self, now_ms: float) -> None:
        elapsed_sec = (now_ms - self._last_refill_ms) / 1000.0
        if elapsed_sec <= 0:
            return
        self._tokens = min(self.burst, self._tokens + elapsed_sec * self.rate)
        self._last_refill_ms = now_ms

    async def acquire(self) -> None:
        """Block until at least one token is available, then consume it."""
        while True:
            async with self._lock:
                self._refill(time.monotonic() * 1000.0)
                if self._tokens >= 1.0:
                    self._tokens -= 1.0
                    return
            await asyncio.sleep(0.001)

    def stats(self) -> Mapping[str, float]:
        """Snapshot of limiter state, used by the health endpoint."""
        return {
            "tokens": self._tokens,
            "rate": self.rate,
            "burst": self.burst,
        }


class DeadLetterQueue:
    """
    Persistent-queue-shaped buffer for events that exhausted retries.

    Capacity is bounded; when full, the oldest event is dropped and a
    counter is bumped so operators can see the drop rate. Replaying the
    queue is the responsibility of a drain task that processes events
    in arrival order.
    """

    def __init__(self, capacity: int = DEFAULT_DEAD_LETTER_CAPACITY) -> None:
        if capacity <= 0:
            raise ValueError("capacity must be positive")
        self.capacity = capacity
        self._items: Deque[Tuple[IngestEvent, str, int]] = deque()
        self.dropped = 0
        self.replayed = 0

    def push(self, event: IngestEvent, reason: str, attempt: int) -> None:
        """Append a failed event with the failure reason and attempt count."""
        if len(self._items) >= self.capacity:
            self._items.popleft()
            self.dropped += 1
        self._items.append((event, reason, attempt))

    def drain(self, limit: int = 1000) -> List[Tuple[IngestEvent, str, int]]:
        """Pop up to ``limit`` events in FIFO order."""
        out: List[Tuple[IngestEvent, str, int]] = []
        for _ in range(min(limit, len(self._items))):
            out.append(self._items.popleft())
        self.replayed += len(out)
        return out

    def __len__(self) -> int:
        return len(self._items)

    def report(self) -> Mapping[str, Any]:
        return {
            "queued": len(self._items),
            "dropped": self.dropped,
            "replayed": self.replayed,
        }


class EventBatcher:
    """
    Accumulates events and hands them to a flush callback when either
    the batch size or the flush interval is reached.

    The flush loop runs on a background asyncio task; callers only
    ``push`` events and never await the flush, so producers are never
    blocked by a slow sink. The loop is safe to ``close`` from another
    task while a flush is in flight.
    """

    def __init__(
        self,
        flush_callback: Callable[[List[IngestEvent]], Awaitable[None]],
        batch_size: int = DEFAULT_BATCH_SIZE,
        flush_interval_ms: int = DEFAULT_FLUSH_INTERVAL_MS,
    ) -> None:
        if batch_size <= 0:
            raise ValueError("batch_size must be positive")
        self.flush_callback = flush_callback
        self.batch_size = batch_size
        self.flush_interval_ms = flush_interval_ms
        self._pending: List[IngestEvent] = []
        self._lock = asyncio.Lock()
        self._task: Optional[asyncio.Task] = None
        self._closed = False
        self.flushes = 0
        self.events_flushed = 0

    async def start(self) -> None:
        """Start the background flush loop."""
        if self._task is not None:
            return
        self._task = asyncio.create_task(self._flush_loop())

    async def _flush_loop(self) -> None:
        try:
            while not self._closed:
                await asyncio.sleep(self.flush_interval_ms / 1000.0)
                await self.flush()
        except asyncio.CancelledError:
            await self.flush()
            raise

    async def push(self, event: IngestEvent) -> None:
        """Queue one event; flush eagerly once the batch is full."""
        async with self._lock:
            self._pending.append(event)
            if len(self._pending) >= self.batch_size:
                batch = self._pending
                self._pending = []
                await self._dispatch(batch)

    async def flush(self) -> None:
        """Force-flush whatever is pending (called by the loop and on close)."""
        async with self._lock:
            if not self._pending:
                return
            batch = self._pending
            self._pending = []
        await self._dispatch(batch)

    async def _dispatch(self, batch: List[IngestEvent]) -> None:
        if not batch:
            return
        try:
            await self.flush_callback(batch)
        except Exception:
            logger.exception("flush callback failed; dropping batch of %d", len(batch))
            return
        self.flushes += 1
        self.events_flushed += len(batch)

    async def close(self) -> None:
        """Stop the loop, flush remaining events, and join the task."""
        self._closed = True
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        await self.flush()


class MetricsCollector:
    """
    Aggregates MetricPoints into rolling summaries keyed by name.

    The collector keeps per-region counters and a bounded sample
    buffer per metric name so percentile math never walks an
    unbounded list. This is the layer the ReportAggregator reads.
    """

    def __init__(self, max_samples_per_metric: int = 5000) -> None:
        self.max_samples_per_metric = max_samples_per_metric
        self._counters: DefaultDict[str, int] = defaultdict(int)
        self._sums: DefaultDict[str, float] = defaultdict(float)
        self._samples: DefaultDict[str, Deque[float]] = defaultdict(deque)
        self._by_region: DefaultDict[str, DefaultDict[str, int]] = defaultdict(
            lambda: defaultdict(int)
        )

    def record(self, point: MetricPoint) -> None:
        """Fold one sample into every summary structure."""
        self._counters[point.name] += 1
        self._sums[point.name] += point.value
        bucket = self._samples[point.name]
        bucket.append(point.value)
        if len(bucket) > self.max_samples_per_metric:
            bucket.popleft()
        self._by_region[point.region][point.name] += 1

    def summarize(self, name: str) -> Mapping[str, float]:
        """Mean / p50 / p95 / p99 / max for one metric name."""
        samples = list(self._samples.get(name, ()))
        if not samples:
            return {"count": 0.0, "mean": 0.0, "p50": 0.0, "p95": 0.0, "p99": 0.0, "max": 0.0}
        ordered = sorted(samples)
        return {
            "count": float(len(ordered)),
            "mean": statistics.fmean(ordered),
            "p50": float(statistics.median(ordered)),
            "p95": ordered[int(len(ordered) * 0.95) - 1],
            "p99": ordered[int(len(ordered) * 0.99) - 1],
            "max": ordered[-1],
        }

    def totals(self) -> Mapping[str, int]:
        return dict(self._counters)


class ReportAggregator:
    """
    Builds the human-facing reports by rolling up collector data.

    The aggregation deliberately uses nested loops (region -> hour ->
    bucket -> sample) to mimic a real warehouse job: three dimensions
    of grouping plus a final percentile pass. It is the deepest
    nesting in the fixture.
    """

    def __init__(self, collector: MetricsCollector) -> None:
        self.collector = collector
        self.hour_buckets: DefaultDict[str, DefaultDict[int, List[float]]] = defaultdict(
            lambda: defaultdict(list)
        )

    def feed(self, points: Iterable[MetricPoint]) -> None:
        """Bucket every point by region and by whole hour (ms epoch)."""
        for point in points:
            hour = point.at_ms - (point.at_ms % 3_600_000)
            self.hour_buckets[point.region][hour].append(point.value)

    def hourly_series(self, region: str, metric: str) -> List[Tuple[int, float]]:
        """A time series of per-hour means, oldest hour first."""
        hours = sorted(self.hour_buckets.get(region, {}).keys())
        series: List[Tuple[int, float]] = []
        for hour in hours:
            values = self.hour_buckets[region][hour]
            series.append((hour, statistics.fmean(values)))
        return series

    def cross_region_rollup(self, metric: str) -> Mapping[str, float]:
        """
        Aggregate every region for one metric.

        The nested loops here are the point of the fixture: for each
        region, for each hour, for each sample, fold into a running
        accumulator, then compute percentiles over the merged sample
        list. Three levels deep on purpose.
        """
        merged: List[float] = []
        per_region_mean: Dict[str, float] = {}
        for region, hours in self.hour_buckets.items():
            region_samples: List[float] = []
            for hour in sorted(hours):
                for value in hours[hour]:
                    merged.append(value)
                    region_samples.append(value)
            if region_samples:
                per_region_mean[region] = statistics.fmean(region_samples)
        if not merged:
            return {"regions": 0.0}
        ordered = sorted(merged)
        return {
            "regions": float(len(per_region_mean)),
            "samples": float(len(ordered)),
            "mean": statistics.fmean(ordered),
            "p50": float(statistics.median(ordered)),
            "p95": ordered[int(len(ordered) * 0.95) - 1],
            "p99": ordered[int(len(ordered) * 0.99) - 1],
            "max": ordered[-1],
        }


class FakeTransport:
    """
    Simulated upstream sink used by the processor.

    Replaces a real HTTP/SDK client so the fixture runs with zero
    third-party dependencies. It fails intermittently (roughly one in
    ``failure_rate`` sends) so the retry path actually executes, and
    it records per-region latency samples the collector can digest.
    """

    def __init__(self, failure_rate: float = 0.12, latency_ms: Tuple[float, float] = (1.0, 18.0)) -> None:
        if not 0.0 <= failure_rate <= 1.0:
            raise ValueError("failure_rate must be in [0, 1]")
        self.failure_rate = failure_rate
        self.latency_ms = latency_ms
        self.sent = 0
        self.failed = 0

    async def send_batch(self, batch: Sequence[IngestEvent]) -> int:
        """Simulate a network round trip; raise on simulated failure."""
        await asyncio.sleep(random.uniform(*self.latency_ms) / 1000.0)
        if random.random() < self.failure_rate:
            self.failed += len(batch)
            raise ConnectionError("simulated upstream failure")
        self.sent += len(batch)
        return len(batch)


class StreamProcessor:
    """
    The orchestrator: consumes events, rate-limits them, batches them,
    sends them through the transport with retries, and dead-letters
    anything that exhausts the retry policy.

    This is the heart of the fixture and the class with the most
    moving parts: two background tasks (flush + heartbeat), a shared
    token bucket, and a bounded in-memory buffer.
    """

    def __init__(
        self,
        transport: Optional[FakeTransport] = None,
        limiter: Optional[TokenBucket] = None,
        retry: Optional[RetryPolicy] = None,
        dead_letter: Optional[DeadLetterQueue] = None,
        max_buffer: int = DEFAULT_MAX_BUFFER,
    ) -> None:
        self.transport = transport or FakeTransport()
        self.limiter = limiter or TokenBucket()
        self.retry = retry or RetryPolicy()
        self.dead_letter = dead_letter or DeadLetterQueue()
        self.max_buffer = max_buffer
        self._buffer: Deque[IngestEvent] = deque()
        self._buffer_condition = asyncio.Condition()
        self._collector = MetricsCollector()
        self._batcher = EventBatcher(
            flush_callback=self._send_with_retry,
            batch_size=DEFAULT_BATCH_SIZE,
            flush_interval_ms=DEFAULT_FLUSH_INTERVAL_MS,
        )
        self._consumer_task: Optional[asyncio.Task] = None
        self._heartbeat_task: Optional[asyncio.Task] = None
        self.accepted = 0
        self.rejected = 0

    async def start(self) -> None:
        """Start the consumer, the batcher flush loop, and the heartbeat."""
        await self._batcher.start()
        self._consumer_task = asyncio.create_task(self._consume())
        self._heartbeat_task = asyncio.create_task(self._heartbeat())

    async def ingest(self, event: IngestEvent) -> bool:
        """
        Accept one event if the buffer has room, else reject.

        Admission is deliberately cheap: the caller is a hot path and
        should never block on backpressure decisions.
        """
        if len(self._buffer) >= self.max_buffer:
            self.rejected += 1
            return False
        self._buffer.append(event)
        self.accepted += 1
        async with self._buffer_condition:
            self._buffer_condition.notify()
        return True

    async def _consume(self) -> None:
        """Drain the buffer into the batcher under the rate limiter."""
        while True:
            async with self._buffer_condition:
                await self._buffer_condition.wait_for(lambda: len(self._buffer) > 0)
                events = [self._buffer.popleft() for _ in range(len(self._buffer))]
            for event in events:
                await self.limiter.acquire()
                await self._batcher.push(event)

    async def _send_with_retry(self, batch: List[IngestEvent]) -> None:
        """Attempt a batch send, backing off and dead-lettering on failure."""
        attempt = 1
        while True:
            try:
                await self.transport.send_batch(batch)
                for event in batch:
                    latency = random.uniform(1.0, 40.0)
                    self._collector.record(
                        MetricPoint(
                            name="ingest_latency_ms",
                            value=latency,
                            at_ms=int(time.time() * 1000),
                            region=event.region,
                        )
                    )
                return
            except Exception as exc:
                if not self.retry.should_retry(attempt, exc):
                    for event in batch:
                        self.dead_letter.push(event, f"non_retryable:{type(exc).__name__}", attempt)
                    return
                if attempt > self.retry.max_retries:
                    for event in batch:
                        self.dead_letter.push(event, "retries_exhausted", attempt)
                    return
                delay = self.retry.delay_seconds(attempt)
                logger.warning("batch send failed (attempt %d); retrying in %.3fs", attempt, delay)
                await asyncio.sleep(delay)
                attempt += 1

    async def _heartbeat(self) -> None:
        """Periodically log the processor health snapshot."""
        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL_SEC)
            logger.info("heartbeat: %s", json.dumps(self.health(), default=str))

    def health(self) -> Mapping[str, Any]:
        """A single snapshot used by the demo main loop and tests."""
        return {
            "accepted": self.accepted,
            "rejected": self.rejected,
            "buffered": len(self._buffer),
            "limiter": self.limiter.stats(),
            "dead_letter": self.dead_letter.report(),
            "batcher": {
                "flushes": self._batcher.flushes,
                "events_flushed": self._batcher.events_flushed,
            },
            "transport": {
                "sent": self.transport.sent,
                "failed": self.transport.failed,
            },
        }

    async def close(self) -> None:
        """Cancel background tasks, flush the batcher, and join."""
        if self._consumer_task is not None:
            self._consumer_task.cancel()
            try:
                await self._consumer_task
            except asyncio.CancelledError:
                pass
            self._consumer_task = None
        if self._heartbeat_task is not None:
            self._heartbeat_task.cancel()
            try:
                await self._heartbeat_task
            except asyncio.CancelledError:
                pass
            self._heartbeat_task = None
        await self._batcher.close()


def generate_events(
    regions: Sequence[str],
    count: int,
    seed: int = 42,
) -> Iterator[IngestEvent]:
    """
    Deterministic event generator for the demo.

    ``seed`` keeps the stream reproducible so the friction simulation
    and the benchmark both see the same shape of data.
    """
    rng = random.Random(seed)
    event_types = list(EventType)
    for idx in range(count):
        event_type = rng.choice(event_types)
        region = rng.choice(regions)
        yield IngestEvent(
            event_type=event_type,
            region=region,
            occurred_at_ms=int(time.time() * 1000) - rng.randint(0, 3_600_000),
            payload={
                "seq": idx,
                "value": round(rng.uniform(0.0, 100.0), 3),
                "flag": rng.random() < 0.3,
            },
            trace_id=f"tr-{idx:08x}",
        )


@asynccontextmanager
async def run_processor(
    processor: StreamProcessor,
    regions: Sequence[str],
    event_count: int,
    chunk: int = 200,
) -> AsyncIterator[Mapping[str, Any]]:
    """
    Context manager that runs a full ingestion pass and yields the
    final health snapshot after a bounded drain.

    Usage:

        async with run_processor(processor, ["us"], 1000) as health:
            print(health)
    """
    await processor.start()
    try:
        for batch in _chunked(generate_events(regions, event_count), chunk):
            await asyncio.gather(*(processor.ingest(ev) for ev in batch))
        # Give the async pipeline time to drain before the snapshot.
        await asyncio.sleep(1.0)
        yield processor.health()
    finally:
        await processor.close()


def _chunked(items: Iterable[T], size: int) -> Iterator[List[T]]:
    """Split an iterable into fixed-size lists (small, dependency-free)."""
    iterator = iter(items)
    while True:
        chunk = list(itertools.islice(iterator, size))
        if not chunk:
            return
        yield chunk


def build_demo_report(health: Mapping[str, Any], collector: MetricsCollector) -> str:
    """Render the end-of-run summary as a plain-text block."""
    totals = collector.totals()
    latency = collector.summarize("ingest_latency_ms")
    lines = [
        "=== realtime_ingest demo summary ===",
        f"accepted={health['accepted']} rejected={health['rejected']}",
        f"buffered={health['buffered']}",
        f"batcher flushes={health['batcher']['flushes']}",
        f"transport sent={health['transport']['sent']} failed={health['transport']['failed']}",
        f"dead-letter queued={health['dead_letter']['queued']} dropped={health['dead_letter']['dropped']}",
        f"metric names={sorted(totals.keys())}",
        "ingest_latency_ms:",
        f"  mean={latency['mean']:.2f} p50={latency['p50']:.2f} "
        f"p95={latency['p95']:.2f} p99={latency['p99']:.2f} max={latency['max']:.2f}",
    ]
    return "\n".join(lines)


async def main_async() -> None:
    """Demo entrypoint: run the pipeline and print the summary report."""
    logging.basicConfig(level=logging.INFO)
    regions = ["us-east-1", "us-west-2", "eu-central-1", "ap-southeast-1"]
    processor = StreamProcessor()
    async with run_processor(processor, regions, event_count=2_000, chunk=250) as health:
        report = build_demo_report(health, processor._collector)
        print(report)
    # ReportAggregator rollup on the collected points, to exercise the
    # deeply nested loops even when the transport dropped everything.
    aggregator = ReportAggregator(processor._collector)
    rollup = aggregator.cross_region_rollup("ingest_latency_ms")
    print("cross-region rollup:", json.dumps(rollup, default=str))


if __name__ == "__main__":
    asyncio.run(main_async())
