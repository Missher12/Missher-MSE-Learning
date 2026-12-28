//! Closed on-disk evidence vocabulary for formats 3–6. An absent old field
//! is not interchangeable with an explicit null or a malformed new value.
//! The ordinary recall path projects scalar metrics rather than serializing
//! every entry (including the instruction and its hashes) a second time.
use crate::wire::{self, V, list, record};
use crate::{policy, storage};
#[path = "adaptive_store.rs"]
pub(crate) mod adaptive;
const ENTRY: &[&str] = &[
    "id",
    "type",
    "status",
    "instruction",
    "applicability",
    "exclusions",
    "visibility",
    "originScope",
    "originEnvironment",
    "originSession",
    "originSessions",
    "lesson",
    "problemSignature",
    "version",
    "parentVersion",
    "superseded",
    "injected",
    "recurrences",
    "createdAt",
    "updatedAt",
    "lastInjectedAt",
    "evidenceHash",
    "methodStats",
    "pythonReceiptBirthProof",
    "factDigest",
    "digestDay",
    "importedFrom",
    "sourceDigest",
];
const STATUS: &[&str] = &[
    "user_rule",
    "pending",
    "check_passed",
    "needs_revision",
    "retired",
];
const OUTCOME: &[&str] = &["failed", "cancelled", "unknown", "verified"];
const HISTORY: &[&str] = &[
    "pending",
    "check_passed",
    "needs_revision",
    "retired",
    "legacy_partial",
];
const FEEDBACK: &[&str] = &["recurrence", "check_pass", "check_fail"];
const COVERAGE: &[&str] = &["complete", "since_upgrade"];
const MODE: &[&str] = &["method", "guard"];
// Only these exact column layouts have a scalar projection. Other orders,
// omitted optional fields and extensions still use the full wire decoder.
const FACT: &[&str] = &[
    "id",
    "turnKey",
    "sessionId",
    "day",
    "at",
    "taskSummary",
    "outcome",
    "evidenceBrief",
    "evidenceHash",
    "failures",
    "cancellations",
    "diagnostic",
    "settledAt",
];
const RECEIPT_COLUMNS: &[&str] = &[
    "id",
    "turnKey",
    "at",
    "bytes",
    "offered",
    "settled",
    "outcome",
    "evidenceHash",
    "source",
    "budgetUnit",
    "budgetLimit",
    "contextTokens",
];
const OFFER: &[&str] = &["id", "version", "mode"];
const MAX_OFFERED: usize = 4;
const TOKEN: &str = "dsh-memory-estimated-tokens-v1";
const VISIBILITY: &[&str] = &["global", "scoped"];
pub(crate) const TYPES: &[&str] = &["rule", "lesson", "digest"];
fn strings(values: &[&str]) -> V {
    V::Array(values.iter().copied().map(V::from).collect())
}
fn vocab() -> V {
    // A fresh projection omits the three cold history tables. Older stores
    // may also omit the adaptive state. Send immutable canonical spellings
    // once. These are the same records used by the ordinary migration path.
    let initial = crate::migration::empty();
    const OMITTED: usize = 4 | 8 | 16 | 32;
    record! {"fields"=>strings(ENTRY),"status"=>strings(STATUS),"outcome"=>strings(OUTCOME),
    "history"=>strings(HISTORY),"feedback"=>strings(FEEDBACK),"coverage"=>strings(COVERAGE),
    "mode"=>strings(MODE),"visibility"=>strings(VISIBILITY),"types"=>strings(TYPES),
    "factColumns"=>strings(FACT),"receiptColumns"=>strings(RECEIPT_COLUMNS),
    "offerColumns"=>strings(OFFER),"offerCapacity"=>MAX_OFFERED,"tokenUnit"=>TOKEN,
    "projectionMask"=>OMITTED, "projectionDefaults"=>crate::migration::additions(OMITTED),
    "initialStrategy"=>&initial["recallStrategy"],"initialDigest"=>&initial["digest"]}
}
fn null(x: &V) -> bool {
    matches!(x, V::Null)
}
fn boolean(x: &V) -> bool {
    matches!(x, V::Bool(_))
}
fn nonnegative(x: &V) -> bool {
    x.integer().is_some_and(|n| n >= 0)
}
fn positive(x: &V) -> bool {
    x.integer().is_some_and(|n| n > 0)
}
fn within(x: &V, a: i64, b: i64) -> bool {
    x.integer().is_some_and(|n| (a..=b).contains(&n))
}
fn length(x: &V, a: usize, b: usize) -> bool {
    x.text().is_some_and(|s| (a..=b).contains(&s.len()))
}
fn array(v: &V, max: usize, test: impl Fn(&V) -> bool) -> bool {
    v.array()
        .is_some_and(|a| a.len() <= max && a.iter().all(test))
}
fn labels(v: &V, max: usize, len: usize) -> bool {
    array(v, max, |x| x.bounded(len))
}
pub fn day(v: &V) -> bool {
    v.text().is_some_and(|s| {
        s.len() == 10
            && s.iter().enumerate().all(|(i, &c)| match i {
                4 | 7 => c == 45,
                _ => (48..=57).contains(&c),
            })
    })
}
fn nullable(v: &V, n: usize) -> bool {
    null(v) || v.bounded(n)
}
fn brief(v: &V) -> bool {
    v.is("") || nullable(v, 200)
}
fn unique(rows: &[V], fields: &[&str]) -> bool {
    rows.iter().enumerate().all(|(i, r)| {
        !rows[..i]
            .iter()
            .any(|other| fields.iter().all(|&f| r[f] == other[f]))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn entry_record(
    closed: u32,
    id: u32,
    kind: i32,
    status: i32,
    points: i32,
    bytes: i32,
    applicability: i32,
    exclusions: i32,
    visibility: i32,
    scope: u32,
    environment: u32,
    session: i32,
    signature: i32,
    version: f64,
    injected: f64,
    recurrences: f64,
    created: f64,
    updated: f64,
    last: f64,
    parent: f64,
    evidence: i32,
    fact: i32,
    date: i32,
    source: i32,
) -> u32 {
    // Text lengths: -1=null, -2=missing, -3=non-text/control character.
    // Digests and dates: 1=well-formed, 0=bad value, -1=null, -2=absent.
    let hash = |x: i32| matches!(x, 1 | -1);
    let opt = |x: i32| hash(x) || x == -2;
    u32::from(
        closed != 0
            && id != 0
            && (0..TYPES.len() as i32).contains(&kind)
            && (0..STATUS.len() as i32).contains(&status)
            && (8..=240).contains(&points)
            && (0..=480).contains(&bytes)
            && (0..=160).contains(&applicability)
            && (0..=160).contains(&exclusions)
            && (0..VISIBILITY.len() as i32).contains(&visibility)
            && scope != 0
            && environment != 0
            && (session == -1 || (1..=512).contains(&session))
            && hash(signature)
            && policy::entry_counters(version, injected, recurrences, created, updated, last) == 1
            && parent.trunc() == parent
            && parent.abs() <= 9007199254740991.
            && hash(evidence)
            && opt(fact)
            && opt(date)
            && opt(source),
    )
}
fn stats(v: &V) -> bool {
    v.allowed(&[
        "version",
        "since",
        "coverage",
        "injected",
        "recurrences",
        "checkPasses",
        "checkFails",
    ]) && positive(&v["version"])
        && v["since"].finite()
        && v["coverage"].any(COVERAGE)
        && ["injected", "recurrences", "checkPasses", "checkFails"]
            .iter()
            .all(|&k| nonnegative(&v[k]))
}
fn lesson(v: &V, size: &V) -> bool {
    null(v)
        || (v.plain()
            && v["problemId"].hex()
            && array(&v["evidenceIds"], usize::MAX, V::hex)
            && !v["repairSteps"].items().is_empty()
            && v["verification"].plain()
            && v["verification"]["check"].text().is_some()
            && within(size, 0, 4096))
}
fn extensions(r: &V, size: &V, sealed: &V, proof_bytes: &V) -> bool {
    let sources = &r["originSessions"];
    let old = &r["superseded"];
    let import = &r["importedFrom"];
    (sources.missing()
        || (labels(sources, 4, 512)
            && sources.items().len() >= 2
            && sources
                .items()
                .iter()
                .enumerate()
                .all(|(i, s)| !sources.items()[..i].contains(s))))
        && lesson(&r["lesson"], size)
        && (null(old)
            || (old.plain()
                && old["instruction"].text().is_some()
                && old["version"].integer().is_some()
                && (old["reason"].missing() || length(&old["reason"], 0, 160))
                && (old["at"].missing() || old["at"].integer().is_some())))
        && (r["methodStats"].none() || stats(&r["methodStats"]))
        && (r["pythonReceiptBirthProof"].missing()
            || (r["type"].is("lesson")
                && !null(&r["lesson"])
                && sealed.yes()
                && within(proof_bytes, 0, 2048)))
        && (null(import)
            || (import.plain() && import["sourceDigest"].hex() && import["batch"].bounded(64)))
}
fn history(r: &V, size: &V) -> bool {
    r.allowed(&[
        "entryId",
        "version",
        "instruction",
        "applicability",
        "exclusions",
        "visibility",
        "lesson",
        "originScope",
        "originEnvironment",
        "originSession",
        "originSessions",
        "stats",
        "status",
        "reason",
        "archivedAt",
        "evidenceHash",
    ]) && r["entryId"].entry()
        && positive(&r["version"])
        && (1..=240).contains(&r["instruction"].points())
        && r["instruction"].bytes() <= 480
        && ["applicability", "exclusions"]
            .iter()
            .all(|&k| r[k].is("") || r[k].bounded(160))
        && r["visibility"].any(VISIBILITY)
        && lesson(&r["lesson"], size)
        && r["originScope"].hex()
        && r["originEnvironment"].hex()
        && nullable(&r["originSession"], 512)
        && (r["originSessions"].missing() || labels(&r["originSessions"], 4, 512))
        && (null(&r["stats"]) || stats(&r["stats"]))
        && r["status"].any(HISTORY)
        && nullable(&r["reason"], 64)
        && r["archivedAt"].finite()
        && (null(&r["evidenceHash"]) || r["evidenceHash"].hex())
}

fn feedback(r: &V) -> bool {
    r.allowed(&["entryId", "version", "kind", "checkId", "at", "voided"])
        && r["entryId"].entry()
        && positive(&r["version"])
        && r["kind"].any(FEEDBACK)
        && nullable(&r["checkId"], 128)
        && r["at"].finite()
        && (r["voided"].missing() || boolean(&r["voided"]))
}
fn size(v: &V) -> f64 {
    if v.missing() {
        -1.
    } else {
        v.num().filter(|&n| n >= 0.).unwrap_or(f64::NAN)
    }
}
// The two decoders share all predicates. The scalar path does not retain
// rows or decisions. Code -1 means explicit null (or absent offer mode),
// -2 means an unknown spelling. Missing hashes never stand for null.
fn enum_code(v: &V, allowed: &[&str]) -> i32 {
    allowed
        .iter()
        .position(|s| v.is(s))
        .map_or(-2, |i| i as i32)
}
fn outcome_code(v: &V) -> i32 {
    if null(v) { -1 } else { enum_code(v, OUTCOME) }
}
fn evidence_code(v: &V) -> i32 {
    if null(v) { -1 } else { i32::from(v.hex()) }
}
fn valid_outcome(outcome: i32, evidence: i32) -> bool {
    (-1..OUTCOME.len() as i32).contains(&outcome) && matches!(evidence, 1 | -1)
}
#[unsafe(no_mangle)]
pub extern "C" fn offered_record(id: u32, version: f64, mode: i32) -> u32 {
    u32::from(
        id == 1 && V::Num(version).integer().is_some() && (-1..MODE.len() as i32).contains(&mode),
    )
}
fn offer(r: &V, mid: bool) -> bool {
    if !r.allowed(OFFER) {
        return false;
    }
    if mid {
        return r["id"].entry() && positive(&r["version"]) && r["mode"].any(MODE);
    }
    let mode = &r["mode"];
    offered_record(
        u32::from(r["id"].entry()),
        r["version"].num().unwrap_or(f64::NAN),
        if mode.missing() {
            -1
        } else {
            enum_code(mode, MODE)
        },
    ) != 0
}
fn slots(v: &V) -> bool {
    let rows = v.items();
    array(v, 3, |r| offer(r, true))
        && unique(rows, &["id", "version", "mode"])
        && rows.iter().filter(|x| x["mode"].is("method")).count() <= 2
        && rows.iter().filter(|x| x["mode"].is("guard")).count() <= 1
}
fn receipt_base(
    id: u32,
    key: u32,
    at: f64,
    unit: i32,
    bytes: f64,
    limit: f64,
    tokens: f64,
) -> bool {
    id == 1 && key == 1 && at.is_finite() && storage::receipt_size(unit, bytes, limit, tokens) != 0
}
fn receipt_tail(count: usize, settled: u32, outcome: i32, evidence: i32) -> bool {
    count <= MAX_OFFERED && settled == 1 && valid_outcome(outcome, evidence)
}
// Only plain, feedback-free token receipts with a null source reach this
// interface. Versioned offers use offered_record, including negative legacy
// versions. Mid-turn receipts have a separate contract.
#[unsafe(no_mangle)]
pub extern "C" fn token_receipt_record(
    id: u32,
    key: u32,
    at: f64,
    bytes: f64,
    limit: f64,
    tokens: f64,
    count: u32,
    settled: u32,
    outcome: i32,
    evidence: i32,
) -> u32 {
    u32::from(
        receipt_base(id, key, at, 1, bytes, limit, tokens)
            && receipt_tail(count as usize, settled, outcome, evidence),
    )
}
fn receipt(r: &V, mid: bool) -> bool {
    let unit = match &r["budgetUnit"] {
        V::Missing => 0,
        v if v.is(TOKEN) => 1,
        v if v.is("bytes") => 2,
        _ => return false,
    };
    let fb = &r["methodFeedback"];
    if !receipt_base(
        u32::from(r["id"].hex()),
        u32::from(r["turnKey"].hex()),
        r["at"].num().unwrap_or(f64::NAN),
        unit,
        size(&r["bytes"]),
        size(&r["budgetLimit"]),
        size(&r["contextTokens"]),
    ) || (!fb.missing()
        && (!array(fb, 12, feedback) || !unique(fb.items(), &["entryId", "version", "kind"])))
    {
        return false;
    }
    if mid {
        r.allowed(&[
            "id",
            "turnKey",
            "at",
            "step",
            "messageSeq",
            "promptSeq",
            "promptHash",
            "bytes",
            "contextTokens",
            "budgetUnit",
            "budgetLimit",
            "offered",
            "methodFeedback",
        ]) && positive(&r["step"])
            && nonnegative(&r["messageSeq"])
            && r["promptSeq"].integer() > r["messageSeq"].integer()
            && r["promptHash"].hex()
            && !r["offered"].items().is_empty()
            && slots(&r["offered"])
    } else {
        r.allowed(&[
            "id",
            "turnKey",
            "at",
            "bytes",
            "offered",
            "settled",
            "outcome",
            "evidenceHash",
            "source",
            "methodFeedback",
            "contextTokens",
            "budgetUnit",
            "budgetLimit",
        ]) && receipt_tail(
            r["offered"].items().len(),
            u32::from(boolean(&r["settled"])),
            outcome_code(&r["outcome"]),
            evidence_code(&r["evidenceHash"]),
        ) && r["offered"]
            .array()
            .is_some_and(|a| a.iter().all(|v| offer(v, false)))
            && (null(&r["source"]) || r["source"]["routeId"].hex())
    }
}
// Lengths are UTF-16 units, not bytes. -1 is null. Use a distinct
// sentinel for a missing, non-text or control-bearing value.
fn text_length(v: &V) -> i32 {
    if null(v) {
        return -1;
    }
    if v.is("") || v.bounded(i32::MAX as usize) {
        return v.units() as i32;
    }
    -3
}
#[unsafe(no_mangle)]
pub extern "C" fn fact_record(
    id: u32,
    key: u32,
    session: i32,
    day: u32,
    at: f64,
    summary: i32,
    outcome: i32,
    brief: i32,
    evidence: i32,
    failures: f64,
    cancellations: f64,
    settled: f64,
) -> u32 {
    // Missing settledAt projects to a finite 0. Null, bad types and
    // non-finite numbers never do. No ordering constraint is added.
    u32::from(
        id == 1
            && key == 1
            && day == 1
            && at.is_finite()
            && settled.is_finite()
            && (session == -1 || (1..=512).contains(&session))
            && (-1..=200).contains(&summary)
            && (-1..=200).contains(&brief)
            && valid_outcome(outcome, evidence)
            && nonnegative(&V::Num(failures))
            && nonnegative(&V::Num(cancellations)),
    )
}
fn fact(r: &V) -> bool {
    let d = &r["diagnostic"];
    let number = |k: &str| r[k].num().unwrap_or(f64::NAN);
    r.allowed(FACT)
        && fact_record(
            u32::from(r["id"].hex()),
            u32::from(r["turnKey"].hex()),
            text_length(&r["sessionId"]),
            u32::from(day(&r["day"])),
            number("at"),
            text_length(&r["taskSummary"]),
            outcome_code(&r["outcome"]),
            text_length(&r["evidenceBrief"]),
            evidence_code(&r["evidenceHash"]),
            number("failures"),
            number("cancellations"),
            if r["settledAt"].missing() {
                0.
            } else {
                number("settledAt")
            },
        ) != 0
        && (d.none()
            || (d.allowed(&["text", "hash", "seq", "at"])
                && length(&d["text"], 1, 512)
                && d["text"].bytes() <= 1024
                && d["hash"].hex()
                && nonnegative(&d["seq"])
                && d["at"].finite()))
}
fn revision(r: &V) -> bool {
    r.allowed(&[
        "state",
        "id",
        "version",
        "digest",
        "count",
        "intentEvidence",
        "action",
    ]) && (r["action"].missing() || r["action"].any(&["retire", "replace"]))
        && (r["intentEvidence"].missing() || length(&r["intentEvidence"], 1, 512))
        && if r["state"].is("unique") {
            r["id"].entry() && positive(&r["version"]) && r["digest"].hex()
        } else {
            r["state"].is("ambiguous") && within(&r["count"], 2, 8)
        }
}
fn context(r: &V) -> bool {
    r.allowed(&["role", "turn", "text", "source"])
        && r["role"].any(&["user", "assistant"])
        && (null(&r["turn"]) || r["turn"].integer().is_some())
        && length(&r["text"], 1, 512)
        && r["source"].any(&["messages", "events"])
}
fn decision(r: &V) -> bool {
    r.allowed(&["durability", "scope", "basis", "result", "reason"])
        && r["durability"].any(&["durable", "one_off", "uncertain"])
        && r["scope"].any(&["global", "project", "uncertain"])
        && (r["basis"].missing() || r["basis"].bounded(160))
        && r["result"].any(&["saved", "ignored"])
        && (r["reason"].none() || r["reason"].bounded(64))
}
fn route(r: &V, effort: bool) -> bool {
    r.allowed(&["provider", "model", "reasoningEffort"])
        && r["provider"].bounded(32)
        && r["model"].bounded(64)
        && ((!effort && r["reasoningEffort"].missing()) || r["reasoningEffort"].bounded(16))
}
fn correction(r: &V, turn: &V) -> bool {
    let ctx = &r["context"];
    r.allowed(&[
        "id",
        "sessionId",
        "turnId",
        "at",
        "day",
        "userText",
        "assistantBrief",
        "cwd",
        "contentDigest",
        "status",
        "reason",
        "ticket",
        "entryIds",
        "revision",
        "context",
        "decisions",
        "contextOmitted",
        "sourceRoute",
    ]) && (r["revision"].none() || revision(&r["revision"]))
        && nullable(&r["cwd"], 512)
        && r["id"].hex()
        && r["contentDigest"].hex()
        && r["sessionId"].bounded(512)
        && turn.bounded(64)
        && r["at"].finite()
        && day(&r["day"])
        && length(&r["userText"], 1, 1536)
        && (null(&r["assistantBrief"]) || length(&r["assistantBrief"], 0, 768))
        && r["status"].any(&["pending", "dispatched", "saved", "ignored", "unknown_cost"])
        && nullable(&r["reason"], 64)
        && nullable(&r["ticket"], 64)
        && r["entryIds"].array().is_some_and(|a| a.len() <= 2)
        && (ctx.none()
            || (array(ctx, 4, context)
                && ctx.items().iter().map(|v| v["text"].units()).sum::<usize>() <= 1536))
        && (r["decisions"].none() || array(&r["decisions"], 2, decision))
        && (r["contextOmitted"].none() || r["contextOmitted"].bounded(160))
        && (r["sourceRoute"].none() || route(&r["sourceRoute"], true))
}

fn usage(r: &V) -> bool {
    if null(r) {
        return true;
    }
    if !r.allowed(&[
        "known",
        "input",
        "output",
        "cached",
        "cacheWrite",
        "reasoning",
        "total",
    ]) || !boolean(&r["known"])
    {
        return false;
    }
    let mut mask = 0;
    let mut values = [0.; 6];
    for (i, &k) in [
        "input",
        "output",
        "cached",
        "cacheWrite",
        "reasoning",
        "total",
    ]
    .iter()
    .enumerate()
    {
        if null(&r[k]) {
            continue;
        }
        let Some(n) = r[k].num() else { return false };
        values[i] = n;
        mask |= 1 << i;
    }
    let [a, b, c, d, e, f] = values;
    policy::usage_complete(a, b, c, d, e, f, mask) != 0
}
fn admission(r: &V) -> bool {
    r.allowed(&[
        "key",
        "kind",
        "contentHash",
        "scope",
        "environment",
        "visibility",
        "temporary",
        "entryId",
        "entryVersion",
        "entryStatus",
        "instruction",
        "problemId",
        "evidenceIds",
        "evidenceDigest",
        "passed",
    ]) && r["key"].bounded(256)
        && r["kind"].bounded(16)
        && r["contentHash"].hex()
        && (null(&r["scope"]) || r["scope"].hex())
        && (r["environment"].none() || r["environment"].hex())
        && r["visibility"].any(VISIBILITY)
        && boolean(&r["temporary"])
        && (r["entryId"].none() || r["entryId"].entry())
        && (r["entryVersion"].none() || positive(&r["entryVersion"]))
        && (r["entryStatus"].none() || r["entryStatus"].bounded(24))
        && (r["instruction"].missing()
            || (r["instruction"].text().is_some() && r["instruction"].bytes() <= 480))
        && (r["problemId"].none() || r["problemId"].hex())
        && (r["evidenceIds"].missing() || array(&r["evidenceIds"], 4, V::hex))
        && (r["evidenceDigest"].none() || r["evidenceDigest"].hex())
        && (r["passed"].missing() || boolean(&r["passed"]))
}
fn finish(v: &V) -> bool {
    v.missing()
        || v.text().is_some_and(|s| {
            (1..=24).contains(&s.len())
                && (97..=122).contains(&s[0])
                && s.iter().all(|&x| matches!(x, 97..=122 | 45 | 95))
        })
}
fn request(r: &V, kinds: &V) -> bool {
    r.allowed(&[
        "ticket",
        "kind",
        "at",
        "problemId",
        "entryId",
        "digestDay",
        "requestHash",
        "dispatchHash",
        "dispatchedAt",
        "settled",
        "terminal",
        "usage",
        "maxTokens",
        "evidenceIds",
        "tokenHashes",
        "parentVersion",
        "routeId",
        "material",
        "retryOf",
        "digestFacts",
        "digestThrough",
        "sourceSessionId",
        "sourceRoute",
        "outputBytes",
        "finishKind",
        "digestKeys",
        "digestExcluded",
        "digestAdmission",
        "verdictCode",
        "verdictFields",
        "methodFingerprint",
    ]) && (r["outputBytes"].missing() || within(&r["outputBytes"], 0, 65536))
        && finish(&r["finishKind"])
        && (null(&r["digestFacts"])
            || (array(&r["digestFacts"], 64, |f| {
                f.plain() && f["at"].integer().is_some()
            }) && r["digestFacts"].items().len() == kinds.items().len()
                && labels(kinds, 64, 24)))
        && (null(&r["digestThrough"]) || r["digestThrough"].integer().is_some())
        && nullable(&r["sourceSessionId"], 512)
        && (null(&r["sourceRoute"]) || route(&r["sourceRoute"], false))
        && r["ticket"].bounded(64)
        && r["kind"].any(&["reflect", "revise", "digest", "extract"])
        && r["at"].finite()
        && (null(&r["problemId"]) || r["problemId"].hex())
        && (null(&r["entryId"]) || r["entryId"].entry())
        && (null(&r["digestDay"]) || day(&r["digestDay"]))
        && r["requestHash"].hex()
        && (null(&r["dispatchHash"]) || r["dispatchHash"].hex())
        && (null(&r["dispatchedAt"]) || r["dispatchedAt"].finite())
        && boolean(&r["settled"])
        && nullable(&r["terminal"], 64)
        && usage(&r["usage"])
        && within(&r["maxTokens"], 1, 8192)
        && array(&r["evidenceIds"], 4, V::hex)
        && array(&r["tokenHashes"], 96, V::hex)
        && (null(&r["parentVersion"]) || r["parentVersion"].integer().is_some())
        && nullable(&r["routeId"], 128)
        && r["material"].hex()
        && nullable(&r["retryOf"], 64)
        && (r["digestKeys"].none() || labels(&r["digestKeys"], 64, 256))
        && (r["digestExcluded"].none() || labels(&r["digestExcluded"], 1024, 256))
        && (r["digestAdmission"].none() || array(&r["digestAdmission"], 64, admission))
        && (r["verdictCode"].none() || r["verdictCode"].bounded(32))
        && (r["verdictFields"].none() || labels(&r["verdictFields"], 8, 24))
        && (r["methodFingerprint"].none() || r["methodFingerprint"].hex())
}
fn material(r: &V) -> bool {
    r.allowed(&[
        "key",
        "terminal",
        "attempts",
        "autoRetriesUsed",
        "unknownCost",
        "updatedAt",
        "manualAllowed",
        "autoRetryAllowed",
        "ticket",
    ]) && nullable(&r["ticket"], 64)
        && boolean(&r["autoRetryAllowed"])
        && r["key"].hex()
        && nullable(&r["terminal"], 64)
        && nonnegative(&r["attempts"])
        && within(&r["autoRetriesUsed"], 0, 1)
        && boolean(&r["unknownCost"])
        && r["updatedAt"].finite()
}
pub const JSON: &str = "python-json-loader-v1";
pub const RECEIPT: &str = "python-receipt-contract-v1";
pub const NODE: &str = "node-test-runner-spec-v1";
pub const TS: &str = "typescript-noemit-v1";
pub const PYTEST: &str = "pytest-summary-v1";
fn summary(check: &V, v: &V, passed: bool) -> bool {
    summary_valid(check, v, passed, true)
}
pub fn summary_valid(check: &V, v: &V, passed: bool, stored: bool) -> bool {
    let counts = |keys: &[&str]| {
        (v.allowed(keys) || (!stored && check.is(NODE)))
            && keys[1..].iter().all(|&k| within(&v[k], 0, 1_000_000))
    };
    let tests = |names: &[&str]| {
        v["tests"].integer()
            == Some(
                names
                    .iter()
                    .map(|&k| v[k].integer().unwrap_or_default())
                    .sum::<i64>(),
            )
    };
    if check.is(NODE) {
        v["kind"].is("node_test_runner")
            && counts(&[
                "kind",
                "tests",
                "passed",
                "failed",
                "skipped",
                "cancelled",
                "todo",
            ])
            && tests(&["passed", "failed", "skipped", "cancelled", "todo"])
    } else if check.is(TS) {
        (!stored || v.allowed(&["kind", "diagnostics"]))
            && v["kind"].is("typescript_noemit")
            && within(&v["diagnostics"], 0, 256)
    } else if check.is(PYTEST) {
        v["kind"].is("pytest")
            && counts(&[
                "kind",
                "tests",
                "passed",
                "failed",
                "errors",
                "skipped",
                "xfailed",
                "xpassed",
                "deselected",
            ])
            && positive(&v["tests"])
            && v["errors"].integer() == Some(0)
            && tests(&["passed", "failed", "skipped", "xfailed", "xpassed"])
            && if passed {
                v["passed"] == v["tests"] && v["deselected"].integer() == Some(0)
            } else {
                positive(&v["failed"])
            }
    } else if check.is(JSON) {
        v.allowed(&[
            "kind",
            "bytes",
            "inputHash",
            "bomCount",
            "reads",
            "parses",
            "reason",
        ]) && v["kind"].is("python_json_loader")
            && within(&v["bytes"], 3, 65536)
            && v["inputHash"].hex()
            && within(&v["bomCount"], 1, 8)
            && v["reads"].integer() == Some(1)
            && v["parses"].integer() == Some(1)
            && if passed {
                v["reason"].is("matched")
            } else {
                v["reason"].any(&[
                    "output_mismatch",
                    "bom_not_stripped",
                    "parse_error",
                    "source_write_attempted",
                ])
            }
    } else if check.is(RECEIPT) {
        v.allowed(&[
            "kind",
            "entries",
            "receiptReads",
            "versionHash",
            "bindingHash",
            "sourceHash",
            "reason",
        ]) && v["kind"].is("python_receipt_contract")
            && v["entries"].integer() == Some(2)
            && v["receiptReads"].integer() == Some(2)
            && ["versionHash", "bindingHash", "sourceHash"]
                .iter()
                .all(|&k| v[k].hex())
            && if passed {
                v["reason"].is("matched")
            } else {
                v["reason"].any(&[
                    "wrong_loaded_version",
                    "missing_loaded_version",
                    "candidate_file_missing",
                    "probe_exit_nonzero",
                ])
            }
    } else {
        false
    }
}
pub fn pair(r: &V) -> bool {
    r.exact(&["callSeq", "resultSeq"])
        && nonnegative(&r["callSeq"])
        && r["resultSeq"].integer() > r["callSeq"].integer()
}
fn check(r: &V) -> bool {
    r.allowed(&[
        "id",
        "at",
        "checkId",
        "turnKey",
        "entryId",
        "entryVersion",
        "passed",
        "summary",
        "nativePair",
    ]) && r["id"].hex()
        && r["at"].finite()
        && r["checkId"].bounded(128)
        && r["turnKey"].hex()
        && r["entryId"].entry()
        && r["entryVersion"].integer().is_some()
        && boolean(&r["passed"])
        && (r["nativePair"].missing()
            || (r["passed"].yes() && !r["summary"].missing() && pair(&r["nativePair"])))
        && if r["summary"].missing() {
            !r["checkId"].any(&[JSON, RECEIPT])
        } else {
            summary(&r["checkId"], &r["summary"], r["passed"].yes())
        }
}
fn digest(v: &V) -> bool {
    v.plain()
        && (null(&v["lastDoneDay"]) || day(&v["lastDoneDay"]))
        && array(&v["backlog"], 30, day)
        && (null(&v["lastRunAt"]) || v["lastRunAt"].finite())
        && nullable(&v["waitReason"], 128)
}
fn digest_day(v: &V) -> bool {
    v.plain()
        && day(&v["day"])
        && v["throughAt"].finite()
        && v["status"].any(&["summarized", "empty", "partial"])
        && brief(&v["summary"])
        && array(&v["entryIds"], 4, V::entry)
        && ["factKeys", "unprovenKeys", "excludedKeys"]
            .iter()
            .all(|&k| v[k].missing() || labels(&v[k], 1024, 256))
        && (v["rejectedActions"].missing() || labels(&v["rejectedActions"], 8, 40))
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = &x[1];
    let ok = match x[0].id()? {
        0 => return wire::encode(&vocab()),
        1 => extensions(r, &x[2], &x[3], &x[4]),
        2 => history(r, &x[2]),
        3 => receipt(r, false),
        4 => receipt(r, true),
        5 => fact(r),
        6 => correction(r, &x[2]),
        7 => request(r, &x[2]),
        8 => material(r),
        9 => pair(r),
        10 => check(r),
        11 => {
            r.plain()
                && r["sessionId"].bounded(512)
                && r["at"].finite()
                && route(&r["route"], false)
        }
        12 => digest(r),
        13 => digest_day(r),
        14 => r.plain() && r["turnKey"].hex() && r["at"].finite(),
        15 => summary(r, &x[2], x[3].yes()),
        16 => stats(r),
        17 => feedback(r),
        18 => usage(r),
        19 => admission(r),
        20 => adaptive::strategy(r),
        21 => adaptive::policy(r, &x[2]),
        22 => adaptive::validate(r, &x[2]),
        23 => return wire::encode(&adaptive::operations()),
        _ => return None,
    };
    wire::encode(&V::from(ok))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_rows_keep_their_actual_provenance() {
        let id = V::from(format!("mem_{}", "f".repeat(24)));
        let mut row =
            record! {"entryId"=>id,"version"=>2,"kind"=>"check_fail","checkId"=>V::Null,"at"=>1};
        assert!(feedback(&row));
        row.set("voided", true);
        assert!(feedback(&row));
        row.set("voided", 0);
        assert!(!feedback(&row));
        row.set("voided", V::Null);
        assert!(!feedback(&row));
    }
    #[test]
    fn canonical_projection_agrees_with_validators() {
        let v = vocab();
        let x = &v["initialStrategy"];
        assert!(adaptive::validate(x, &list![64, list![], list![]]));
        assert!(digest(&v["initialDigest"]));
        let defaults = &v["projectionDefaults"];
        assert_eq!(defaults["adaptive"], x["adaptive"]);
        for name in ["recallStrategyHistory", "methodHistory", "adaptiveHistory"] {
            assert_eq!(defaults[name], list![]);
        }
    }
    #[test]
    fn digest_dates_and_paired_facts() {
        assert!(day(&"2030-01-01".into()));
        assert!(!day(&"２０３０-01-01".into()));
        assert!(pair(&record! {"callSeq"=>0,"resultSeq"=>1}));
        assert!(!pair(&record! {"callSeq"=>2,"resultSeq"=>2}));
        assert!(!pair(&record! {"callSeq"=>1,"resultSeq"=>2,"extra"=>false}));
        assert!(!slots(&list!["bad"]));
    }
}
