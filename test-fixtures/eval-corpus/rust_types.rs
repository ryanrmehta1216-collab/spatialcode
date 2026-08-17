// Eval corpus: Rust enums and pattern matching.

pub enum Temperature {
    Celsius(f64),
    Fahrenheit(f64),
    Kelvin(f64),
}

impl Temperature {
    pub fn to_celsius(&self) -> f64 {
        match self {
            Temperature::Celsius(c) => *c,
            Temperature::Fahrenheit(f) => (f - 32.0) * 5.0 / 9.0,
            Temperature::Kelvin(k) => k - 273.15,
        }
    }
}

pub struct WeatherReport {
    pub station: String,
    pub readings: Vec<Temperature>,
}

pub fn hottest(weather: &WeatherReport) -> Option<f64> {
    let mut max_celsius: Option<f64> = None;
    for reading in &weather.readings {
        let c = reading.to_celsius();
        match max_celsius {
            Some(current) if c > current => max_celsius = Some(c),
            Some(_) => {}
            None => max_celsius = Some(c),
        }
    }
    max_celsius
}

pub fn classify(n: i32) -> &'static str {
    match n {
        0 => "zero",
        1..=9 => "small",
        10..=99 => "medium",
        100..=999 => "large",
        _ if n < 0 => "negative",
        _ => "huge",
    }
}

pub fn every_other(values: &[i32]) -> Vec<i32> {
    let mut out = Vec::new();
    for (index, value) in values.iter().enumerate() {
        if index % 2 == 0 {
            out.push(*value);
        }
    }
    out
}

pub fn countdown(n: u32) {
    let mut remaining = n;
    loop {
        println!("{}", remaining);
        if remaining == 0 {
            break;
        }
        remaining -= 1;
    }
}
