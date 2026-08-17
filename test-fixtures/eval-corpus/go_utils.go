// Eval corpus: Go utilities — slices, maps, closures, range loops.
package main

import (
	"sort"
	"strings"
)

// Stats summarizes a slice of numbers.
type Stats struct {
	Count int
	Sum   float64
	Mean  float64
	Max   float64
}

// ComputeStats aggregates values, skipping negatives.
func ComputeStats(values []float64) Stats {
	var stats Stats
	stats.Count = len(values)
	for _, v := range values {
		if v < 0 {
			continue
		}
		stats.Sum += v
		if v > stats.Max {
			stats.Max = v
		}
	}
	if stats.Count > 0 {
		stats.Mean = stats.Sum / float64(stats.Count)
	}
	return stats
}

// WordFreq counts word occurrences in a sentence.
func WordFreq(sentence string) map[string]int {
	freq := make(map[string]int)
	words := strings.Fields(strings.ToLower(sentence))
	for _, word := range words {
		trimmed := strings.Trim(word, ".,!?")
		freq[trimmed]++
	}
	return freq
}

// TopWords returns the n most frequent words, most frequent first.
func TopWords(freq map[string]int, n int) []string {
	keys := make([]string, 0, len(freq))
	for key := range freq {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if freq[keys[i]] == freq[keys[j]] {
			return keys[i] < keys[j]
		}
		return freq[keys[i]] > freq[keys[j]]
	})
	if n > len(keys) {
		n = len(keys)
	}
	return keys[:n]
}

// MakeCounter returns a closure that counts calls.
func MakeCounter() func() int {
	count := 0
	return func() int {
		count++
		return count
	}
}

