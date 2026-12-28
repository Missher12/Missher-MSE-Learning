//! Calendar identity is independent of receipt time. At most one bounded page
//! of raw event coordinates crosses the ABI at once. Read the body only for
//! unsummarized facts on the requested day. No Date or timezone in WASM.
use crate::{
    jobs::ask,
    wire::{V, list, record},
};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

pub fn fallback(value: &V, default: impl Into<V>) -> V {
    if value.none() {
        default.into()
    } else {
        value.clone()
    }
}
pub fn string(value: &V) -> V {
    if value.text().is_some() {
        value.clone()
    } else {
        V::Null
    }
}
pub fn present(value: &V) -> V {
    if value.units() > 0 {
        value.clone()
    } else {
        V::Null
    }
}
pub fn concat(parts: &[&V]) -> V {
    let mut text = Vec::new();
    for part in parts {
        match part {
            V::Text(s) => text.extend_from_slice(s),
            V::Num(n) => text.extend(
                if *n == 0. {
                    String::from("0")
                } else {
                    n.to_string()
                }
                .encode_utf16(),
            ),
            V::Null => text.extend("null".encode_utf16()),
            V::Bool(v) => text.extend(v.to_string().encode_utf16()),
            _ => text.extend("undefined".encode_utf16()),
        }
    }
    V::Text(text)
}
pub fn visibility(scope: &V, instance: &V) -> V {
    if scope == instance {
        "global"
    } else {
        "scoped"
    }
    .into()
}
#[derive(Debug)]
struct Event {
    index: usize,
    at: V,
    kind: usize,
    key: V,
}
// Both the full cursor and the metadata calendar use the same
// distinction. Digest entries and initial lessons are not new rule events.
fn entry_clock(rule: bool, lesson: bool, parent: bool) -> u32 {
    if rule {
        3
    } else if lesson && parent {
        4
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn calendar_stamp(
    kind: i32,
    native: u32,
    parent: u32,
    created: f64,
    updated: f64,
) -> f64 {
    if native != 1 {
        return f64::NAN;
    }
    let name = crate::schema::TYPES.get(kind as usize).copied();
    match entry_clock(name == Some("rule"), name == Some("lesson"), parent == 1) {
        3 => created,
        4 => updated,
        _ => f64::NAN,
    }
}

// backlog() asks whether *any* entry on the day still needs processing.
// A watermark can only distinguish the greatest clock. In key mode at most
// K keys are known. K+1 distinct entries necessarily include an unknown key.
// The full catalogue remains checked for id/sequence uniqueness. This bound
// must never be used for materializing daily facts or producing a summary.
#[unsafe(no_mangle)]
pub extern "C" fn calendar_demand(facts: i32, unproven: i32) -> i32 {
    if !(0..=1024).contains(&facts) || !(0..=1024).contains(&unproven) {
        return -1;
    }
    match facts + unproven {
        0 => 0,
        k => k + 1,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn calendar_pick(demand: i32, held: u32, at: f64, latest: f64) -> u32 {
    if !at.is_finite() {
        return 0;
    }
    match demand {
        0 if held == 0 || at > latest => 1,    // keep the maximum clock
        2..=2049 if held < demand as u32 => 2, // an exact key coordinate
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn calendar_page(days: i32, rows: i32, same_zone: u32) -> u32 {
    u32::from((0..=512).contains(&days) && (0..=4096).contains(&rows) && same_zone == 1)
}
fn event(row: &V, sync: bool) -> Option<Event> {
    let kind = row[0].id()?;
    let id = &row[2];
    let common = |tag: &str| concat(&[&V::from(tag), id]);
    let sep = V::from(":");
    let (at, key, k) = match kind {
        0 if row[5] != V::Null => (
            if row[4].finite() { &row[4] } else { &row[3] },
            common("turn:"),
            0,
        ),
        1 => {
            let who = fallback(&string(&row[4]), "anon");
            (
                &row[3],
                concat(&[&V::from("failure:"), id, &sep, &who, &sep, &row[3]]),
                1,
            )
        }
        2 if sync || row[3].finite() => (&row[3], common("check:"), 2),
        // The sync cursor has already omitted imports. Full snapshots need
        // the explicit null marker, even if an old format omitted the field.
        3 if !sync && row[8] != V::Null => return None,
        3 => match entry_clock(row[3].is("rule"), row[3].is("lesson"), row[6] != V::Null) {
            3 => (&row[4], common("correction:"), 3),
            4 => (
                &row[5],
                concat(&[&V::from("revision:"), id, &sep, &row[7], &sep, &row[5]]),
                4,
            ),
            _ => return None,
        },
        _ => return None,
    };
    Some(Event {
        index: row[1].id()?,
        at: at.clone(),
        key,
        kind: k,
    })
}
fn project(e: &Event, r: &V, instance: &V) -> V {
    let session = present(&r["session"]);
    let mut f = record! {"key"=>&e.key,"at"=>&e.at,"kind"=>["turn","failure","check","correction","revision"][e.kind]};
    match e.kind {
        0 => {
            f.set("summary", &r["taskSummary"]);
            for k in ["outcome", "failures", "cancellations", "evidenceHash"] {
                f.set(k, &r[k])
            }
            f.set("text", &r["taskSummary"]);
            f.set("scope", V::Null);
            f.set("visibility", "global");
            f.set("temporary", r["temporary"].yes());
        }
        1 => {
            f.set("tool", &r["toolName"]);
            f.set("class", &r["failureClass"]);
            f.set("exit", &r["exitCode"]);
            f.set("message", &r["message"]);
            f.set("command", &r["command"]);
            let sp = V::from(" ");
            f.set(
                "text",
                concat(&[
                    &fallback(&r["toolName"], ""),
                    &sp,
                    &r["failureClass"],
                    &sp,
                    &fallback(&r["message"], ""),
                    &sp,
                    &fallback(&r["command"], ""),
                ]),
            );
            f.set("scope", string(&r["scope"]));
            f.set("environment", string(&r["environment"]));
            f.set("visibility", visibility(&r["scope"], instance));
            f.set("temporary", r["temporary"].yes());
            f.set("problemId", &r["id"]);
            f.set("capsuleId", string(&r["capsuleId"]));
            f.set("lessonId", r["lessonId"].maybe());
        }
        2 => {
            let passed = r["passed"].yes();
            f.set("passed", passed);
            f.set(
                "text",
                concat(&[
                    &V::from("checker "),
                    &r["checkId"],
                    &V::from(if passed { ": passed" } else { ": failed" }),
                ]),
            );
            let bound = &r["bound"];
            f.set(
                "scope",
                if bound.none() {
                    &V::Null
                } else {
                    &bound["originScope"]
                },
            );
            f.set(
                "environment",
                if bound.none() {
                    &V::Null
                } else {
                    &bound["originEnvironment"]
                },
            );
            f.set(
                "visibility",
                if bound["visibility"].is("scoped") {
                    "scoped"
                } else {
                    "global"
                },
            );
            f.set("temporary", false);
            f.set("entryId", r["entryId"].maybe());
            f.set("entryVersion", r["entryVersion"].maybe());
        }
        _ => {
            if e.kind == 4 {
                f.set("version", &r["version"]);
                f.set("parent", &r["parentVersion"])
            }
            f.set("text", &r["instruction"]);
            f.set("scope", &r["originScope"]);
            f.set("environment", &r["originEnvironment"]);
            f.set("visibility", &r["visibility"]);
            f.set("temporary", r["temporary"].yes());
            f.set("entryId", &r["id"]);
            f.set("entryVersion", &r["version"]);
            f.set("entryStatus", &r["status"]);
        }
    }
    f.set("sessionId", session);
    f
}
struct Row<'a> {
    keys: BTreeSet<&'a [u16]>,
    through: f64,
}
fn ledger(r: &V) -> Row<'_> {
    Row {
        keys: r["factKeys"]
            .items()
            .iter()
            .chain(r["unprovenKeys"].items())
            .filter_map(V::text)
            .collect(),
        through: r["throughAt"].num().unwrap_or(0.),
    }
}
impl Row<'_> {
    fn pending(&self, e: &Event, use_watermark: bool) -> bool {
        let at = e.at.num().unwrap_or(0.);
        if self.keys.is_empty() && use_watermark {
            at > self.through
        } else {
            at > 0. && !self.keys.contains(e.key.text().unwrap_or_default())
        }
    }
}
async fn page(sync: bool) -> Option<(Vec<Event>, V)> {
    let data = ask(30, V::Null).await;
    if data.none() {
        return None;
    }
    let items: Vec<_> = data
        .items()
        .iter()
        .filter_map(|row| event(row, sync))
        .collect();
    let days = if items.is_empty() {
        V::Null
    } else {
        ask(
            31,
            items
                .iter()
                .map(|e| e.at.clone())
                .collect::<Vec<_>>()
                .into(),
        )
        .await
    };
    Some((items, days))
}
pub async fn waiting(x: &V, only_probe: bool) -> V {
    let row = &x["processed"];
    let ledger = ledger(row);
    let mut picked = Vec::new();
    while let Some((items, days)) = page(false).await {
        for (i, e) in items.into_iter().enumerate() {
            if days[i] == x["day"] && ledger.pending(&e, row["status"].is("summarized")) {
                if only_probe {
                    return V::Bool(true);
                }
                picked.push(e);
            }
        }
    }
    if only_probe {
        return V::Bool(false);
    }
    picked.sort_by(|a, b| {
        a.at.num()
            .partial_cmp(&b.at.num())
            .unwrap_or(Ordering::Equal)
            .then(a.key.text().cmp(&b.key.text()))
    });
    let mut facts = Vec::with_capacity(picked.len());
    for chunk in picked.chunks(64) {
        let full = ask(
            32,
            chunk
                .iter()
                .map(|e| list![e.kind, e.index])
                .collect::<Vec<_>>()
                .into(),
        )
        .await;
        for (i, e) in chunk.iter().enumerate() {
            facts.push(project(e, &full[i], &x["instance"]));
        }
    }
    V::from(facts)
}
pub async fn backlog(x: &V) -> V {
    let mut pending = BTreeSet::new();
    let mut rows = BTreeMap::new();
    // A large 31-day ledger need not be cloned into a single JS/WASM frame.
    // Only ask for the rows of earlier days with a real settled event.
    while let Some((items, days)) = page(true).await {
        for (i, e) in items.into_iter().enumerate() {
            let d = &days[i];
            if d.text() >= x["today"].text() || x["backlog"].items().contains(d) {
                continue;
            }
            let key = d.text().unwrap_or_default();
            if pending.contains(key) {
                continue;
            }
            let Some((idx, _)) = x["days"]
                .items()
                .iter()
                .enumerate()
                .rev()
                .find(|(_, r)| r["day"] == *d)
            else {
                if e.at.num().unwrap_or_default() > 0. {
                    pending.insert(key.to_vec());
                }
                continue;
            };
            if !rows.contains_key(key) {
                let row = ask(33, V::from(idx)).await;
                let keys: BTreeSet<Vec<u16>> =
                    ledger(&row).keys.iter().map(|t| t.to_vec()).collect();
                rows.insert(key.to_vec(), keys);
            }
            let set = &rows[key];
            if if set.is_empty() {
                e.at.num().unwrap_or(0.) > x["days"][idx]["throughAt"].num().unwrap_or(0.)
            } else {
                !set.contains(e.key.text().unwrap_or_default())
            } {
                pending.insert(key.to_vec());
            }
        }
    }
    V::from(pending.into_iter().map(V::Text).collect::<Vec<_>>())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metadata_and_full_backlog_use_the_same_event_clock() {
        for (i, name) in crate::schema::TYPES.iter().enumerate() {
            for parent in [V::Null, 0.into(), 3.into()] {
                for a in [-1., 0., 1., 19.] {
                    for b in [-1., 0., 2., 31.] {
                        let row = list![3, 9, "mem_deadbeef", *name, a, b, &parent, 3, V::Null];
                        let full = event(&row, true).and_then(|e| e.at.num());
                        let stamp = calendar_stamp(i as i32, 1, (parent != V::Null) as u32, a, b);
                        assert_eq!(stamp.is_finite().then_some(stamp), full);
                        assert!(calendar_stamp(i as i32, 0, 1, a, b).is_nan());
                    }
                }
            }
        }
        assert!(calendar_stamp(-1, 1, 1, 1., 2.).is_nan());
    }

    #[test]
    fn compressed_and_full_calendars_agree_for_every_small_set_and_watermark() {
        let times = [-5., 0., 11., 4., 17., 3., 4., 2.];
        for n in 0..=times.len() {
            for mask in 0u32..(1 << times.len()) {
                let k = mask.count_ones() as i32;
                let demand = calendar_demand(k / 2, k - k / 2);
                let mut selected = vec![];
                let mut latest = f64::NEG_INFINITY;
                for (i, &at) in times[..n].iter().enumerate() {
                    let pick = calendar_pick(demand, selected.len() as u32, at, latest);
                    if pick == 0 {
                        continue;
                    }
                    if pick == 1 {
                        selected.clear();
                        latest = at;
                    }
                    selected.push(i);
                }
                for watermark in [-7., -1., 0., 3., 5., 17., 21.] {
                    let pending = |i: usize| {
                        if k == 0 {
                            times[i] > watermark
                        } else {
                            mask & (1 << i) == 0
                        }
                    };
                    assert_eq!((0..n).any(pending), selected.iter().copied().any(pending));
                }
            }
        }
        assert_eq!(calendar_demand(1024, 1024), 2049);
        assert_eq!(calendar_demand(1025, 1), -1);
        assert_eq!(calendar_demand(-1, 0), -1);
        assert_eq!(calendar_pick(2049, 2048, 1., 0.), 2);
        assert_eq!(calendar_pick(2049, 2049, 1., 0.), 0);
        assert_eq!(calendar_pick(0, 1, 1., 2.), 0);
        assert_eq!(calendar_page(512, 4096, 1), 1);
        assert_eq!(calendar_page(513, 4096, 1), 0);
        assert_eq!(calendar_page(1, 4097, 1), 0);
        assert_eq!(calendar_page(1, 1, 0), 0);
    }
    #[test]
    fn settlement_is_the_turn_clock() {
        let f = event(&list![0, 0, "a", 10, 33, "done"], false).unwrap();
        assert_eq!(f.at, V::from(33));
        assert!(event(&list![0, 0, "a", 10, 33, V::Null], false).is_none());
        assert!(
            event(
                &list![3, 0, "x", "lesson", 4, 8, V::Null, 1, V::Null],
                false
            )
            .is_none()
        );
        assert!(event(&list![3, 0, "x", "rule", 4, 8, 1, 2, "batch"], false).is_none());
    }
    #[test]
    fn identical_timestamps_are_not_duplicate_keys() {
        let row =
            record! {"throughAt"=>50,"factKeys"=>list!["turn:a"],"unprovenKeys"=>list!["turn:b"]};
        let ledger = ledger(&row);
        for (s, pending) in [("a", false), ("b", false), ("c", true)] {
            assert_eq!(
                ledger.pending(
                    &event(&list![0, 0, s, 10, 33, "done"], false).unwrap(),
                    true
                ),
                pending
            );
        }
        let failed = event(&list![1, 1, "b", 10, V::Null], false).unwrap();
        assert!(failed.key.is("failure:b:anon:10"));
    }
}
