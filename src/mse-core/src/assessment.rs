//! Objective validation is an audit event first and a credit second.
//! Bind the exact injected edition, check all provenance, and charge at
//! most one outcome of each kind per turn, even after audit rotation.
//! The adapter owns references, clocks, crypto, Python and mutable I/O.
use crate::{
    checks,
    jobs::ask,
    schema::{self, JSON, NODE, PYTEST, RECEIPT, TS},
    wire::{self, V, list, record},
};
const IDS: [&str; 5] = [NODE, TS, PYTEST, JSON, RECEIPT];
const NOT_SHOWN: &str = "version_not_injected_this_turn";
const MISMATCH: &str = "objective_contract_mismatch";
fn positive(x: &V) -> bool {
    x.num().is_some_and(|n| n > 0.)
}
pub fn passed(id: &V, s: &V) -> bool {
    if id.any(&[NODE, PYTEST]) {
        positive(&s["tests"]) && s["passed"] == s["tests"]
    } else {
        id.any(&[JSON, RECEIPT]) && s["reason"].is("matched")
    }
}
fn command(v: &V) -> (usize, bool) {
    let Some(text) = v.text().filter(|t| t.len() <= 4096) else {
        return (0, false);
    };
    let input = text.iter().copied().map(u32::from).collect::<Vec<_>>();
    let Some(spec) = checks::command(&input) else {
        return (0, false);
    };
    (spec[0] as usize, spec[1] != 0)
}
fn code(v: &V) -> V {
    let (n, _) = command(v);
    if n == 0 { V::Null } else { IDS[n - 1].into() }
}
fn arguments(v: &V) -> impl Iterator<Item = &[u16]> {
    v.text()
        .unwrap_or_default()
        .split(|&n| crate::authority::space(n as u32))
        .filter(|w| !w.is_empty())
        .skip(1)
}
pub fn matches_command(declared: &V, actual: &V) -> bool {
    let kind = command(actual).0;
    if kind == 0 || declared.text().is_none() {
        return false;
    }
    checks::verification(
        kind as u32,
        (declared == actual) as u32,
        declared.is(IDS[kind - 1]) as u32,
        (command(declared).0 == kind && arguments(declared).eq(arguments(actual))) as u32,
    ) != 0
}
fn native_match(id: &V, declared: &V, actual: &V) -> bool {
    if actual.missing() {
        return false;
    }
    if id.is(RECEIPT) {
        declared == actual && command(actual).1
    } else {
        &code(actual) == id && &code(declared) == id && matches_command(declared, actual)
    }
}
fn header(id: &V, pass: &V, event: &V, s: &V) -> V {
    if !(1..=128).contains(&id.units())
        || !matches!(pass, V::Bool(_))
        || !(1..=512).contains(&event.units())
    {
        return "invalid_check".into();
    }
    if (*s == V::Null && !id.any(&[PYTEST, JSON, RECEIPT]))
        || schema::summary_valid(id, s, pass.yes(), false)
    {
        V::Null
    } else {
        "invalid_check_summary".into()
    }
}
fn offered(offers: &V, id: &V, v: &V) -> bool {
    offers
        .items()
        .iter()
        .any(|o| &o["id"] == id && (*v == V::Null || &o["version"] == v))
}
pub fn recipient(lists: &V, id: &V, v: &V) -> Option<usize> {
    lists.items().iter().position(|rows| offered(rows, id, v))
}
fn eligible(rows: &V, seq: &V) -> V {
    let Some(call) = seq.integer() else {
        return list![];
    };
    V::Array(
        rows.items()
            .iter()
            .enumerate()
            .filter_map(|(i, p)| p.integer().is_some_and(|n| n < call).then(|| V::from(i)))
            .collect(),
    )
}
fn already(ledger: &V, id: &V, v: &V, kind: &V) -> bool {
    ledger
        .items()
        .iter()
        .any(|f| &f["entryId"] == id && &f["version"] == v && &f["kind"] == kind)
}
pub fn failed<'a>(feedback: impl Iterator<Item = &'a V>, id: &V, v: &V) -> bool {
    feedback.into_iter().any(|item| {
        &item["entryId"] == id
            && &item["version"] == v
            && item["kind"].is("check_fail")
            && !item["voided"].yes()
            && (item["checkId"].any(&IDS) || item["checkId"].is("json-file-parses-v1"))
    })
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let r = wire::decode(words)?;
    let x = &r[1];
    let value = match r[0].id()? {
        0 => header(x, &r[2], &r[3], &r[4]),
        1 => passed(x, &r[2]).into(),
        2 => recipient(x, &r[2], &r[3]).map_or(V::Null, V::from),
        3 => eligible(x, &r[2]),
        4 => already(x, &r[2], &r[3], &r[4]).into(),
        5 => matches_command(x, &r[2]).into(),
        6 => {
            let id = if x.text().is_some() {
                x.clone()
            } else {
                code(&r[2])
            };
            if id.any(&IDS) { id } else { V::Null }
        }
        7 => failed(x.items().iter(), &r[2], &r[3]).into(),
        8 => V::Bool(x.any(&IDS) || x.is("json-file-parses-v1")),
        _ => return None,
    };
    wire::encode(&value)
}

const LOOKUP: i32 = 1;
const JSON_FORMAT: i32 = 2;
const LINEAGE: i32 = 3;
const SOURCES: i32 = 4;
const ADMIT: i32 = 5;
const MATERIAL: i32 = 6;
const BIRTH: i32 = 7;
const BUILD: i32 = 8;
const DUPLICATE: i32 = 9;
const HASH: i32 = 10;
const WINDOW: i32 = 11;
const UPDATE: i32 = 12;
const APPEND: i32 = 13;
const NOW: i32 = 14;
const AVAILABLE: i32 = 15;
const ACTIVE: i32 = 16;
const POLICY: i32 = 17;
const SIGNAL: i32 = 18;
const AUDIT: i32 = 19;
const RECORD: i32 = 20;
const PROBLEM: i32 = 21;
const FAIL: i32 = 22;
const LATER: i32 = 23;

fn refuse(code: impl Into<V>) -> V {
    let v: V = code.into();
    record! {"ok"=>false,"code"=>v}
}
fn wait(reason: impl Into<V>) -> V {
    let v: V = reason.into();
    record! {"ok"=>true,"settled"=>false,"reason"=>v}
}
fn duplicate(reason: &str) -> V {
    record! {"ok"=>true,"duplicate"=>true,"reason"=>reason}
}
async fn clock() -> V {
    ask(NOW, V::Null).await
}
async fn lookup(x: &V, id: &V, v: &V) -> V {
    match recipient(&x["offers"], id, v) {
        Some(i) => ask(LOOKUP, list![i, id, v]).await,
        None => record! {"admitted"=>false,"reason"=>NOT_SHOWN},
    }
}
async fn permit(x: &V) -> Result<(), &'static str> {
    let sources = ask(SOURCES, V::Null).await;
    if !x["guard"].yes()
        || !ask(ADMIT, x["session"].clone()).await.yes()
        || sources.items().is_empty()
    {
        return Err("source_unadmitted");
    }
    for s in sources.items() {
        if !ask(ADMIT, s.clone()).await.yes() {
            return Err("source_unadmitted");
        }
    }
    if !ask(MATERIAL, V::Null).await.yes() {
        return Err("material_unadmitted");
    }
    Ok(())
}
async fn supported(id: &V, claim: &V, search: bool) -> bool {
    let live = claim["kind"].is("current");
    if id.is(JSON) {
        return live && ask(LINEAGE, 0.into()).await.yes();
    }
    if id.is(RECEIPT) {
        if search && (!live || !command(&claim["declared"]).1) {
            return false;
        }
        if !search {
            ask(LINEAGE, 1.into()).await;
        }
        return live && ask(LINEAGE, 2.into()).await.yes();
    }
    true
}
fn current_lesson(entry: &V) -> bool {
    entry["type"].is("lesson") && !entry["status"].is("retired")
}
async fn relevant(x: &V) -> Option<V> {
    let mut unique: Vec<&V> = vec![];
    for o in x["offers"].items().iter().flat_map(V::items) {
        if let Some(previous) = unique
            .iter_mut()
            .find(|p| p["id"] == o["id"] && p["version"] == o["version"])
        {
            *previous = o;
        } else {
            unique.push(o)
        }
    }
    let json = x["action"].is("json");
    let check = &x["checkId"];
    let mut picks = vec![];
    for row in unique {
        if !json && row["mode"].is("guard") {
            continue;
        }
        let claim = lookup(x, &row["id"], &row["version"]).await;
        if !claim["admitted"].yes() {
            continue;
        }
        if json {
            if claim["kind"].is("current") && !current_lesson(&ask(RECORD, V::Null).await) {
                continue;
            }
            if !claim["lesson"].yes() || !ask(JSON_FORMAT, V::Null).await.yes() {
                continue;
            }
        } else {
            if !claim["type"].is("lesson")
                || !supported(check, &claim, true).await
                || permit(x).await.is_err()
            {
                continue;
            }
            let declared = &claim["declared"];
            let matches = if x["command"].text().is_some() {
                matches_command(declared, &x["command"])
            } else if check.is(JSON) {
                command(declared).0 == 4
            } else if check.is(RECEIPT) {
                command(declared).1
            } else {
                declared == check
            };
            if !matches {
                continue;
            }
        }
        picks.push(record! {"id"=>&row["id"],"version"=>&row["version"]})
    }
    if !json && picks.len() != 1 {
        picks.clear()
    }
    Some(picks.into())
}

async fn audit(x: &V, version: &V, pair: V) {
    let mut row = record! {"id"=>&x["hash"],"at"=>clock().await,"checkId"=>&x["checkId"],"turnKey"=>&x["turnKey"],
    "entryId"=>&x["entryId"],"entryVersion"=>version,"passed"=>&x["passed"]};
    if !x["summary"].none() {
        row.set("summary", &x["summary"])
    }
    if !pair.none() {
        row.set("nativePair", pair)
    }
    ask(AUDIT, list![126, row]).await;
}
async fn build(x: &V, version: &V) -> Option<V> {
    let id = &x["checkId"];
    if x["passed"].yes() || !id.any(&[JSON, RECEIPT]) {
        return None;
    }
    let problem = ask(PROBLEM, V::Null).await;
    if problem.none() {
        return Some(wait("objective_evidence_missing"));
    }
    let (name, tool, reason) = if id.is(JSON) {
        (
            "Python JSON/BOM",
            "mse_verify_python",
            "python_check_failed",
        )
    } else {
        (
            "Python receipt",
            "mse_verify_python_receipt",
            "python_receipt_check_failed",
        )
    };
    let why = String::from_utf16_lossy(x["summary"]["reason"].text().unwrap_or_default());
    let message = format!("{name} objective check failed: {why}");
    let proof = record! {"problemId"=>problem,"entryId"=>&x["entryId"],"entryVersion"=>version,
    "checkEventId"=>&x["hash"],"turnKey"=>&x["turnKey"],"originSessionId"=>&x["session"],"summary"=>&x["summary"]};
    let cap = record! {"eventId"=>&x["eventId"],"toolName"=>tool,"failureClass"=>"checker_contract_failure",
    "message"=>message.clone(),"checkId"=>id,"checkEventId"=>&x["hash"],"originSessionId"=>&x["session"],"turnKey"=>&x["turnKey"]};
    if !ask(BUILD, list![id.is(RECEIPT), proof, cap]).await.yes() {
        return Some(wait("objective_evidence_unavailable"));
    }
    Some(record! {"summary"=>message,"reason"=>reason})
}
async fn append_problem(x: &V, info: &V) -> Option<()> {
    let problem = ask(APPEND, V::Null).await;
    if problem.none() {
        return Some(());
    }
    let at = clock().await;
    let mut evidence = problem["evidence"].array()?.to_vec();
    evidence.push(record! {"eventId"=>&problem["eventId"],"turnHash"=>&x["turnKey"],"at"=>&at});
    evidence.drain(..evidence.len().saturating_sub(16));
    ask(FAIL,record!{"evidence"=>evidence,"evidenceRevision"=>problem["evidenceRevision"].num()?+1.,
        "count"=>(problem["count"].num()?+1.).min(4096.),"summary"=>&info["summary"],"reason"=>&info["reason"],
        "nextAttemptAt"=>0,"lastAt"=>&at,"updatedAt"=>at}).await;
    Some(())
}
async fn negative(x: &V, version: &V) {
    if !ask(AVAILABLE, V::Null).await.yes()
        || !x["guard"].yes()
        || !ask(ADMIT, x["session"].clone()).await.yes()
    {
        return;
    }
    let probe = ask(ACTIVE, V::Null).await;
    for id in probe["activePolicies"].items() {
        let found = ask(POLICY, id.clone()).await;
        let Some((index, policy)) = found.items().iter().enumerate().find(|(_, r)| {
            r["scope"] == probe["scope"]
                && r["entryId"] == x["entryId"]
                && &r["version"] == version
                && r["mode"].is("approved")
                && r["valid"].yes()
        }) else {
            continue;
        };
        if !ask(MATERIAL, 1.into()).await.yes() {
            continue;
        }
        let signal = record! {"policyId"=>id,"kind"=>"checker_failure","entryId"=>&policy["entryId"],"version"=>version,
        "objective"=>&policy["objective"],"problemId"=>V::Null,"signature"=>V::Null,"features"=>&policy["features"],
        "reason"=>"native_checker_failure","at"=>clock().await};
        ask(SIGNAL, list![index, signal]).await;
    }
}
async fn settle(x: &V) -> Option<V> {
    if x["duplicate"].yes() {
        return Some(duplicate("checker_event_already_counted"));
    }
    let id = &x["entryId"];
    let requested = &x["entryVersion"];
    if *id == V::Null {
        return Some(refuse("entry_binding_required"));
    }
    let claim = lookup(x, id, requested).await;
    let version = &claim["offered"];
    // Only lookup treats an omitted version as a wildcard. Attaching
    // feedback requires the exact version named by the admission verdict.
    let exact = if version.none() { requested } else { version };
    let address = x["offers"].items().iter().position(|rows| {
        rows.items()
            .iter()
            .any(|row| &row["id"] == id && &row["version"] == exact)
    });
    if address.is_none() && !x["opening"].yes() {
        let later = ask(LATER, V::Null).await;
        return Some(if recipient(&later, id, requested).is_some() {
            refuse(NOT_SHOWN)
        } else {
            wait("no_injection_this_turn")
        });
    }
    if !claim["admitted"].yes() {
        let reason = &claim["reason"];
        if reason.any(&[NOT_SHOWN, "guard_not_method_credit"]) {
            return Some(refuse(reason));
        }
        let mut result = wait(reason);
        if reason.any(&["cancelled_turn_not_creditable", "version_evidence_partial"]) {
            let known = version.maybe();
            audit(x, &known, V::Null).await;
            result.set("audited", true);
            result.set("entryId", id);
            result.set("entryVersion", known)
        }
        return Some(result);
    }
    let check = &x["checkId"];
    if !supported(check, &claim, false).await {
        return Some(wait(MISMATCH));
    }
    if x["require"].yes()
        && let Err(reason) = permit(x).await
    {
        return Some(wait(reason));
    }
    if !current_lesson(&ask(RECORD, V::Null).await) {
        return Some(wait("entry_not_creditable"));
    }
    if check.is(RECEIPT) {
        ask(BIRTH, V::Null).await;
    }
    let failure = build(x, version).await;
    if let Some(ref err) = failure
        && err["ok"].yes()
    {
        return failure;
    }
    let good = x["passed"].yes();
    let kind = if good { "check_pass" } else { "check_fail" };
    let index = address?;
    if ask(DUPLICATE, list![index, version, kind]).await.yes() {
        return Some(duplicate("method_feedback_already_counted"));
    }
    let digest = ask(HASH, V::Null).await;
    let counts = ask(WINDOW, V::Null).await;
    let stat = if good { "checkPasses" } else { "checkFails" };
    let live = claim["kind"].is("current");
    let outcome = if good {
        "check_passed"
    } else {
        "needs_revision"
    };
    let mut patch = record! {"status"=>outcome};
    if live {
        if good {
            patch.set("evidenceHash", &digest)
        }
        patch.set("updatedAt", clock().await)
    } else {
        patch.set(
            "reason",
            if good {
                "check_passed_late"
            } else {
                "check_failed_late"
            },
        );
        patch.set("evidenceHash", &digest);
    }
    let feedback = record! {"entryId"=>id,"version"=>version,"kind"=>kind,"checkId"=>check,"at"=>clock().await};
    ask(
        UPDATE,
        list![record! {stat=>counts[stat].num()?+1.}, patch, feedback],
    )
    .await;
    if let Some(info) = failure {
        append_problem(x, &info).await?
    }
    if !good {
        negative(x, version).await
    }
    let pair = &x["pair"];
    let paired = good
        && x["requiredFlag"].yes()
        && live
        && !x["settled"].yes()
        && schema::pair(pair)
        && passed(check, &x["summary"])
        && native_match(check, &claim["declared"], &x["command"]);
    audit(x, version, if paired { pair.clone() } else { V::Null }).await;
    Some(
        record! {"ok"=>true,"settled"=>true,"outcome"=>outcome,"entryId"=>id,"entryVersion"=>version,
        "evidenceHash"=>digest,"versionScope"=>&claim["kind"]},
    )
}
pub async fn execute(x: V) -> Option<V> {
    match &x["action"] {
        v if v.is("record") => settle(&x).await,
        v if v.is("json") || v.is("development") => relevant(&x).await,
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn observations_require_earlier_prompt_and_matching_version() {
        assert_eq!(eligible(&list![1, 3, 2, 4], &V::from(3)), list![0, 2]);
        assert_eq!(eligible(&list![1, 2], &V::Null), list![]);
        let row = |version: u32| record! {"id"=>"m","version"=>version};
        let ledger = list![list![row(2)], list![row(1), row(2)]];
        assert_eq!(recipient(&ledger, &"m".into(), &V::Null), Some(0));
        assert_eq!(recipient(&ledger, &"m".into(), &1.into()), Some(1));
        assert_eq!(recipient(&ledger, &"m".into(), &3.into()), None);
    }
    #[test]
    fn a_summary_cannot_change_its_checker() {
        let s = record! {"kind"=>"typescript_noemit","diagnostics"=>1};
        assert_eq!(header(&TS.into(), &true.into(), &"evt".into(), &s), V::Null);
        assert!(header(&NODE.into(), &true.into(), &"evt".into(), &s).is("invalid_check_summary"));
        assert!(
            header(&PYTEST.into(), &true.into(), &"evt".into(), &V::Null)
                .is("invalid_check_summary")
        );
        assert!(matches_command(
            &"python -m pytest a.py".into(),
            &"python3 -m pytest a.py".into()
        ));
        assert!(!matches_command(
            &"python a.py".into(),
            &"python3 a.py".into()
        ));
    }
}
