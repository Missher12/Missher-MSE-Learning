//! The current lesson, retained source and signed birth certificate must
//! describe one lineage. Missing rotated rows are legal. A retained row
//! which contradicts that lineage is never ignored.
use crate::jobs::ask;
use crate::wire::{self, V, list, record};
const JSON: &str = "python-json-loader-v1";
const RECEIPT: &str = "python-receipt-contract-v1";
const BOM: &str = r"JSONDecodeError\s*:\s*Unexpected\s+UTF-8\s+BOM";
const EXPECTED: &str =
    r"\bBOM\b.{0,32}(?:未(?:被)?(?:删除|移除|剥离)|保留|preserv|not.{0,8}(?:remov|strip))";
const MISSING: &str = r"(?:缺少|缺失|未(?:设置|提供|填写)|没有|missing|absent|unset|not\s+(?:set|provided|present|found))";
const MATCH: i32 = 1;
const IS_VALID: i32 = 2;
const READ_COMMAND: i32 = 3;
const ADMIT: i32 = 4;
const REQUESTS: i32 = 5;
const CHECK_BIRTH: i32 = 6;
const SIGN_BIRTH: i32 = 7;
const PROOF: i32 = 8;
const FETCH: i32 = 9;
const COMPARE: i32 = 10;
const PREVIOUS: i32 = 11;
fn committed(row: &V, binding: &V) -> bool {
    row["kind"].is("revise")
        && row["settled"].yes()
        && row["terminal"].is("committed")
        && ["entryId", "problemId", "parentVersion"]
            .iter()
            .all(|&key| row[key] == binding[key])
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let v = wire::decode(words)?;
    wire::encode(&V::from(committed(&v[0], &v[1])))
}
async fn test(pattern: &str, text: &V) -> bool {
    text.text().is_some() && ask(MATCH, list![pattern, text]).await.yes()
}
fn direct(check: &V, receipt: bool) -> bool {
    let Some(s) = check.text().filter(|s| s.len() <= 4096) else {
        return false;
    };
    crate::checks::command(&s.iter().map(|&u| u as u32).collect::<Vec<_>>())
        .is_some_and(|flags| flags[0] == 4 && (!receipt || flags[1] == 1))
}
fn identifiers(lesson: &V) -> bool {
    let Some(ids) = lesson["evidenceIds"].array() else {
        return false;
    };
    (1..=3).contains(&ids.len())
        && lesson["rootIds"] == lesson["evidenceIds"]
        && ids.iter().enumerate().all(|(i, id)| !ids[..i].contains(id))
}
async fn shape(lesson: &V, pid: &V, receipt: bool) -> bool {
    if !lesson.plain()
        || &lesson["problemId"] != pid
        || !direct(&lesson["check"], receipt)
        || !identifiers(lesson)
    {
        return false;
    }
    if !receipt {
        return test(EXPECTED, &lesson["expected"]).await;
    }
    let Some(steps) = lesson["repairSteps"].array() else {
        return false;
    };
    let mut text = Vec::new();
    for step in steps.iter().filter_map(V::text) {
        if !text.is_empty() {
            text.push(10)
        }
        text.extend_from_slice(step);
    }
    let method = V::Text(text);
    test(r"intake\.py", &method).await && test(r"counter\.py", &method).await
}
fn source(c: &V) -> bool {
    c["originSessionId"].units() > 0 && c["turnKey"].hex()
}
async fn admits(id: &V) -> bool {
    ask(ADMIT, id.clone()).await.yes()
}
async fn guard(input: &V, i: usize) -> bool {
    let c = &input["capsules"][i];
    if !ask(IS_VALID, V::from(i)).await.yes()
        || !c["toolName"].is("bash")
        || !c["failureClass"].is("tool_nonzero_exit")
        || !c["exitCode"].integer().is_some_and(|n| n != 0)
        || c["checkId"] != V::Null
        || !source(c)
    {
        return false;
    }
    for pattern in [r"\bMSE_RECEIPT_GUARD\b", r"\bloadedVersion\b", MISSING] {
        if !test(pattern, &c["message"]).await {
            return false;
        }
    }
    let raw = ask(READ_COMMAND, V::from(i)).await;
    let command = if raw[0].yes() {
        if raw[1].text().is_some() {
            &raw[1]
        } else {
            &raw[1]["command"]
        }
    } else {
        &c["command"]
    };
    command == &input["lesson"]["check"]
        && (!input["canAdmit"].yes() || admits(&c["originSessionId"]).await)
}
fn matches_birth(row: &V, proof: &V) -> bool {
    row["ticket"] == proof["requestTicket"]
        && row["evidenceIds"].array().is_some()
        && [
            "requestHash",
            "sourceSessionId",
            "problemId",
            "entryId",
            "parentVersion",
            "evidenceIds",
        ]
        .iter()
        .all(|&key| row[key] == proof[key])
}
async fn birth(input: &V) -> V {
    let entry = &input["entry"];
    let version = &input["version"];
    let id = &input["entryId"];
    let Some(n) = version.integer().filter(|n| *n >= 2) else {
        return V::Null;
    };
    if id.text().is_none()
        || &entry["id"] != id
        || &entry["version"] != version
        || entry["parentVersion"].integer() != Some(n - 1)
        || !input["canAdmit"].yes()
    {
        return V::Null;
    }
    let lesson = &input["lesson"];
    let mut expected = record! {"entryId"=>id,"version"=>version,"problemId"=>&input["pid"],
    "parentVersion"=>&entry["parentVersion"],"evidenceIds"=>&lesson["evidenceIds"],"command"=>&lesson["check"]};
    let old = &entry["proof"];
    if !old.missing() {
        if !ask(CHECK_BIRTH, expected.clone()).await.yes()
            || !admits(&old["sourceSessionId"]).await
            || !admits(&old["guardSessionId"]).await
        {
            return V::Null;
        }
        let rows = ask(REQUESTS, expected).await;
        return match rows.array() {
            Some([]) => V::Bool(true),
            Some([row]) if matches_birth(row, old) => V::Bool(true),
            _ => V::Null,
        };
    }
    let rows = ask(REQUESTS, expected.clone()).await;
    let Some([row]) = rows.array() else {
        return V::Null;
    };
    if row["evidenceIds"] != lesson["evidenceIds"]
        || row["sourceSessionId"].units() == 0
        || !admits(&row["sourceSessionId"]).await
    {
        return V::Null;
    }
    let mut winner: Option<&V> = None;
    for (i, c) in input["capsules"].items().iter().enumerate() {
        if guard(input, i).await
            && (winner.is_none()
                || ask(COMPARE, list![&c["id"], &winner.unwrap()["id"]])
                    .await
                    .yes())
        {
            winner = Some(c)
        }
    }
    let Some(c) = winner else { return V::Null };
    for (key, value) in [
        ("requestTicket", &row["ticket"]),
        ("requestHash", &row["requestHash"]),
        ("sourceSessionId", &row["sourceSessionId"]),
        ("guardCapsuleId", &c["id"]),
        ("guardTurnKey", &c["turnKey"]),
        ("guardSessionId", &c["originSessionId"]),
    ] {
        expected.set(key, value)
    }
    ask(SIGN_BIRTH, expected).await
}
fn consistent(rows: &V, p: &V, receipt: bool) -> bool {
    let check = if receipt { RECEIPT } else { JSON };
    let kind = if receipt {
        "python_receipt_contract"
    } else {
        "python_json_loader"
    };
    let e = &rows["event"];
    if !e.missing()
        && !(e["checkId"].is(check)
            && e["passed"] == V::Bool(false)
            && e["entryId"] == p["entryId"]
            && e["entryVersion"] == p["entryVersion"]
            && (receipt || e["turnKey"] == p["turnKey"])
            && e["kind"].is(kind)
            && e["reason"] == p["reason"]
            && e["hash"] == p["summaryHash"])
    {
        return false;
    }
    let r = &rows["receipt"];
    if !r.missing()
        && !(r["settled"].yes()
            && r["outcome"].is("failed")
            && r["offered"].items().iter().any(|o| {
                o["id"] == p["entryId"]
                    && o["version"] == p["entryVersion"]
                    && !o["mode"].is("guard")
            })
            && r["methodFeedback"].items().iter().any(|o| {
                o["entryId"] == p["entryId"]
                    && o["version"] == p["entryVersion"]
                    && o["kind"].is("check_fail")
                    && o["checkId"].is(check)
            }))
    {
        return false;
    }
    let fact = &rows["fact"];
    fact.missing() || (fact["sessionId"] == p["originSessionId"] && fact["outcome"].is("failed"))
}
async fn checked(input: &V, i: usize, receipt: bool) -> bool {
    let c = &input["capsules"][i];
    let p = &c["checkProof"];
    let version = input["version"].integer();
    let code = if receipt { RECEIPT } else { JSON };
    let tool = if receipt {
        "mse_verify_python_receipt"
    } else {
        "mse_verify_python"
    };
    let name = if receipt { "receipt" } else { "JSON/BOM" };
    let prefix = format!("Python {name} objective check failed: ");
    if !c["checkId"].is(code)
        || !c["toolName"].is(tool)
        || !c["failureClass"].is("checker_contract_failure")
        || c["checkEventId"].text().is_none()
        || !p.plain()
        || !p["reason"].text().is_some_and(|reason| {
            c["message"].text().is_some_and(|m| {
                prefix
                    .encode_utf16()
                    .chain(reason.iter().copied())
                    .eq(m.iter().copied())
            })
        })
    {
        return false;
    }
    let mut expected = record! {"problemId"=>&input["pid"],"entryId"=>&input["entryId"],
    "checkEventId"=>&c["checkEventId"],"command"=>&input["lesson"]["check"],"reason"=>&p["reason"]};
    if !receipt {
        if !c["checkEventId"].hex()
            || !source(c)
            || !input["doc"].yes()
            || input["entryId"].text().is_none()
            || version.is_none()
            || !p["reason"].any(&[
                "output_mismatch",
                "bom_not_stripped",
                "parse_error",
                "source_write_attempted",
            ])
        {
            return false;
        }
        expected.set("entryVersion", &p["entryVersion"]);
        expected.set("turnKey", &c["turnKey"]);
        expected.set("originSessionId", &c["originSessionId"]);
    }
    if !ask(PROOF, list![i, receipt, expected]).await.yes()
        || version.is_some_and(|n| p["entryVersion"].integer().is_none_or(|x| x >= n))
    {
        return false;
    }
    let rows = ask(FETCH, list![&p["checkEventId"], &p["turnKey"]]).await;
    if !consistent(&rows, p, receipt) {
        return false;
    }
    if receipt {
        return true;
    }
    let prev = ask(PREVIOUS, list![&input["entryId"], &p["entryVersion"]]).await;
    prev.missing()
        || (prev["status"].is("needs_revision")
            && shape(&prev["lesson"], &input["pid"], false).await
            && prev["lesson"]["check"] == input["lesson"]["check"])
}
async fn supported(input: &V, receipt: bool) -> bool {
    let lesson = &input["lesson"];
    let mut exact = false;
    for id in lesson["evidenceIds"].items() {
        let Some((i, c)) = input["capsules"]
            .items()
            .iter()
            .enumerate()
            .find(|(_, c)| c.plain() && &c["id"] == id)
        else {
            return false;
        };
        if receipt && !ask(IS_VALID, V::from(i)).await.yes() {
            return false;
        }
        if checked(input, i, receipt).await {
            exact |= lesson["failurePattern"] == c["message"];
        } else if receipt {
            if !guard(input, i).await {
                return false;
            }
        } else if !source(c) || !test(BOM, &c["message"]).await {
            return false;
        }
    }
    receipt || exact || test(BOM, &lesson["failurePattern"]).await
}
pub async fn request(input: V) -> Option<V> {
    let kind = input["action"].id()?;
    let receipt = kind != 0;
    if !input["hasProblem"].yes()
        || (receipt && input["capsules"].array().is_none())
        || !shape(&input["lesson"], &input["pid"], receipt).await
    {
        return Some(if kind == 2 { V::Null } else { V::Bool(false) });
    }
    Some(match kind {
        2 => birth(&input).await,
        1 => V::from(supported(&input, true).await || !birth(&input).await.none()),
        0 => V::from(supported(&input, false).await),
        _ => return None,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_duplicate_or_reordered_evidence() {
        let mut lesson = record! {"evidenceIds"=>list!["a","b"],"rootIds"=>list!["a","b"]};
        assert!(identifiers(&lesson));
        lesson.set("rootIds", list!["b", "a"]);
        assert!(!identifiers(&lesson));
        lesson.set("rootIds", list!["b", "b"]);
        lesson.set("evidenceIds", list!["b", "b"]);
        assert!(!identifiers(&lesson));
        assert!(direct(&"python t/intake.py".into(), true));
        assert!(!direct(&"python t/script.py".into(), true));
    }
    #[test]
    fn rotated_rows_may_be_missing_but_never_contradictory() {
        let proof = record! {"originSessionId"=>"s","entryVersion"=>3,"entryId"=>"e"};
        assert!(consistent(&record! {}, &proof, false));
        let mut rows = record! {"fact"=>record!{"sessionId"=>"s","outcome"=>"failed"}};
        assert!(consistent(&rows, &proof, true));
        rows.set("event", record! {"passed"=>true});
        assert!(!consistent(&rows, &proof, false));
        rows.set("event", V::Missing);
        rows.set("fact", record! {"sessionId"=>"s2","outcome"=>"failed"});
        assert!(!consistent(&rows, &proof, true));
    }
}
