//! A lesson is judged against the request's frozen evidence and the
//! currently admissible failed mechanisms, then archived and replaced as
//! one write. A refused archive must roll back *all* earlier changes here.
use super::*;
use crate::editions;

fn body(problem: &V, lesson: &V) -> V {
    record! {"problemId"=>&problem["id"],"evidenceRevision"=>&problem["attemptedRevision"],
    "evidenceIds"=>&lesson["rootCause"]["evidenceIds"],"failurePattern"=>&lesson["failurePattern"],
    "rootCause"=>&lesson["rootCause"],"repairSteps"=>&lesson["repairSteps"],"verification"=>&lesson["verification"]}
}
fn applicability(lesson: &V) -> V {
    lesson["applicability"].prefix(usize::MAX, 160, usize::MAX)
}
fn one(snapshot: &V) -> V {
    if snapshot["sessions"].items().len() == 1 {
        snapshot["sessions"][0].clone()
    } else {
        V::Null
    }
}
async fn create(link: &V, l: &V) -> Option<V> {
    let id = ask(
        ENTRY_KEY,
        list!["lesson", &link["scope"], &l["instruction"]],
    )
    .await;
    let at = now().await;
    let snap = ask(SNAPSHOT, V::Null).await;
    let mut entry = record! {"id"=>&id,"type"=>"lesson","status"=>"pending","instruction"=>&l["instruction"],
    "applicability"=>applicability(l),"exclusions"=>"","visibility"=>"global","originScope"=>&link["scope"],
    "originEnvironment"=>&link["environment"],"originSession"=>one(&snap)};
    if snap["sessions"].items().len() > 1 {
        entry.set("originSessions", &snap["sessions"])
    }
    entry.set("lesson", body(link, l));
    entry.set("problemSignature", &link["signature"]);
    entry.set("version", 1);
    entry.set("parentVersion", V::Null);
    entry.set("superseded", V::Null);
    entry.set("injected", 0);
    entry.set("recurrences", 0);
    entry.set("createdAt", &at);
    entry.set("updatedAt", &at);
    entry.set("lastInjectedAt", V::Null);
    entry.set("evidenceHash", V::Null);
    entry.set("methodStats", editions::stats(&1.into(), &at, true));
    for key in ["factDigest", "digestDay", "importedFrom"] {
        entry.set(key, V::Null)
    }
    ask(APPEND, entry).await;
    patch(LINK, record! {"lessonId"=>&id,"lessonVersion"=>1}).await;
    patch(
        LINK,
        ledger::transition(&list![9, link, now().await, 1, V::Missing, "undefined"])?,
    )
    .await;
    Some(record! {"ok"=>true,"entryId"=>id})
}
fn failed(r: &V, e: &V) -> bool {
    let count = |v: &V| v.num().is_some_and(|n| n > 0.);
    r["entryId"] == e["id"]
        && r["version"]
            .num()
            .zip(e["version"].num())
            .is_some_and(|(a, b)| a < b)
        && r["hasLesson"].yes()
        && (r["status"].is("needs_revision") || count(&r["recurrences"]) || count(&r["checkFails"]))
}
async fn history(e: &V, key: &V) -> Option<V> {
    let mut matched = V::Missing;
    let mut start = 0;
    loop {
        let page = ask(HISTORY, start.into()).await;
        for (i, h) in page["rows"].items().iter().enumerate() {
            if failed(h, e) {
                let previous = ask(ADMIT, (i + start).into()).await;
                if &previous == key && matched.missing() {
                    matched = h["version"].clone()
                }
            }
        }
        let Some(next) = page["next"].id() else { break };
        if next <= start {
            return None;
        }
        start = next;
    }
    Some(matched)
}
async fn revise(req: &Request<'_>, link: &V, l: &V) -> Option<V> {
    let parent = ask(EDITION, l.clone()).await;
    if parent.missing() {
        req.close("entry_gone", false).await;
        patch(LINK, record! {"ticket"=>V::Null}).await;
        return Some(error("entry_gone"));
    }
    let key = &parent["nextKey"];
    let same = [&req.row["methodFingerprint"], &parent["key"]]
        .into_iter()
        .any(|p| p.units() > 0 && p == key);
    let matched = history(&parent, key).await?;
    if policy::revise_edition(same as u32, (!matched.missing()) as u32, 0) == 0 {
        patch(RECEIPT, record! {"verdictCode"=>"repeated_mechanism"}).await;
        req.close("repeated_mechanism", false).await;
        patch(
            PARENT,
            record! {"status"=>"needs_revision","updatedAt"=>now().await},
        )
        .await;
        patch(LINK, record! {"ticket"=>V::Null}).await;
        let mut out = record! {"ok"=>true,"revision"=>"no_change","reason"=>"repeated_mechanism"};
        if !matched.missing() {
            out.set("matchedVersion", matched)
        }
        return Some(out);
    }
    let archived = ask(ARCHIVE, list![now().await, "matched_recurrence"]).await;
    if policy::revise_edition(0, 0, if archived["ok"].yes() { 2 } else { 1 }) != 3 {
        return Some(record! {"rollback"=>&archived["code"]});
    }
    let version = V::from(parent["version"].num()? + 1.);
    let replaced = record! {"instruction"=>&parent["instruction"],"version"=>&parent["version"],
    "steps"=>&parent["steps"],"verification"=>&parent["verification"]};
    let mut changes = record! {"superseded"=>replaced,"instruction"=>&l["instruction"],"applicability"=>applicability(l),
    "lesson"=>body(link,l),"parentVersion"=>&parent["version"],"version"=>&version,"status"=>"pending",
    "methodStats"=>editions::stats(&version,&now().await,true),"evidenceHash"=>V::Null};
    let snap = ask(SNAPSHOT, V::Null).await;
    changes.set("originSession", one(&snap));
    let mut remove = vec![V::from("pythonReceiptBirthProof")];
    if snap["sessions"].items().len() > 1 {
        changes.set("originSessions", &snap["sessions"])
    } else {
        remove.push("originSessions".into())
    }
    changes.set("updatedAt", now().await);
    clear(PARENT, changes, remove.into()).await;
    patch(LINK, record! {"ticket"=>V::Null}).await;
    Some(record! {"ok"=>true,"revision"=>"replaced","version"=>version})
}
pub(super) async fn apply(req: &Request<'_>, reflect: bool) -> Option<V> {
    let link = ask(PROBLEM, LINK.into()).await;
    if link.none() || link["ticket"] != req.row["ticket"] {
        patch(RECEIPT, record! {"settled"=>true}).await;
        req.close("ticket_mismatch", false).await;
        return Some(refused("problem_ticket_mismatch"));
    }
    let v = ask(PARSE, V::Null).await;
    let action = policy::work_lesson(
        v["ok"].yes() as u32,
        v["abstained"].yes() as u32,
        reflect as u32,
    );
    patch(RECEIPT, record! {"settled"=>true}).await;
    match action {
        1 => {
            let fields = if let Some(f) = v["fields"].array() {
                V::Array(
                    f.iter()
                        .filter(|s| s.text().is_some() && s.units() <= 24)
                        .take(8)
                        .cloned()
                        .collect(),
                )
            } else {
                V::Null
            };
            let code = &v["code"];
            patch(RECEIPT,record!{"verdictCode"=>code.prefix(usize::MAX,32,usize::MAX),"verdictFields"=>fields}).await;
            req.close(code, false).await;
            if reflect {
                patch(
                    LINK,
                    ledger::transition(&list![9, &link, now().await, 2, code, code])?,
                )
                .await
            }
            Some(refused(code))
        }
        2 => {
            req.close("abstained", false).await;
            if reflect {
                patch(
                    LINK,
                    ledger::transition(&list![9, &link, now().await, 0, V::Missing, "undefined"])?,
                )
                .await
            }
            Some(record! {"ok"=>true,"skipped"=>"abstained","missing"=>&v["missing"]})
        }
        _ => {
            req.close("committed", false).await;
            if action == 3 {
                create(&link, &v["lesson"]).await
            } else {
                revise(req, &link, &v["lesson"]).await
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_history_needs_a_real_older_edition_in_the_same_family() {
        let mut r = record! {"version"=>1,"entryId"=>"a","hasLesson"=>true,"status"=>"pending","checkFails"=>1};
        let e = record! {"id"=>"a","version"=>2};
        assert!(failed(&r, &e));
        r.set("hasLesson", false);
        assert!(!failed(&r, &e));
        r.set("hasLesson", true);
        r.set("entryId", "b");
        assert!(!failed(&r, &e));
        r.set("entryId", "a");
        r.set("version", 2);
        assert!(!failed(&r, &e))
    }
    #[test]
    fn unknown_and_multi_source_never_pick_an_arbitrary_first_session() {
        assert_eq!(one(&record! {"sessions"=>list!["a","b"]}), V::Null);
        assert_eq!(one(&record! {"sessions"=>list![]}), V::Null)
    }
}
