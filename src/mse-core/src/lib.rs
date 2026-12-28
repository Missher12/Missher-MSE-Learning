//! Synchronous deterministic MSE kernel. No WASI imports, files, clock, network
//! or access to the host. All values crossing the ABI are numbers, never handles
//! to mutable drafts. Scratch is instance-local and reset between calls.
#![deny(unsafe_op_in_unsafe_fn)]
#[cfg(not(feature = "laboratory"))]
mod activity;
#[cfg(not(feature = "laboratory"))]
mod adaptive;
#[cfg(not(feature = "laboratory"))]
mod admission;
#[cfg(not(feature = "laboratory"))]
mod assessment;
#[cfg(not(feature = "laboratory"))]
mod audit;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod authority;
#[cfg(not(feature = "laboratory"))]
mod ballot;
#[cfg(not(feature = "laboratory"))]
mod briefing;
#[cfg(feature = "laboratory")]
mod budget;
#[cfg(not(feature = "laboratory"))]
mod catalog;
#[cfg(not(feature = "laboratory"))]
mod checks;
#[cfg(not(feature = "laboratory"))]
mod chronicle;
#[cfg(not(feature = "laboratory"))]
mod clause_words;
#[cfg(not(feature = "laboratory"))]
mod closing;
#[cfg(not(feature = "laboratory"))]
mod competition;
#[cfg(not(feature = "laboratory"))]
mod conditions;
#[cfg(feature = "laboratory")]
mod conservation;
#[cfg(not(feature = "laboratory"))]
mod correction;
#[cfg(feature = "laboratory")]
mod critic;
#[cfg(feature = "laboratory")]
mod curriculum;
#[cfg(feature = "laboratory")]
mod cycle;
#[cfg(not(feature = "laboratory"))]
mod daybook;
#[cfg(not(feature = "laboratory"))]
mod decisions;
#[cfg(not(feature = "laboratory"))]
mod detection;
#[cfg(not(feature = "laboratory"))]
mod development;
#[cfg(not(feature = "laboratory"))]
mod dialogue;
#[cfg(not(feature = "laboratory"))]
mod digest;
#[cfg(not(feature = "laboratory"))]
mod digest_flow;
#[cfg(not(feature = "laboratory"))]
mod editions;
#[cfg(not(feature = "laboratory"))]
mod evidence;
#[cfg(feature = "laboratory")]
mod example;
#[cfg(feature = "laboratory")]
mod frontier;
#[cfg(feature = "laboratory")]
mod geometry;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod hypotheses;
#[cfg(not(feature = "laboratory"))]
mod intake;
#[cfg(not(feature = "laboratory"))]
mod interlude;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod jobs;
#[cfg(feature = "laboratory")]
mod journal;
#[cfg(feature = "laboratory")]
mod laboratory;
#[cfg(not(feature = "laboratory"))]
mod language;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod learning;
#[cfg(not(feature = "laboratory"))]
mod ledger;
#[cfg(not(feature = "laboratory"))]
mod lesson;
#[cfg(not(feature = "laboratory"))]
#[cfg_attr(not(test), allow(dead_code))]
mod lexicon;
#[cfg(not(feature = "laboratory"))]
mod lineage;
#[cfg(not(feature = "laboratory"))]
mod manifest;
#[cfg(not(feature = "laboratory"))]
mod materials;
#[cfg(not(feature = "laboratory"))]
mod migrate_io;
#[cfg(not(feature = "laboratory"))]
mod migration;
#[cfg(not(feature = "laboratory"))]
mod native;
#[cfg(feature = "laboratory")]
mod order;
#[cfg(not(feature = "laboratory"))]
mod packing;
#[cfg(feature = "laboratory")]
mod pairs;
#[cfg(not(feature = "laboratory"))]
mod persistence;
#[cfg(not(feature = "laboratory"))]
mod policy;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod programs;
#[cfg(not(feature = "laboratory"))]
mod projection;
#[cfg(not(feature = "laboratory"))]
mod promotion;
#[cfg(not(feature = "laboratory"))]
mod proof;
#[cfg(not(feature = "laboratory"))]
mod proposal;
#[cfg(not(feature = "laboratory"))]
mod recall;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod research;
#[cfg(not(feature = "laboratory"))]
mod reservation;
#[cfg(not(feature = "laboratory"))]
mod response;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod reviewer;
#[cfg(not(feature = "laboratory"))]
mod roster;
#[cfg(not(feature = "laboratory"))]
mod schema;
#[cfg(not(feature = "laboratory"))]
mod settlement;
#[cfg(not(feature = "laboratory"))]
mod stages;
#[cfg(not(feature = "laboratory"))]
mod storage;
#[cfg(feature = "laboratory")]
mod study;
#[cfg(not(feature = "laboratory"))]
mod task_words;
#[cfg(not(feature = "laboratory"))]
mod tasks;
#[cfg(not(feature = "laboratory"))]
mod trace;
#[cfg_attr(feature = "laboratory", allow(dead_code))]
mod wire;
#[cfg(not(feature = "laboratory"))]
mod workflow;

use std::cell::RefCell;
const MAX_WORDS: usize = 16 * 1024 * 1024;
thread_local! {
    static BUFFER: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}
#[unsafe(no_mangle)]
pub extern "C" fn mse_abi() -> u32 {
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve_words(n: usize) -> *mut u32 {
    if n > MAX_WORDS {
        return std::ptr::null_mut();
    }
    BUFFER.with_borrow_mut(|v| {
        v.clear();
        v.resize(n.max(1), 0);
        v.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn result_words() -> *const u32 {
    BUFFER.with_borrow(|v| v.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn run_kernel(op: u32, n: usize) -> i32 {
    BUFFER.with_borrow_mut(|a| {
        if n > a.len() {
            return -1;
        }
        let v = &a[..n];
        #[cfg(feature = "laboratory")]
        let answer = match op {
            64 => jobs::dispatch(v),
            65 => example::dispatch(v),
            67 => laboratory::dispatch(v),
            68 => laboratory::render(v),
            93 => conservation::dispatch(v),
            80 => geometry::forecast(v),
            79 => budget::dispatch(v),
            78 => geometry::dispatch(v),
            77 => journal::dispatch(v),
            76 => curriculum::dispatch(v),
            _ => None,
        };
        // Separate the cold read path from request processing. The operation
        // numbers and every scalar export remain stable across feature builds.
        #[cfg(not(feature = "laboratory"))]
        let answer = if cfg!(feature = "service") {
            match op {
                5 => research::score(v),
                6 => research::compare(v),
                7 => research::relation(v),
                9 => research::review(v),
                10 => activity::summarize(v),
                11 => digest::batch(v),
                12 => digest::evidence(v),
                13 => adaptive::replay(v),
                14 => adaptive::select(v),
                15 => adaptive::condition(v),
                16 => decisions::history(v),
                17 => decisions::problems(v),
                18 => policy::grounded(v),
                19 => policy::discovery(v),
                20 => research::fit(v),
                21 => research::recommend(v),
                22 => research::check_order(v),
                23 => hypotheses::slots(v),
                24 => hypotheses::contrasts(v),
                25 => hypotheses::shortlist(v),
                26 => hypotheses::replay_edits(v),
                35 => programs::edits(v),
                36 => programs::primitives(v),
                37 => programs::compile(v),
                38 => programs::expand(v),
                39 => authority::unquote(v),
                40 => authority::question(v),
                41 => authority::references(v),
                42 => authority::intent(v),
                43 => checks::command(v),
                44 => checks::unique(v),
                45 => checks::comma(v),
                51 => reviewer::oracle(v),
                52 => reviewer::revise(v),
                53 => settlement::decide_signal(v),
                55 => reviewer::infer_pairs(v),
                56 => reviewer::select_pair(v),
                66 => digest_flow::classify(v),
                69 => jobs::dispatch(v),
                101 => trace::dispatch(v),
                98 => dialogue::dispatch(v),
                97 => intake::dispatch(v),
                96 => briefing::dispatch(v),
                70 => lineage::dispatch(v),
                71 => development::dispatch(v),
                81 => assessment::dispatch(v),
                82 => detection::dispatch(v),
                83 => materials::dispatch(v),
                84 => audit::dispatch(v),
                85 => closing::dispatch(v),
                86 => manifest::dispatch(v),
                88 => native::dispatch(v),
                89 => daybook::dispatch(v),
                _ => None,
            }
        } else {
            match op {
                1 => proposal::select(v),
                2 => recall::rank(v),
                3 => recall::postings(v),
                4 => storage::collection(v),
                8 => recall::indexed_rows(v),
                27 => language::dictionary(v),
                28 => language::normalize(v),
                29 => language::analyze(v),
                30 => language::tail(v),
                31 => language::cardinality(v),
                32 => conditions::parse(v),
                33 => conditions::relevance(v),
                34 => conditions::indexdiff(v),
                46 => recall::render(v),
                47 => recall::warning(v),
                48 => recall::priority(v),
                49 => persistence::partition(v),
                50 => persistence::edit(v),
                54 => persistence::legacy_patch(v),
                57 => storage::window(v),
                102 => storage::admission(v),
                103 => storage::catalogue_check(&mut a[..n]),
                104 => packing::order(v),
                105 => packing::line(v),
                106 => programs::journal_history(v),
                58 => migration::plan(v),
                59 => proof::dispatch(v),
                60 => evidence::dispatch(v),
                61 => lesson::dispatch(v),
                62 => ledger::dispatch(v),
                63 => ledger::active_events(v),
                72 => correction::dispatch(v),
                73 => schema::dispatch(v),
                74 => tasks::dispatch(v),
                75 => editions::dispatch(v),
                87 => interlude::dispatch(v),
                90 => catalog::dispatch(v),
                100 => jobs::opening(v),
                99 => projection::dispatch(v),
                92 => proposal::guide(v),
                91 => catalog::order(v),
                94 => roster::dispatch(v),
                95 => ballot::dispatch(v),
                _ => None,
            }
        };
        a.fill(0);
        if let Some(result) = answer.filter(|v| v.len() <= MAX_WORDS) {
            a.clear();
            a.extend_from_slice(&result);
            a.len() as i32
        } else {
            -1
        }
    })
}

fn number(lo: u32, hi: u32) -> u64 {
    lo as u64 | ((hi as u64) << 32)
}
fn pair(x: u64) -> [u32; 2] {
    [x as u32, (x >> 32) as u32]
}

#[derive(Default)]
struct Input<'a>(&'a [u32]);
impl<'a> Input<'a> {
    fn next(&mut self) -> Option<u32> {
        let (head, tail) = self.0.split_first()?;
        self.0 = tail;
        Some(*head)
    }
    fn block(&mut self) -> Option<&'a [u32]> {
        let n = self.next()? as usize;
        let (head, tail) = self.0.split_at_checked(n)?;
        self.0 = tail;
        Some(head)
    }
}
