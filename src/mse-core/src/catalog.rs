//! Decode the compact shape of the physical V5 and V6 directories. Never
//! transfer page hashes or receipt bodies a second time for structure checks.
//! The filesystem adapter measures lengths, identity cardinality and the
//! lexical form of each reference. This module owns all relationships.
use crate::{
    storage,
    wire::{self, V, list},
};
use std::collections::BTreeSet;
const SHA_SLOT: usize = 256;
const FACT_SLOTS: usize = 16;
const PROJECTED: usize = 96;
const V6_FIELDS: &[&str] = &[
    "format",
    "storageSchema",
    "generation",
    "updatedAt",
    "entryCount",
    "nextEntrySequence",
    "entryRoots",
    "problemCount",
    "nextProblemSequence",
    "problemRoots",
    "methodHistoryCount",
    "nextMethodHistorySequence",
    "methodHistoryRoots",
    "adaptiveHistoryCount",
    "nextAdaptiveHistorySequence",
    "adaptiveHistoryRoots",
    "recallStrategyHistoryCount",
    "nextRecallStrategyHistorySequence",
    "recallStrategyHistoryRoots",
    "seenEventCount",
    "nextSeenEventSequence",
    "seenEventRoots",
    "turnFactCount",
    "turnFactOrder",
    "turnFactBuckets",
    "requestCount",
    "nextRequestSequence",
    "requestIndexShards",
    "requestProjection",
    "activeRequests",
    "materialLatest",
    "recallRoots",
    "coreRefs",
    "problemHeader",
    "migrationSource",
    "hotState",
];
fn field_set(keys: &V, expected: &[&str]) -> bool {
    keys.array()
        .is_some_and(|rows| rows.iter().all(|k| k.any(expected)))
}
fn column(v: &V, n: usize) -> bool {
    v.id().is_some_and(|m| m <= n)
}
fn valid_ticket(s: &V) -> bool {
    (1..=64).contains(&s.units())
}
fn nonnegative(v: &V) -> bool {
    v.integer().is_some_and(|n| n >= 0)
}
fn unique_by(v: &V, max: usize, key: impl Fn(&V) -> Option<&V>) -> bool {
    let Some(items) = v.array().filter(|s| s.len() <= max) else {
        return false;
    };
    let mut seen = BTreeSet::new();
    items
        .iter()
        .all(|row| key(row).and_then(V::text).is_some_and(|s| seen.insert(s)))
}
fn usage(v: &V, legacy: bool) -> bool {
    if !field_set(
        &v[0],
        &["receipts", "midTurnReceipts", "turnUsage", "entryUsage"],
    ) {
        return false;
    }
    if !column(&v[1], if legacy { usize::MAX } else { 256 })
        || !column(&v[2], if legacy { usize::MAX } else { 256 })
        || !column(&v[3], if legacy { usize::MAX } else { 128 })
    {
        return false;
    }
    unique_by(&v[4], if legacy { 4096 } else { 256 }, |r| {
        (r[0].entry()
            && nonnegative(&r[1])
            && (r[2] == V::Null || r[2].finite())
            && r[3].yes()
            && field_set(&r[4], &["id", "injected", "lastInjectedAt", "methodStats"]))
        .then_some(&r[0])
    })
}
fn sequence(x: &V) -> bool {
    storage::valid_sequence(
        x[0].num().unwrap_or(f64::NAN),
        x[1].num().unwrap_or(f64::NAN),
    ) == 1
        && x[2].id() == Some(SHA_SLOT)
}
fn ordered(x: &V, limit: usize, width: usize) -> bool {
    column(&x[0], limit) && x[0] == x[1] && x[2] == x[0] && x[3].id() == Some(width)
}
fn layout(x: &V, legacy: bool) -> bool {
    if x["format"].id() != Some(if legacy { 5 } else { 6 })
        || !x["schema"].is(if legacy {
            "mse-capacity-store-v1"
        } else {
            "mse-growth-store-v1"
        })
        || x["generation"].id().unwrap_or(0) < 16
        || !x["updatedAt"].finite()
        || !x["refs"].yes()
        || !x["headers"].yes()
        || !sequence(&x["requests"])
        || x["recall"].id() != Some(SHA_SLOT)
    {
        return false;
    }
    let facts = &x["facts"];
    if legacy {
        if !ordered(&x["entries"], 4096, SHA_SLOT) || !ordered(&x["problems"], 4096, SHA_SLOT) {
            return false;
        }
        if facts[3].missing() {
            if !facts[0].missing() || !facts[1].missing() {
                return false;
            }
        } else if !ordered(facts, 256, FACT_SLOTS) || x["turnFactsInCore"].yes() {
            return false;
        }
    } else if !field_set(&x["fields"], V6_FIELDS)
        || !ordered(facts, 256, FACT_SLOTS)
        || x["collections"].items().len() != 6
        || !x["collections"].items().iter().all(sequence)
    {
        return false;
    }
    unique_by(&x["projection"], PROJECTED, |r| {
        (valid_ticket(&r[0]) && nonnegative(&r[1])).then_some(&r[0])
    }) && unique_by(&x["active"], PROJECTED, |t| valid_ticket(t).then_some(t))
        && unique_by(&x["latest"], 64, |r| {
            (r[2].hex() && valid_ticket(&r[0]) && nonnegative(&r[1])).then_some(&r[2])
        })
        && usage(&x["hot"], legacy)
}
// Reordering uses collision-free host ordinals, never user-supplied object
// property names. A missing, duplicate or dangling source fails as a unit.
pub fn order(words: &[u32]) -> Option<Vec<u32>> {
    let n = *words.first()? as usize;
    if n > words.len() || words.len() != 1 + 2 * n {
        return Some(vec![]);
    }
    let mut found = vec![u32::MAX; n];
    for (i, &id) in words[1..=n].iter().enumerate() {
        let Some(slot) = found.get_mut(id as usize) else {
            return Some(vec![]);
        };
        if *slot != u32::MAX {
            return Some(vec![]);
        }
        *slot = i as u32;
    }
    let mut out = Vec::with_capacity(n + 1);
    out.push(1);
    for &id in &words[n + 1..] {
        let Some(slot) = found.get_mut(id as usize) else {
            return Some(vec![]);
        };
        if *slot == u32::MAX {
            return Some(vec![]);
        }
        out.push(*slot);
        *slot = u32::MAX;
    }
    Some(out)
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let legacy = x[1].id() == Some(5);
    let result = match x[0].id()? {
        0 => V::from(layout(&x[2], legacy)),
        1 => V::from(usage(&x[2], legacy)),
        2 => list![
            V::from(V6_FIELDS.iter().map(|s| V::from(*s)).collect::<Vec<_>>()),
            PROJECTED,
            SHA_SLOT,
            FACT_SLOTS
        ],
        _ => return None,
    };
    wire::encode(&result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_silent_reorder_or_alias() {
        assert_eq!(order(&[0]), Some(vec![1]));
        assert_eq!(order(&[3, 1, 2, 0, 0, 1, 2]), Some(vec![1, 2, 0, 1]));
        for broken in [
            &[3, 1, 1, 2, 0, 1, 2],
            &[3, 1, 2, 0, 0, 0, 2],
            &[3, 1, 2, 0, 0, 1, 3],
        ] {
            assert!(order(broken).unwrap().is_empty())
        }
    }
    #[test]
    fn usage_limits_are_version_specific() {
        let row = list![
            list!["receipts", "midTurnReceipts", "turnUsage", "entryUsage"],
            301,
            256,
            128,
            list![]
        ];
        assert!(usage(&row, true));
        assert!(!usage(&row, false));
    }
}

// Same rules as layout() when there are no per-row request or usage
// identities to transfer. Sequence arithmetic stays f64 for JS safe integers.
#[unsafe(no_mangle)]
pub extern "C" fn idle_directory(
    format: u32,
    schema: u32,
    generation: i32,
    updated: u32,
    known: u32,
    references: u32,
    headers: u32,
    root_size: i32,
    fact_size: i32,
    facts: f64,
    receipts: i32,
    mid: i32,
    usage: i32,
    q: f64,
    qn: f64,
    e: f64,
    en: f64,
    p: f64,
    pn: f64,
    h: f64,
    hn: f64,
    a: f64,
    an: f64,
    s: f64,
    sn: f64,
    t: f64,
    tn: f64,
) -> u32 {
    u32::from(
        format == 6
            && schema != 0
            && generation >= 16
            && updated != 0
            && known != 0
            && references != 0
            && headers != 0
            && root_size == SHA_SLOT as i32
            && fact_size == FACT_SLOTS as i32
            && facts == 0.
            && (0..=256).contains(&receipts)
            && (0..=256).contains(&mid)
            && (0..=128).contains(&usage)
            && [
                (q, qn),
                (e, en),
                (p, pn),
                (h, hn),
                (a, an),
                (s, sn),
                (t, tn),
            ]
            .into_iter()
            .all(|(n, next)| storage::valid_sequence(n, next) == 1),
    )
}
