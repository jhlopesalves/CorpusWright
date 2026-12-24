//! Small cross-domain primitives with more than one genuine owner.

pub mod cancellation;
pub mod hash;

// Browser workers use the performance clock; native callers retain std's monotonic clock.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) use std::time::Instant;
#[cfg(target_arch = "wasm32")]
pub(crate) use web_time::Instant;
