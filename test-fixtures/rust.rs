// SpatialCode Test Fixture: Rust
// ==============================
//
// Navigate your cursor to each line marked with [DEPTH N].
// You should hear distinct spatial audio cues for each depth level.
//
// Rust uses blocks extensively — every {} pair creates scope depth.

// [DEPTH 0] Top-level — center, bright tone

use std::collections::HashMap;

struct AppConfig {
    // [DEPTH 1] Inside struct
    name: String,
    debug: bool,
    max_retries: u32,
}

impl AppConfig {
    // [DEPTH 1] Inside impl block
    fn new(name: &str) -> Self {
        // [DEPTH 2] Inside function
        Self {
            name: name.to_string(),
            debug: false,
            max_retries: 3,
        }
    }

    fn execute(&self) -> Result<(), String> {
        // [DEPTH 2] Inside method
        if self.debug {
            // [DEPTH 3] Inside if
            println!("Debug mode: {}", self.name);
        }

        for i in 0..self.max_retries {
            // [DEPTH 3] Inside for loop
            match self.try_operation(i) {
                // [DEPTH 3] Inside match expression
                Ok(result) => {
                    // [DEPTH 4] Inside match arm block
                    println!("Success: {}", result);
                    return Ok(());
                }
                Err(e) => {
                    // [DEPTH 4] Inside match arm block
                    eprintln!("Attempt {} failed: {}", i, e);

                    if i == self.max_retries - 1 {
                        // [DEPTH 5] Deep inside nested blocks
                        return Err(format!("All retries failed: {}", e));
                    }
                }
            }
        }

        Err("No retries configured".to_string())
    }

    fn try_operation(&self, attempt: u32) -> Result<String, String> {
        // [DEPTH 2] Inside method
        if attempt < 2 {
            // [DEPTH 3] Inside if
            Ok(format!("attempt_{}", attempt))
        } else {
            // [DEPTH 3] Inside else
            Err("timeout".to_string())
        }
    }
}

// Trait definition
trait Processor {
    // [DEPTH 1] Inside trait
    fn process(&self, data: &[u8]) -> Vec<u8>;

    fn validate(&self, data: &[u8]) -> bool {
        // [DEPTH 2] Inside default method
        !data.is_empty()
    }
}

// Function with closures
fn process_items(items: Vec<String>) -> Vec<String> {
    // [DEPTH 1] Inside function
    let mut results: Vec<String> = Vec::new();

    items.iter().for_each(|item| {
        // [DEPTH 2] Inside closure (block)
        let processed = format!("processed: {}", item);

        if !item.is_empty() {
            // [DEPTH 3] Inside nested if
            results.push(processed);
        }
    });

    results
}

// Safe block
fn unsafe_operation(ptr: *const u32) -> u32 {
    // [DEPTH 1] Inside function
    unsafe {
        // [DEPTH 2] Inside unsafe block
        *ptr
    }
}
