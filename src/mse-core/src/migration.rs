//! History is projected into a draft. Nothing in this module can publish
//! a migration. Format, projection, provenance and defaults are chosen here,
//! while the caller holds the writer lease and owns decoding and hashing.
use crate::{
    storage::legacy_version,
    wire::{self, V, list, record},
};
use std::collections::BTreeSet;
const CURRENT: u32 = 6;
const REQUEST_WINDOW: i32 = 96;

/// The compact window is a projection. Every unprojected audit stays in the
/// backing index, including a failed or undelivered one.
#[unsafe(no_mangle)]
pub extern "C" fn request_window() -> i32 {
    REQUEST_WINDOW
}

#[unsafe(no_mangle)]
pub extern "C" fn audit_offset(total: u32) -> u32 {
    total.saturating_sub(REQUEST_WINDOW as u32)
}

/// Only the current indexed format supports a fact-only draft. A preceding
/// unsettled turn in the same session may need entries for recovery.
#[unsafe(no_mangle)]
pub extern "C" fn fact_draft(format: u32, recover: u32, prior: u32) -> u32 {
    match (format, recover != 0, prior != 0) {
        (CURRENT, true, true) => 2,
        (CURRENT, _, _) => 1,
        _ => 0,
    }
}

/// The duplicate shortcut must never skip the first legacy commit.
#[unsafe(no_mangle)]
pub extern "C" fn migration_duplicate(plan: u32, repeated: u32) -> u32 {
    u32::from(plan & 16 != 0 && repeated != 0)
}

/// Physical elision is lossless only for the initial empty ledger. A zero
/// generation alone does not mean that earlier history can be discarded.
#[unsafe(no_mangle)]
pub extern "C" fn omit_initial_ledger(
    generation: f64,
    policies: u32,
    probes: u32,
    decisions: u32,
    history: u32,
) -> u32 {
    u32::from(generation == 0.0 && policies | probes | decisions | history == 0)
}
const INF: usize = usize::MAX;
fn adaptive() -> V {
    record! {"generation"=>0,"policies"=>list![],"probes"=>list![],"decisions"=>list![]}
}
fn strategy() -> V {
    record! {"generation"=>0,"rows"=>list![],"adaptive"=>adaptive()}
}
pub(crate) fn empty() -> V {
    record! {"format"=>CURRENT,"updatedAt"=>0,"entries"=>list![],"receipts"=>list![],
    "midTurnReceipts"=>list![],"requests"=>list![],"turnFacts"=>list![],"materials"=>list![],
    "checkEvents"=>list![],"routes"=>list![],"corrections"=>list![],"methodHistory"=>list![],
    "adaptiveHistory"=>list![],"recallStrategyHistory"=>list![],"recallStrategy"=>strategy(),
    "controls"=>record!{"userPaused"=>false},
    "digest"=>record!{"lastDoneDay"=>V::Null,"backlog"=>list![],"lastRunAt"=>V::Null,
        "waitReason"=>V::Null,"days"=>list![]},
    "turnUsage"=>list![],"problemLoop"=>V::Missing}
}

// Missing differs from explicitly null or corrupt. Never repair the latter.
// The bit positions are the old document's independent optional slots in
// validation order. Existing properties keep their original insertion order.
pub(crate) fn additions(mut mask: usize) -> V {
    let mut out = record! {};
    for key in [
        "midTurnReceipts",
        "recallStrategy",
        "adaptive",
        "recallStrategyHistory",
        "methodHistory",
        "adaptiveHistory",
        "corrections",
    ] {
        if mask & 1 != 0 {
            match key {
                "recallStrategy" => out.set(key, strategy()),
                "adaptive" => {
                    if out["recallStrategy"].missing() {
                        out.set(key, adaptive())
                    }
                }
                _ => out.set(key, list![]),
            }
        }
        mask >>= 1;
    }
    out
}

#[unsafe(no_mangle)]
pub extern "C" fn memory_format(format: f64, has_schema: u32) -> u32 {
    match format {
        5. | 6. if has_schema != 0 => format as u32,
        3. | 4. | 5. | 6. => 1, // packed JSON, including non-paged historical fixtures
        _ => 0,
    }
}
/// Ordered-collection conversion, provenance and historical bootstrap are
/// independent. A v5 indexed recall MUST reopen a full ordered snapshot.
#[unsafe(no_mangle)]
pub extern "C" fn migration_plan(source: u32, logical: u32, recall: u32, exists: u32) -> u32 {
    let mut mode = 0;
    if source == 5 && recall != 0 {
        mode |= 1;
    }
    if logical == 3 {
        mode |= 2;
    }
    if source == 0 {
        mode |= 4;
    }
    if source == 0 && exists != 0 {
        mode |= 8;
    }
    if source == 6 && recall == 0 {
        mode |= 16;
    }
    if source != 6 {
        mode |= 32;
    }
    mode
}
#[unsafe(no_mangle)]
pub extern "C" fn migration_target() -> u32 {
    CURRENT
}
#[unsafe(no_mangle)]
pub extern "C" fn legacy_audit(phase: u32, matched: u32, settled: u32, nested: u32) -> u32 {
    match phase {
        0 | 1 => u32::from(matched == 1), // canonical encoding, expanded size
        2 => u32::from(matched == 1 && settled == 1 && nested == 0),
        _ => 0,
    }
}

pub(crate) fn partial(item: &V) -> V {
    let e = &item[1];
    let version = &e["superseded"]["version"];
    if legacy_version(
        e["type"].is("lesson") as u32,
        version.num().unwrap_or(f64::NAN),
        item[2].num().unwrap_or(f64::NAN),
        item[3].yes() as u32,
    ) == 0
    {
        return V::Null;
    }
    let instruction = item[4].prefix(240, INF, 480);
    if instruction.units() == 0 {
        return V::Null;
    }
    let mut row = record! {"entryId"=>&e["id"],"version"=>version,"instruction"=>instruction,
    "applicability"=>item[5].prefix(INF,160,INF),"exclusions"=>item[6].prefix(INF,160,INF),
    "visibility"=>&e["visibility"],"lesson"=>V::Null,"originScope"=>&e["originScope"],
    "originEnvironment"=>&e["originEnvironment"],"originSession"=>e["originSession"].maybe()};
    if !e["originSessions"].items().is_empty() {
        row.set("originSessions", &e["originSessions"]);
    }
    row.set("stats", V::Null);
    row.set("status", "legacy_partial");
    row.set("reason", "legacy_superseded_partial");
    row.set("archivedAt", &item[7]);
    row.set("evidenceHash", V::Null);
    row
}
// Legacy imports historically cut these three fields by JS indices, not
// code points. Changing that would change the bytes of valid old snapshots.
fn units(v: &V, max: usize, default: V) -> V {
    v.text()
        .map_or(default, |s| V::Text(s[..max.min(s.len())].to_vec()))
}
pub(crate) fn imports(input: &V) -> V {
    let mut added = BTreeSet::new();
    let mut rows = vec![];
    for packed in input[1].items() {
        let e = &packed[0];
        let body = &e["instruction"];
        let id = &packed[1];
        if !e.plain()
            || e["status"].is("suspended")
            || body.points() < 8
            || body.bytes() > 480
            || packed[2].yes()
            || !id.entry()
            || !added.insert(id.text().unwrap_or_default())
        {
            continue;
        }
        let rule = e["kind"].is("correction");
        let scope = if e["scope"].hex() {
            &e["scope"]
        } else {
            &input[2]
        };
        let env = if e["environment"].hex() {
            &e["environment"]
        } else {
            &input[3]
        };
        let row = record! {"id"=>id, "type"=>if rule{"rule"}else{"digest"},
        "status"=>if rule{"user_rule"}else{"pending"},"instruction"=>body.prefix(240,INF,INF),
        "applicability"=>units(&e["applicability"],160,V::from("")),
        "exclusions"=>units(&e["exclusions"],160,V::from("")),
        "visibility"=>if rule{"global"}else{"scoped"},"originScope"=>scope,
        "originEnvironment"=>env,"originSession"=>units(&e["sessionId"],512,V::Null),
        "lesson"=>V::Null,"problemSignature"=>V::Null,"version"=>1,"parentVersion"=>V::Null,
        "superseded"=>V::Null,"injected"=>0,"recurrences"=>0,"createdAt"=>&input[4],
        "updatedAt"=>&input[4],"lastInjectedAt"=>V::Null,"evidenceHash"=>e["validation"]["evidenceHash"].maybe(),
        "factDigest"=>V::Null,"digestDay"=>V::Null,
        "importedFrom"=>record!{"sourceDigest"=>&input[5],"batch"=>&input[6]}};
        rows.push(row);
    }
    V::Array(rows)
}
pub fn plan(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let result = match x[0].id()? {
        0 => empty(),
        1 => additions(x[1].id()?),
        2 => partial(&x),
        3 => imports(&x),
        4 => import_guard(x[1].yes(), x[2].yes(), x[3].yes()),
        5 => record! {"ok"=>true,"added"=>&x[1],"sourceDigest"=>&x[2]},
        _ => return None,
    };
    wire::encode(&result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn immutable_reads_never_skip_a_migration() {
        for source in [0, 3, 4, 5, 6] {
            for recall in [0, 1] {
                let plan = migration_plan(source, 4, recall, 1);
                assert_eq!(
                    migration_duplicate(plan, 1) != 0,
                    source == 6 && recall == 0
                );
                assert_eq!(migration_duplicate(plan, 0), 0);
                assert_eq!(fact_draft(source, 1, 1), if source == 6 { 2 } else { 0 });
                assert_eq!(fact_draft(source, 0, 1), u32::from(source == 6));
            }
        }
        for n in [0, 1, 95, 96, 97, 512, 1_000_000] {
            assert_eq!(n - audit_offset(n), n.min(96));
        }
        for mask in 0..32 {
            let omitted =
                omit_initial_ledger((mask & 1) as f64, mask & 2, mask & 4, mask & 8, mask & 16);
            assert_eq!(omitted, u32::from(mask == 0));
        }
    }

    #[test]
    fn bootstrap_does_not_confer_method_status() {
        let method = record! {"instruction"=>"12345678","kind"=>"method"};
        let id = format!("mem_{}", "b".repeat(24));
        let row = list![method, id, false];
        let result = imports(&list![
            3,
            list![&row, &row],
            "scope",
            "env",
            0,
            "old",
            "batch"
        ]);
        assert_eq!(result.items().len(), 1);
        assert!(result[0]["status"].is("pending"));
        assert!(result[0]["visibility"].is("scoped"));
        assert!(result[0]["lesson"].none());
    }
    #[test]
    fn missing_is_not_overwritten() {
        for mask in 0..128 {
            let fields = additions(mask);
            assert_eq!(fields["methodHistory"].missing(), mask & 16 == 0);
            assert_eq!(fields["adaptive"].missing(), mask & 6 != 4);
            assert_eq!(fields["recallStrategy"].missing(), mask & 2 == 0);
        }
        assert_eq!(memory_format(5.25, 1), 0);
        assert_eq!(memory_format(5., 1), 5);
        assert_eq!(memory_format(5., 0), 1);
        assert_eq!(migration_plan(5, 5, 1, 1), 33);
        assert_eq!(migration_plan(0, 3, 0, 1), 46);
        assert_eq!(migration_plan(6, 6, 0, 1), 16);
    }
    #[test]
    fn legacy_history_never_invents_a_body_or_evidence() {
        let e = record! {"type"=>"lesson","superseded"=>record!{"version"=>1}};
        let mut x = list![2, e, 2, false, "a".repeat(479), "a".repeat(210), "", 10];
        let row = partial(&x);
        assert_eq!(row["instruction"].units(), 240);
        assert_eq!(row["applicability"].units(), 160);
        assert_eq!(row["lesson"], V::Null);
        assert_eq!(row["evidenceHash"], V::Null);
        if let V::Array(a) = &mut x {
            a[3] = V::Bool(true)
        }
        assert_eq!(partial(&x), V::Null);
        assert_eq!(legacy_audit(2, 1, 1, 1), 0);
    }
}

pub(crate) fn import_guard(root: bool, lessons: bool, known: bool) -> V {
    if !root || !lessons {
        record! {"ok"=>false,"code"=>"unreadable_source"}
    } else if known {
        record! {"ok"=>true,"added"=>0,"skipped"=>"already_imported"}
    } else {
        V::Null
    }
}
// Numeric record framing avoids re-encoding empty collections on every
// read. -1 means absent (an old optional table), -2 means malformed.
#[unsafe(no_mangle)]
pub extern "C" fn table_checks(
    entries: i32,
    receipts: i32,
    mid: i32,
    facts: i32,
    requests: i32,
    materials: i32,
    checks: i32,
    strategy: i32,
    history: i32,
    adaptive: i32,
    corrections: i32,
    routes: i32,
    days: i32,
    usage: i32,
    fields: i32,
    boolean: u32,
) -> u32 {
    let mut valid = if fields == 1 && boolean != 0 {
        1u32 << 14
    } else {
        0
    };
    const LIMITS: [i32; 14] = [
        i32::MAX,
        256,
        256,
        256,
        REQUEST_WINDOW,
        64,
        128,
        i32::MAX,
        i32::MAX,
        i32::MAX,
        64,
        16,
        31,
        128,
    ];
    for (i, n) in [
        entries,
        receipts,
        mid,
        facts,
        requests,
        materials,
        checks,
        strategy,
        history,
        adaptive,
        corrections,
        routes,
        days,
        usage,
    ]
    .into_iter()
    .enumerate()
    {
        if (0..=LIMITS[i]).contains(&n) || (n == -1 && matches!(i, 2 | 7 | 8 | 9 | 10)) {
            valid |= 1 << i
        }
    }
    valid
}
#[unsafe(no_mangle)]
pub extern "C" fn distinct_records(count: u32, distinct: u32, overlaps: u32) -> u32 {
    u32::from(count == distinct && overlaps == 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn historical_row(kind: u32, size: f64) -> u32 {
    u32::from(
        size >= 0.
            && match kind {
                0 => size <= 6144.,
                1 => size <= f64::from(REQUEST_WINDOW),
                2 => size <= 2097152.,
                _ => false,
            },
    )
}
