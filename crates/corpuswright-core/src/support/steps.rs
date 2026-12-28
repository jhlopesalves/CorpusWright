//! Long work that a caller with a single thread can do in steps.
//!
//! The work is written once, as an async function with a pause wherever it can stop. A caller that
//! has a thread for it runs it to the end. The worker of a browser has one thread for everything:
//! it takes a step, answers what arrived in the meantime, and takes the next one. Work that is no
//! longer needed is dropped, and what it had made goes with it.

use std::future::Future;
use std::pin::{Pin, pin};
use std::task::{Context, Poll, Waker};

/// How work goes past the places where it can stop.
pub trait Pace {
    /// Whether the caller takes steps.
    const IN_STEPS: bool;

    fn pause(&self) -> Pause;
}

/// Whether other threads take part in the work. WebAssembly has none.
pub const fn on_many_threads<P: Pace>() -> bool {
    !P::IN_STEPS && cfg!(not(target_arch = "wasm32"))
}

/// Goes on without stopping.
pub struct AtOnce;

impl Pace for AtOnce {
    const IN_STEPS: bool = false;

    #[inline(always)]
    fn pause(&self) -> Pause {
        Pause(false)
    }
}

/// Stops at every pause.
pub struct InSteps;

impl Pace for InSteps {
    const IN_STEPS: bool = true;

    #[inline(always)]
    fn pause(&self) -> Pause {
        Pause(true)
    }
}

/// A place where the work can stop once.
pub struct Pause(bool);

impl Future for Pause {
    type Output = ();

    #[inline(always)]
    fn poll(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<()> {
        if std::mem::take(&mut self.0) {
            Poll::Pending
        } else {
            Poll::Ready(())
        }
    }
}

/// Do the work to the end.
pub fn complete<T>(work: impl Future<Output = T>) -> T {
    let mut work = pin!(work);
    let mut context = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(answer) = work.as_mut().poll(&mut context) {
            return answer;
        }
    }
}

/// Work that has not ended.
pub struct Steps<T>(Pin<Box<dyn Future<Output = T>>>);

impl<T> Steps<T> {
    pub fn new(work: impl Future<Output = T> + 'static) -> Self {
        Self(Box::pin(work))
    }

    /// Go on to the next pause. The answer comes with the last step, and no step follows it.
    pub fn step(&mut self) -> Option<T> {
        let mut context = Context::from_waker(Waker::noop());
        match self.0.as_mut().poll(&mut context) {
            Poll::Ready(answer) => Some(answer),
            Poll::Pending => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::rc::Rc;

    async fn count<P: Pace>(done: Rc<Cell<u32>>, pace: P) -> u32 {
        for _ in 0..3 {
            done.set(done.get() + 1);
            pace.pause().await;
        }
        done.get()
    }

    #[test]
    fn a_step_goes_to_the_next_pause() {
        let done = Rc::new(Cell::new(0));
        let mut steps = Steps::new(count(done.clone(), InSteps));
        assert_eq!(done.get(), 0);
        for expected in 1..=3 {
            assert_eq!(steps.step(), None);
            assert_eq!(done.get(), expected);
        }
        assert_eq!(steps.step(), Some(3));
    }

    #[test]
    fn work_at_once_and_in_steps_have_the_same_answer() {
        assert_eq!(complete(count(Rc::default(), AtOnce)), 3);
        assert_eq!(complete(count(Rc::default(), InSteps)), 3);
    }

    #[test]
    fn dropped_work_does_nothing_more() {
        let done = Rc::new(Cell::new(0));
        let mut steps = Steps::new(count(done.clone(), InSteps));
        steps.step();
        drop(steps);
        assert_eq!(done.get(), 1);
        assert_eq!(Rc::strong_count(&done), 1);
    }
}
