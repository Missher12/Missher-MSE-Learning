//! A cooperative, capability-free stepper. A suspended search owns only its
//! anonymous data. Yielding returns a closed request (measurement, digest,
//! collation or cancellation point) to the caller, never a host reference.
//! More than one search may be suspended while JS awaits a pause callback.
#[cfg(feature = "laboratory")]
use crate::study;
use crate::wire::{self, V, list};
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll, Waker};

#[cfg(feature = "laboratory")]
pub const GUARD: i32 = 1;
#[cfg(feature = "laboratory")]
pub const PAUSE: i32 = 2;
#[cfg(feature = "laboratory")]
pub const MEASURE: i32 = 3;
#[cfg(any(feature = "laboratory", test))]
pub const HASH: i32 = 4;
#[cfg(feature = "laboratory")]
pub const COLLATE: i32 = 5;
type Work = Pin<Box<dyn Future<Output = Option<V>>>>;
thread_local! {
    static SEQ:Cell<u32>=const {Cell::new(0)};
    static LIVE:RefCell<BTreeMap<u32,Work>>=const {RefCell::new(BTreeMap::new())};
    static MAIL:RefCell<Option<V>>=const {RefCell::new(None)};
}

struct Request(Option<V>);
impl Future for Request {
    type Output = V;
    fn poll(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<V> {
        if let Some(question) = self.0.take() {
            MAIL.set(Some(question));
            Poll::Pending
        } else {
            Poll::Ready(MAIL.take().unwrap_or(V::Missing))
        }
    }
}
pub async fn ask(op: i32, input: V) -> V {
    Request(Some(list![op, input])).await
}
fn step(id: u32, mut work: Work, answer: Option<V>) -> Option<Vec<u32>> {
    MAIL.set(answer);
    let progress = work.as_mut().poll(&mut Context::from_waker(Waker::noop()));
    let emitted = MAIL.take();
    match progress {
        Poll::Ready(done) => wire::encode(&list![0, 0, done?]),
        Poll::Pending => {
            let request = emitted?;
            let reply = wire::encode(&list![id, &request[0], &request[1]])?;
            LIVE.with_borrow_mut(|jobs| jobs.insert(id, work));
            Some(reply)
        }
    }
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    drive::<false>(words)
}
#[cfg(not(feature = "laboratory"))]
pub fn opening(words: &[u32]) -> Option<Vec<u32>> {
    drive::<true>(words)
}

// The foreground module can open a receipt and check the standing roster
// without linking the evidence-processing and model-response machinery.
// Each module owns an independent continuation table.
fn drive<const OPEN: bool>(words: &[u32]) -> Option<Vec<u32>> {
    let mut args = match wire::decode(words)? {
        V::Array(parts) if parts.len() >= 2 => parts,
        _ => return None,
    };
    match args[0].id()? {
        0 => {
            let kind = args[1].id()?;
            let value = args.pop()?;
            let id = SEQ.with(|c| {
                let mut n = c.get().wrapping_add(1).max(1);
                while LIVE.with_borrow(|jobs| jobs.contains_key(&n)) {
                    n = n.wrapping_add(1).max(1)
                }
                c.set(n);
                n
            });
            let work: Work = if OPEN {
                match kind {
                    #[cfg(not(feature = "laboratory"))]
                    28 => Box::pin(crate::ballot::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    27 => Box::pin(crate::roster::execute(value)),
                    _ => return None,
                }
            } else {
                match kind {
                    #[cfg(not(feature = "laboratory"))]
                    35 => Box::pin(crate::ledger::observe(value)),
                    #[cfg(not(feature = "laboratory"))]
                    34 => Box::pin(crate::projection::compare(value)),
                    #[cfg(not(feature = "laboratory"))]
                    33 => Box::pin(crate::dialogue::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    32 => Box::pin(crate::intake::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    31 => Box::pin(crate::response::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    30 => Box::pin(crate::reservation::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    29 => Box::pin(crate::briefing::execute(value)),
                    #[cfg(feature = "laboratory")]
                    29 => Box::pin(crate::conservation::verify(value)),
                    #[cfg(feature = "laboratory")]
                    30 => Box::pin(crate::budget::schedule(value)),
                    #[cfg(feature = "laboratory")]
                    28 => Box::pin(crate::conservation::recheck(value)),
                    #[cfg(not(feature = "laboratory"))]
                    26 => Box::pin(crate::migrate_io::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    25 => Box::pin(crate::daybook::request(value)),
                    #[cfg(not(feature = "laboratory"))]
                    24 => Box::pin(crate::native::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    23 => Box::pin(crate::interlude::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    22 => Box::pin(crate::manifest::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    21 => Box::pin(crate::promotion::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    20 => Box::pin(crate::closing::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    19 => Box::pin(crate::materials::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    18 => Box::pin(crate::detection::execute(value)),
                    #[cfg(not(feature = "laboratory"))]
                    17 => Box::pin(crate::assessment::execute(value)),
                    #[cfg(feature = "laboratory")]
                    26 => Box::pin(crate::budget::cold(value)),
                    #[cfg(feature = "laboratory")]
                    27 => Box::pin(crate::budget::warm(value)),
                    #[cfg(feature = "laboratory")]
                    7 => Box::pin(crate::cycle::execute(value)),
                    #[cfg(feature = "laboratory")]
                    8 => Box::pin(crate::cycle::certificate(value)),
                    #[cfg(feature = "laboratory")]
                    9 => Box::pin(crate::cycle::validate(value)),
                    #[cfg(not(feature = "laboratory"))]
                    16 => Box::pin(crate::editions::request(value)),
                    #[cfg(not(feature = "laboratory"))]
                    15 => Box::pin(crate::tasks::request(value)),
                    #[cfg(not(feature = "laboratory"))]
                    14 => Box::pin(crate::correction::request(value)),
                    #[cfg(not(feature = "laboratory"))]
                    13 => Box::pin(crate::lineage::request(value)),
                    #[cfg(feature = "laboratory")]
                    0..=6 => Box::pin(study::execute(kind, value)),
                    #[cfg(not(feature = "laboratory"))]
                    10 => Box::pin(crate::digest_flow::choose(value)),
                    #[cfg(not(feature = "laboratory"))]
                    11 => Box::pin(crate::digest_flow::view(value)),
                    #[cfg(not(feature = "laboratory"))]
                    12 => Box::pin(crate::digest_flow::prior(value)),
                    #[cfg(feature = "laboratory")]
                    20 => Box::pin(crate::laboratory::random()),
                    #[cfg(feature = "laboratory")]
                    21 => Box::pin(crate::critic::study(value)),
                    #[cfg(feature = "laboratory")]
                    22 => Box::pin(crate::frontier::scan(value)),
                    #[cfg(feature = "laboratory")]
                    23 => Box::pin(crate::frontier::discover(value)),
                    #[cfg(feature = "laboratory")]
                    24 => Box::pin(crate::order::learn(value)),
                    #[cfg(feature = "laboratory")]
                    25 => Box::pin(crate::pairs::proposals(value)),
                    _ => return None,
                }
            };
            step(id, work, None)
        }
        1 => {
            let id = args[1].id()?.try_into().ok()?;
            let work = LIVE.with_borrow_mut(|jobs| jobs.remove(&id))?;
            step(id, work, args.pop())
        }
        2 => {
            let id = args[1].id()?.try_into().ok()?;
            let removed = LIVE.with_borrow_mut(|jobs| jobs.remove(&id));
            wire::encode(&V::Bool(removed.is_some()))
        }
        3 => wire::encode(&V::from(LIVE.with_borrow(|jobs| jobs.len()))),
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn owned_frames_cancel_and_resume_independently() {
        let task =
            |x: u32| Box::pin(async move { Some(list![x, ask(HASH, x.into()).await]) }) as Work;
        for id in [11u32, 12] {
            assert_eq!(
                wire::decode(&step(id, task(id), None).unwrap()),
                Some(list![id, HASH, id])
            );
        }
        let send = |x: &V| dispatch(&wire::encode(x).unwrap()).and_then(|v| wire::decode(&v));
        assert_eq!(send(&list![2, 12]), Some(true.into()));
        assert!(send(&list![1, 12, "bad"]).is_none());
        assert_eq!(send(&list![1, 11, "x"]), Some(list![0, 0, list![11, "x"]]));
        assert_eq!(send(&list![3, 0]), Some(0.into()));
    }
}
