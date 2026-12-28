//! Evidence window and proposal policy. Identifiers have been interned per
//! ledger by the host. A duplicate conflict cannot cancel a verified veto.
use super::{number, pair};
use std::collections::BTreeMap;
pub const TARGETS: usize = 5;
pub const WINDOW: u32 = 256;
const ACTIONS: usize = TARGETS * 2;
const CAP: u64 = ((1_u64 << 53) - 1) / WINDOW as u64;
#[derive(Copy, Clone, PartialEq)]
struct Vote {
    target: usize,
    action: usize,
    kind: usize,
    cost: Option<u64>,
}

#[derive(Default, Copy, Clone)]
struct Stats {
    counts: [u32; 4],
    total: u64,
    missing: u32,
    measured: u32,
    trial_cost: u64,
    unknown_cost: u32,
}
impl Stats {
    fn push(&mut self, v: Vote) {
        self.counts[v.kind] += 1;
        if let Some(cost) = v.cost {
            self.measured += 1;
            self.total += cost;
            if v.kind != 3 {
                self.trial_cost += cost
            }
        } else {
            self.missing += 1;
            if v.kind != 3 {
                self.unknown_cost += 1
            }
        }
    }
    fn write(&self, out: &mut Vec<u32>) {
        out.extend(self.counts);
        out.extend(pair(if self.measured > 0 {
            self.total
        } else {
            u64::MAX
        }));
        out.push(self.missing);
    }
    fn priority(&self) -> f64 {
        let [gaps, controls, ok, _] = self.counts;
        (gaps * (gaps + 1)) as f64 / (gaps + controls + ok + 2) as f64
    }
    fn weight(&self, adaptive: bool) -> u32 {
        if !adaptive {
            return 1_000_000;
        }
        let [good, same, bad, _] = self.counts;
        let n = good + same + bad;
        let discount = if n > 0 && self.unknown_cost == 0 {
            (self.trial_cost as f64 / n as f64 / 50000.).min(0.2)
        } else {
            0.
        };
        quantize(2. * (1 + good) as f64 / (2 + n) as f64 * (1. - discount))
    }
}
fn quantize(n: f64) -> u32 {
    (n * 1e6).round() as u32
}

#[derive(Default)]
struct Journal {
    observations: [Stats; TARGETS],
    actions: [Stats; ACTIONS],
    veto: [bool; ACTIONS],
    duplicates: u32,
    conflicts: u32,
    invalid: u32,
    trimmed: u32,
}
impl Journal {
    fn reduce(&mut self, events: &[u32], feedback: bool) -> Option<u32> {
        let mut ledger: BTreeMap<u32, Option<Vote>> = BTreeMap::new();
        if events.len() % 7 != 0 || events.len() > 7 * WINDOW as usize {
            return None;
        }
        for e in events.chunks_exact(7) {
            let (id, target, choice, kind) = (e[0], e[1] as usize, e[2] as usize, e[3] as usize);
            if id == 0 || target >= TARGETS || kind >= 4 || (feedback && choice >= 2) {
                self.invalid += 1;
                continue;
            }
            let kind = if feedback && e[4] != 1 { 3 } else { kind };
            let action = if feedback { target * 2 + choice } else { 0 };
            if feedback && kind == 2 {
                self.veto[action] = true
            }
            let cost = number(e[5], e[6]);
            let value = Vote {
                target,
                action,
                kind,
                cost: (cost <= CAP).then_some(cost),
            };
            match ledger.entry(id) {
                std::collections::btree_map::Entry::Vacant(x) => {
                    x.insert(Some(value));
                }
                std::collections::btree_map::Entry::Occupied(mut x) => {
                    self.duplicates += 1;
                    if let Some(prev) = x.get_mut() {
                        if (prev.target, prev.action, prev.kind) != (target, action, kind) {
                            self.conflicts += 1;
                            x.insert(None);
                        } else if prev.cost != value.cost {
                            prev.cost = None
                        }
                    }
                }
            }
        }
        let mut n = 0;
        for v in ledger.into_values().flatten() {
            if feedback {
                self.actions[v.action].push(v)
            } else {
                self.observations[v.target].push(v)
            }
            n += 1;
        }
        Some(n)
    }
}
// Header: mode, original lengths (MAX for invalid arrays), then the last 256
// metadata rows of each list. The result is five observations and ten actions.
pub fn plan(data: &[u32]) -> Option<Vec<u32>> {
    let (&[mode, na, nb], mut rest) = data.split_at_checked(3)? else {
        return None;
    };
    let mut journal = Journal::default();
    let mut admitted = [0; 2];
    for (i, count) in [na, nb].into_iter().enumerate() {
        if count == u32::MAX {
            journal.invalid += 1;
            continue;
        }
        journal.trimmed += count.saturating_sub(WINDOW);
        let (events, tail) = rest.split_at_checked(count.min(WINDOW) as usize * 7)?;
        admitted[i] = journal.reduce(events, i == 1)?;
        rest = tail;
    }
    if !rest.is_empty() {
        return None;
    }
    let mut out = vec![
        admitted[0],
        admitted[1],
        journal.duplicates,
        journal.conflicts,
        journal.invalid,
        journal.trimmed,
        u32::MAX,
        0,
        0,
        0,
    ];
    let mut best = None;
    for (i, stats) in journal.observations.iter().enumerate() {
        stats.write(&mut out);
        if stats.counts[0] != 0 {
            out[9] |= 1
        }
        for j in [2 * i, 2 * i + 1] {
            let record = &journal.actions[j];
            record.write(&mut out);
            let veto = journal.veto[j];
            let weight = if veto { 0 } else { record.weight(mode == 0) };
            out.extend([veto as u32, weight]);
            if veto {
                out[9] |= 2
            }
            if !veto && weight != 1_000_000 {
                out[9] |= 4
            }
            if stats.counts[0] > 0 && !veto && mode < 2 {
                let score = quantize(stats.priority() * (weight as f64 / 1e6));
                if best.is_none_or(|s| score > s) {
                    best = Some(score);
                    out[6] = j as u32;
                    out[7] = score;
                }
            }
        }
    }
    out[8] = if mode >= 2 {
        3
    } else if best.is_some() {
        1
    } else if out[9] & 1 != 0 {
        2
    } else {
        0
    };
    Some(out)
}

// Distinguish absent, cancelled, guard and partial history receipts from
// exactly attributable evidence. Never credit a different edition.
#[unsafe(no_mangle)]
pub extern "C" fn attribution(
    receipt: u32,
    offered: u32,
    cancelled: u32,
    guard: u32,
    kind: u32,
) -> u32 {
    if receipt == 0 {
        1
    } else if offered == 0 {
        2
    } else if cancelled != 0 {
        3
    } else if guard != 0 {
        4
    } else if kind == 0 {
        5
    } else if kind == 2 {
        6
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conflicting_regression_blocks_even_when_duplicate_is_later() {
        let r = plan(&[
            0, 1, 2, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0, 0, 2, 0, 0, 0, 1, 0, 0,
        ])
        .unwrap();
        assert_eq!(&r[..7], &[1, 0, 1, 1, 0, 0, 1]);
        assert_eq!(r[9], 3);
    }
    #[test]
    fn never_turn_unverified_votes_into_a_gain() {
        for kind in 0..4 {
            let r = plan(&[0, 0, 1, 3, 0, 0, kind, 0, 10, 0]).unwrap();
            assert_eq!(r[9], 0);
            assert_eq!(r[25], 1_000_000);
        }
    }
}

// MSE problem states on the wire are fixed by problemStates in problems.mjs.
// No reflection can consume the same observation twice. A repair capability
// must already have been authenticated at the host boundary.
#[unsafe(no_mangle)]
pub extern "C" fn recovery(
    kind: u32,
    state: u32,
    revision: f64,
    attempted: f64,
    repair: u32,
) -> u32 {
    if kind == 0 {
        1
    } else if state == 2 {
        2
    } else if state == 3 {
        3
    } else if revision < 2. {
        4
    } else if repair == 1 {
        0
    } else if revision <= attempted {
        5
    } else if !matches!(state, 0 | 1 | 4) {
        6
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn settle(event: u32, revision: f64, attempted: f64, reflecting: u32) -> u32 {
    if event == 2 && reflecting == 0 {
        return 5;
    }
    if revision > attempted {
        return u32::from(revision >= 2.);
    }
    match event {
        0 => 2,
        1 => 3,
        2 => 4,
        _ => 5,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn observe(state: u32, revision: f64, attempted: f64) -> u32 {
    match state {
        0 if revision >= 2. => 1,
        3 | 5 | 6 => {
            if revision >= 2. {
                3
            } else {
                2
            }
        }
        7 if revision > attempted => {
            if revision >= 2. {
                3
            } else {
                2
            }
        }
        _ => 0,
    }
}
#[cfg(test)]
mod evidence_tests {
    use super::*;
    #[test]
    fn no_replay_without_separate_approval() {
        for n in 2..512 {
            let r = n as f64;
            assert_eq!(recovery(1, 1, r, r, 0), 5);
            assert_eq!(recovery(1, 1, r, r - 1., 0), 0);
            assert_eq!(recovery(1, 2, r, r, 1), 2);
            for event in 0..3 {
                assert_eq!(settle(event, r, r - 1., 1), 1);
                assert_eq!(settle(event, r, r, 1), event + 2)
            }
        }
    }
}

// User rules and feedback. The host emits lexical observations using its
// Unicode, provenance and privacy filters. It cannot confer authority by
// passing a high score. Every required observation is an independent veto.
#[unsafe(no_mangle)]
pub extern "C" fn accept_rule(
    points: u32,
    bytes: u32,
    unsafe_text: u32,
    units: u32,
    unsafe_context: u32,
    separate: u32,
    blank: u32,
    included: u32,
    direct: u32,
    project: u32,
    environment: u32,
) -> u32 {
    if !(8..=240).contains(&points)
        || bytes > 480
        || unsafe_text != 0
        || units > 160
        || unsafe_context != 0
        || (separate != 0 && blank != 0)
        || (separate == 0 && included == 0)
    {
        return 0;
    }
    if direct != 1 {
        return 1;
    }
    if project == 0 && environment == 0 {
        2
    } else {
        3
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn retire_rule(
    blocked: u32,
    filler_only: u32,
    correction: u32,
    explicit: u32,
    bare: u32,
    demonstrative: u32,
    named: u32,
    another: u32,
    visible: u32,
    units: u32,
) -> u32 {
    if blocked != 0
        || (filler_only == 0 && correction == 0)
        || bare > 1
        || visible != 1
        || units > 512
    {
        return 0;
    }
    if explicit == 1 {
        return 1;
    }
    if demonstrative == 1 {
        return u32::from(named == 1 && another == 0);
    }
    u32::from(bare == 1)
}
#[unsafe(no_mangle)]
pub extern "C" fn replace_rule(
    keep: u32,
    trusted: u32,
    negative: u32,
    referenced: u32,
    demonstrative: u32,
    another: u32,
    units: u32,
) -> u32 {
    u32::from(
        keep == 0
            && trusted == 1
            && negative == 0
            && units <= 512
            && (referenced == 1 || (demonstrative == 1 && another == 0)),
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn fact_update(
    blank: u32,
    has_summary: u32,
    has_diagnostic: u32,
    incoming: u32,
) -> u32 {
    u32::from(blank == 1 && has_summary == 1)
        | (u32::from(has_diagnostic == 0 && incoming == 1) << 1)
}
#[unsafe(no_mangle)]
pub extern "C" fn recoverable(outcome: i32) -> u32 {
    u32::from(matches!(outcome, 1 | 2))
}
#[unsafe(no_mangle)]
pub extern "C" fn recover_fact(
    outcome: i32,
    open: u32,
    unsettled: u32,
    current: u32,
    excluded: u32,
) -> u32 {
    u32::from(
        recoverable(outcome) == 1 && open == 1 && unsettled == 1 && current == 0 && excluded == 0,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn outcome_gate(outcome: i32, evidence: u32) -> u32 {
    match outcome {
        0..=2 => 1,
        3 if evidence == 1 => 1,
        3 => 2,
        _ => 0,
    }
}

// First settlement owns the fact. A conflicting replay does not award credit
// or initiate cancellation. A late receipt is still independently settleable.
#[unsafe(no_mangle)]
pub extern "C" fn settle_turn(
    first: u32,
    same: u32,
    cancelled: u32,
    has_receipt: u32,
    settled: u32,
) -> u32 {
    let accept = first == 1 || same == 1;
    u32::from(first == 1)
        | (u32::from(accept) << 1)
        | (u32::from(accept && cancelled == 1) << 2)
        | (u32::from(has_receipt == 1 && settled == 1) << 3)
        | (u32::from(has_receipt == 1 && settled == 0) << 4)
}
#[unsafe(no_mangle)]
pub extern "C" fn debit_allowed(recurrence: u32, voided: u32) -> u32 {
    u32::from(recurrence == 1 && voided == 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn undo_feedback(revision: u32, hits: f64, failures: f64, unverified: u32) -> u32 {
    if revision == 1 && hits <= 1. && failures == 0. && unverified == 1 {
        2
    } else {
        1
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn remove_credit(hits: f64) -> f64 {
    (hits - 1.).max(0.)
}

#[cfg(test)]
mod turns {
    use super::*;
    #[test]
    fn direct_input_and_visibility() {
        assert_eq!(accept_rule(8, 8, 0, 0, 0, 0, 1, 1, 1, 0, 0), 2);
        assert_eq!(accept_rule(8, 8, 0, 0, 0, 0, 1, 1, 0, 0, 0), 1);
        assert_eq!(accept_rule(240, 480, 0, 1, 0, 1, 0, 0, 1, 1, 0), 3);
        assert_eq!(accept_rule(240, 481, 0, 1, 0, 1, 0, 0, 1, 1, 0), 0);
        assert_eq!(accept_rule(240, 480, 0, 0, 0, 1, 1, 1, 1, 0, 0), 0)
    }
    #[test]
    fn retirement_needs_an_unambiguous_visible_order() {
        for n in [0, 1, 512, 513] {
            assert_eq!(
                retire_rule(0, 1, 0, 0, 0, 1, 1, 0, 1, n),
                u32::from(n <= 512)
            );
            assert_eq!(retire_rule(0, 1, 0, 0, 0, 1, 1, 1, 1, n), 0);
            assert_eq!(retire_rule(0, 1, 0, 1, 2, 1, 1, 0, 1, n), 0);
            assert_eq!(retire_rule(1, 1, 0, 1, 0, 0, 0, 0, 1, n), 0);
            assert_eq!(replace_rule(0, 1, 0, 0, 1, 0, n), u32::from(n <= 512));
            assert_eq!(replace_rule(1, 1, 0, 1, 1, 0, n), 0);
        }
    }
    #[test]
    fn replay_never_double_debits() {
        assert_eq!(outcome_gate(3, 0), 2);
        for x in 0..32 {
            let before = x & 1;
            let same = x >> 1 & 1;
            let cancel = x >> 2 & 1;
            let receipt = x >> 3 & 1;
            let settled = x >> 4 & 1;
            let bits = settle_turn(before, same, cancel, receipt, settled);
            assert_eq!(bits & 4 != 0, cancel != 0 && (same != 0 || before != 0));
            assert_eq!(bits & 16 != 0, receipt == 1 && settled == 0);
            assert_eq!(bits & 8 != 0, receipt == 1 && settled == 1);
            assert_eq!(debit_allowed(1, 1), 0);
            assert_eq!(remove_credit(x as f64), x.saturating_sub(1) as f64);
        }
        assert_eq!(fact_update(1, 1, 1, 1), 1);
        assert_eq!(recover_fact(2, 1, 1, 0, 1), 0)
    }
}
