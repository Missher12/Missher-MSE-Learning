//! Digest experiment ledger. Identity values are interned by the adapter within
//! a bounded frame. No session, ticket or route is retained by the module.
use super::{number, pair};
use std::collections::{BTreeMap as Map, BTreeSet as Set};
const WIDTH: usize = 15;
#[derive(Clone, Copy)]
struct Event<'a>(&'a [u32]);
impl Event<'_> {
    fn ticket(self) -> u32 {
        self.0[0]
    }
    fn material(self) -> u32 {
        self.0[1]
    }
    fn route(self) -> u32 {
        self.0[2]
    }
    fn day(self) -> u32 {
        self.0[3]
    }
    fn retry(self) -> u32 {
        self.0[4]
    }
    fn hash(self) -> u32 {
        self.0[5]
    }
    fn method(self) -> u32 {
        self.0[6]
    }
    fn split(self) -> bool {
        matches!(self.method(), 1 | 2)
    }
    fn sent(self) -> bool {
        self.0[7] & 1 != 0
    }
    fn paid(self) -> bool {
        self.0[7] & 2 != 0
    }
    fn committed(self) -> bool {
        self.0[8] == 1
    }
    fn truncated(self) -> bool {
        self.0[8] == 2
    }
    fn unsent(self) -> bool {
        self.0[8] == 3
    }
    fn output(self) -> u32 {
        self.0[9]
    }
    fn key(self) -> (u32, bool) {
        (self.route(), self.output() == 1)
    }
    fn tokens(self) -> f64 {
        f64::from_bits(number(self.0[10], self.0[11]))
    }
    fn cost(self) -> f64 {
        f64::from_bits(number(self.0[12], self.0[13]))
    }
    fn valid(self) -> bool {
        self.0[14] != 0
    }
}
fn parse(data: &[u32]) -> Option<Vec<Event<'_>>> {
    if data.len() % WIDTH != 0 || data.len() > 256 * WIDTH {
        return None;
    }
    Some(data.chunks_exact(WIDTH).map(Event).collect())
}
pub fn batch(data: &[u32]) -> Option<Vec<u32>> {
    let rows = parse(data)?;
    let mut frequency = Map::new();
    for r in &rows {
        *frequency.entry(r.ticket()).or_insert(0) += 1
    }
    let mut pending = Map::new();
    let mut ordinary: Vec<Event> = Vec::new();
    let mut consumed = Set::new();
    let mut result = 0;
    let mut mixed = false;
    let mut recovery = 0;
    for (i, &r) in rows.iter().enumerate() {
        if r.unsent() {
            continue;
        }
        if r.0[7] & 4 != 0 {
            recovery = 0
        }
        let compare = r.valid()
            && frequency[&r.ticket()] == 1
            && (r.truncated() || r.committed() && r.output() == 2);
        if r.split() {
            let previous: Option<Event> = pending.remove(&r.day());
            if !compare || r.retry() != 0 || !consumed.insert(r.material()) {
                continue;
            }
            if r.method() == 1 {
                pending.insert(r.day(), r);
                continue;
            }
            let Some(previous) = previous else { continue };
            let misses = previous.truncated() as u32 + r.truncated() as u32;
            if misses == 2 || misses == 1 && mixed {
                result = 1;
                mixed = false
            } else {
                mixed = misses == 1;
                result = if mixed { 2 } else { 3 }
            }
            continue;
        }
        if r.retry() == 0 {
            pending.remove(&r.day());
        }
        if !compare {
            continue;
        }
        if r.retry() != 0 {
            if let Some(prev) = ordinary.iter_mut().find(|x| x.material() == r.material()) {
                if prev.ticket() == r.retry() && prev.day() == r.day() && r.committed() {
                    *prev = r
                }
            }
            continue;
        }
        if r.method() != 0 || !consumed.insert(r.material()) {
            continue;
        }
        ordinary.push(r);
        if result == 1 {
            if r.committed() {
                recovery = (i + 1) as u32
            }
            result = 0
        }
    }
    let window = &ordinary[ordinary.len().saturating_sub(8)..];
    let failures = window.iter().filter(|x| x.truncated()).count() as u32;
    let successes = window.len() as u32 - failures;
    let supported = failures >= 2 && failures > successes;
    Some(vec![
        failures,
        successes,
        if supported { result + 1 } else { 0 },
        if supported { recovery } else { 0 },
    ])
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_reconsider(bound: u32, count: u32, distinct: u32) -> u32 {
    (bound != 0 && (33..64).contains(&count) && distinct == count) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_retry(
    known: u32,
    manual: u32,
    exact: u32,
    split: u32,
    attempts: f64,
    auto: u32,
    paused: u32,
    matches: u32,
    original: u32,
    limit: f64,
    chosen: u32,
) -> u32 {
    if known == 0 {
        return 1;
    }
    let blocked = if attempts >= 2.0 || split != 0 { 2 } else { 3 };
    let human = manual != 0 && exact != 0;
    let automatic =
        split == 0 && attempts < 2.0 && manual == 0 && auto != 0 && paused == 0 && chosen == 0;
    if matches == original && (matches as f64) <= limit && (human || automatic) {
        blocked | if human { 8 } else { 4 }
    } else {
        blocked
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_size(n: u32, half: u32, adaptive: u32, legacy: u32) -> u32 {
    if n == 0 {
        0
    } else if half != 0 {
        1
    } else if adaptive != 0 && legacy == 0 && n == 64 {
        2
    } else {
        3
    }
}
pub fn evidence(data: &[u32]) -> Option<Vec<u32>> {
    let rows = parse(data)?;
    let mut summary = [0; 10];
    summary[0] = rows.len() as u32;
    let mut cost = 0.;
    let mut order = Vec::new();
    let mut material = Map::new();
    let mut failures: Map<(u32, bool), Set<u32>> = Map::new();
    let mut feedback = Vec::new();
    let mut history = Vec::new();
    for (i, &r) in rows.iter().enumerate() {
        if r.paid() {
            cost += r.cost()
        } else {
            summary[9] += 1
        }
        if r.split() {
            summary[6] += 1
        }
        if r.committed() {
            summary[1] += 1;
            if r.paid() && r.sent() && r.0[7] & 8 != 0 && r.output() == 2 {
                failures.remove(&(r.route(), true));
                failures.remove(&(r.route(), false));
            }
        }
        if r.truncated() {
            summary[2] += 1;
            summary[3] += u32::from(r.output() == 1)
        }
        if let Some(prev) = material.insert(r.material(), i) {
            let p = rows[prev];
            if p.truncated() && p.route() == r.route() {
                if p.hash() == r.hash() {
                    summary[7] += 1;
                    summary[8] += r.committed() as u32
                } else if r.method() == 3 && p.ticket() == r.retry() {
                    summary[4] += 1;
                    let verified = r.paid()
                        && p.paid()
                        && r.sent()
                        && p.sent()
                        && r.tokens() <= p.tokens()
                        && (r.committed() || r.truncated());
                    let result = if !verified {
                        0
                    } else if r.committed() {
                        summary[5] += 1;
                        1
                    } else {
                        2
                    };
                    if result == 2
                        && r.0[7] & 24 == 24
                        && p.output() != 0
                        && r.output() != 0
                        && r.day() == p.day()
                    {
                        failures.entry(p.key()).or_default().insert(r.material());
                    }
                    feedback.extend([i as u32, prev as u32, result]);
                }
            }
        } else {
            order.push(r.material())
        }
        if r.truncated() || r.split() || r.method() == 3 {
            history.push(i as u32)
        }
    }
    let mut out = summary.to_vec();
    out.extend(pair(cost.to_bits()));
    let gaps: Vec<u32> = order
        .into_iter()
        .filter_map(|key| {
            let i = material[&key];
            let r = rows[i];
            (r.truncated() && r.output() != 0).then_some(i as u32)
        })
        .collect();
    out.push(gaps.len() as u32);
    out.extend(gaps);
    out.push(feedback.len() as u32);
    out.extend(feedback);
    out.push(history.len().min(8) as u32);
    out.extend(history.into_iter().rev().take(8));
    for ((route, empty), set) in failures {
        if set.len() >= 2 {
            out.extend([route, empty as u32]);
        }
    }
    Some(out)
}
#[unsafe(no_mangle)]
pub extern "C" fn receipt_state(settled: u32, live: u32, fact: u32, outcome: u32, age: f64) -> u32 {
    if settled != 0 {
        0
    } else if live != 0 {
        1
    } else if fact == 0 {
        5
    } else if outcome != 0 || age >= 86400000.0 {
        4
    } else {
        3
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retry_requires_entire_matching_batch() {
        for known in 0..2 {
            for split in 0..2 {
                for n in 0..4 {
                    let result = digest_retry(known, 0, 0, split, 1., 1, 0, n, 3, 3., 0);
                    assert_eq!(result & 4 != 0, known != 0 && split == 0 && n == 3);
                }
            }
        }
        assert_eq!(digest_retry(0, 1, 1, 0, 1., 1, 0, 3, 3, 3., 0), 1)
    }
    #[test]
    fn reconsider_bound() {
        for n in 0..70 {
            assert_eq!(digest_reconsider(1, n, n) != 0, (33..64).contains(&n));
            assert_eq!(digest_reconsider(0, n, n), 0)
        }
    }
}
