/* Eval corpus: C — construct-rich sample for the robustness harness. */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_NAME 64
#define BUFFER_SIZE 256

typedef struct {
    uint16_t id;
    char name[MAX_NAME];
    int32_t temperature_c;
    bool online;
} Sensor;

typedef struct {
    Sensor sensors[16];
    size_t count;
} SensorBank;

int sensor_init(Sensor *sensor, uint16_t id, const char *name) {
    if (sensor == NULL || name == NULL) {
        return -1;
    }
    sensor->id = id;
    sensor->temperature_c = 0;
    sensor->online = false;
    strncpy(sensor->name, name, MAX_NAME - 1);
    sensor->name[MAX_NAME - 1] = '\0';
    return 0;
}

int bank_add(SensorBank *bank, Sensor *sensor) {
    if (bank->count >= 16) {
        return -1;
    }
    bank->sensors[bank->count] = *sensor;
    bank->count++;
    return 0;
}

int32_t bank_average(SensorBank *bank) {
    if (bank->count == 0) {
        return 0;
    }
    int64_t total = 0;
    for (size_t i = 0; i < bank->count; i++) {
        total += bank->sensors[i].temperature_c;
    }
    return (int32_t)(total / (int64_t)bank->count);
}

void bank_report(SensorBank *bank) {
    int online_count = 0;
    size_t i = 0;
    while (i < bank->count) {
        Sensor *s = &bank->sensors[i];
        if (s->online) {
            online_count++;
        }
        i++;
    }
    printf("report: %zu sensors, %d online\n", bank->count, online_count);
}

const char *status_label(int code) {
    switch (code) {
    case 0:
        return "idle";
    case 1:
        return "running";
    case 2:
        return "fault";
    default:
        return "unknown";
    }
}

void poll_until_ready(Sensor *sensor, int max_polls) {
    int polls = 0;
    do {
        sensor->temperature_c = sensor->temperature_c + 1;
        polls++;
    } while (!sensor->online && polls < max_polls);
}

int main(int argc, char **argv) {
    (void)argc;
    (void)argv;
    SensorBank bank = {0};
    Sensor s1;
    if (sensor_init(&s1, 1, "thermostat") != 0) {
        return 1;
    }
    s1.online = true;
    bank_add(&bank, &s1);
    poll_until_ready(&s1, 5);
    bank_report(&bank);
    printf("average: %d\n", bank_average(&bank));
    return 0;
}
