//! A digest is an index into a frozen, per-fact grant. Check live state,
//! versions, source access, material and token digest again at commit.
//! No host lookup may broaden a grant to a different capsule or date.
use crate::{
    chronicle::{fallback, string, visibility},
    daybook, editions,
    jobs::ask,
    materials, settlement as gate,
    wire::{V, list, record},
};
fn unique(out: &mut Vec<V>, value: impl Into<V>) {
    let v = value.into();
    if !out.contains(&v) {
        out.push(v)
    }
}
fn base(f: &V) -> V {
    record! {"key"=>&f["key"],"kind"=>&f["kind"],"scope"=>string(&f["scope"]),
    "environment"=>string(&f["environment"]),"visibility"=>if f["visibility"].is("scoped"){"scoped"}else{"global"},
    "temporary"=>f["temporary"].yes()}
}
async fn hash(v: V) -> V {
    ask(3, v).await
}
async fn capsule(problem: &V, id: &V, freeze: bool) -> Option<V> {
    if !freeze && *id == V::Null {
        return None;
    }
    let c = ask(12, list![problem, id, freeze]).await;
    let sid = &c["originSessionId"];
    let mut phase = gate::evidence_step(0, c.plain() as u32, (sid.units() > 0) as u32, 0);
    if phase == 1 {
        phase = gate::evidence_step(phase, 0, 0, ask(1, sid.clone()).await.yes() as u32)
    }
    if phase == 2 {
        phase = gate::evidence_step(
            phase,
            0,
            0,
            ask(2, materials::capsule_text(&c)).await.yes() as u32,
        )
    }
    (phase == 3).then_some(c)
}
async fn tokens(capsules: &[V]) -> V {
    ask(
        13,
        V::from(
            capsules
                .iter()
                .map(|c| record! {"message"=>&c["message"],"command"=>&c["command"]})
                .collect::<Vec<_>>(),
        ),
    )
    .await
}
async fn evidence_hash(id: &V, at: &V, words: &V) -> V {
    let mut sorted = words.items().to_vec();
    sorted.sort_by(|a, b| a.text().cmp(&b.text()));
    hash(list![id, at, sorted]).await
}
pub async fn freeze(f: &V) -> V {
    let mut b = base(f);
    if f["kind"].is("failure") {
        let (ids, digest) = if let Some(c) = capsule(&f["problemId"], &f["capsuleId"], true).await {
            let h = tokens(std::slice::from_ref(&c)).await;
            (list![&c["id"]], evidence_hash(&c["id"], &c["at"], &h).await)
        } else {
            (list![], evidence_hash(&V::Null, &V::Null, &list![]).await)
        };
        b.set("problemId", &f["problemId"]);
        b.set("evidenceIds", ids);
        b.set("evidenceDigest", digest)
    } else {
        let e = ask(14, f["entryId"].clone()).await;
        b.set("entryId", e["id"].maybe());
        b.set("entryVersion", e["version"].maybe());
        b.set(
            "entryStatus",
            if e.none() { &V::Null } else { &e["status"] },
        );
        if f["kind"].is("check") {
            b.set("passed", f["passed"].yes())
        } else {
            b.set("instruction", fallback(&e["instruction"], ""))
        }
    }
    b.set("contentHash", hash(b.clone()).await);
    b
}
fn without_punctuation(t: V) -> V {
    if let V::Text(mut text) = t {
        while text
            .last()
            .is_some_and(|c| [0x3002, 0xff0e, 46, 0xff01, 33, 0xff1b, 59].contains(c))
        {
            text.pop();
        }
        V::Text(text)
    } else {
        V::Null
    }
}
async fn echo(t: &V) -> V {
    without_punctuation(ask(17, t.clone()).await)
}
type Decision = Result<(V, bool), V>;
fn reject(code: &str) -> Decision {
    Err(V::from(code))
}
fn linked(id: &V) -> Decision {
    Ok((id.clone(), false))
}
fn ignore() -> Decision {
    Ok((V::Null, false))
}
async fn check_echo(route: u32, r: &V, action: &V) -> Decision {
    let e = if route == 2 && r["entryId"].none() {
        V::Missing
    } else {
        ask(14, r["entryId"].clone()).await
    };
    let status = gate::digest_source(
        route,
        (!e.missing()) as u32,
        e["status"].is("retired") as u32,
        (e["version"] == r["entryVersion"]) as u32,
        (e["status"] == r["entryStatus"]) as u32,
    );
    if status != 0 {
        return reject(
            [
                "",
                "digest_source_missing",
                "digest_source_retired",
                "digest_source_stale",
                "digest_check_unbound",
            ][status as usize],
        );
    }
    if route == 1 {
        let current=hash(record!{"key"=>&r["key"],"kind"=>"correction","scope"=>&e["originScope"],
            "environment"=>&e["originEnvironment"],"visibility"=>&e["visibility"],
            "temporary"=>ask(16,e["instruction"].clone()).await,"entryId"=>&e["id"],
            "entryVersion"=>&e["version"],"entryStatus"=>&e["status"],"instruction"=>&e["instruction"]}).await;
        let same = echo(&action["instruction"]).await == echo(&e["instruction"]).await;
        match gate::digest_faithful(
            route,
            (current == r["contentHash"]) as u32,
            same as u32,
            0,
            0,
            0,
        ) {
            1 => return reject("digest_source_stale"),
            2 => return reject("digest_correction_unfaithful"),
            _ => {}
        }
    } else {
        let current=hash(record!{"key"=>&r["key"],"kind"=>"check","scope"=>&r["scope"],"environment"=>&r["environment"],
            "visibility"=>&r["visibility"],"temporary"=>&r["temporary"],"entryId"=>&e["id"],"entryVersion"=>&e["version"],
            "entryStatus"=>&e["status"],"passed"=>r["passed"].yes()}).await;
        if current != r["contentHash"] {
            return reject("digest_source_stale");
        }
    }
    linked(&e["id"])
}
struct Origin {
    scope: V,
    env: V,
    visibility: V,
}
fn create(id: V, problem: &V, lesson: &V, refs: &[V], origin: Origin, created: &V, day: &V) -> V {
    let sessions = editions::unique(
        &V::from(
            refs.iter()
                .map(|c| c["originSessionId"].clone())
                .collect::<Vec<_>>(),
        ),
        usize::MAX,
    );
    let mut entry = record! {"id"=>id,"type"=>"lesson","status"=>"pending","instruction"=>&lesson["instruction"],
    "applicability"=>lesson["applicability"].prefix(usize::MAX,160,usize::MAX),"exclusions"=>"",
    "visibility"=>origin.visibility,"originScope"=>origin.scope,"originEnvironment"=>origin.env,
    "originSession"=>if sessions.len()==1{&sessions[0]}else{&V::Null}};
    if (2..=4).contains(&sessions.len()) {
        entry.set("originSessions", sessions)
    }
    entry.set("lesson",record!{"problemId"=>&problem["id"],"evidenceRevision"=>&problem["attemptedRevision"],
        "evidenceIds"=>&lesson["rootCause"]["evidenceIds"],"failurePattern"=>&lesson["failurePattern"],
        "rootCause"=>&lesson["rootCause"],"repairSteps"=>&lesson["repairSteps"],"verification"=>&lesson["verification"]});
    entry.set("problemSignature", &problem["signature"]);
    entry.set("version", 1);
    entry.set("parentVersion", V::Null);
    entry.set("superseded", V::Null);
    entry.set("injected", 0);
    entry.set("recurrences", 0);
    entry.set("createdAt", created);
    entry.set("updatedAt", created);
    entry.set("lastInjectedAt", V::Null);
    entry.set("evidenceHash", V::Null);
    entry.set("methodStats", editions::stats(&V::from(1), created, true));
    entry.set("factDigest", V::Null);
    entry.set("digestDay", day);
    entry.set("importedFrom", V::Null);
    entry
}
async fn lesson(x: &V, refs: &[&V], p: &V, i: usize) -> Decision {
    let r = refs[0];
    let mut capsules = vec![];
    let mut ids = Vec::new();
    let mut distinct = Vec::new();
    for row in refs {
        let id = if row["evidenceIds"].items().len() == 1 {
            &row["evidenceIds"][0]
        } else {
            &V::Null
        };
        let Some(c) = capsule(&p["id"], id, false).await else {
            return reject("digest_source_stale");
        };
        let actual =
            evidence_hash(&c["id"], &c["at"], &tokens(std::slice::from_ref(&c)).await).await;
        if gate::evidence_step(3, 0, 0, (actual == row["evidenceDigest"]) as u32) != 4 {
            return reject("digest_source_stale");
        }
        if let Some(at) = ids.iter().position(|v| *v == c["id"]) {
            distinct[at] = c.clone()
        } else {
            ids.push(c["id"].clone());
            distinct.push(c.clone())
        }
        capsules.push(c);
    }
    let words = tokens(&distinct).await;
    let digest = evidence_hash(
        &r["evidenceIds"][0].maybe(),
        &capsules[0]["at"].maybe(),
        &words,
    )
    .await;
    if ids.is_empty() {
        return reject("digest_evidence_unproven");
    }
    let scope = string(&p["scope"]);
    let env = string(&p["environment"]);
    let vis = visibility(&p["scope"], &x["instance"]);
    let current=hash(record!{"key"=>&r["key"],"kind"=>"failure","scope"=>&scope,"environment"=>&env,"visibility"=>&vis,
        "temporary"=>ask(16,fallback(&p["summary"],"")).await,"problemId"=>&p["id"],"evidenceIds"=>V::from(ids.clone()),"evidenceDigest"=>digest}).await;
    match gate::digest_faithful(
        3,
        (current == r["contentHash"]) as u32,
        0,
        vis.is("scoped") as u32,
        (!scope.none()) as u32,
        (!env.none()) as u32,
    ) {
        1 => return reject("digest_source_stale"),
        3 => return reject("digest_scope_unproven"),
        _ => {}
    }
    let verdict = ask(18, list![i, ids, words]).await;
    match gate::digest_link(
        verdict["ok"].yes() as u32,
        verdict["abstained"].yes() as u32,
        0,
        0,
    ) {
        -1 => return Err(fallback(&verdict["code"], "digest_lesson_invalid")),
        -2 => return reject("digest_lesson_abstained"),
        _ => {}
    }
    let lesson = &verdict["lesson"];
    let key = ask(17, lesson["instruction"].clone()).await;
    if gate::digest_link(1, 0, ask(19, key.clone()).await.yes() as u32, 0) == 0 {
        return ignore();
    }
    let id = ask(20, list![fallback(&scope, &p["scope"]), key]).await;
    if gate::digest_link(1, 0, 0, (!ask(14, id.clone()).await.missing()) as u32) == 1 {
        return linked(&id);
    }
    let e = create(
        id.clone(),
        p,
        lesson,
        &capsules,
        Origin {
            scope,
            env,
            visibility: vis,
        },
        &ask(4, V::Null).await,
        &x["row"]["digestDay"],
    );
    ask(21, e).await;
    Ok((id, true))
}
async fn action(x: &V, i: usize, a: &V) -> Decision {
    let row = &x["row"];
    let ids = &a["factRefs"];
    let valid = ids.items().iter().all(|r| {
        r.id()
            .is_some_and(|n| n > 0 && n <= row["count"].id().unwrap_or_default())
    });
    if gate::digest_instruction(
        a["chars"].num().unwrap_or(-1.) as i32,
        a["bytes"].num().unwrap_or(-1.) as i32,
        a["unsafe"].yes() as u32,
        a["length"].num().unwrap_or(-1.) as i32,
        valid as u32,
    ) == 0
    {
        return ignore();
    }
    let admission = &row["digestAdmission"];
    if admission.array().is_none() {
        return reject("digest_admission_unproven");
    }
    let refs: Vec<_> = ids
        .items()
        .iter()
        .map(|n| &admission[n.id().unwrap_or(0).saturating_sub(1)])
        .collect();
    if refs.is_empty() {
        return ignore();
    }
    let r = refs[0];
    let mixed = refs.iter().any(|v| v["kind"] != r["kind"]);
    let route = gate::digest_route(
        refs.iter().any(|v| !v.plain()) as u32,
        refs.iter().any(|v| v["temporary"].yes()) as u32,
        1 + mixed as u32,
        r["kind"].is("correction") as u32,
        r["kind"].is("failure") as u32,
    );
    if route < 0 {
        return reject(
            [
                "",
                "digest_factref_invalid",
                "digest_temporary_scope",
                "digest_action_mixed",
            ][(-route) as usize],
        );
    }
    let route = route as u32;
    let key = if route == 3 { "problemId" } else { "entryId" };
    let problem = if route == 3 {
        ask(15, r[key].clone()).await
    } else {
        V::Missing
    };
    let bound = if problem["lessonId"].none() {
        V::Missing
    } else {
        ask(14, problem["lessonId"].clone()).await
    };
    let choice = gate::digest_binding(
        route,
        (!r["entryId"].none()) as u32,
        refs.iter().all(|v| v[key] == r[key]) as u32,
        !problem.missing() as u32,
        (problem["lessonId"] != V::Null) as u32,
        (!bound.missing() && !bound["status"].is("retired")) as u32,
    );
    match choice {
        -1 => reject("digest_source_missing"),
        -2 => reject("digest_action_mixed"),
        -3 => reject("digest_lesson_unavailable"),
        2 => linked(&bound["id"]),
        _ if route != 3 => check_echo(route, r, a).await,
        _ => lesson(x, &refs, &problem, i).await,
    }
}
pub async fn settle(x: &V) -> V {
    if gate::digest_shape(
        x["schema"].is("mse-daily-digest-v1") as u32,
        x["bytes"].num().unwrap_or(-1.) as i32,
        x["unsafe"].yes() as u32,
        x["length"].num().unwrap_or(-1.) as i32,
    ) == 0
    {
        return record! {"ok"=>false,"code"=>"digest_invalid"};
    }
    let row = &x["row"];
    let mut ids = vec![];
    let mut rejected = vec![];
    let mut added = 0;
    for i in 0..x["length"].id().unwrap_or(0) {
        let a = ask(23, V::from(i)).await;
        match action(x, i, &a).await {
            Ok((id, fresh)) => {
                if !id.none() {
                    if fresh {
                        ids.push(id);
                        added += 1
                    } else {
                        unique(&mut ids, id)
                    }
                }
            }
            Err(code) => unique(&mut rejected, code),
        }
    }
    let summary = x["summary"].prefix(usize::MAX, 200, usize::MAX);
    let ids = V::from(ids);
    let rejected = V::from(rejected);
    let patch = daybook::close(&x["processed"], row, &ids, &rejected, &summary);
    let mut digest = record! {"lastDoneDay"=>&row["digestDay"],"lastRunAt"=>ask(4,V::Null).await,
    "waitReason"=>V::Null,"backlog"=>V::from(x["backlog"].items().iter().filter(|v|**v!=row["digestDay"]).cloned().collect::<Vec<_>>())};
    let result = if patch.none() {
        digest.set("waitReason", "digest_ledger_full");
        record! {"ok"=>false,"code"=>"digest_ledger_full"}
    } else {
        record! {"ok"=>true,"added"=>added,"entryIds"=>ids,"summary"=>summary,"rejected"=>rejected}
    };
    ask(22, list![digest, patch]).await;
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn echoes_ignore_terminal_markers_only() {
        assert_eq!(without_punctuation("原文。！".into()), V::from("原文"));
        assert_ne!(without_punctuation("原。文".into()), V::from("原文"));
    }
    #[test]
    fn unknown_origin_cannot_come_from_the_problem() {
        let p = record! {"origin"=>"later"};
        let e = create(
            V::Null,
            &p,
            &V::Null,
            &[record! {"originSessionId"=>V::Null}],
            Origin {
                scope: V::Null,
                env: V::Null,
                visibility: "global".into(),
            },
            &V::from(0),
            &V::Null,
        );
        assert!(e["originSession"].none());
        assert!(e["originSessions"].missing());
    }
}
