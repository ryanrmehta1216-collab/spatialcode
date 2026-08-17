// Eval corpus: Rust — construct-rich sample for the robustness harness.
use std::collections::HashMap;
use std::fmt;

/// A rate limiter that refills tokens over time.
pub struct RateLimiter {
    capacity: u32,
    tokens: u32,
    refill_per_second: u32,
}

impl RateLimiter {
    pub fn new(capacity: u32, refill_per_second: u32) -> Self {
        RateLimiter {
            capacity,
            tokens: capacity,
            refill_per_second,
        }
    }

    pub fn try_take(&mut self, cost: u32) -> bool {
        if self.tokens < cost {
            return false;
        }
        self.tokens -= cost;
        true
    }

    pub fn refill(&mut self) {
        self.tokens = (self.tokens + self.refill_per_second).min(self.capacity);
    }
}

/// A result that can be retried.
pub trait Retryable {
    fn should_retry(&self) -> bool;
    fn attempts(&self) -> u32;
}

pub struct Attempt {
    pub count: u32,
    pub failed: bool,
}

impl Retryable for Attempt {
    fn should_retry(&self) -> bool {
        self.failed && self.count < 3
    }

    fn attempts(&self) -> u32 {
        self.count
    }
}

impl fmt::Display for Attempt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "attempt {} ({})", self.count, if self.failed { "failed" } else { "ok" })
    }
}

pub enum Command {
    Fetch(String),
    Store(String, Vec<u8>),
    Quit,
}

pub fn dispatch(command: Command, cache: &mut HashMap<String, Vec<u8>>) -> bool {
    match command {
        Command::Fetch(key) => {
            if let Some(data) = cache.get(&key) {
                println!("found {} bytes", data.len());
                return true;
            }
            println!("cache miss for {}", key);
            false
        }
        Command::Store(key, value) => {
            cache.insert(key, value);
            true
        }
        Command::Quit => false,
    }
}

pub fn summarize(values: &[i64]) -> (i64, i64, f64) {
    let mut total = 0i64;
    let mut count = 0i64;
    for &v in values {
        if v >= 0 {
            total += v;
            count += 1;
        }
    }
    let mean = if count > 0 { total as f64 / count as f64 } else { 0.0 };
    (total, count, mean)
}

pub fn find_first(values: &[i64], target: i64) -> Option<usize> {
    let mut index = 0;
    while index < values.len() {
        if values[index] == target {
            return Some(index);
        }
        index += 1;
    }
    None
}

pub fn make_counter() -> impl FnMut() -> u32 {
    let mut count = 0u32;
    move || {
        count += 1;
        count
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limiter_blocks_when_empty() {
        let mut limiter = RateLimiter::new(1, 1);
        assert!(limiter.try_take(1));
        assert!(!limiter.try_take(1));
        limiter.refill();
        assert!(limiter.try_take(1));
    }
}
