/**
 * SpatialCode Test Fixture: TypeScript
 * =====================================
 *
 * Navigate your cursor to each line marked with [DEPTH N].
 * You should hear distinct spatial audio cues for each depth level.
 * TypeScript adds interface, type alias, and enum scope levels.
 */

// [DEPTH 0] Top-level — center, bright tone

// Type-level declarations create scopes
interface UserProfile {
  // [DEPTH 1] Inside interface
  name: string;
  age: number;
}

type Status = 'active' | 'inactive';

enum LogLevel {
  // [DEPTH 1] Inside enum
  Debug,
  Info,
  Warn,
  Error,
}

// Generic function with nested logic
function processData<T extends object>(data: T): void {
  // [DEPTH 1] Inside function
  const keys = Object.keys(data);

  if (keys.length > 0) {
    // [DEPTH 2] Inside if
    for (const key of keys) {
      // [DEPTH 3] Inside for-of
      const value = (data as Record<string, unknown>)[key];

      switch (typeof value) {
        // [DEPTH 4] Inside switch/case
        case 'string':
          console.log(`String: ${value}`);
          break;
        case 'number':
          // [DEPTH 4] Inside case
          console.log(`Number: ${value}`);
          break;
        default:
          // [DEPTH 4] Inside default
          console.log(`Other: ${value}`);
      }
    }
  }
}

// Abstract class with nested method
abstract class DataService<T> {
  // [DEPTH 1] Inside abstract class
  abstract fetch(): Promise<T>;

  async process(): Promise<void> {
    // [DEPTH 2] Inside method
    const data = await this.fetch();

    if (data) {
      // [DEPTH 3] Inside if
      try {
        // [DEPTH 4] Inside try
        await this.save(data);
      } catch (err) {
        // [DEPTH 4] Inside catch
        console.error(err);
      }
    }
  }

  protected abstract save(data: T): Promise<void>;
}

// Namespace creates scope
namespace AppConfig {
  // [DEPTH 1] Inside namespace
  export const VERSION = '1.0.0';

  export function initialize(): void {
    // [DEPTH 2] Inside function in namespace
    console.log(`App v${VERSION} initialized`);
  }
}
