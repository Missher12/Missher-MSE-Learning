//! Trusted observations. The host projects immutable fields, computes
//! digests and applies patches under a single writer lease. Identity, legacy
//! authorizations, TTL, revision counting and in-flight cases live here.
use crate::{
    evidence::FAILURE_CLASSES,
    jobs::ask,
    learning, number,
    wire::{self, V, list, record},
};
const KINDS: &[&str] = &[
    "tool_failure",
    "task_failure",
    "user_correction",
    "checker_failure",
];
const STATES: &[&str] = &[
    "observed",
    "eligible",
    "reflecting",
    "closed",
    "waiting_budget",
    "abstained",
    "waiting_evidence",
    "candidate_created",
];
const SOURCES: &[&str] = &["host_event", "direct_user", "host_checker"];
const WAIT: f64 = 1_800_000.;
const TTL: f64 = 90. * 86_400_000.;
const DEFER: &[&str] = &[
    "source_unbound",
    "source_route_unbound",
    "source_unavailable",
    "source_archived",
    "source_route_changed",
    "source_route_unavailable",
    "host_state_unknown",
    "scope_mismatch",
    "environment_mismatch",
    "recovery_summary_unsafe",
    "recovery_refused",
    "source_reasoning_unavailable",
    "source_endpoint_unavailable",
    "provider_driver_unsupported",
    "source_capacity",
];
const REASONS: &[&str] = &[
    "",
    "problem_kind_not_reflectable",
    "reflection_in_flight",
    "problem_closed",
    "evidence_below_threshold",
    "revision_already_attempted",
    "problem_not_eligible",
];
fn null_or_text(v: &V, n: usize) -> bool {
    *v == V::Null || v.bounded(n)
}
fn text_or_null(v: &V, n: usize) -> V {
    if v.bounded(n) { v.clone() } else { V::Null }
}
fn hex_or_null(v: &V) -> V {
    if v.hex() { v.clone() } else { V::Null }
}
fn empty_slot(v: &V) -> V {
    if v.none() { V::from("") } else { v.clone() }
}
fn prefix(v: &V, max: usize) -> V {
    let s = v.text().unwrap_or_default();
    V::Text(s[..s.len().min(max)].to_vec())
}
fn origin(p: &V, at: &V) -> V {
    if p["sessionId"].units() == 0 {
        return V::Null;
    }
    let r = &p["route"];
    record! {"sessionId"=>prefix(&p["sessionId"],512),"turnHash"=>hex_or_null(&p["turnHash"]),
    "provider"=>text_or_null(&r["provider"],32),"model"=>text_or_null(&r["model"],64),
    "reasoningEffort"=>text_or_null(&r["reasoningEffort"],16),"routeId"=>hex_or_null(&p["routeId"]),
    "at"=>if at.finite(){at.clone()}else{0.into()}}
}
fn valid_origin(p: &V) -> bool {
    p.allowed(&[
        "sessionId",
        "turnHash",
        "provider",
        "model",
        "reasoningEffort",
        "routeId",
        "at",
    ]) && p["sessionId"].bounded(512)
        && (p["turnHash"] == V::Null || p["turnHash"].hex())
        && null_or_text(&p["provider"], 32)
        && null_or_text(&p["model"], 64)
        && null_or_text(&p["reasoningEffort"], 16)
        && (p["routeId"].none() || p["routeId"].hex())
        && p["at"].finite()
}
fn keys(p: &V) -> V {
    let class = &p["failureClass"];
    let kind = &p["kind"];
    if !p["owner"].hex()
        || !p["scope"].hex()
        || !p["environment"].hex()
        || !kind.any(KINDS)
        || !null_or_text(&p["taskClass"].maybe(), 64)
        || !null_or_text(&p["toolName"].maybe(), 64)
        || !class.none()
            && (kind.is("user_correction")
                || !class.any(FAILURE_CLASSES)
                || kind.is("checker_failure") && !class.is("checker_contract_failure"))
        || !p["signature"].none() && !p["signature"].hex()
    {
        return V::Null;
    }
    let mut common = list![&p["owner"], &p["scope"], &p["environment"], kind]
        .items()
        .to_vec();
    let mut event = common.clone();
    common.extend(
        ["taskClass", "toolName", "failureClass", "signature"]
            .iter()
            .map(|&k| empty_slot(&p[k])),
    );
    event.extend([p["turnHash"].clone(), p["eventId"].clone()]);
    list![common, event]
}
fn title(v: &V) -> bool {
    (1..=240).contains(&v.points()) && v.trim().units() > 0
}
fn repair(id: &V, p: &V) -> bool {
    if !p.allowed(&[
        "policy",
        "problemId",
        "evidenceRevision",
        "priorTicket",
        "authorizationId",
        "authorizationRef",
        "failureCode",
        "finishKind",
        "priorMaxTokens",
        "priorUsage",
        "state",
        "authorizedAt",
        "retryTicket",
        "consumedAt",
        "supersededAt",
    ]) {
        return false;
    }
    let u = &p["priorUsage"];
    let name = p["authorizationId"].text().unwrap_or_default();
    if !p["policy"].is("problem-recovery-reflection-repair-v1")
        || p["problemId"] != *id
        || !p["evidenceRevision"].integer().is_some_and(|n| n >= 0)
        || !p["priorTicket"].bounded(64)
        || !(8..=96).contains(&name.len())
        || !name
            .iter()
            .enumerate()
            .all(|(i, &c)| matches!(c,48..=57|97..=122) || i > 0 && c == 45)
        || !p["authorizationRef"].hex()
        || !p["failureCode"].is("reflection_invalid_json")
        || !p["finishKind"].is("not_retained")
        || p["priorMaxTokens"].integer() != Some(384)
        || !u.allowed(&["known", "promptTokens", "completionTokens", "totalTokens"])
        || !u["known"].yes()
        || !u["promptTokens"]
            .integer()
            .is_some_and(|n| n >= 0 && u["totalTokens"].integer() == Some(n + 384))
        || u["completionTokens"].integer() != Some(384)
        || !p["authorizedAt"].finite()
    {
        return false;
    }
    let unused = p["retryTicket"].missing() && p["consumedAt"].missing();
    (p["state"].is("authorized") && unused && p["supersededAt"].missing())
        || (p["state"].is("consumed")
            && p["retryTicket"].bounded(64)
            && p["consumedAt"].finite()
            && p["supersededAt"].missing())
        || (p["state"].is("superseded") && unused && p["supersededAt"].finite())
}
fn valid_row(p: &V) -> bool {
    p.allowed(&[
        "id",
        "key",
        "kind",
        "state",
        "source",
        "scope",
        "environment",
        "owner",
        "taskClass",
        "toolName",
        "failureClass",
        "signature",
        "capsules",
        "capsuleDropped",
        "summary",
        "evidenceRevision",
        "attemptedRevision",
        "lessonId",
        "lessonVersion",
        "evidence",
        "count",
        "firstAt",
        "lastAt",
        "updatedAt",
        "reason",
        "nextAttemptAt",
        "ticket",
        "origin",
        "recoveryRepair",
    ]) && (p["origin"].none() || valid_origin(&p["origin"]))
        && (p["recoveryRepair"].missing() || repair(&p["id"], &p["recoveryRepair"]))
        && (p["signature"].none() || p["signature"].hex())
        && (p["capsules"].missing()
            || p["capsules"]
                .array()
                .is_some_and(|a| a.len() <= 3 && a.iter().all(V::yes)))
        && (p["capsuleDropped"].missing()
            || p["capsuleDropped"]
                .integer()
                .is_some_and(|n| (0..=4096).contains(&n)))
        && ["id", "key", "scope", "environment", "owner"]
            .iter()
            .all(|&k| p[k].hex())
        && p["kind"].any(KINDS)
        && p["state"].any(STATES)
        && p["source"].any(SOURCES)
        && null_or_text(&p["taskClass"], 64)
        && null_or_text(&p["toolName"], 64)
        && (p["failureClass"] == V::Null || p["failureClass"].any(FAILURE_CLASSES))
        && title(&p["summary"])
        && ["evidenceRevision", "attemptedRevision"]
            .iter()
            .all(|&k| p[k].integer().is_some_and(|n| n >= 0))
        && (p["lessonId"] == V::Null || p["lessonId"].text().is_some_and(|t| t.len() <= 40))
        && (p["lessonVersion"] == V::Null || p["lessonVersion"].integer().is_some_and(|n| n > 0))
        && p["evidence"].array().is_some_and(|a| {
            a.len() <= 16
                && a.iter().all(|e| {
                    e.allowed(&["eventId", "turnHash", "at"])
                        && e["eventId"].hex()
                        && e["turnHash"].hex()
                        && e["at"].finite()
                })
        })
        && p["count"]
            .integer()
            .is_some_and(|n| (0..=4096).contains(&n))
        && ["firstAt", "lastAt", "updatedAt", "nextAttemptAt"]
            .iter()
            .all(|&k| p[k].finite())
        && null_or_text(&p["reason"], 64)
        && null_or_text(&p["ticket"], 64)
}
fn initial(id: &V, input: &V, at: &V, origin: &V) -> V {
    record! {"id"=>id,"key"=>id,"kind"=>&input["kind"],"state"=>"observed","source"=>&input["source"],
    "scope"=>&input["scope"],"environment"=>&input["environment"],"owner"=>&input["owner"],
    "taskClass"=>input["taskClass"].maybe(),"toolName"=>input["toolName"].maybe(),
    "failureClass"=>input["failureClass"].maybe(),"signature"=>input["signature"].maybe(),
    "summary"=>&input["summary"],"evidenceRevision"=>0,"attemptedRevision"=>0,
    "lessonId"=>V::Null,"lessonVersion"=>V::Null,"evidence"=>list![],"count"=>0,"firstAt"=>at,
    "lastAt"=>at,"updatedAt"=>at,"reason"=>V::Null,"nextAttemptAt"=>0,"ticket"=>V::Null,"origin"=>origin}
}
fn revision(p: &V) -> f64 {
    p["evidenceRevision"].num().unwrap_or(f64::NAN)
}
fn attempted(p: &V) -> f64 {
    p["attemptedRevision"].num().unwrap_or(f64::NAN)
}
fn state(p: &V) -> u32 {
    STATES
        .iter()
        .position(|s| p["state"].is(s))
        .map_or(u32::MAX, |i| i as u32)
}
fn legacy_wait(p: &V) -> bool {
    p["state"].is("waiting_budget")
        && (p["reason"] == V::Null || p["reason"].is("reflection_budget"))
}
fn refusal(p: &V, auth: &V) -> usize {
    let wait = (p["state"].is("waiting_evidence")
        && (p["reason"].is("reflection_interrupted") || p["reason"].any(DEFER)))
        || (p["state"].is("waiting_budget")
            && (p["reason"].is("reflection_budget") || p["reason"].any(DEFER)));
    let retry = wait
        && auth["state"].is("authorized")
        && repair(&p["id"], auth)
        && auth["evidenceRevision"] == p["evidenceRevision"]
        && revision(p) == attempted(p)
        && p["ticket"] == V::Null
        && p["lessonId"] == V::Null;
    learning::recovery(
        p["kind"].any(&["tool_failure", "task_failure", "checker_failure"]) as u32,
        state(p),
        revision(p),
        attempted(p),
        retry as u32,
    ) as usize
}
fn ready(p: &V, now: f64, auth: &V) -> bool {
    refusal(p, auth) == 0 && (legacy_wait(p) || now >= p["nextAttemptAt"].num().unwrap_or(f64::NAN))
}
fn advance(x: &V) -> Option<V> {
    let mut p = x[1].clone();
    let now = x[2].num()?;
    let mut entries = p["evidence"].items().to_vec();
    if entries.len() >= 16 {
        entries.remove(0);
    }
    entries.push(record! {"eventId"=>&x[3],"turnHash"=>&x[4],"at"=>now});
    p.set("evidence", entries);
    p.set("count", (p["count"].num()? + 1.).min(4096.));
    p.set("evidenceRevision", revision(&p) + 1.);
    p.set("lastAt", now);
    p.set("updatedAt", now);
    if legacy_wait(&p) {
        p.set(
            "state",
            if revision(&p) >= 2. {
                "eligible"
            } else {
                "observed"
            },
        );
        p.set("nextAttemptAt", 0);
        p.set("reason", "legacy_reflection_wait_removed");
    }
    if p["recoveryRepair"]["state"].is("authorized") {
        let mut a = p["recoveryRepair"].clone();
        a.set("state", "superseded");
        a.set("supersededAt", now);
        p.set("recoveryRepair", a);
    }
    // The in-flight ticket owns the earlier revision until settlement.
    if p["state"].is("reflecting") {
        return Some(list![p, false]);
    }
    p.set("ticket", V::Null);
    let step = learning::observe(state(&p), revision(&p), attempted(&p));
    if step > 0 {
        p.set("state", if step == 2 { "observed" } else { "eligible" });
    }
    if step >= 2 {
        p.set("reason", V::Null);
    }
    let available = ready(&p, now, &p["recoveryRepair"]);
    if available {
        p.set("reason", "ready_for_reflection");
    }
    Some(list![p, available])
}
pub(crate) fn transition(x: &V) -> Option<V> {
    let p = &x[1];
    let now = x[2].num()?;
    let event = x[3].id()?;
    let until = p["nextAttemptAt"].num().unwrap_or(f64::NAN);
    let code = &x[4];
    if event == 3 {
        if p["ticket"] != V::Null || !ready(p, now, &x[5]) {
            return Some(V::Null);
        }
        return Some(
            record! {"state"=>"reflecting","attemptedRevision"=>revision(p),
            "ticket"=>code,"reason"=>V::Null,"nextAttemptAt"=>0,"updatedAt"=>now},
        );
    }
    if event == 4 {
        let deadline = x[5]
            .num()
            .filter(|t| t.is_finite() && *t > now)
            .unwrap_or(now + WAIT);
        return Some(
            record! {"reason"=>prefix(code,64),"nextAttemptAt"=>until.max(deadline),"updatedAt"=>now},
        );
    }
    if event == 5 {
        return Some(
            record! {"ticket"=>V::Null,"state"=>"closed","reason"=>prefix(code,64),"updatedAt"=>now},
        );
    }
    let code_id = learning::settle(
        event as u32,
        revision(p),
        attempted(p),
        p["state"].is("reflecting") as u32,
    );
    let mut patch = record! {"ticket"=>V::Null};
    if let Some(s) = [
        "observed",
        "eligible",
        "abstained",
        "candidate_created",
        "waiting_evidence",
    ]
    .get(code_id as usize)
    {
        patch.set("state", *s);
    }
    if code_id < 2 {
        let reason = if event == 2 {
            let mut reason: Vec<u16> = "new_evidence_".encode_utf16().collect();
            reason.extend_from_slice(x[5].text().unwrap_or_default());
            prefix(&V::Text(reason), 64)
        } else {
            V::from("new_evidence_after_attempt")
        };
        patch.set("reason", reason);
    } else if code_id == 2 {
        patch.set("reason", "abstained_no_method");
        patch.set("nextAttemptAt", until.max(now + 2. * WAIT));
    } else if code_id == 3 {
        patch.set("reason", V::Null)
    } else {
        patch.set("reason", code);
        if code_id == 4 {
            patch.set("nextAttemptAt", until.max(now + WAIT));
        }
    }
    patch.set("updatedAt", now);
    Some(patch)
}
fn availability(class: &V) -> bool {
    class.any(&["cancelled", "foreground_yield", "provider_unavailable"])
}
fn matches_failure(e: &V, verified: bool, signature: &V, class: &V) -> bool {
    verified && e["signature"].maybe() == *signature && e["failureClass"] == empty_slot(class)
}

// Version and column checks apply to the table, not to the number of
// problems in it. Older ledgers may legitimately exceed a former limit.
fn header(x: &V) -> bool {
    x[1].yes()
        && x[2].integer() == Some(1)
        && x[3].yes()
        && x[4].yes()
        && x[5].array().is_some_and(|v| {
            v.iter()
                .all(|k| k.any(&["format", "problems", "seenEvents"]))
        })
}
fn events(page: &V) -> bool {
    page.array()
        .is_some_and(|v| v.iter().all(|r| r[0].hex() && r[1].finite()))
}

// Advance one trusted observation. Do not ask for a capsule, bind a
// different route or change the recorded origin on redelivery. The host
// indexes rows and owns the two actual hashes, clocks and mutable arrays.
pub async fn observe(x: V) -> Option<V> {
    if availability(&x[0]) {
        return Some(record! {"error"=>"availability_not_a_problem"});
    }
    let at = &x[1];
    let facts = ask(1, V::Null).await;
    let pair = keys(&facts);
    if pair.none() {
        return Some(record! {"error"=>"invalid_problem"});
    }
    let hashes = ask(2, pair).await;
    let id = &hashes[0];
    let identity = &hashes[1];
    if hashes[2].yes() {
        return Some(
            record! {"result"=>record!{"ok"=>true,"duplicate"=>true,"id"=>id,"ready"=>false}},
        );
    }
    let state = ask(3, list![id, record! {"eventId"=>identity,"at"=>at}]).await;
    let origin = origin(&state[1], at);
    let action = if !state[0].yes() {
        list![1, initial(id, &facts, at, &origin)]
    } else if !origin.none() {
        list![2, origin]
    } else {
        list![0]
    };
    let capsule = ask(4, action).await;
    if !capsule.none()
        && !matches_failure(
            &capsule,
            capsule["verified"].yes(),
            &facts["signature"],
            &facts["failureClass"],
        )
    {
        return Some(record! {"error"=>"invalid_problem"});
    }
    let projection = ask(5, V::Bool(!capsule.none())).await;
    let update = advance(&list![6, projection, at, identity, &facts["turnHash"]])?;
    Some(
        record! {"result"=>record!{"ok"=>true,"duplicate"=>false,"id"=>id},"patch"=>&update[0],"ready"=>&update[1]},
    )
}

pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let p = &x[1];
    let answer = match x[0].id()? {
        0 => {
            if title(p) && p.bounded(480) && !x[2].yes() {
                p.trim()
            } else {
                V::Null
            }
        }
        1 => keys(p),
        2 => origin(p, &x[2]),
        3 => V::Bool(valid_origin(p)),
        4 => V::Bool(valid_row(p)),
        5 => initial(p, &x[2], &x[3], &x[4]),
        6 => advance(&x)?,
        7 => {
            let reason = refusal(p, &x[2]);
            if reason == 0 {
                V::Null
            } else {
                V::from(*REASONS.get(reason)?)
            }
        }
        8 => V::Bool(ready(p, x[2].num().unwrap_or(f64::NAN), &x[3])),
        9 => transition(&x)?,
        10 => V::Bool(availability(p)),
        11 => V::Bool(matches_failure(p, x[2].yes(), &x[3], &x[4])),
        12 => V::Bool(header(&x)),
        13 => V::Bool(events(p)),
        _ => return None,
    };
    wire::encode(&answer)
}
pub fn active_events(v: &[u32]) -> Option<Vec<u32>> {
    let (&[lo, hi], times) = v.split_first_chunk::<2>()?;
    if times.len() % 2 != 0 {
        return None;
    }
    let cutoff = f64::from_bits(number(lo, hi)) - TTL;
    Some(
        times
            .chunks_exact(2)
            .enumerate()
            .filter_map(|(i, p)| (f64::from_bits(number(p[0], p[1])) > cutoff).then_some(i as u32))
            .collect(),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn time_boundary_is_strict() {
        let args: Vec<u32> = [TTL, 0., 1., -1., TTL]
            .into_iter()
            .flat_map(|x| crate::pair(x.to_bits()))
            .collect();
        assert_eq!(active_events(&args).unwrap(), [1, 3]);
    }
    #[test]
    fn authority_and_availability_are_distinct() {
        let h = V::from("0".repeat(64));
        let mut entry =
            record! {"owner"=>&h,"scope"=>&h,"environment"=>&h,"kind"=>"user_correction"};
        assert!(keys(&entry).array().is_some());
        entry.set("failureClass", "tool_timeout");
        assert!(keys(&entry).none());
        entry.set("kind", "tool_failure");
        assert!(keys(&entry).array().is_some());
    }
}
