//! Process-local RSI trace. Only closed labels, shortened identifiers and
//! integral measurements can leave the evidence store for the status view.
//! Never treat a refused or unverifiable turn as successful.
use crate::wire::{self, V, list, record};
const LIMIT: usize = 32;
const STAGES: &[&str] = &["admission", "probe", "tool_result", "pending", "settled"];
const REASONS: &[&str] = &[
    "probe_created",
    "failure_admitted",
    "failure_duplicate",
    "failure_rejected",
    "source_refused",
    "material_refused",
    "output_incomplete",
    "cancelled",
    "no_failure",
    "pending_signal",
    "no_pending_signal",
    "storage_unavailable",
    "no_adaptive_decision",
    "unknown_outcome",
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
    "policy_disabled",
];
const RESULTS: &[&str] = &[
    "created",
    "holdout_hit",
    "negative_control",
    "approved",
    "rejected",
    "isolated",
    "unknown",
    "feature_refused",
];
const OUTCOMES: &[&str] = &["failed", "cancelled", "unknown", "verified"];
fn label(value: &V, known: &[&str], fallback: &V) -> V {
    if value.any(known) {
        value.clone()
    } else {
        fallback.clone()
    }
}
fn short(id: &V) -> V {
    let offset = if id.entry() {
        4
    } else if id.hex() {
        0
    } else {
        return V::Null;
    };
    V::Text(id.text().unwrap()[offset..12].to_vec())
}
fn number(x: &V) -> V {
    if x.integer().is_some() {
        x.clone()
    } else {
        V::Null
    }
}
fn row(key: &V, stage: &V, reason: &V, detail: &V, outcome: &V) -> V {
    record! {"stage"=>stage,"reason"=>reason,"turnHash"=>short(key),
    "policyId"=>short(&detail["policyId"]),"entryId"=>short(&detail["entryId"]),
    "version"=>number(&detail["version"]),"result"=>label(&detail["result"],RESULTS,&V::Null),
    "outcome"=>label(outcome,OUTCOMES,&V::Null),"at"=>number(&detail["at"])}
}
fn records(input: &V) -> Option<V> {
    let key = &input[1];
    if !key.hex() {
        return Some(V::Null);
    }
    let body = &input[2];
    let mut rows = vec![];
    let mut evict = false;
    match input[0].id()? {
        0 => {
            if !(body["stage"].any(STAGES) && body["reason"].any(REASONS)) {
                return Some(V::Null);
            }
            rows.push(row(
                key,
                &body["stage"],
                &body["reason"],
                body,
                &body["outcome"],
            ));
        }
        1 => {
            evict = !body["tracked"].yes() && body["size"].id()? >= LIMIT;
            let eligible = |v: &V| v.entry() || v.hex();
            let policy = body["policies"]
                .items()
                .iter()
                .find(|id| eligible(id))
                .unwrap_or(&V::Null);
            let target = body["offered"]
                .items()
                .iter()
                .find(|e| eligible(&e["id"]))
                .unwrap_or(&V::Null);
            let details = record! {"policyId"=>policy,"entryId"=>&target["id"],"version"=>&target["version"],"at"=>&body["at"]};
            rows.push(row(
                key,
                &"probe".into(),
                &"probe_created".into(),
                &details,
                &V::Null,
            ))
        }
        2 => {
            let stage = "pending".into();
            if !body["available"].yes() || body["signals"].items().is_empty() {
                let reason = if body["available"].yes() {
                    "no_pending_signal"
                } else {
                    "storage_unavailable"
                };
                rows.push(row(key, &stage, &reason.into(), &V::Null, &V::Null))
            } else {
                for d in body["signals"].items() {
                    let reason = label(&d["reason"], REASONS, &"pending_signal".into());
                    rows.push(row(key, &stage, &reason, d, &V::Null))
                }
            }
        }
        3 => {
            let stage = "settled".into();
            if !body["available"].yes() {
                rows.push(row(
                    key,
                    &stage,
                    &"storage_unavailable".into(),
                    &V::Null,
                    &body["fallback"],
                ))
            } else {
                let fallback = label(&body["fallback"], OUTCOMES, &"unknown".into());
                let outcome = label(&body["stored"], OUTCOMES, &fallback);
                let decisions = body["decisions"].items();
                if decisions.is_empty() {
                    let reason = if outcome.is("unknown") {
                        "unknown_outcome"
                    } else {
                        "no_adaptive_decision"
                    };
                    rows.push(row(
                        key,
                        &stage,
                        &reason.into(),
                        &record! {"result"=>"unknown"},
                        &outcome,
                    ))
                } else {
                    for d in &decisions[decisions.len().saturating_sub(8)..] {
                        let reason = label(&d["reason"], REASONS, &"unknown_outcome".into());
                        rows.push(row(key, &stage, &reason, d, &outcome));
                    }
                }
            }
        }
        _ => return None,
    }
    Some(list![LIMIT, evict, rows])
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    wire::encode(&records(&wire::decode(words)?)?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unknown_metadata_never_becomes_an_identifier_or_decision() {
        let h = "e".repeat(64);
        let v = records(&list![
            0,
            h.clone(),
            record! {"stage"=>"probe","reason"=>"free text"}
        ])
        .unwrap();
        assert_eq!(v, V::Null);
        let many=(0..14).map(|i|record!{"version"=>i,"reason"=>"free text","result"=>"unlisted","policyId"=>"raw","at"=>-1.25}).collect::<Vec<_>>();
        let x=records(&list![3,h,record!{"available"=>true,"decisions"=>many,"stored"=>"unlisted","fallback"=>"cancelled"}]).unwrap();
        assert_eq!(x[2].items().len(), 8);
        let r = &x[2][0];
        assert_eq!(r["version"].id(), Some(6));
        assert!(r["turnHash"].is("eeeeeeeeeeee") && r["outcome"].is("cancelled"));
        assert!(
            r["reason"].is("unknown_outcome")
                && r["result"].none()
                && r["policyId"].none()
                && r["at"].none()
        );
    }
    #[test]
    fn require_full_identity_before_displaying_a_short_id() {
        let seq = format!("mem_{}", "a".repeat(24));
        let data = record! {"size"=>32,"tracked"=>false,"offered"=>list![record!{"id"=>"wrong","version"=>3},record!{"id"=>seq,"version"=>4}]};
        let r = records(&list![1, "f".repeat(64), data]).unwrap();
        assert!(r[1].yes() && r[2][0]["entryId"].is("aaaaaaaa"));
        assert_eq!(r[2][0]["version"].id(), Some(4));
        assert_eq!(records(&list![1, "short", V::Null]).unwrap(), V::Null);
    }
}
