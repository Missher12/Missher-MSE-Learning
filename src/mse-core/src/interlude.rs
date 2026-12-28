//! A mid-turn offer is provisional until the host supplies both causal
//! sequence numbers. Closed classifications carry no user or tool output.
use crate::{
    detection,
    jobs::ask,
    stages::{LABELS, OPERATIONS, PATTERNS, TOPICS},
    wire::{self, V, list, record},
};
const TOKENS: &str = "dsh-memory-estimated-tokens-v1";
const CONFIG: &str = r"^(?:package\.json|[jt]sconfig(?:\.[a-z0-9_-]+)?\.json|(?:[a-z0-9_-]+\.)?config\.(?:[cm]?[jt]s|json|ya?ml|toml))$";
const STYLE: &str = r"\.(?:css|scss|sass|less|[jt]sx?|vue|svelte|astro|html)$";
fn strings<'a>(rows: impl Iterator<Item = &'a str>) -> V {
    V::Array(rows.map(V::from).collect())
}
fn spec() -> V {
    record! {"failures"=>strings(LABELS.iter().map(|r|r.0)),"operations"=>strings(OPERATIONS.iter().map(|r|r.0)),
    "patterns"=>strings(PATTERNS.iter().map(|r|r.1)),"config"=>CONFIG,"style"=>STYLE,
    "stages"=>V::Array(TOPICS.iter().map(|&(key,todo,change,prompt)|record!{"key"=>key,"todo"=>todo,"change"=>change,"prompt"=>prompt}).collect())}
}
pub fn label(c: &V) -> Option<&'static str> {
    LABELS
        .iter()
        .find_map(|&(k, t)| c.is(k).then_some(t))
        .or_else(|| {
            OPERATIONS
                .iter()
                .find_map(|&(_, k, t, _)| c.is(k).then_some(t))
        })
}
fn failure(code: &V, redact: bool, matches: &V) -> V {
    if redact || !code.any(&["tool_nonzero_exit", "tool_error_flag", "tool_timeout"]) {
        return V::Null;
    }
    let known = PATTERNS
        .iter()
        .enumerate()
        .find_map(|(i, r)| matches[i].yes().then_some(r.0));
    let category = V::from(known.unwrap_or(if code.is("tool_timeout") {
        "tool_timeout"
    } else if code.is("tool_error_flag") {
        "tool_error"
    } else {
        "nonzero_exit"
    }));
    record! {"category"=>&category,"label"=>label(&category).unwrap_or("")}
}
fn operation(id: &V, features: &V) -> V {
    for &(known, category, text, values) in OPERATIONS {
        if id.is(known) && features.items().iter().any(|f| f.any(values)) {
            return record! {"category"=>category,"label"=>text};
        }
    }
    V::Null
}
fn append(text: &mut Vec<u16>, word: &[u16]) {
    if !text.is_empty() && text.len() < 256 {
        text.push(32)
    }
    text.extend(word.iter().take(256 - text.len()))
}
fn prompt(l: &V, c: &V) -> V {
    let mut text = vec![];
    for (i, t) in l
        .items()
        .iter()
        .enumerate()
        .filter(|(i, t)| t.units() != 0 && !l.items()[..*i].contains(*t))
        .take(8)
    {
        let _ = i;
        append(&mut text, t.text().unwrap_or_default());
    }
    let mut categories = vec![];
    for x in c.items() {
        if !categories.contains(&x)
            && let Some(word) = label(x)
        {
            append(&mut text, &word.encode_utf16().collect::<Vec<_>>());
            categories.push(x);
            if categories.len() == 5 {
                break;
            }
        }
    }
    V::Text(text)
}
fn plan(text: &V, lower: &V, matched: &V) -> V {
    if !(4..=160).contains(&text.units()) {
        return V::Null;
    }
    if let Some((i, _)) = TOPICS.iter().enumerate().find(|(i, _)| matched[*i].yes()) {
        let mut phrase = text.text().unwrap_or_default().to_vec();
        phrase.push(32);
        phrase.extend(TOPICS[i].3.encode_utf16());
        record! {"key"=>TOPICS[i].0,"prompt"=>V::Text(phrase)}
    } else {
        let mut key = "todo:".encode_utf16().collect::<Vec<_>>();
        key.extend(lower.text().unwrap_or_default());
        record! {"key"=>V::Text(key),"prompt"=>text}
    }
}
fn mutation(v: &V) -> V {
    let name = &v["name"];
    if name.is("write") && v["file_path"].yes() && v["content"].yes() {
        return list!["file_path", "content"];
    }
    if name.is("edit") && v["file_path"].yes() && v["old_string"].yes() && v["new_string"].yes() {
        return list!["file_path", "new_string"];
    }
    if name.is("str_replace_editor")
        && v["path"].yes()
        && v["command"].any(&["create", "str_replace", "insert"])
    {
        let k = if v["command"].is("create") {
            "file_text"
        } else {
            "new_str"
        };
        return list!["path", if v[k].yes() { V::from(k) } else { V::Null }];
    }
    V::Null
}
fn numeric(v: &V) -> f64 {
    v.num().unwrap_or(f64::NAN)
}
fn unsigned(v: &V) -> bool {
    v.integer().is_some_and(|n| n >= 0)
}
fn within(v: f64, max: f64) -> bool {
    v >= 0. && v <= max && v.trunc() == v
}
// Scalar entry for the common synchronous lookup. Negative sentinels
// distinguish a malformed prompt from an invalid per-turn allowance.
#[unsafe(no_mangle)]
pub extern "C" fn mid_allowance(
    prompt: f64,
    unit: u32,
    limit: f64,
    default_bytes: f64,
    bytes: f64,
    tokens: f64,
    methods: f64,
    guards: f64,
) -> f64 {
    if !within(prompt, 512.) {
        return -1.;
    }
    let max = if unit == 2 { 16384. } else { 768. };
    let asked = if unit == 2 { tokens } else { bytes };
    if !within(methods, 2.) || !within(guards, 1.) || !within(asked, max) {
        return -2.;
    }
    asked
        .min(if unit == 0 { default_bytes } else { limit })
        .min(max)
}
#[unsafe(no_mangle)]
pub extern "C" fn mid_empty(max: f64, methods: f64, guards: f64) -> u32 {
    u32::from(max == 0. || (methods == 0. && guards == 0.))
}
fn bounded(q: &V) -> V {
    let methods = numeric(&q["maxMethods"]);
    let guards = numeric(&q["maxGuards"]);
    let unit = if q["unit"].is(TOKENS) {
        2
    } else if q["unit"].is("bytes") {
        1
    } else {
        0
    };
    let max = mid_allowance(
        numeric(&q["promptLength"]),
        unit,
        numeric(&q["limit"]),
        numeric(&q["defaultBytes"]),
        numeric(&q["maxBytes"]),
        numeric(&q["maxTokens"]),
        methods,
        guards,
    );
    match max {
        -1. => "invalid_prompt".into(),
        -2. => "invalid_mid_turn_budget".into(),
        _ => record! {"token"=>unit==2,"limit"=>max,"empty"=>mid_empty(max,methods,guards)!=0},
    }
}
fn measure(r: &V) -> &V {
    if r["reservation"].none() {
        r
    } else {
        &r["reservation"]
    }
}
fn reserved(r: &V) -> impl Iterator<Item = &V> {
    r["offered"].items().iter().chain(r["suppressed"].items())
}
fn slots<'a>(rows: impl Iterator<Item = &'a V>, mode: &str) -> f64 {
    rows.filter(|r| r["mode"].is(mode)).count() as f64
}
fn remainder(state: &V, engine: &V, pending: &V) -> V {
    let unit = &state["budget"]["unit"];
    if &engine["unit"] != unit {
        return V::Null;
    }
    let mut out = record! {};
    let rows = pending.items();
    let used = |key: &str| rows.iter().map(|r| numeric(&measure(r)[key])).sum::<f64>();
    let limit = numeric(&engine["limit"]);
    if unit.is(TOKENS) {
        out.set(
            "maxTokens",
            (numeric(&state["maxTokens"]).min(limit)
                - numeric(&state["usedTokens"])
                - used("contextTokens"))
            .max(0.),
        )
    } else {
        let max = 768f64
            .min(numeric(&state["maxBytes"]))
            .min(numeric(&engine["bytes"]))
            .min(limit);
        out.set(
            "maxBytes",
            (max - numeric(&state["usedBytes"]) - used("bytes")).max(0.),
        )
    }
    let mut reserved_offers = state["offered"].items().to_vec();
    let spent = |mode| slots(rows.iter().flat_map(reserved), mode);
    out.set(
        "maxMethods",
        (2. - numeric(&state["methodCount"]) - spent("method")).max(0.),
    );
    out.set(
        "maxGuards",
        (1. - numeric(&state["guardCount"]) - spent("guard")).max(0.),
    );
    reserved_offers.extend(rows.iter().flat_map(reserved).cloned());
    out.set("excludeOffers", reserved_offers);
    out
}
fn fits(selection: &V, budget: &V, bytes: &V) -> bool {
    let limit = measure(selection);
    let allowed = if budget["maxTokens"].missing() {
        numeric(&limit["bytes"]) <= numeric(&budget["maxBytes"])
    } else {
        selection["contextTokens"].integer().is_some()
            && numeric(&limit["contextTokens"]) <= numeric(&budget["maxTokens"])
    };
    selection["ok"].yes()
        && !budget.none()
        && !selection["offered"].items().is_empty()
        && &selection["bytes"] == bytes
        && allowed
        && slots(reserved(selection), "method") <= numeric(&budget["maxMethods"])
        && slots(selection["offered"].items().iter(), "guard") <= numeric(&budget["maxGuards"])
        && !reserved(selection).any(|o| {
            budget["excludeOffers"]
                .items()
                .iter()
                .any(|r| detection::edition(o, r))
        })
}
fn consume(x: &V, s: &V) -> V {
    let mut patch = record! {};
    if x["budget"]["unit"].is(TOKENS) {
        patch.set(
            "usedTokens",
            numeric(&x["usedTokens"]) + numeric(&measure(s)["contextTokens"]),
        )
    } else {
        patch.set(
            "usedBytes",
            numeric(&x["usedBytes"]) + numeric(&measure(s)["bytes"]),
        )
    }
    patch.set(
        "methodCount",
        numeric(&x["methodCount"]) + slots(reserved(s), "method"),
    );
    patch.set(
        "guardCount",
        numeric(&x["guardCount"]) + slots(s["offered"].items().iter(), "guard"),
    );
    let mut offers = x["offered"].items().to_vec();
    offers.extend(reserved(s).cloned());
    patch.set("offered", offers);
    patch
}
fn operation_event(x: &V) -> V {
    let signal = record! {"category"=>&x["category"]};
    let mut pending = x["pending"].items().to_vec();
    if x["kind"].is("failure") {
        if x["scheduled"].yes() || x["callId"] != x["pendingId"] {
            return V::Null;
        }
        pending.insert(0, signal);
        pending.truncate(5);
        return record! {"failure"=>true,"pending"=>pending};
    }
    if x["seen"].yes() || x["triggered"].yes() {
        return V::Null;
    }
    let count = (x["count"].id().unwrap_or(0) + 1).min(16);
    if count >= 2 {
        pending.push(signal);
        pending.truncate(5)
    }
    record! {"failure"=>false,"count"=>count,"trim"=>x["events"].id().is_some_and(|i|i>=16),
    "trigger"=>count>=2,"pending"=>pending}
}
fn input(x: &V) -> bool {
    x["n"].id().is_some_and(|n| (1..=3).contains(&n))
        && x["step"].integer().is_some_and(|n| n >= 1)
        && unsigned(&x["messageSeq"])
        && x["promptSeq"].integer().is_some()
        && numeric(&x["promptSeq"]) > numeric(&x["messageSeq"])
        && x["promptHash"].hex()
        && unsigned(&x["bytes"])
        && (x["contextTokens"].missing() || unsigned(&x["contextTokens"]))
}
#[unsafe(no_mangle)]
pub extern "C" fn mid_closed(settled: u32, outcome: u32) -> u32 {
    u32::from(settled != 0 || outcome != 0)
}
fn ended(status: &V) -> bool {
    mid_closed(
        status["receipts"].items().iter().any(V::yes) as u32,
        status["facts"].items().iter().any(|v| !v.none()) as u32,
    ) != 0
}
const CLOCK: i32 = 1;
const CLAIM: i32 = 2;
const VERSION: i32 = 3;
const PUSH: i32 = 4;
const CREDIT: i32 = 5;
async fn inject(x: &V) -> Option<V> {
    let status = ask(CLAIM, V::Null).await;
    let id = &x["receiptId"];
    if status["duplicate"].yes() {
        return Some(record! {"ok"=>true,"duplicate"=>true,"injected"=>0,"receiptId"=>id});
    }
    if ended(&status) {
        return Some(record! {"ok"=>false,"injected"=>0});
    }
    let offered = x["offered"].array()?;
    let mut verified = vec![];
    for (i, o) in offered.iter().enumerate() {
        let snapshot = ask(VERSION, i.into()).await;
        if !o["mode"].any(&["method", "guard"])
            || snapshot.none()
            || snapshot["status"].is("retired")
            || !detection::edition(o, &snapshot)
        {
            return Some(record! {"rollback"=>true,"result"=>record!{"ok"=>false,"injected"=>0}});
        }
        verified.push(record! {"id"=>&o["id"],"version"=>&o["version"],"mode"=>&o["mode"]});
    }
    let mut row = record! {"id"=>id,"turnKey"=>&x["turnKey"],"at"=>ask(CLOCK,V::Null).await,
    "step"=>&x["step"],"messageSeq"=>&x["messageSeq"],"promptSeq"=>&x["promptSeq"],"promptHash"=>&x["promptHash"],"bytes"=>&x["bytes"]};
    let budget = &x["budget"];
    if !budget.none() {
        row.set("budgetUnit", &budget["unit"]);
        row.set("budgetLimit", &budget["limit"]);
        if budget["unit"].is(TOKENS) && !x["contextTokens"].missing() {
            row.set("contextTokens", &x["contextTokens"])
        }
    }
    row.set("offered", verified);
    let trim = status["length"]
        .id()?
        .saturating_add(1)
        .saturating_sub(x["limit"].id()?);
    ask(PUSH, list![row, trim]).await;
    for (i, o) in offered.iter().enumerate() {
        let at = ask(CLOCK, V::Null).await;
        let stats = if o["mode"].is("guard") {
            V::Null
        } else {
            ask(CLOCK, V::Null).await
        };
        ask(CREDIT, list![i, at, stats, 1]).await;
    }
    Some(record! {"ok"=>true,"injected"=>offered.len(),"receiptId"=>id})
}
pub async fn execute(x: V) -> Option<V> {
    inject(&x).await
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let (a, b, c) = (&x[1], &x[2], &x[3]);
    let out = match x[0].id()? {
        0 => spec(),
        1 => failure(a, b.yes(), c),
        2 => operation(a, b),
        3 => prompt(a, b),
        4 => plan(a, b, c),
        5 => mutation(a),
        6 => {
            if a.yes() {
                list![TOPICS.len() - 1]
            } else if !b.yes() {
                list![]
            } else {
                V::Array(
                    (0..TOPICS.len() - 1)
                        .filter_map(|i| c[i].yes().then(|| V::from(i)))
                        .collect(),
                )
            }
        }
        7 => V::Bool(a.bounded(160)),
        8 => bounded(a),
        9 => input(a).into(),
        10 => ended(a).into(),
        11 => remainder(a, b, c),
        12 => fits(a, b, c).into(),
        13 => consume(a, b),
        14 => operation_event(a),
        15 => V::Bool(a.integer().is_some() && b.id().is_some_and(|n| n < 8)),
        16 => V::Bool(!a.yes() && b.id().is_some_and(|n| n < 16)),
        17 => V::Bool(
            !a.none()
                && (b.yes()
                    || a["maxTokens"].num().or_else(|| a["maxBytes"].num()) != Some(0.)
                        && (a["maxMethods"].id() != Some(0) || a["maxGuards"].id() != Some(0))),
        ),
        18 => V::Bool(a.any(&["tool_nonzero_exit", "tool_error_flag", "tool_timeout"])),
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reserve_suppressed_bytes_and_slots() {
        let s = record! {"budget"=>V::Null,"maxBytes"=>768,"usedBytes"=>25,"offered"=>list![],"methodCount"=>0,"guardCount"=>0};
        let engine = record! {"bytes"=>768};
        let withheld = record! {"id"=>"x","version"=>2,"mode"=>"method"};
        let pending =
            list![record! {"reservation"=>record!{"bytes"=>83},"suppressed"=>list![&withheld]}];
        let b = remainder(&s, &engine, &pending);
        assert_eq!(b["maxBytes"].id(), Some(660));
        assert_eq!(b["maxMethods"].id(), Some(1));
        assert!(!fits(
            &record! {"ok"=>true,"bytes"=>15,"offered"=>list![&withheld]},
            &b,
            &15.into()
        ))
    }
    #[test]
    fn trigger_requires_two_distinct_calls_and_one_unspent_category() {
        let mut input = record! {"kind"=>"operation","events"=>1,"count"=>1};
        assert!(operation_event(&input)["trigger"].yes());
        input.set("seen", true);
        assert_eq!(operation_event(&input), V::Null)
    }
}
