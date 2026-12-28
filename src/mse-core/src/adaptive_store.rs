//! Adaptive recall formats v1 and v2. Keep each sample tied to the budget
//! that produced it. Protected offers must survive both alternatives.
use super::*;
const RECALL_STRATEGY_ROW_MODES: &[&str] = &["shadow", "matched", "active", "approved", "isolated"];
const RECALL_STRATEGY_REASONS: &[&str] = &[
    "candidate_difference",
    "same_turn_native_failure_match",
    "native_checker_failure",
    "same_signature_recurrence",
];
const ADAPTIVE_POLICY_MODES: &[&str] = &["observing", "approved", "isolated"];
const ADAPTIVE_POLICY_REASONS: &[&str] = &[
    "awaiting_independent_holdout",
    "holdout_approved",
    "awaiting_negative_control",
    "competing_method_failure",
    "native_recurrence",
    "native_checker_failure",
    "counterexample_child",
];
const ADAPTIVE_SAMPLE_RESULTS: &[&str] = &[
    "discovery_hit",
    "holdout_hit",
    "holdout_miss",
    "negative",
    "recurrence",
    "checker_failure",
    "negative_control",
    "unknown",
];
const ADAPTIVE_SAMPLE_REASONS: &[&str] = &[
    "unique_native_method_match",
    "independent_same_objective",
    "condition_missed_same_objective",
    "same_session_or_query",
    "competing_method_failure",
    "same_signature_recurrence",
    "native_checker_failure",
    "cancelled_or_unknown",
    "source_revoked",
    "material_revoked",
    "policy_stale",
    "independent_unmatched_objective",
    "strategy_disabled",
    "counterexample_child",
];
const ADAPTIVE_DECISION_RESULTS: &[&str] = &[
    "created",
    "holdout_hit",
    "holdout_miss",
    "negative_control",
    "approved",
    "rejected",
    "isolated",
    "unknown",
    "feature_refused",
];
const ADAPTIVE_DECISION_REASONS: &[&str] = &[
    "unique_native_method_match",
    "independent_same_objective",
    "same_session_or_query",
    "competing_method_failure",
    "same_signature_recurrence",
    "native_checker_failure",
    "cancelled_or_unknown",
    "source_revoked",
    "material_revoked",
    "policy_stale",
    "insufficient_safe_features",
    "already_tracked",
    "candidate_not_additive",
    "ambiguous_native_failure",
    "baseline_explains_failure",
    "stale_probe",
    "probe_capacity",
    "independent_unmatched_objective",
    "awaiting_negative_control",
    "strategy_disabled",
    "revision_limit",
    "same_mechanism_rejected",
    "active_policy_capacity",
    "counterexample_child",
    "condition_missed_same_objective",
    "incomparable_evidence",
    "round_not_selected",
];

use crate::task_words::{ACTIONS, GENERIC, OPS};
const V1: &str = "mse-adaptive-recall-v1";
const V2: &str = "mse-adaptive-recall-v2";
pub fn operations() -> V {
    list![
        strings(OPS),
        V::Array(
            ACTIONS
                .iter()
                .map(|&(id, forms)| record! {"id"=>id,"forms"=>strings(forms)})
                .collect()
        )
    ]
}
pub fn operation(t: &V) -> bool {
    t.any(OPS) || ACTIONS.iter().any(|&(id, _)| t.is(id))
}
pub fn topic(t: &V) -> bool {
    !operation(t) && !t.any(GENERIC)
}
fn distinct(v: &V) -> bool {
    let a = v.items();
    a.iter().enumerate().all(|(i, t)| !a[..i].contains(t))
}
fn features(v: &V, max: usize) -> bool {
    array(v, max, |t| {
        t.text().is_some_and(|s| {
            (1..=16).contains(&s.len())
                && (97..=122).contains(&s[0])
                && s.iter().all(|&c| matches!(c,48..=57|97..=122))
        })
    }) && distinct(v)
}
fn budget(v: &V) -> bool {
    v.missing()
        || (v.allowed(&["unit", "limit"])
            && ((v["unit"].is(TOKEN) && within(&v["limit"], 128, 16384))
                || (v["unit"].is("bytes") && within(&v["limit"], 128, 767))))
}
fn same(lhs: &V, rhs: &V) -> bool {
    if lhs.missing() || rhs.missing() {
        return lhs == rhs;
    }
    lhs["unit"] == rhs["unit"] && lhs["limit"] == rhs["limit"]
}
fn measure(r: &V) -> bool {
    let b = &r["budget"];
    if !budget(b) {
        return false;
    }
    [
        ("baselineBytes", "baselineTokens"),
        ("candidateBytes", "candidateTokens"),
    ]
    .iter()
    .all(|&(bytes, tokens)| {
        if b.missing() {
            r[tokens].missing() && within(&r[bytes], 0, 768)
        } else if b["unit"].is(TOKEN) {
            within(&r[tokens], 0, b["limit"].integer().unwrap()) && within(&r[bytes], 0, 15360)
        } else {
            r[tokens].missing() && within(&r[bytes], 0, b["limit"].integer().unwrap())
        }
    })
}
fn projection(v: &V, observed: bool) -> bool {
    if v["baselineOffers"].missing() {
        return !observed
            && [
                "matched",
                "candidateOffers",
                "protectedOffers",
                "baselineBytes",
                "candidateBytes",
                "baselineTokens",
                "candidateTokens",
                "budget",
                "observedEntry",
            ]
            .iter()
            .all(|&k| v[k].missing());
    }
    let offered = |rows: &V, offer: &V| {
        rows.items()
            .iter()
            .any(|o| ["id", "mode", "version"].iter().all(|&k| o[k] == offer[k]))
    };
    boolean(&v["matched"])
        && slots(&v["baselineOffers"])
        && slots(&v["candidateOffers"])
        && slots(&v["protectedOffers"])
        && measure(v)
        && (!observed
            || (v["observedEntry"]["id"].entry() && positive(&v["observedEntry"]["version"])))
        && v["protectedOffers"]
            .items()
            .iter()
            .all(|o| offered(&v["baselineOffers"], o) && offered(&v["candidateOffers"], o))
}
fn sample(v: &V, p: &V) -> bool {
    let r = &v["replay"];
    if !v.allowed(&[
        "turnKey", "session", "query", "result", "reason", "at", "replay",
    ]) || !v["turnKey"].hex()
        || !v["session"].hex()
        || !v["query"].hex()
        || !v["result"].any(ADAPTIVE_SAMPLE_RESULTS)
        || !v["reason"].any(ADAPTIVE_SAMPLE_REASONS)
        || !v["at"].finite()
    {
        return false;
    }
    let required = p["schema"].is(V2)
        && v["result"].any(&[
            "holdout_hit",
            "holdout_miss",
            "negative_control",
            "negative",
        ]);
    if r.missing() {
        return !required;
    }
    r.allowed(&[
        "features",
        "baselineHasTarget",
        "canAdd",
        "expected",
        "matched",
        "baselineOffers",
        "candidateOffers",
        "protectedOffers",
        "baselineBytes",
        "candidateBytes",
        "baselineTokens",
        "candidateTokens",
        "budget",
        "observedEntry",
        "nativeCheckEvent",
    ]) && features(&r["features"], 8)
        && boolean(&r["baselineHasTarget"])
        && boolean(&r["canAdd"])
        && boolean(&r["expected"])
        && (r["nativeCheckEvent"].missing()
            || (v["result"].is("negative_control")
                && !r["baselineOffers"].missing()
                && r["nativeCheckEvent"].hex()))
        && same(&p["budget"], &r["budget"])
        && projection(r, required || !r["baselineOffers"].missing())
}
fn family(v: &V) -> bool {
    if v["schema"].is(V1) {
        return [
            "excludedFeatures",
            "familyId",
            "familyGeneration",
            "parentId",
        ]
        .iter()
        .all(|&k| v[k].missing());
    }
    let f = v["features"].items();
    let x = &v["excludedFeatures"];
    features(x, 2)
        && x.items().iter().all(|t| topic(t) && !f.contains(t))
        && f.iter().any(topic)
        && f.iter().any(operation)
        && v["familyId"].hex()
        && within(&v["familyGeneration"], 0, 2)
        && if null(&v["parentId"]) {
            v["familyGeneration"].integer() == Some(0)
        } else {
            v["parentId"].hex() && positive(&v["familyGeneration"])
        }
}
pub fn policy(v: &V, size: &V) -> bool {
    v.allowed(&[
        "id",
        "schema",
        "scope",
        "qualification",
        "entryId",
        "version",
        "objective",
        "features",
        "mode",
        "generation",
        "positives",
        "negativeControls",
        "rejections",
        "firstSession",
        "firstQuery",
        "reason",
        "createdAt",
        "updatedAt",
        "samples",
        "excludedFeatures",
        "familyId",
        "familyGeneration",
        "parentId",
        "budget",
    ]) && budget(&v["budget"])
        && v["id"].hex()
        && v["schema"].any(&[V1, V2])
        && v["scope"].hex()
        && v["qualification"].hex()
        && v["entryId"].entry()
        && positive(&v["version"])
        && v["objective"].hex()
        && features(&v["features"], 4)
        && v["features"].items().len() > usize::from(v["schema"].is(V2))
        && family(v)
        && v["mode"].any(ADAPTIVE_POLICY_MODES)
        && nonnegative(&v["generation"])
        && within(&v["positives"], 1, 1_000_000)
        && within(&v["negativeControls"], 0, 1_000_000)
        && within(&v["rejections"], 0, 1_000_000)
        && v["firstSession"].hex()
        && v["firstQuery"].hex()
        && v["reason"].any(ADAPTIVE_POLICY_REASONS)
        && v["createdAt"].finite()
        && v["updatedAt"].finite()
        && !v["samples"].items().is_empty()
        && array(&v["samples"], 8, |s| sample(s, v))
        && unique(v["samples"].items(), &["turnKey"])
        && within(size, 0, 16384)
}
fn comparison(r: &V) -> bool {
    r.allowed(&[
        "policyId",
        "baselineHasTarget",
        "canAdd",
        "matched",
        "baselineOffers",
        "candidateOffers",
        "protectedOffers",
        "baselineBytes",
        "candidateBytes",
        "baselineTokens",
        "candidateTokens",
        "budget",
    ]) && r["policyId"].hex()
        && boolean(&r["baselineHasTarget"])
        && boolean(&r["canAdd"])
        && projection(r, false)
}
fn signal(r: &V) -> bool {
    r.allowed(&[
        "policyId",
        "kind",
        "entryId",
        "version",
        "objective",
        "problemId",
        "signature",
        "features",
        "reason",
        "at",
    ]) && r["policyId"].hex()
        && r["kind"].any(&[
            "discovery",
            "holdout",
            "holdout_miss",
            "negative",
            "negative_control",
            "recurrence",
            "checker_failure",
        ])
        && r["entryId"].entry()
        && positive(&r["version"])
        && r["objective"].hex()
        && (null(&r["problemId"]) || r["problemId"].hex())
        && (null(&r["signature"]) || r["signature"].hex())
        && features(&r["features"], 4)
        && r["reason"].any(ADAPTIVE_DECISION_REASONS)
        && r["at"].finite()
}
fn probe(r: &V, size: &V) -> bool {
    r.allowed(&[
        "turnKey",
        "scope",
        "projectScope",
        "environment",
        "session",
        "query",
        "taskQuery",
        "features",
        "taskFeatures",
        "baselineOffers",
        "offered",
        "shadowPolicies",
        "controlPolicies",
        "activePolicies",
        "comparisons",
        "pending",
        "at",
        "budget",
    ]) && budget(&r["budget"])
        && [
            "turnKey",
            "scope",
            "projectScope",
            "environment",
            "session",
            "query",
        ]
        .iter()
        .all(|&k| r[k].hex())
        && (r["taskQuery"].missing() || r["taskQuery"].hex())
        && features(&r["features"], 8)
        && (r["taskFeatures"].missing() || features(&r["taskFeatures"], 8))
        && ["baselineOffers", "offered"]
            .iter()
            .all(|&k| array(&r[k], 3, |o| offer(o, true)))
        && [
            ("shadowPolicies", 8),
            ("controlPolicies", 8),
            ("activePolicies", 1),
        ]
        .iter()
        .all(|&(k, n)| array(&r[k], n, V::hex) && distinct(&r[k]))
        && array(&r["comparisons"], 8, |c| {
            comparison(c) && same(&r["budget"], &c["budget"])
        })
        && unique(r["comparisons"].items(), &["policyId"])
        && array(&r["pending"], 8, signal)
        && r["at"].finite()
        && within(size, 0, 4096)
}
fn decision(r: &V) -> bool {
    r.allowed(&[
        "turnKey", "scope", "policyId", "entryId", "version", "result", "reason", "at",
    ]) && r["turnKey"].hex()
        && r["scope"].hex()
        && (null(&r["policyId"]) || r["policyId"].hex())
        && (null(&r["entryId"]) || r["entryId"].entry())
        && (null(&r["version"]) || positive(&r["version"]))
        && r["result"].any(ADAPTIVE_DECISION_RESULTS)
        && r["reason"].any(ADAPTIVE_DECISION_REASONS)
        && r["at"].finite()
}
fn families(policies: &[V]) -> bool {
    use std::collections::BTreeMap;
    let task = policies.iter().filter(|p| p["schema"].is(V2));
    let index: BTreeMap<_, _> = task.clone().map(|r| (r["id"].text().unwrap(), r)).collect();
    let mut totals = BTreeMap::new();
    let mut children = BTreeMap::new();
    for p in task {
        let n = totals.entry(p["familyId"].text().unwrap()).or_insert(0);
        *n += 1;
        if *n > 3 {
            return false;
        }
        if null(&p["parentId"]) {
            continue;
        }
        let Some(parent) = index.get(p["parentId"].text().unwrap_or_default()) else {
            return false;
        };
        if parent["familyId"] != p["familyId"]
            || parent["familyGeneration"].integer().map(|n| n + 1)
                != p["familyGeneration"].integer()
        {
            return false;
        }
        let child = children.entry(parent["id"].text().unwrap()).or_insert(0);
        *child += 1;
        if *child > 2 {
            return false;
        }
    }
    true
}
fn state(s: &V, sizes: &V) -> bool {
    let valid = |k: &str, i: usize, validator: fn(&V, &V) -> bool| {
        s[k].array().is_some_and(|a| {
            a.len() <= 128
                && a.iter()
                    .enumerate()
                    .all(|(n, r)| validator(r, &sizes[i][n]))
        })
    };
    s.allowed(&["generation", "policies", "probes", "decisions"])
        && nonnegative(&s["generation"])
        && valid("policies", 1, policy)
        && unique(s["policies"].items(), &["id"])
        && families(s["policies"].items())
        && valid("probes", 2, probe)
        && unique(s["probes"].items(), &["turnKey"])
        && array(&s["decisions"], 128, decision)
        && within(&sizes[0], 0, 512000)
}
pub fn strategy(r: &V) -> bool {
    r.allowed(&[
        "turnKey",
        "scope",
        "session",
        "qualification",
        "id",
        "version",
        "mode",
        "generation",
        "reason",
        "problemId",
    ]) && ["turnKey", "scope", "session", "qualification"]
        .iter()
        .all(|&k| r[k].hex())
        && r["id"].entry()
        && positive(&r["version"])
        && r["mode"].any(RECALL_STRATEGY_ROW_MODES)
        && (if r["mode"].is("matched") {
            r["problemId"].hex()
        } else {
            r["problemId"].missing()
        })
        && nonnegative(&r["generation"])
        && r["reason"].any(RECALL_STRATEGY_REASONS)
}
pub fn validate(r: &V, sizes: &V) -> bool {
    r.allowed(&["generation", "rows", "adaptive"])
        && nonnegative(&r["generation"])
        && array(&r["rows"], 128, strategy)
        && unique(
            r["rows"].items(),
            &["turnKey", "scope", "qualification", "id", "version"],
        )
        && (r["adaptive"].missing() || state(&r["adaptive"], sizes))
}
