/* Eval corpus: C algorithms — sorting, searching, enums, unions. */
#include <stdio.h>
#include <stdlib.h>

typedef enum {
    ORDER_ASC,
    ORDER_DESC
} Order;

typedef union {
    int as_int;
    float as_float;
} Number;

static int cmp_asc(const void *a, const void *b) {
    int ia = *(const int *)a;
    int ib = *(const int *)b;
    if (ia < ib) return -1;
    if (ia > ib) return 1;
    return 0;
}

static int cmp_desc(const void *a, const void *b) {
    return cmp_asc(b, a);
}

void sort_ints(int *values, size_t count, Order order) {
    if (order == ORDER_ASC) {
        qsort(values, count, sizeof(int), cmp_asc);
    } else {
        qsort(values, count, sizeof(int), cmp_desc);
    }
}

int binary_search(const int *values, size_t count, int target) {
    size_t lo = 0;
    size_t hi = count;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        if (values[mid] < target) {
            lo = mid + 1;
        } else if (values[mid] > target) {
            hi = mid;
        } else {
            return (int)mid;
        }
    }
    return -1;
}

int max_of(const int *values, size_t count) {
    int best = values[0];
    for (size_t i = 1; i < count; i++) {
        if (values[i] > best) {
            best = values[i];
        }
    }
    return best;
}

int classify_number(Number n, int is_float) {
    if (is_float) {
        if (n.as_float > 0.0f) return 1;
        if (n.as_float < 0.0f) return -1;
        return 0;
    }
    if (n.as_int > 0) return 1;
    if (n.as_int < 0) return -1;
    return 0;
}

int main(void) {
    int values[] = {5, 3, 8, 1, 9, 2};
    size_t count = sizeof(values) / sizeof(values[0]);
    sort_ints(values, count, ORDER_ASC);
    printf("max: %d, found 8 at %d\n", max_of(values, count), binary_search(values, count, 8));
    return 0;
}
