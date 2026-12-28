//! Native failure credit. Only the exact displayed edition can receive a
//! recurrence. A baseline explanation rules out candidate-only evidence,
//! and a control cannot borrow a pending discovery from another cohort.
use crate::{
    adaptive, assessment, decisions,
    jobs::ask,
    policy,
    wire::{self, V, list, record},
};
const FIRST: &str = "mse-adaptive-recall-v1";
const SECOND: &str = "mse-adaptive-recall-v2";
pub fn same(a: &V, b: &V, fields: &[&str]) -> bool {
    fields.iter().all(|&k| a[k] == b[k])
}
pub fn edition(a: &V, b: &V) -> bool {
    a["id"] == b["id"] && a["version"] == b["version"]
}
pub fn binds(entry: &V, policy: &V) -> bool {
    entry["id"] == policy["entryId"] && entry["version"] == policy["version"]
}
pub fn visible(entry: &V, scope: &V, env: &V) -> bool {
    entry["visibility"].is("global")
        || (&entry["originScope"] == scope && &entry["originEnvironment"] == env)
}
pub fn target(entry: &V, policy: &V) -> bool {
    entry["type"].is("lesson")
        && !entry["status"].is("retired")
        && entry["problemId"] == policy["objective"]
}
fn current(x: &V, obj: &V) -> bool {
    x["type"].is("lesson")
        && !x["status"].is("retired")
        && x["lesson"].yes()
        && visible(x, &obj["projectScope"], &obj["environment"])
        && (decisions::method_guard(1, x["status"].is("needs_revision") as u32) == 0
            || obj["allowGuardedVersions"]
                .items()
                .iter()
                .any(|a| edition(x, a)))
        && (x["problemId"] == obj["problemId"] || x["signature"] == obj["signature"])
}
pub fn profile(v: &V) -> V {
    if !v["budget"].none() {
        v["budget"].clone()
    } else if v["unit"].units() > 0 {
        record! {"unit"=>&v["unit"],"limit"=>&v["limit"]}
    } else {
        record! {"unit"=>"bytes","limit"=>768}
    }
}
pub fn comparable(a: &V, b: &V) -> bool {
    same(&profile(a), &profile(b), &["unit", "limit"])
}
pub fn discover(existing: &V, g: &V) -> Option<bool> {
    if !g["schema"].is(SECOND) {
        return Some(false);
    }
    let features = g["features"].array()?;
    let mut data = vec![features.len() as u32];
    for row in existing.items() {
        if !comparable(row, g) {
            continue;
        }
        let generation = if row["schema"].is(FIRST) {
            1
        } else if row["schema"].is(SECOND) {
            2
        } else {
            continue;
        };
        let source = same(
            row,
            g,
            &[
                "scope",
                "qualification",
                "entryId",
                "version",
                "objective",
                "firstSession",
                "firstQuery",
            ],
        );
        let initial = row["familyGeneration"].num() == Some(0.) && row["parentId"] == V::Null;
        let old = row["features"].array()?;
        let flags = row["mode"].is("observing") as u32
            | ((row["mode"].is("isolated") as u32) << 1)
            | (((old == features) as u32) << 2)
            | ((source as u32) << 3)
            | ((initial as u32) << 4);
        data.extend([
            generation,
            flags,
            old.len() as u32,
            old.iter().filter(|e| features.contains(e)).count() as u32,
        ])
    }
    Some(policy::discovery(&data)?[0] != 0)
}
pub fn matches(p: &V, query: &V) -> bool {
    let Some(required) = p["features"].array() else {
        return false;
    };
    let values = query.items();
    let present = required.iter().filter(|s| values.contains(s)).count();
    let excluded = p["excludedFeatures"]
        .items()
        .iter()
        .any(|s| values.contains(s));
    adaptive::matches(required.len() as u32, present as u32, excluded as u32) != 0
}
fn offered(rows: &V, entry: &V) -> bool {
    rows.items()
        .iter()
        .any(|r| edition(r, entry) && r["mode"].is("method"))
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let r = wire::decode(words)?;
    let (x, y) = (&r[1], &r[2]);
    let result = match r[0].id()? {
        0 => target(x, y).into(),
        1 => V::Array(
            x.items()
                .iter()
                .enumerate()
                .filter_map(|(i, m)| current(m, y).then(|| i.into()))
                .collect(),
        ),
        2 => {
            let dup = x
                .items()
                .iter()
                .any(|s| same(s, y, &["policyId", "kind", "problemId", "signature"]));
            policy::signal_append(dup as u32, x.items().len() as u32).into()
        }
        3 => (!x
            .items()
            .iter()
            .any(|s| same(s, y, &["turnKey", "policyId", "result", "reason"])))
        .into(),
        4 => discover(x, y)?.into(),
        5 => matches(x, y).into(),
        6 => comparable(x, y).into(),
        7 => visible(x, y, &r[3]).into(),
        8 => V::Bool(
            x["schema"].is(FIRST)
                && y.items().iter().any(|p| {
                    p["schema"].is(SECOND)
                        && same(p, x, &["scope", "entryId", "version", "objective"])
                        && comparable(p, x)
                }),
        ),
        _ => return None,
    };
    wire::encode(&result)
}
const SOURCE: i32 = 1;
const RESOLVE: i32 = 2;
const PROBE: i32 = 3;
const PROBE_MATERIAL: i32 = 4;
const FAILURE_MATERIAL: i32 = 5;
const CANDIDATES: i32 = 6;
const UNIQUE: i32 = 7;
const POLICIES: i32 = 8;
const VALID: i32 = 9;
const SIGNAL: i32 = 10;
const COMPARE: i32 = 11;
const GENERATE: i32 = 12;
const ARCHIVED: i32 = 13;
const ROOM: i32 = 14;
const DECISION: i32 = 15;
const PRUNE: i32 = 16;
const FIXED: i32 = 17;
const SHADOW: i32 = 18;
const MUTATE: i32 = 19;
const ATTRIBUTION: i32 = 20;
const COUNTED: i32 = 21;
const CREDIT: i32 = 22;
const CHARGE: i32 = 23;
const ENTRY: i32 = 24;
const SAMPLE: i32 = 25;
const DIGEST: i32 = 26;
const PERMIT: i32 = 27;
const SESSION: i32 = 28;

async fn permission(x: &V) -> V {
    let sources = x["sources"].items();
    if sources.is_empty() {
        return false.into();
    }
    for s in sources {
        if !ask(PERMIT, s.clone()).await.yes() {
            return false.into();
        }
    }
    let mut admitted = false;
    for s in x["samples"].items() {
        if !s["result"].any(&[
            "discovery_hit",
            "holdout_hit",
            "holdout_miss",
            "negative_control",
            "negative",
        ]) {
            continue;
        }
        admitted = true;
        if x["byDigest"].yes() {
            if !ask(DIGEST, s["session"].clone()).await.yes() {
                return false.into();
            }
        } else {
            let id = ask(SAMPLE, s["turnKey"].clone()).await;
            if id.units() == 0
                || ask(SESSION, id.clone()).await != s["session"]
                || !ask(PERMIT, id).await.yes()
            {
                return false.into();
            }
        }
    }
    admitted.into()
}
fn related(x: &V, row: &V) -> bool {
    row["problemId"] == x["problemId"]
        || (row["kind"].is("current") && row["signature"] == x["signature"])
}
async fn explained(x: &V) -> bool {
    for offer in x["offers"].items().iter().flat_map(V::items) {
        if !offer["mode"].is("method") {
            continue;
        }
        let target = ask(RESOLVE, list![&offer["id"], &offer["version"]]).await;
        if !target.none() && related(x, &target) {
            return true;
        }
    }
    false
}
fn shown(x: &V, probe: &V, entry: &V) -> bool {
    offered(&probe["offered"], entry)
        || x["offers"]
            .items()
            .iter()
            .skip(1)
            .any(|rows| offered(rows, entry))
}
async fn note(x: &V, entry: &V, policy: &V, result: &str, reason: &str) {
    ask(DECISION,record!{"turnKey"=>&x["turnKey"],"scope"=>&x["scope"],"policyId"=>policy,
        "entryId"=>entry["id"].maybe(),"version"=>entry["version"].maybe(),"result"=>result,"reason"=>reason,"at"=>&x["at"]}).await;
}
async fn signal(x: &V, entry: &V, p: &V, kind: &str, reason: &str) -> bool {
    ask(SIGNAL,record!{"policyId"=>&p["id"],"kind"=>kind,"entryId"=>&entry["id"],"version"=>&entry["version"],
        "objective"=>&p["objective"],"problemId"=>&x["problemId"],"signature"=>&x["signature"],
        "features"=>&p["features"],"reason"=>reason,"at"=>&x["at"]}).await.yes()
}
fn verdict(
    p: &V,
    probe: &V,
    same: bool,
    seen: bool,
    control: bool,
) -> Option<(&'static str, &'static str)> {
    if control {
        if same {
            let comparison = probe["comparisons"]
                .items()
                .iter()
                .find(|v| v["policyId"] == p["id"])?;
            if !comparison["canAdd"].yes() || comparison["baselineHasTarget"].yes() {
                return None;
            }
            return Some(("holdout_miss", "condition_missed_same_objective"));
        }
        return Some(("negative_control", "independent_unmatched_objective"));
    }
    if !same {
        return Some(("negative", "competing_method_failure"));
    }
    if seen && (probe["activePolicies"].items().contains(&p["id"]) || p["mode"].is("approved")) {
        return Some(("recurrence", "same_signature_recurrence"));
    }
    if !seen && p["mode"].is("observing") {
        return Some(("holdout", "independent_same_objective"));
    }
    None
}
async fn observe(x: &V, probe: &V, method: &V) {
    let mut ids = vec![];
    for id in probe["shadowPolicies"]
        .items()
        .iter()
        .chain(probe["activePolicies"].items())
    {
        if !ids.contains(&id) {
            ids.push(id)
        }
    }
    for (control, keys) in [
        (false, ids),
        (true, probe["controlPolicies"].items().iter().collect()),
    ] {
        for id in keys {
            let rows = ask(POLICIES, id.clone()).await;
            let Some(p) = rows.items().iter().find(|v| {
                v["scope"] == x["scope"]
                    && v["qualification"] == x["qualification"]
                    && (!control || v["mode"].any(&["observing", "approved"]))
            }) else {
                continue;
            };
            let query = &probe[if p["schema"].is(SECOND) {
                "taskFeatures"
            } else {
                "features"
            }];
            if matches(p, query) == control || !ask(VALID, p["position"].clone()).await.yes() {
                continue;
            }
            let same = binds(method, p);
            if let Some((kind, reason)) = verdict(p, probe, same, shown(x, probe, method), control)
            {
                signal(
                    x,
                    &record! {"id"=>&p["entryId"],"version"=>&p["version"]},
                    p,
                    kind,
                    reason,
                )
                .await;
            }
        }
    }
}

async fn discover_under(x: &V, probe: &V, method: &V, baseline: bool, fixed: &V) -> Option<()> {
    let compared = fixed.items().iter().any(|p| {
        same(p, x, &["turnKey", "scope"])
            && edition(p, method)
            && p["mode"].any(&["shadow", "matched", "active", "approved", "isolated"])
    });
    let set = ask(GENERATE, V::Null).await;
    if baseline || shown(x, probe, method) || compared {
        return Some(());
    }
    if set["candidates"].array()?.is_empty() {
        note(
            x,
            method,
            &V::Null,
            "feature_refused",
            "insufficient_safe_features",
        )
        .await;
        return Some(());
    }
    let existing = &set["existing"];
    let mut staged = false;
    for candidate in set["candidates"].items() {
        let id = &candidate["id"];
        let reason = if !discover(existing, candidate)? {
            Some("already_tracked")
        } else if ask(ARCHIVED, id.clone()).await.yes() {
            Some("same_mechanism_rejected")
        } else if !ask(ROOM, V::Null).await.yes() {
            Some("active_policy_capacity")
        } else {
            None
        };
        if let Some(reason) = reason {
            note(x, method, id, "rejected", reason).await
        } else {
            staged |= signal(
                x,
                method,
                candidate,
                "discovery",
                "unique_native_method_match",
            )
            .await
        }
    }
    if staged {
        let pending = ask(COMPARE, V::Null).await;
        let legacy = |id: &V| {
            existing
                .items()
                .iter()
                .any(|p| p["schema"].is(FIRST) && p["mode"].is("observing") && &p["id"] == id)
        };
        let keep = pending
            .items()
            .iter()
            .enumerate()
            .filter_map(|(i, s)| {
                let omit = s["kind"].is("holdout") && binds(method, s) && legacy(&s["policyId"]);
                (!omit).then(|| i.into())
            })
            .collect::<Vec<V>>();
        ask(PRUNE, keep.into()).await;
    }
    Some(())
}
async fn fixed_matches(x: &V, rows: &V, baseline: bool) {
    let mut matching = vec![];
    for (i, r) in rows.items().iter().enumerate() {
        if !r["mode"].is("shadow")
            || !same(x, r, &["turnKey", "scope", "session", "qualification"])
            || x["offers"].items().iter().any(|o| offered(o, r))
        {
            continue;
        }
        let row = ask(RESOLVE, list![&r["id"], &r["version"]]).await;
        if !row["kind"].is("current")
            || !row["lesson"].yes()
            || !ask(SHADOW, V::Null).await.yes()
            || !ask(FAILURE_MATERIAL, V::Null).await.yes()
        {
            continue;
        }
        if related(x, &row) {
            matching.push(i)
        }
    }
    if !baseline && matching.len() == 1 {
        ask(MUTATE,list![matching[0],record!{"mode"=>"matched","problemId"=>&x["problemId"],"reason"=>"same_turn_native_failure_match"}]).await;
    }
}
async fn strategy(x: &V) -> Option<()> {
    let baseline = explained(x).await;
    let probe = ask(PROBE, V::Null).await;
    let fixed = ask(FIXED, V::Null).await;
    if x["guard"].yes()
        && !probe.none()
        && ask(PROBE_MATERIAL, V::Null).await.yes()
        && ask(FAILURE_MATERIAL, V::Null).await.yes()
    {
        let candidates = ask(CANDIDATES, V::Null).await;
        match candidates.array()? {
            [unique] => {
                if ask(UNIQUE, V::Null).await.yes() {
                    observe(x, &probe, unique).await;
                    discover_under(x, &probe, unique, baseline, &fixed).await?
                }
            }
            [] => {}
            _ => {
                note(
                    x,
                    &V::Null,
                    &V::Null,
                    "rejected",
                    "ambiguous_native_failure",
                )
                .await
            }
        }
    }
    fixed_matches(x, &fixed, baseline).await;
    Some(())
}
async fn recurrence(x: &V) -> Option<()> {
    let lists = &x["offers"];
    for o in lists.items().iter().flat_map(V::items) {
        let Some(index) = assessment::recipient(lists, &o["id"], &o["version"]) else {
            continue;
        };
        let claim = ask(ATTRIBUTION, list![index, &o["id"], &o["version"]]).await;
        if !claim["admitted"].yes() {
            continue;
        }
        let entry = ask(ENTRY, o["id"].clone()).await;
        if !entry["type"].is("lesson") || entry["status"].is("retired") {
            continue;
        }
        let live = claim["kind"].is("current");
        if !(live && entry["signature"] != V::Null && entry["signature"] == x["signature"]
            || claim["problemId"] == x["problemId"])
        {
            continue;
        }
        if ask(COUNTED, list![&o["id"], &o["version"], "recurrence"])
            .await
            .yes()
        {
            continue;
        }
        let count = ask(CREDIT, V::Null).await.num()? + 1.;
        let mut entry_change = record! {"recurrences"=>entry["recurrences"].num()?+1.};
        let mut archived = record! {};
        if live {
            entry_change.set("status", "needs_revision");
            entry_change.set("updatedAt", &x["at"]);
        } else {
            archived.set("status", "needs_revision");
            archived.set("reason", "matched_recurrence_late");
        }
        let feedback = record! {"entryId"=>&o["id"],"version"=>&o["version"],"kind"=>"recurrence","checkId"=>V::Null,"at"=>&x["at"]};
        ask(
            CHARGE,
            list![count, entry_change, archived, index, feedback],
        )
        .await;
    }
    Some(())
}
pub async fn execute(x: V) -> Option<V> {
    if x["action"].is("permission") {
        return Some(permission(&x).await);
    }
    if !x["action"].is("failure") {
        return None;
    }
    if !x["ok"].yes() || x["duplicate"].yes() || !x["capsule"].yes() {
        return Some(V::Null);
    }
    if x["problemId"].text().is_some()
        && ask(SOURCE, V::Null).await.yes()
        && !x["settled"].yes()
        && x["outcome"].none()
    {
        strategy(&x).await?;
    }
    if x["problem"].yes() {
        recurrence(&x).await?
    }
    Some(V::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_offered_shadow_is_not_an_independent_holdout() {
        let mut p = record! {"id"=>"p","mode"=>"observing"};
        let mut probe = record! {"activePolicies"=>list![]};
        assert!(verdict(&p, &probe, true, true, false).is_none());
        assert_eq!(
            verdict(&p, &probe, true, false, false).unwrap().0,
            "holdout"
        );
        assert!(verdict(&p, &probe, true, false, true).is_none());
        probe.set(
            "comparisons",
            list![record! {"policyId"=>"p","canAdd"=>true,"baselineHasTarget"=>false}],
        );
        assert_eq!(
            verdict(&p, &probe, true, false, true).unwrap().0,
            "holdout_miss"
        );
        p.set("mode", "approved");
        assert_eq!(
            verdict(&p, &probe, true, true, false).unwrap().0,
            "recurrence"
        );
    }
    #[test]
    fn negative_controls_and_missing_profiles_have_distinct_rules() {
        let p = record! {"schema"=>SECOND,"features"=>list!["q","z"]};
        assert!(comparable(&p, &record! {"unit"=>"bytes","limit"=>768}));
        assert!(!comparable(
            &p,
            &record! {"budget"=>record!{"unit"=>"tokens","limit"=>768}}
        ));
        assert_eq!(
            verdict(&p, &V::Null, false, false, true).unwrap().0,
            "negative_control"
        );
        assert_eq!(
            verdict(&p, &V::Null, false, false, false).unwrap().0,
            "negative"
        );
    }
}
