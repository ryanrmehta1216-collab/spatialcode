"""Eval corpus: Python asyncio — async constructs for the robustness harness."""

import asyncio
import random
from typing import Awaitable, Callable, List


async def fetch(url: str, timeout: float = 5.0) -> dict:
    """Simulate a network fetch with a timeout."""
    await asyncio.sleep(random.uniform(0, 0.1))
    if "fail" in url:
        raise ConnectionError(f"could not reach {url}")
    return {"url": url, "status": 200, "body": "ok"}


async def retry_with_backoff(
    url: str, attempts: int = 3, base_delay: float = 0.1
) -> dict:
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            return await fetch(url)
        except ConnectionError as exc:
            last_error = exc
            delay = base_delay * (2**attempt)
            print(f"retry {attempt + 1} after {delay:.2f}s")
            await asyncio.sleep(delay)
    if last_error is not None:
        raise last_error
    raise RuntimeError("unreachable")


async def gather_all(urls: List[str]) -> List[dict]:
    tasks = [retry_with_backoff(u) for u in urls]
    results = await asyncio.gather(*tasks, return_exceptions=True)
    ok = [r for r in results if isinstance(r, dict)]
    return ok


async def main() -> int:
    urls = ["https://example.com/a", "https://example.com/fail-b", "https://example.com/c"]
    good = await gather_all(urls)
    print(f"fetched {len(good)} of {len(urls)}")
    return 0


def run(coro: Callable[[], Awaitable[int]]) -> int:
    return asyncio.run(coro())


if __name__ == "__main__":
    raise SystemExit(run(main))
