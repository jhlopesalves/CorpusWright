//! Small cross-domain primitives with more than one genuine owner.

pub mod cancellation;
pub mod fs;
pub mod hash;
pub mod steps;

// Browser workers use the performance clock; native callers retain std's monotonic clock.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) use std::time::Instant;
#[cfg(target_arch = "wasm32")]
pub(crate) use web_time::Instant;

/// Returns whole seconds since the Unix epoch on both native and browser targets.
pub fn now_unix_secs() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }
    #[cfg(target_arch = "wasm32")]
    {
        web_time::SystemTime::now()
            .duration_since(web_time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }
}

/// Returns the current UTC timestamp formatted as RFC 3339 with second precision.
pub fn now_rfc3339() -> String {
    #[cfg(not(target_arch = "wasm32"))]
    {
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }
    #[cfg(target_arch = "wasm32")]
    {
        let secs = now_unix_secs();
        chrono::DateTime::<chrono::Utc>::from_timestamp(secs as i64, 0)
            .unwrap_or_default()
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }
}
