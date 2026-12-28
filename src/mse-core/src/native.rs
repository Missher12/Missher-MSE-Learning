//! DSH event evidence. Never infer a pair from the last message in a
//! session. A call, its durable result and the time of the attempt are
//! distinct facts. File handles, process tokens, message bodies and paths
//! remain in the host; only bounded metadata crosses the interface.
use crate::{
    detection as det, interlude,
    jobs::ask,
    schema::{JSON, RECEIPT},
    wire::{self, V, list, record},
};
const DEVELOPER: i32 = 1;
const RECORD: i32 = 2;
const REPORT: i32 = 3;
const OFFER: i32 = 4;
const FILE: i32 = 5;
const EVENT: i32 = 6;
const FINAL: i32 = 7;
const TIME: i32 = 8;
const CONSUME: i32 = 9;
const PATH_LABEL: i32 = 10;
const PY: &str = "mse_verify_python";
const SECOND: &str = "mse_verify_python_receipt";
const PREFLIGHT: &str = "MSE_MANIFEST_PREFLIGHT";

fn text(x: &V) -> bool {
    x.text().is_some()
}
fn num(x: &V) -> f64 {
    x.num().unwrap_or(f64::NAN)
}
fn safe(x: &V) -> bool {
    x.integer().is_some()
}
fn nonnegative(x: &V) -> bool {
    x.integer().is_some_and(|n| n >= 0)
}
fn in_limit(x: &V, limit: usize) -> bool {
    x.id().is_some_and(|n| n <= limit)
}
fn content(code: &V) -> bool {
    code.any(&[JSON, RECEIPT])
}
fn same_delivery(r: &V, id: &V, error: &V) -> bool {
    r["role"].is(if r["single"].yes() { "user" } else { "tool" })
        && r["source"].is("tool")
        && &r["sourceId"] == id
        && &r["toolCallId"] == id
        && matches!(r["error"], V::Bool(_))
        && &r["error"] == error
}
fn delivery_id(r: &V) -> V {
    if (r["single"].yes() || r["role"].is("tool"))
        && r["source"].is("tool")
        && r["sourceId"] == r["toolCallId"]
    {
        r["toolCallId"].clone()
    } else {
        V::Null
    }
}
fn parent(r: &V, seq: &V) -> bool {
    r["sources"].missing()
        || r["sources"]
            .array()
            .is_some_and(|a| a.len() == 1 && &a[0] == seq)
}
fn exact(r: &V, x: &V) -> bool {
    r["type"].is("tool/result")
        && det::same(r, x, &["turn", "step"])
        && parent(r, &x["callSeq"])
        && same_delivery(&r["message"], &x["callId"], &x["error"])
}
fn attribution(x: &V) -> bool {
    let h = &x["call"];
    h["type"].is("tool/call")
        && det::same(h, x, &["callId", "turn", "step", "toolName"])
        && same_delivery(&x["message"], &x["callId"], &x["error"])
}
async fn sequence(x: &V) -> V {
    if !attribution(x) {
        return V::Null;
    }
    position(x).await
}
async fn position(x: &V) -> V {
    if !safe(&x["length"]) {
        return V::Null;
    }
    if let Some(index) = x["seq"].integer()
        && exact(&ask(EVENT, (index as f64).into()).await, x)
        && index >= 0
    {
        return confirm(x, index).await;
    }
    search(x).await
}
async fn search(x: &V) -> V {
    let end = x["length"].integer().unwrap_or(0);
    for index in ((end - 32).max(0)..end).rev() {
        let logged = ask(EVENT, (index as f64).into()).await;
        // Reference identity and persisted contents are separate native
        // observations. Re-read the latter on a reference miss.
        if logged["same"].yes() || exact(&ask(EVENT, (index as f64).into()).await, x) {
            return confirm(x, index).await;
        }
    }
    V::Null
}
async fn confirm(x: &V, index: i64) -> V {
    if index as f64 > num(&x["callSeq"]) && exact(&ask(EVENT, (index as f64).into()).await, x) {
        (index as f64).into()
    } else {
        V::Null
    }
}
fn attempt(r: &V, turn: &V) -> bool {
    let a = &r["attempt"];
    &r["turn"] == turn
        && a["confirmed"].yes()
        && num(&r["seq"]) > num(&a["callSeq"])
        && r["step"] == a["step"]
        && same_delivery(
            &r["message"],
            &r["callId"],
            &(a["applied"] != V::Null).into(),
        )
        && parent(r, &a["callSeq"])
}
async fn manifest(x: &V) -> V {
    let mut paired = vec![];
    let mut seen = vec![];
    for row in x["rows"].items() {
        if !attempt(row, &x["turn"]) || seen.contains(&&row["callId"]) {
            continue;
        }
        seen.push(&row["callId"]);
        paired.push(row)
    }
    paired.sort_by_key(|r| r["attempt"]["callSeq"].integer());
    let guard = paired
        .iter()
        .find(|r| r["attempt"]["applied"] != V::Null)
        .copied();
    if guard.is_none() && !x["hold"].missing() {
        return V::Null;
    }
    let writes = paired
        .iter()
        .filter(|r| r["attempt"]["applied"] == V::Null)
        .copied()
        .collect::<Vec<_>>();
    let Some(first) = guard.or(writes.last().copied()) else {
        return V::Null;
    };
    let mut hash = &x["initial"];
    let mut seq = guard.map_or(&x["start"], |g| &g["seq"]);
    let mut reliable = !x["uncertain"].yes();
    for r in &writes {
        let a = &r["attempt"];
        if &a["before"] != hash || num(&a["callSeq"]) <= num(seq) {
            reliable = false
        }
        hash = &a["proposal"]["hash"];
        seq = &r["seq"];
    }
    let digest = ask(FINAL, V::Null).await;
    if digest.none() {
        return V::Null;
    }
    reliable &= &digest == hash;
    let proposal = &first["attempt"]["proposal"];
    let time = num(&x["startedAt"]).max(num(&ask(TIME, V::Null).await));
    let outcome = if reliable {
        writes.last().map_or(V::from("unsubmitted"), |r| {
            r["attempt"]["proposal"]["outcome"].clone()
        })
    } else {
        "unknown".into()
    };
    record! {"id"=>&x["id"],"session"=>&x["session"],"task"=>&x["task"],"input"=>&proposal["hash"],
    "at"=>time,"startedAt"=>&x["startedAt"],"outcome"=>outcome,"repairable"=>proposal["repairable"].yes()&&(guard.is_some()||reliable),
    "applied"=>guard.map_or(V::Null,|g|g["attempt"]["applied"].maybe()),"writes"=>writes.len(),"elapsedMs"=>time-num(&x["startedAt"])}
}
fn string(v: &V) -> String {
    match v {
        V::Text(s) => String::from_utf16_lossy(s),
        V::Null => "null".into(),
        V::Missing => "undefined".into(),
        _ => String::new(),
    }
}
fn phrase(parts: &[&V]) -> V {
    let mut out = vec![];
    for v in parts {
        if let Some(bytes) = v.text() {
            out.extend(bytes)
        } else {
            out.extend(string(v).encode_utf16())
        }
    }
    V::Text(out)
}
fn reason(outcome: &str, text: impl Into<V>) -> V {
    record! {"outcome"=>outcome,"evidence"=>text.into()}
}
fn objective(v: &V, pass: bool) -> V {
    let receipt = v["checkId"].is(RECEIPT);
    let head = match (pass, receipt) {
        (true, true) => "Python receipt 双入口 客观检查通过（",
        (true, false) => "Python JSON/BOM 客观检查通过（",
        (false, true) => "Python receipt 客观检查未通过（",
        (false, false) => "Python JSON 客观检查未通过（",
    };
    reason(
        if pass { "verified" } else { "failed" },
        phrase(&[&head.into(), &v["reason"], &"）".into()]),
    )
}
fn bound(offers: &V, p: &V) -> bool {
    matches!(offers.items(),[e] if e["id"]==p["entryId"]&&e["version"]==p["entryVersion"])
}
async fn end(x: &V) -> V {
    let mut active = vec![];
    for (i, c) in x["checks"].items().iter().enumerate() {
        if !c["persisted"].yes() {
            continue;
        }
        if content(&c["checkId"]) && !bound(&ask(DEVELOPER, i.into()).await, c) {
            continue;
        }
        active.push((i, c))
    }
    ask(CONSUME, V::Null).await;
    if x["reason"].is("aborted") {
        return reason("cancelled", "回合被取消");
    }
    let mut passed = None;
    let mut failed = None;
    for (i, c) in active {
        if content(&c["checkId"]) {
            match c["passed"] {
                V::Bool(false) if failed.is_none() => failed = Some(c),
                V::Bool(true) if passed.is_none() => passed = Some(c),
                _ => {}
            }
        }
        ask(
            RECORD,
            list![i, x["reason"].is("completed") && !x["failed"].yes()],
        )
        .await;
    }
    let mut seen = None;
    for i in 0..x["files"].id().unwrap_or_default() {
        let report = ask(REPORT, i.into()).await;
        if report["status"].is("not_applicable") {
            continue;
        }
        let offers = ask(OFFER, i.into()).await;
        if let Some(offer) = offers.items().first() {
            ask(
                FILE,
                list![
                    i,
                    &offer["id"],
                    &offer["version"],
                    report["status"].is("pass")
                ],
            )
            .await;
        }
        if report["status"].is("fail") || seen.is_none() {
            seen = Some((i, report))
        }
    }
    if x["failed"].yes() {
        return reason("failed", "本回合存在真实工具失败记录");
    }
    if let Some(p) = failed {
        return objective(p, false);
    }
    let fail = seen.as_ref().is_some_and(|(_, r)| r["status"].is("fail"));
    if !fail && let Some(p) = passed {
        return objective(p, true);
    }
    if let Some((i, r)) = seen
        && (fail || r["status"].is("pass"))
    {
        let before = if fail {
            "产物检查未通过："
        } else {
            "产物检查通过："
        };
        return reason(
            if fail { "failed" } else { "verified" },
            phrase(&[
                &before.into(),
                &ask(PATH_LABEL, i.into()).await,
                &"（".into(),
                &r["reason"],
                &"）".into(),
            ]),
        );
    }
    reason("unknown", "回合完成，无客观检查记录")
}
fn result(r: &V) -> V {
    if r["signal"].yes()
        || r["cancelled"].yes()
        || r["aborted"].yes()
        || r["error"].yes() && r["code"].any(&["ABORTED", "ABORTED_BEFORE_DISPATCH"])
    {
        return "cancelled".into();
    }
    if r["timedOut"].yes() {
        "tool_timeout".into()
    } else if r["error"].yes() {
        "tool_error_flag".into()
    } else if r["exit"].num().is_some_and(|n| n != 0.) {
        "tool_nonzero_exit".into()
    } else {
        V::Null
    }
}
fn queue(c: &V) -> bool {
    c["kind"].any(&["failure", "operation"])
        && text(&c["sessionId"])
        && text(&c["turnId"])
        && (1..=512).contains(&c["callId"].units())
        && (1..=64).contains(&c["toolName"].units())
        && nonnegative(&c["callSeq"])
        && nonnegative(&c["startSeq"])
        && safe(&c["turn"])
        && safe(&c["step"])
        && matches!(c["isError"], V::Bool(_))
        && interlude::label(&c["category"]).is_some()
}
fn add(q: &V) -> i32 {
    if !q["same"].yes() {
        return 0;
    }
    if !q["prior"].missing() {
        return if q["kind"].is("failure") && !q["prior"].is("failure") {
            2
        } else {
            1
        };
    }
    if (q["has"].yes() || in_limit(&q["size"], 63)) && in_limit(&q["length"], 15) {
        3
    } else {
        0
    }
}
fn block(r: &V, p: &V, q: &V) -> bool {
    p["outcome"].is("invalid")
        && r["before"] == r["initial"]
        && (r["hold"].missing() || r["hold"] == r["step"])
        && (!q.none()
            && (!q["mechanism"].is("trailing-comma") || p["repairable"].yes())
            && (q["enabledAt"] != V::Null || !r["used"].yes()))
}
fn valid_call(q: &V) -> bool {
    safe(&q["turn"])
        && safe(&q["step"])
        && q["turn"] == q["logged"]
        && q["active"].yes()
        && q["plain"].yes()
        && q["command"].yes()
        && (!q["name"].is(PY) || q["inputPath"].yes())
        && (!q["name"].is(SECOND) || q["projectManifest"].yes() && q["exact"].yes())
}
fn tail(text: &V) -> Option<V> {
    let u = text.text()?;
    let mut start = u.len();
    let mut total = 0;
    while start > 0 {
        let c = u[start - 1];
        let mut next = start - 1;
        let cost = if c < 128 {
            1
        } else if c < 2048 {
            2
        } else if (0xdc00..=0xdfff).contains(&c)
            && next > 0
            && (0xd800..=0xdbff).contains(&u[next - 1])
        {
            next -= 1;
            4
        } else {
            3
        };
        if u.len() - next > 512 || total + cost > 1024 {
            break;
        }
        total += cost;
        start = next
    }
    Some(V::Text(u[start..].to_vec()).trim())
}
// Match a durable result against a pending same-turn claim. The two channels
// have different refusal effects: a development check stays uncredited and a
// mid-turn trigger is consumed. Never authorize one from the other.
const SELECT_ROW: i32 = 11;
const ACTIVE: i32 = 12;
const ARGUMENTS: i32 = 13;
const LENGTH: i32 = 20;
const REGISTERED: i32 = 14;
const ATTRIBUTED: i32 = 15;
const MEASURE: i32 = 16;
const INSIDE: i32 = 17;
const CLEAN: i32 = 18;
const ALLOWED: i32 = 19;
fn complete_output(out: &V, message: &V) -> bool {
    in_limit(out, 320 * 1024) && in_limit(message, 64 * 1024)
}
fn same_arguments(check: &V, command: bool, path: bool, manifest: bool) -> bool {
    command && (!check.is(JSON) || path) && (!check.is(RECEIPT) || manifest)
}
fn pending(x: &V) -> Option<usize> {
    let id = delivery_id(&x["head"]);
    if !text(&id) || !safe(&x["turn"]) || !safe(&x["step"]) || !x["foreground"].yes() {
        return None;
    }
    x["rows"].items().iter().position(|row| {
        row["callId"] == id
            && row["step"] == x["step"]
            && (!x["mid"].yes() || row["turn"] == x["turn"])
            && !row["persisted"].yes()
    })
}
async fn delivery(x: &V) -> V {
    let Some(index) = pending(x) else {
        return V::Null;
    };
    let mid = x["mid"].yes();
    let mut current = ask(SELECT_ROW, index.into()).await;
    let rejected = || list![false, V::Null];
    let refused = || list![false, "development_check_material_refused"];
    if !attribution(&current) {
        return rejected();
    }
    if mid {
        if !ask(ACTIVE, V::Null).await.yes() {
            return rejected();
        }
    } else {
        let args = ask(ARGUMENTS, V::Null).await;
        if !same_arguments(&args[0], args[1].yes(), args[2].yes(), args[3].yes()) {
            return rejected();
        }
    }
    current.set("length", ask(LENGTH, V::Null).await);
    let proof = position(&current).await;
    if !safe(&proof) {
        return rejected();
    }
    let known = ask(REGISTERED, V::Null).await.yes();
    if mid && (!known || !ask(ATTRIBUTED, V::Null).await.yes()) {
        return rejected();
    }
    let sizes = ask(MEASURE, V::Null).await;
    if !known {
        return list![false, "registry_unavailable"];
    }
    if !complete_output(&sizes[0], &sizes[1]) {
        return if mid {
            rejected()
        } else {
            list![false, "development_check_incomplete_output"]
        };
    }
    if mid {
        if !ask(INSIDE, V::Null).await.yes()
            || !ask(CLEAN, V::Null).await.yes()
            || !ask(ALLOWED, V::Null).await.yes()
        {
            return rejected();
        }
    } else if !ask(ATTRIBUTED, V::Null).await.yes() || !ask(INSIDE, V::Null).await.yes() {
        return refused();
    }
    list![true, proof]
}

pub async fn execute(x: V) -> Option<V> {
    Some(match x["op"].id()? {
        0 => sequence(&x).await,
        1 => manifest(&x).await,
        2 => end(&x).await,
        3 => delivery(&x).await,
        _ => return None,
    })
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let (a, b, c) = (&x[1], &x[2], &x[3]);
    let out = match x[0].id()? {
        0 => same_delivery(a, b, c).into(),
        1 => delivery_id(a),
        2 => result(a),
        3 => queue(a).into(),
        4 => add(a).into(),
        5 => V::Bool(
            (a["has"].yes() || in_limit(&a["size"], 63))
                && in_limit(&a["length"], 15)
                && !a["duplicate"].yes(),
        ),
        6 => complete_output(a, b).into(),
        7 => V::Bool(
            in_limit(&a["out"], 256 * 1024)
                && in_limit(&a["err"], 64 * 1024)
                && in_limit(&a["message"], 64 * 1024)
                && if a["strict"].yes() {
                    a["truncatedOut"] == V::Bool(false) && a["truncatedErr"] == V::Bool(false)
                } else {
                    !a["truncatedOut"].yes() && !a["truncatedErr"].yes()
                },
        ),
        8 => V::Bool(a.any(&["bash", "pwsh", PY, SECOND]) && (1..=512).contains(&b.units())),
        9 => valid_call(a).into(),
        10 => V::Bool(
            det::same(
                a,
                b,
                &[
                    "callId",
                    "toolName",
                    "turnId",
                    "callSeq",
                    "step",
                    "command",
                    "inputPath",
                    "projectManifest",
                ],
            ) && b["sessionId"] == c["session"]
                && c["error"] == V::Bool(false)
                && det::same(b, c, &["status", "reason"]),
        ),
        11 => bound(a, b).into(),
        12 => same_arguments(
            &a["checkId"],
            a["command"] == b["command"],
            a["inputPath"] == b["inputPath"],
            a["projectManifest"] == b["projectManifest"],
        )
        .into(),
        13 => tail(a)?,
        14 => V::Bool(safe(a) && num(a) > num(b)),
        15 => V::Bool(a.is("assistant") && b.is("model") && c.yes()),
        16 => V::Bool(a.units() > 0 && !b.is("aborted")),
        17 => V::Bool(in_limit(a, 7)),
        18 => V::Bool(
            a["outcome"].is("invalid")
                && a["before"] == a["initial"]
                && (a["hold"].missing() || a["hold"] == a["step"]),
        ),
        19 => block(a, b, c).into(),
        20 => V::Bool(a["error"].yes() && a["code"].is(PREFLIGHT)),
        21 => V::Bool(
            a["after"] == a["final"]
                && a["after"] == a["proposal"]
                && a["before"] == a["original"]
                && a["original"] != a["proposal"],
        ),
        22 => V::Bool(
            safe(&a["seq"])
                && a["reason"].is("completed")
                && a["type"].is("turn/end")
                && a["logged"] == a["turn"]
                && a["end"].is("completed"),
        ),

        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pending_proof_is_channel_and_turn_specific() {
        let head = record! {"role"=>"tool","source"=>"tool","sourceId"=>"id","toolCallId"=>"id"};
        let past = record! {"callId"=>"id","step"=>1,"turn"=>9};
        let live = record! {"callId"=>"id","step"=>1,"turn"=>10};
        let mut consumed = live.clone();
        consumed.set("persisted", true);
        let mut x = record! {"turn"=>10,"step"=>1,"foreground"=>true,"mid"=>true,"head"=>head,"rows"=>list![past,consumed,live]};
        assert_eq!(pending(&x), Some(2));
        x.set("turn", 11);
        assert_eq!(pending(&x), None);
        x.set("mid", false);
        assert_eq!(pending(&x), Some(0));
        x.set("foreground", false);
        assert_eq!(pending(&x), None);
        assert!(!same_arguments(&JSON.into(), true, false, true));
        assert!(!same_arguments(&RECEIPT.into(), true, true, false));
        assert!(!complete_output(&(320 * 1024 + 1).into(), &0.into()));
        assert!(!complete_output(&0.into(), &(64 * 1024 + 1).into()));
        assert!(complete_output(&(320 * 1024).into(), &(64 * 1024).into()));
    }
    #[test]
    fn crossing_id_never_creates_credit() {
        let mut r = record! {"single"=>true,"role"=>"user","source"=>"tool","sourceId"=>"s","toolCallId"=>"x","error"=>true};
        assert!(!same_delivery(&r, &"s".into(), &true.into()));
        r.set("toolCallId", "s");
        assert!(same_delivery(&r, &"s".into(), &true.into()));
        assert!(!same_delivery(&r, &"s".into(), &false.into()))
    }
    #[test]
    fn bounded_utf16_tail_has_no_split_pair() {
        let t = tail(&V::from("😀".repeat(260))).unwrap();
        assert_eq!(t.units(), 512);
        assert_eq!(tail(&V::from("文".repeat(500))).unwrap().units(), 341)
    }
}
