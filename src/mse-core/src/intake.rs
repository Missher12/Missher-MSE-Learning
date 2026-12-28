//! Durable correction intake. The caller supplies only messages attributed
//! to the current user, pre-separated native context and opaque digests.
//! A candidate binds to one original turn, never a newer session default.
use crate::{
    jobs::ask,
    materials,
    wire::{self, V, list, record},
};
const HASH: i32 = 1;
const SNAPSHOT: i32 = 2;
const CLOCK: i32 = 3;
const DAY: i32 = 4;
const SOURCE: i32 = 5;
const EVENTS: i32 = 6;
const CANCEL: i32 = 7;
const CONTEXT_ITEMS: usize = 4;
const ITEM: usize = 512;
const TOTAL: usize = 1536;
const SESSION_LIMIT: usize = 60;
const SCAN: usize = 20480;
const BYTES: usize = 24 * 1024 * 1024;
fn clean(text: &V, context: bool) -> V {
    let mut units = text.text().unwrap_or_default().to_vec();
    for c in &mut units {
        if (*c < 32 || *c == 127) && !(context && matches!(*c, 9 | 10 | 13)) {
            *c = 32
        }
    }
    V::Text(units)
}
fn cut(text: &V, bound: usize) -> V {
    text.prefix(usize::MAX, bound, usize::MAX)
}
fn prepare(x: &V) -> V {
    let work = x["work"].yes();
    let text = cut(&clean(&x["text"], false).trim(), TOTAL);
    if text.units() == 0 {
        return V::Null;
    }
    let brief = if work || x["brief"].none() {
        V::Null
    } else {
        cut(&clean(&x["brief"], false), 768)
    };
    let mut context = vec![];
    let mut reasons = vec![];
    if !work {
        reasons.extend(
            x["skip"]
                .items()
                .iter()
                .filter(|s| (1..=64).contains(&s.units()))
                .take(4)
                .cloned(),
        );
        let mut size = 0;
        for item in x["context"].items().iter().take(CONTEXT_ITEMS + 2) {
            if context.len() >= CONTEXT_ITEMS {
                reasons.push("context_overflow".into());
                continue;
            }
            let body = clean(&item["text"], true).trim();
            let role = &item["role"];
            if !role.any(&["user", "assistant"]) || body.units() == 0 {
                reasons.push("context_invalid".into());
                continue;
            }
            if body.units() > ITEM {
                reasons.push("context_too_long".into());
                continue;
            }
            if size + body.units() > TOTAL {
                reasons.push("context_total_exceeded".into());
                continue;
            }
            size += body.units();
            context.push(record!{"role"=>role,"turn"=>if item["turn"].integer().is_some(){&item["turn"]}else{&V::Null},
                 "text"=>body,"source"=>if item["source"].is("events"){"events"}else{"messages"}})
        }
    }
    let mut omitted = vec![];
    for (i, s) in reasons.iter().enumerate() {
        if reasons[..i].contains(s) {
            continue;
        }
        if !omitted.is_empty() {
            omitted.push(44)
        }
        omitted.extend_from_slice(s.text().unwrap_or_default())
    }
    let cwd = if x["cwd"].text().is_some() {
        cut(&x["cwd"], 512)
    } else {
        V::Null
    };
    record! {"text"=>text,"brief"=>brief,"context"=>context,"omitted"=>cut(&V::Text(omitted),160),"cwd"=>cwd,"work"=>work}
}
async fn enqueue(x: &V) -> V {
    let p = &x["prepared"];
    let session = &x["sessionId"];
    let turn = &x["turnId"];
    let key = ask(
        HASH,
        list!["correction-candidate", session, turn, &x["normalized"]],
    )
    .await;
    let rows = x["rows"].items();
    if rows
        .iter()
        .any(|r| r["id"] == key || (&r["sessionId"] == session && &r["turnId"] == turn))
    {
        return record! {"result"=>record!{"ok"=>true,"duplicate"=>true,"id"=>key}};
    }
    let work = p["work"].yes();
    let frozen = if work {
        record! {"snapshot"=>V::Null,"reason"=>"temporary_scope"}
    } else {
        ask(SNAPSHOT, p["text"].clone()).await
    };
    let mut row = record! {"id"=>&key,"sessionId"=>session,"turnId"=>cut(turn,64),"at"=>ask(CLOCK,V::Null).await,
    "day"=>ask(DAY,V::Null).await,"userText"=>&p["text"],"assistantBrief"=>&p["brief"]};
    if !p["context"].items().is_empty() {
        row.set("context", &p["context"])
    }
    if p["omitted"].units() > 0 {
        row.set("contextOmitted", &p["omitted"])
    }
    row.set("cwd", &p["cwd"]);
    row.set("contentDigest", ask(HASH, p["text"].clone()).await);
    row.set("status", if work { "ignored" } else { "pending" });
    row.set("reason", &frozen["reason"]);
    row.set("ticket", V::Null);
    row.set("entryIds", list![]);
    if work {
        row.set("decisions",list![record!{"durability"=>"one_off","scope"=>"project","basis"=>"structured_work_order",
        "result"=>"ignored","reason"=>"temporary_scope"}])
    }
    row.set("revision", &frozen["snapshot"]);
    record! {"result"=>record!{"ok"=>true,"id"=>key},"row"=>row,"shift"=>rows.len()>SESSION_LIMIT}
}
fn pending(c: &V) -> bool {
    c["status"].is("pending") && c["ticket"] == V::Null
}
fn missing(x: &V) -> V {
    let mut rows: Vec<&V> = x["rows"]
        .items()
        .iter()
        .filter(|r| {
            pending(r)
                && r["sourceRoute"].none()
                && !x["registered"].items().contains(&r["sessionId"])
                && !r["skipped"].yes()
        })
        .collect();
    rows.sort_by(|a, b| {
        a["at"]
            .num()
            .partial_cmp(&b["at"].num())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let Some(first) = rows.first() else {
        return list![];
    };
    let session = &first["sessionId"];
    if session.missing() {
        return list![];
    }
    V::Array(rows.iter().filter(|r|r["sessionId"]==*session)
        .map(|r|record!{"id"=>&r["id"],"sessionId"=>session,"turnId"=>&r["turnId"],"cwd"=>&r["cwd"]}).collect())
}
fn bounded(route: &V) -> bool {
    route["provider"].bounded(32)
        && route["model"].bounded(64)
        && route["reasoningEffort"].bounded(16)
}
fn normalize(rows: &V) -> V {
    if !(1..=SESSION_LIMIT).contains(&rows.items().len()) {
        return record! {"ok"=>false,"code"=>"invalid_source_routes"};
    }
    let mut result = vec![];
    for row in rows.items() {
        let route = materials::observed(&row["sessionId"], &row["route"]);
        if route.none() || !bounded(&row["route"]) {
            return record! {"ok"=>false,"code"=>"invalid_source_route"};
        }
        result.push(
            record! {"id"=>&row["id"],"sessionId"=>&row["sessionId"],"turnId"=>&row["turnId"],
            "cwd"=>&row["cwd"],"route"=>&route["route"]},
        )
    }
    V::Array(result)
}
async fn store(x: &V) -> V {
    if x["direct"].yes() {
        return record! {"result"=>record!{"ok"=>true,"skipped"=>"explicit_route_available"}};
    }
    let mut changes = vec![];
    let mut seen = vec![];
    for r in x["records"].items() {
        let Some((i, c)) = x["rows"]
            .items()
            .iter()
            .enumerate()
            .find(|(_, c)| c["id"] == r["id"])
        else {
            continue;
        };
        if !["sessionId", "turnId", "cwd"].iter().all(|&k| c[k] == r[k])
            || !pending(c)
            || !ask(SOURCE, c["sessionId"].clone()).await.yes()
            || !c["sourceRoute"].none()
            || seen.contains(&i)
            || x["registered"].items().contains(&c["sessionId"])
        {
            continue;
        }
        changes.push(list![i, &r["route"]]);
        seen.push(i);
    }
    record! {"result"=>record!{"ok"=>true,"recorded"=>changes.len()},"changes"=>changes}
}
#[derive(Default)]
struct Turn {
    number: i64,
    candidates: Vec<usize>,
    starts: usize,
    steps: usize,
    ends: usize,
    open: bool,
    message: bool,
    completed: bool,
    route: Option<V>,
}
fn header(e: &V) -> Option<V> {
    let r = &e["config"];
    (e["reason"].any(&["initial","resume","change","series"])&&bounded(r)).then(||
      record!{"provider"=>&r["provider"],"model"=>&r["model"],"reasoningEffort"=>&r["reasoningEffort"]})
}
fn canonical(turn: &V) -> Option<i64> {
    let value = String::from_utf16(turn.text()?).ok()?;
    let n = value.parse::<i64>().ok()?;
    (n.unsigned_abs() <= 9_007_199_254_740_991 && n.to_string() == value).then_some(n)
}
/// The first assistant message is authoritative only if exactly one first
/// step was observed and the turn completed. A malformed header revokes the
/// prior route, even when a later message happens to use that prior model.
async fn inspect(x: &V) -> Option<V> {
    let Some(seq) = x["seq"].integer() else {
        return Some(list![]);
    };
    if !(1..=SESSION_LIMIT).contains(&x["turns"].items().len()) {
        return Some(list![]);
    }
    let mut turns: Vec<Turn> = vec![];
    for (id, label) in x["turns"].items().iter().enumerate() {
        let Some(n) = canonical(label) else { continue };
        if let Some(t) = turns.iter_mut().find(|r| r.number == n) {
            t.candidates.push(id)
        } else {
            turns.push(Turn {
                number: n,
                candidates: vec![id],
                ..Turn::default()
            })
        }
    }
    if turns.is_empty() {
        return Some(list![]);
    }
    let mut route = None;
    let mut active = None;
    let limit = seq.clamp(0, SCAN as i64) as usize;
    for start in (0..limit).step_by(256) {
        let n = 256.min(limit - start);
        let page = ask(EVENTS, list![start, n]).await;
        if page.items().len() != n {
            return None;
        }
        for e in page.items() {
            let kind = &e["type"];
            if kind.is("request/header") {
                route = header(e);
                continue;
            }
            let Some(num) = e["turn"].integer() else {
                continue;
            };
            let state = turns.iter_mut().find(|t| t.number == num);
            if kind.is("turn/start") {
                active = Some(num);
                if let Some(t) = state {
                    t.starts += 1
                }
                continue;
            }
            if active != Some(num) {
                continue;
            }
            if kind.is("turn/end") {
                if let Some(t) = state {
                    t.ends += 1;
                    t.completed = e["completed"].yes();
                    t.open = false
                }
                active = None;
                continue;
            }
            let Some(t) = state else { continue };
            if e["step"].integer() != Some(1) {
                continue;
            }
            if kind.is("step/start") {
                t.steps += 1;
                if t.steps == 1 {
                    t.open = true
                }
            } else if t.open && kind.any(&["assistant/message", "assistant/attempt"]) {
                t.open = false;
                let src = &e["source"];
                t.message = kind.is("assistant/message")
                    && !e["interrupted"].yes()
                    && src["kind"].is("model");
                t.route = route
                    .as_ref()
                    .filter(|r| src["provider"] == r["provider"] && src["model"] == r["model"])
                    .cloned()
            }
        }
    }
    ask(CANCEL, V::Null).await;
    let mut recovered = vec![];
    for state in turns {
        if state.starts != 1
            || state.steps != 1
            || state.ends != 1
            || !state.completed
            || !state.message
        {
            continue;
        }
        if let Some(route) = state.route {
            for i in state.candidates {
                recovered.push(list![i, &route])
            }
        }
    }
    Some(V::Array(recovered))
}
fn stat(r: &V) -> V {
    let valid = r["complete"].yes()
        && r["sizeBytes"].id().is_some_and(|n| n <= BYTES)
        && (r["eventCount"].missing() || r["eventCount"].id().is_some_and(|n| n <= SCAN))
        && r["same"].yes()
        && r["bound"].yes();
    if valid { SCAN.into() } else { V::Null }
}
pub async fn execute(x: V) -> Option<V> {
    match x["op"].id()? {
        0 => Some(enqueue(&x).await),
        1 => Some(store(&x).await),
        2 => inspect(&x).await,
        _ => None,
    }
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = &x[1];
    let result = match x[0].id()? {
        0 => prepare(r),
        1 => missing(r),
        2 => normalize(r),
        3 => stat(r),
        4 => {
            let mut order = (0..r.items().len()).collect::<Vec<usize>>();
            order.sort_by(|&a, &b| {
                r[a].num()
                    .unwrap_or(f64::NAN)
                    .partial_cmp(&r[b].num().unwrap_or(f64::NAN))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            order.last().map_or(V::Null, |&i| i.into())
        }
        5 => V::Bool((1..=SESSION_LIMIT).contains(&r.id().unwrap_or(0))),
        _ => return None,
    };
    wire::encode(&result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_header_and_turn_only() {
        let config = record! {"provider"=>"local","model"=>"offline","reasoningEffort"=>"high"};
        assert!(header(&record! {"reason"=>"initial","config"=>&config}).is_some());
        assert!(header(&record! {"reason"=>"moved","config"=>&config}).is_none());
        assert_eq!(canonical(&"01".into()), None);
        assert_eq!(canonical(&"-0".into()), None);
        assert_eq!(canonical(&"1000000000000".into()), Some(1000000000000))
    }
    #[test]
    fn context_omits_whole_evidence_and_never_cuts_a_pair() {
        let long = "😀".repeat(257);
        let x = prepare(
            &record! {"text"=>"😀".repeat(769),"context"=>list![record!{"role"=>"user","text"=>long}]},
        );
        assert_eq!(x["text"].units(), 1536);
        assert!(x["context"].items().is_empty());
        assert!(x["omitted"].is("context_too_long"))
    }
    #[test]
    fn binding_scope_checks_cover_both_byte_and_event_limits() {
        let mut r = record! {"complete"=>true,"sizeBytes"=>BYTES,"eventCount"=>SCAN,"same"=>true,"bound"=>true};
        assert_eq!(stat(&r), SCAN.into());
        r.set("eventCount", SCAN + 1);
        assert_eq!(stat(&r), V::Null);
        r.set("eventCount", 0);
        r.set("sizeBytes", BYTES + 1);
        assert_eq!(stat(&r), V::Null)
    }
}
