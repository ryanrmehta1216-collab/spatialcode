// SpatialCode Test Fixture: Go
// =============================
//
// Navigate your cursor to each line marked with [DEPTH N].
// You should hear distinct spatial audio cues for each depth level.
//
// Go uses syntax blocks {} for scoping, so every {} increases depth.

package main

import (
	// [DEPTH 1] Inside import block
	"fmt"
	"strings"
)

// [DEPTH 0] Top-level — center, bright tone

type Config struct {
	// [DEPTH 1] Inside struct
	Name  string
	Host  string
	Port  int
	Debug bool
}

func greet(name string) string {
	// [DEPTH 1] Inside function
	greeting := fmt.Sprintf("Hello, %s!", name)

	if strings.TrimSpace(name) == "" {
		// [DEPTH 2] Inside if block
		return "Hello, World!"
	}

	return greeting
}

func processItems(items []string) {
	// [DEPTH 1] Inside function
	fmt.Printf("Processing %d items\n", len(items))

	for i, item := range items {
		// [DEPTH 2] Inside for range
		if len(item) > 0 {
			// [DEPTH 3] Inside if block
			upper := strings.ToUpper(item)

			switch {
			case i == 0:
				// [DEPTH 4] Inside switch case
				fmt.Printf("First: %s\n", upper)
			default:
				// [DEPTH 4] Inside default case
				fmt.Printf("Item %d: %s\n", i, upper)
			}
		}
	}
}

func handleRequest(data map[string]interface{}) {
	// [DEPTH 1] Inside function

	if val, ok := data["payload"]; ok {
		// [DEPTH 2] Inside if with declaration

		switch v := val.(type) {
		// [DEPTH 2] Inside type switch
		case string:
			// [DEPTH 3] Inside type case
			fmt.Println("String payload:", v)
		case int:
			// [DEPTH 3] Inside type case
			fmt.Println("Int payload:", v)
		default:
			// [DEPTH 3] Inside default
			fmt.Println("Unknown type")
		}
	}
}

// Method on struct
func (c *Config) Validate() error {
	// [DEPTH 1] Inside method
	if c.Name == "" {
		// [DEPTH 2] Inside if
		return fmt.Errorf("name is required")
	}
	return nil
}
