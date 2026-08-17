/**
 * SpatialCode Test Fixture: JavaScript
 * ======================================
 *
 * Navigate your cursor to each line marked with [DEPTH N].
 * You should hear:
 *   DEPTH 0 → Center pan, high pitch (880 Hz, sine wave)
 *   DEPTH 1 → Slight right pan, ~730 Hz (sine)
 *   DEPTH 2 → More right pan, ~523 Hz (triangle)
 *   DEPTH 3 → Further right pan, ~373 Hz (triangle)
 *   DEPTH 4 → Far right pan, ~220 Hz (sawtooth)
 */

// [DEPTH 0] Top-level code — center, high pitch
const greeting = 'Hello, SpatialCode!';

function outerFunction() {
  // [DEPTH 1] Inside function — right pan, medium-high pitch
  const message = 'Level 1';

  if (message.length > 0) {
    // [DEPTH 2] Inside if statement — more right, medium pitch
    const words = message.split(' ');

    for (let i = 0; i < words.length; i++) {
      // [DEPTH 3] Inside for loop — further right, lower pitch
      const word = words[i];

      try {
        // [DEPTH 4] Inside try block — far right, lowest pitch, sawtooth
        console.log(word);
      } catch (error) {
        // [DEPTH 4] Inside catch clause
        console.error(error);
      }
    }
  }
}

class DemoClass {
  // [DEPTH 1] Inside class body
  constructor(name) {
    // [DEPTH 2] Inside method
    this.name = name;

    if (this.name) {
      // [DEPTH 3] Inside if
      this.greeting = `Hi ${this.name}`;
    }
  }

  greet() {
    // [DEPTH 2] Inside another method
    return this.greeting;
  }
}
