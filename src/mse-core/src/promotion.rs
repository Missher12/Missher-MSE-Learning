//! Evidence admission and promotion of recall proposals. Observation,
//! replay, promotion and counterexample children share a single snapshot.
//! The host services supply only indexed reads, guarded material checks,
//! locale/normalization primitives and transactional patches.
use crate::{
    assessment,
    audit::{self, V1, V2},
    decisions, detection as det,
    jobs::ask,
    materials, settlement as rule,
    wire::{V, list, record},
};

const CHECKS: i32 = 1;
const ATTRIBUTE: i32 = 2;
const OBJECTIVE: i32 = 3;
const SOURCE: i32 = 4;
const FEATURE_SCREEN: i32 = 5;
const FAILURES: i32 = 6;
const HEADERS: i32 = 7;
const ENTRY: i32 = 8;
const SCREEN: i32 = 9;
const FAILURE: i32 = 10;
const MATCHES: i32 = 11;
const VALID: i32 = 12;
const GENERATE: i32 = 13;
const NARROW: i32 = 14;
const ARCHIVED: i32 = 15;
const ROOM: i32 = 16;
const PUSH: i32 = 17;
const PATCH: i32 = 18;
const NOTE: i32 = 19;
const NORMALIZE: i32 = 20;
const POLICY: i32 = 21;
const COLLATION: i32 = 22;
const SCOPE: i32 = 23;
const DROP: i32 = 24;

fn id(p: &V) -> V {
    list![&p["entryId"], &p["version"]]
}
fn supports(feedback: &V, p: &V, kind: &str) -> bool {
    feedback.items().iter().any(|r| {
        r["kind"].is(kind) && !r["voided"].yes() && det::same(r, p, &["entryId", "version"])
    })
}
fn presented(list: &V, p: &V) -> bool {
    list.items()
        .iter()
        .any(|o| det::binds(o, p) && o["mode"].is("method"))
}
fn preserves(a: &V, b: &V) -> bool {
    fn mode(o: &V) -> &V {
        if o["mode"].none() {
            &V::Missing
        } else {
            &o["mode"]
        }
    }
    fn plain(v: &V) -> bool {
        v.none() || v.is("method")
    }
    a.array().is_some_and(|a| {
        a.iter().all(|x| {
            b.items().iter().any(|y| {
                det::edition(x, y) && (mode(x) == mode(y) || plain(&x["mode"]) && plain(&y["mode"]))
            })
        })
    })
}
fn same_cohort(a: &V, b: &V) -> bool {
    det::same(
        a,
        b,
        &[
            "scope",
            "qualification",
            "entryId",
            "version",
            "objective",
            "firstSession",
            "firstQuery",
            "familyGeneration",
        ],
    ) && a["parentId"].maybe() == b["parentId"].maybe()
        && det::comparable(a, b)
}
fn legacy_superseded(existing: &V, p: &V) -> bool {
    p["schema"].is(V1)
        && p["mode"].is("observing")
        && existing.items().iter().any(|r| {
            r["schema"].is(V2)
                && det::same(r, p, &["scope", "entryId", "version", "objective"])
                && det::comparable(r, p)
        })
}
async fn origins(entry: &V) -> bool {
    let ids = entry["origins"].items();
    if ids.is_empty() {
        return false;
    }
    for s in ids {
        if !ask(SOURCE, s.clone()).await.yes() {
            return false;
        }
    }
    true
}
async fn screened(entry: &V) -> bool {
    ask(SCREEN, list![&entry["id"], &entry["version"]])
        .await
        .yes()
}
async fn target(p: &V) -> V {
    let e = ask(ENTRY, id(p)).await;
    if det::target(&e, p) { e } else { V::Null }
}
async fn note(x: &V, p: &V, result: &str, reason: &str) {
    let probe = &x["probe"];
    let key = if p["policyId"].missing() {
        &p["id"]
    } else {
        &p["policyId"]
    };
    ask(NOTE,record!{"turnKey"=>&probe["turnKey"],"scope"=>&probe["scope"],"policyId"=>key,
      "entryId"=>&p["entryId"],"version"=>&p["version"],"result"=>result,"reason"=>reason,"at"=>&x["now"]}).await;
}
async fn patch(p: &V, updates: V, advance: bool) {
    ask(PATCH, list![&p["id"], updates, advance]).await;
}
async fn deny(x: &V, reason: Option<&str>) {
    if let Some(r) = reason {
        for signal in x["probe"]["pending"].items() {
            note(x, signal, "unknown", r).await
        }
    }
}
async fn objective(x: &V) -> V {
    let receipt = &x["receipt"];
    let feedback = &receipt["methodFeedback"];
    if !receipt["settled"].yes()
        || !receipt["outcome"].any(&["unknown", "verified"])
        || x["failures"].num().is_some_and(|n| n > 0.)
        || feedback
            .items()
            .iter()
            .any(|r| !r["voided"].yes() && !r["kind"].is("check_pass"))
    {
        return V::Null;
    }
    let checks = ask(CHECKS, V::Null).await;
    if checks.items().iter().any(|c| !c["passed"].yes()) {
        return V::Null;
    }
    let mut paired = checks
        .items()
        .iter()
        .filter(|c| !c["nativePair"].missing() && assessment::passed(&c["checkId"], &c["summary"]));
    let Some(c) = paired.next() else {
        return V::Null;
    };
    if paired.next().is_some() {
        return V::Null;
    }
    let a = ask(ATTRIBUTE, list![&c["entryId"], &c["entryVersion"]]).await;
    if !a["admitted"].yes()
        || !a["kind"].is("current")
        || !feedback.items().iter().any(|f| {
            f["entryId"] == c["entryId"]
                && f["version"] == c["entryVersion"]
                && f["kind"].is("check_pass")
                && f["checkId"] == c["checkId"]
                && !f["voided"].yes()
        })
    {
        return V::Null;
    }
    let e = &a["entry"];
    let q = &x["probe"];
    if !e["type"].is("lesson")
        || !e["status"].is("check_passed")
        || decisions::method_guard(1, e["status"].is("needs_revision") as u32) != 0
        || !det::visible(e, &q["projectScope"], &q["environment"])
        || !e["signature"].hex()
        || !ask(OBJECTIVE, list![&e["problemId"], &e["signature"]])
            .await
            .yes()
    {
        return V::Null;
    }
    record! {"entry"=>e,"event"=>&c["id"]}
}
async fn allowed(x: &V) -> Option<V> {
    let probe = &x["probe"];
    let r = &x["receipt"];
    let mut checked = V::Null;
    let mut state = 0;
    let mut answer = false;
    loop {
        state = rule::probe_step(
            state,
            x["allow"].yes() as u32,
            materials::outcome(&x["outcome"]),
            probe["controlPolicies"].items().len() as u32,
            (!checked.none()) as u32,
            (r.missing() || r["settled"].yes() && r["outcome"] == x["outcome"]) as u32,
            answer as u32,
        );
        match state{
            6=>break,
            10=>checked=objective(x).await,
            11=>answer=ask(SOURCE,x["sessionId"].clone()).await.yes(),
            12=>answer=ask(FEATURE_SCREEN,record!{"features"=>&probe["features"],"taskFeatures"=>if probe["taskFeatures"].none(){list![]}else{probe["taskFeatures"].clone()}}).await.yes(),
            _=>{
                let reason=match state{1=>Some("strategy_disabled"),2=>Some("cancelled_or_unknown"),4=>Some("source_revoked"),5=>Some("material_revoked"),_=>None};
                deny(x,reason).await;return None
            }
        }
    }
    let failures = x["failures"].id().unwrap_or_default() as u32;
    let pending = probe["pending"].items().len() as u32;
    if failures > 1 && pending > 0 {
        let rows = ask(FAILURES, V::Null).await;
        let mut ids = vec![];
        for c in rows.items() {
            if !ids.contains(&c) {
                ids.push(c)
            }
        }
        if rule::label_scope(
            failures,
            pending,
            rows.items().len() as u32,
            ids.len() as u32,
        ) == 0
        {
            deny(x, Some("ambiguous_native_failure")).await;
            return None;
        }
    }
    Some(checked)
}
fn reject(s: &V) -> bool {
    s["kind"].any(&["negative", "recurrence", "checker_failure"])
}
async fn signals(probe: &V, checked: &V) -> Vec<V> {
    let mut selected: Vec<V> = vec![];
    if checked.none() {
        // The first negative signal wins, even if a positive arrived first.
        for s in probe["pending"].items() {
            if let Some(first) = selected.iter_mut().find(|r| r["policyId"] == s["policyId"]) {
                if !reject(first) && reject(s) {
                    *first = s.clone()
                }
            } else {
                selected.push(s.clone())
            }
        }
    } else if origins(&checked["entry"]).await && screened(&checked["entry"]).await {
        for p in ask(HEADERS, V::Null).await.items() {
            if p["schema"].is(V2) && probe["controlPolicies"].items().contains(&p["id"]) {
                selected.push(record!{"policyId"=>&p["id"],"kind"=>"negative_control","entryId"=>&p["entryId"],
                  "version"=>&p["version"],"objective"=>&p["objective"]})
            }
        }
    }
    selected
}
fn recurrence_offers(receipt: &V) -> V {
    V::Array(
        receipt["methodFeedback"]
            .items()
            .iter()
            .filter(|f| {
                f["kind"].is("recurrence")
                    && !f["voided"].yes()
                    && presented(&receipt["offered"], f)
            })
            .map(|f| record! {"id"=>&f["entryId"],"version"=>&f["version"]})
            .collect(),
    )
}
async fn discover(x: &V, s: &V, known: bool, exact: bool) -> Option<()> {
    let q = &x["probe"];
    let veto = rule::discovery_step(
        exact as u32,
        presented(&q["offered"], s) as u32,
        presented(&q["baselineOffers"], s) as u32,
        known as u32,
    );
    if veto != 0 {
        note(
            x,
            s,
            "rejected",
            if veto == 1 {
                "baseline_explains_failure"
            } else {
                "already_tracked"
            },
        )
        .await;
        return Some(());
    }
    let generated = ask(GENERATE, id(s)).await;
    let Some(c) = generated
        .items()
        .iter()
        .find(|p| p["id"] == s["policyId"] && p["features"] == s["features"])
    else {
        note(x, s, "feature_refused", "insufficient_safe_features").await;
        return Some(());
    };
    let existing = ask(HEADERS, V::Null).await;
    let rows = existing
        .items()
        .iter()
        .filter(|r| r["scope"] == q["scope"] && det::same(r, s, &["entryId", "version"]))
        .cloned()
        .collect();
    if !det::discover(&V::Array(rows), c)? || ask(ARCHIVED, c["id"].clone()).await.yes() {
        note(x, s, "rejected", "already_tracked").await
    } else if !ask(ROOM, V::Null).await.yes() {
        note(x, s, "rejected", "active_policy_capacity").await
    } else {
        let mut c = c.clone();
        let mut samples = c["samples"].array()?.to_vec();
        samples
            .first_mut()?
            .set("reason", "unique_native_method_match");
        c.set("samples", samples);
        ask(PUSH, c).await;
        note(x, s, "created", "unique_native_method_match").await
    }
    Some(())
}
async fn children(x: &V, p: &V) {
    let alive = ask(HEADERS, V::Null).await;
    let count = alive
        .items()
        .iter()
        .filter(|r| r["schema"].is(V2) && p["familyId"] == r["familyId"])
        .count();
    let room = rule::family_room(p["familyGeneration"].id().unwrap_or(0) as u32, count as u32);
    if room == 0 {
        note(x, p, "rejected", "revision_limit").await;
        return;
    }
    let kids = ask(NARROW, p["id"].clone()).await;
    let mut n = 0;
    for k in kids.items() {
        if n >= room {
            break;
        }
        if !ask(POLICY, k["id"].clone()).await.none() || ask(ARCHIVED, k["id"].clone()).await.yes()
        {
            note(x, k, "rejected", "same_mechanism_rejected").await;
            continue;
        }
        if !ask(ROOM, V::Null).await.yes() {
            note(x, k, "rejected", "active_policy_capacity").await;
            break;
        }
        ask(PUSH, k.clone()).await;
        n += 1;
        note(x, k, "created", "counterexample_child").await
    }
    match rule::family_result(n, kids.items().len() as u32) {
        1 => note(x, p, "feature_refused", "insufficient_safe_features").await,
        2 => note(x, p, "rejected", "revision_limit").await,
        _ => {}
    }
}
fn projection(p: &V, q: &V, c: &V, s: &V, observed: &V) -> V {
    let modern = p["schema"].is(V2);
    let mut row = record! {"features"=>if modern{if q["taskFeatures"].none(){list![]}else{q["taskFeatures"].clone()}}else{q["features"].clone()},
    "baselineHasTarget"=>&c["baselineHasTarget"],"canAdd"=>&c["canAdd"],"expected"=>s["kind"].any(&["holdout","holdout_miss"])};
    if modern {
        for key in [
            "matched",
            "baselineOffers",
            "candidateOffers",
            "protectedOffers",
            "baselineBytes",
            "candidateBytes",
        ] {
            row.set(key, &c[key])
        }
        if !c["budget"].missing() {
            row.set("budget", &c["budget"]);
            if c["baselineTokens"].integer().is_some() {
                row.set("baselineTokens", &c["baselineTokens"]);
                row.set("candidateTokens", &c["candidateTokens"])
            }
        }
        row.set(
            "observedEntry",
            record! {"id"=>&observed["id"],"version"=>&observed["version"]},
        );
    }
    row
}
async fn invalid_pair(q: &V, p: &V, observed: &V, target: &V, c: &V) -> bool {
    if observed["problemId"] == p["objective"] || observed["signature"] == target["signature"] {
        return true;
    }
    let (a, b) = (&observed["check"], &target["check"]);
    if ask(NORMALIZE, a.clone()).await == ask(NORMALIZE, b.clone()).await
        || b.units() <= 4096 && assessment::matches_command(b, a)
    {
        return true;
    }
    let offer =
        list![record! {"id"=>&observed["id"],"version"=>&observed["version"],"mode"=>"method"}];
    [
        &q["baselineOffers"],
        &c["baselineOffers"],
        &c["candidateOffers"],
    ]
    .iter()
    .any(|l| !preserves(&offer, l))
        || q["offered"].items().iter().any(|o| det::binds(o, p))
}

async fn label(x: &V, p: &V, s: &V, e: &V, matches: &V, exact: bool, checked: &V) -> Option<()> {
    let Some(kind) = [
        "checker_failure",
        "recurrence",
        "negative",
        "holdout",
        "holdout_miss",
        "negative_control",
    ]
    .iter()
    .position(|t| s["kind"].is(t))
    .map(|i| i as u32 + 1) else {
        return Some(());
    };
    let q = &x["probe"];
    let r = &x["receipt"];
    let id = &p["id"];
    let modern = p["schema"].is(V2);
    let c = q["comparisons"]
        .items()
        .iter()
        .find(|c| &c["policyId"] == id)
        .unwrap_or(&V::Missing);
    let observed = if !checked.none() {
        &checked["entry"]
    } else if matches.items().len() == 1 {
        &matches[0]
    } else {
        &V::Null
    };
    let query = if modern && !q["taskQuery"].none() {
        &q["taskQuery"]
    } else {
        &q["query"]
    };
    let independent = p["samples"]
        .items()
        .iter()
        .all(|r| r["session"] != q["session"] && &r["query"] != query);
    let repeated = p["samples"].items().iter().any(|r| {
        r["result"].is("negative_control")
            && r["replay"]["observedEntry"]["id"] == observed["id"]
            && (!checked.none() || !r["replay"]["nativeCheckEvent"].missing())
    });
    let no_loss = preserves(&q["baselineOffers"], &q["offered"]);
    let preserved_miss = c["matched"] == V::Bool(false)
        && preserves(&c["baselineOffers"], &c["candidateOffers"])
        && c["baselineBytes"] == c["candidateBytes"];
    let invalid = !checked.none() && kind == 6 && invalid_pair(q, p, observed, e, c).await;
    let add = if kind == 2 {
        q["comparisons"]
            .items()
            .iter()
            .any(|c| &c["policyId"] == id && c["canAdd"].yes() && !c["baselineHasTarget"].yes())
    } else {
        c["canAdd"].yes()
    };
    let mut input = vec![kind];
    input.extend(
        [
            modern,
            p["mode"].is("approved"),
            p["mode"].is("observing"),
            q["activePolicies"].items().contains(id),
            q["shadowPolicies"].items().contains(id),
            q["controlPolicies"].items().contains(id),
            exact,
            det::matches(
                p,
                if modern {
                    &q["taskFeatures"]
                } else {
                    &q["features"]
                },
            ),
            add,
            kind != 2 && c["baselineHasTarget"].yes(),
            supports(&r["methodFeedback"], p, "recurrence"),
            assessment::failed(
                r["methodFeedback"].items().iter(),
                &p["entryId"],
                &p["version"],
            ),
            presented(&r["offered"], p),
            !observed.none() && !det::binds(observed, p),
            independent,
            repeated,
            no_loss,
            preserved_miss,
            invalid,
        ]
        .map(u32::from),
    );
    input.extend([
        p["positives"].id()? as u32,
        p["negativeControls"].id()? as u32,
    ]);
    let [action, mutations, reason_id, limit]: [u32; 4] =
        rule::decide_signal(&input)?.try_into().ok()?;
    match action {
        0 => return Some(()),
        1 => {
            note(x, s, "unknown", "policy_stale").await;
            return Some(());
        }
        2 => {
            note(x, p, "rejected", "same_session_or_query").await;
            return Some(());
        }
        _ => {}
    }
    let result = [
        "",
        "",
        "",
        "checker_failure",
        "recurrence",
        "negative",
        "holdout_hit",
        "holdout_miss",
        "negative_control",
    ][action as usize];
    let reason = [
        "",
        "",
        "",
        "native_checker_failure",
        "same_signature_recurrence",
        "competing_method_failure",
        "independent_same_objective",
        "condition_missed_same_objective",
        "independent_unmatched_objective",
    ][action as usize];
    let message = [
        "",
        "native_checker_failure",
        "native_recurrence",
        "competing_method_failure",
        "",
        "awaiting_independent_holdout",
        "awaiting_negative_control",
    ][reason_id as usize];
    let isolated = mutations & 1 != 0;
    let mut change = record! {};
    if isolated {
        change.set("mode", "isolated");
        change.set("rejections", p["rejections"].num()? + 1.)
    }
    if mutations & 2 != 0 {
        change.set("positives", p["positives"].num()? + 1.)
    }
    if mutations & 4 != 0 {
        change.set("negativeControls", p["negativeControls"].num()? + 1.)
    }
    if !message.is_empty() {
        change.set("reason", message)
    }
    change.set("updatedAt", &x["now"]);
    let mut sample = record! {"turnKey"=>&q["turnKey"],"session"=>&q["session"],"query"=>query,"result"=>result,"reason"=>reason,"at"=>&x["now"]};
    if action >= 5 {
        let mut replay = projection(p, q, c, s, observed);
        if action == 8 && !checked.none() {
            replay.set("nativeCheckEvent", &checked["event"])
        }
        sample.set("replay", replay);
    }
    let prev = p["samples"].items();
    let mut samples = prev[(prev.len() + 1).saturating_sub(limit as usize)..].to_vec();
    samples.push(sample);
    change.set("samples", samples);
    patch(p, change, isolated).await;
    note(x, p, if isolated { "isolated" } else { result }, reason).await;
    if mutations & 8 != 0 {
        children(x, p).await
    }
    Some(())
}
async fn evaluate(x: &V, s: &V, checked: &V) -> Option<()> {
    let q = &x["probe"];
    let id = &s["policyId"];
    let p = ask(POLICY, id.clone()).await;
    let e = if p.none() {
        ask(ENTRY, self::id(s)).await
    } else {
        target(&p).await
    };
    if !det::target(&e, s)
        || e["version"] != s["version"]
        || !screened(&e).await
        || !origins(&e).await
        || q["scope"] != ask(SCOPE, V::Null).await
    {
        note(x, s, "unknown", "policy_stale").await;
        return Some(());
    }
    let native = checked.none()
        && s["kind"].any(&[
            "discovery",
            "holdout",
            "holdout_miss",
            "negative",
            "negative_control",
            "recurrence",
        ]);
    if native
        && (s["problemId"].none()
            || !ask(FAILURE, list![&s["problemId"], &s["signature"]])
                .await
                .yes())
    {
        note(x, s, "unknown", "material_revoked").await;
        return Some(());
    }
    let matches = if native {
        ask(
            MATCHES,
            list![
                &s["problemId"],
                &s["signature"],
                recurrence_offers(&x["receipt"])
            ],
        )
        .await
    } else {
        list![]
    };
    let exact = matches.items().len() == 1 && det::binds(&matches[0], s);
    if !origins(&e).await {
        note(x, s, "unknown", "source_revoked").await;
        return Some(());
    }
    for entry in matches.items() {
        if !origins(entry).await {
            note(x, s, "unknown", "source_revoked").await;
            return Some(());
        }
    }
    if p["schema"].is(V1) && legacy_superseded(&ask(HEADERS, V::Null).await, &p) {
        note(x, s, "rejected", "already_tracked").await;
        return Some(());
    }
    if s["kind"].is("discovery") {
        return discover(x, s, !p.none(), exact).await;
    }
    if p.none()
        || p["mode"].is("isolated")
        || p["scope"] != q["scope"]
        || p["qualification"] != x["qualification"]
    {
        note(x, s, "unknown", "policy_stale").await;
        return Some(());
    }
    if !ask(VALID, id.clone()).await.yes() {
        note(x, &p, "unknown", "source_revoked").await;
        return Some(());
    }
    label(x, &p, s, &e, &matches, exact, checked).await
}
fn effect(p: &V, selected: bool, passed: bool) -> u32 {
    rule::round_effect(
        selected as u32,
        p["mode"].is("approved") as u32,
        p["positives"].id().unwrap_or(0) as u32,
        p["negativeControls"].id().unwrap_or(0) as u32,
        passed as u32,
    )
}
async fn promote(x: &V, group: Vec<&V>) -> Option<()> {
    if !group.iter().any(|p| {
        p["touch"].items().iter().any(|v| {
            v.any(&[
                "holdout_hit",
                "holdout_miss",
                "negative_control",
                "negative",
                "recurrence",
                "checker_failure",
            ])
        })
    }) {
        return Some(());
    }
    let mut candidates = vec![];
    for p in group {
        let e = target(p).await;
        if e.none() || !screened(&e).await {
            continue;
        }
        let policy = ask(POLICY, p["id"].clone()).await;
        let replay = audit::replay(&policy)?;
        candidates.push(record! {"id"=>&p["id"],"policy"=>p,"replay"=>replay});
    }
    if candidates.is_empty() {
        return Some(());
    }
    let candidates = V::Array(candidates);
    let rows = candidates.items();
    let current = rows
        .iter()
        .find(|r| r["policy"]["mode"].is("approved"))
        .map_or(&V::Null, |r| &r["id"]);
    let ids = V::Array(rows.iter().map(|r| r["id"].clone()).collect());
    let ranks = ask(COLLATION, ids).await;
    let result = audit::round(&candidates, current, &ranks)?;
    if result["reason"].is("incomparable_evidence") {
        for r in rows {
            if &r["id"] != current {
                note(x, &r["policy"], "rejected", "incomparable_evidence").await
            }
        }
        return Some(());
    }
    let Some(candidate) = rows.iter().find(|r| r["id"] == result["winnerId"]) else {
        return Some(());
    };
    let winner = &candidate["policy"];
    let state = effect(winner, true, candidate["replay"]["approved"].yes());
    if state == 0 {
        return Some(());
    }
    for row in rows {
        let p = &row["policy"];
        let step = effect(p, p["id"] == winner["id"], false);
        if step >= 3 {
            patch(p,record!{"mode"=>"observing","reason"=>if step==3{"awaiting_independent_holdout"}else{"awaiting_negative_control"},
               "updatedAt"=>&x["now"]},false).await;
        }
    }
    if state == 2 {
        patch(
            winner,
            record! {"mode"=>"approved","reason"=>"holdout_approved","updatedAt"=>&x["now"]},
            true,
        )
        .await;
        note(x, winner, "approved", "independent_same_objective").await;
    }
    for row in rows {
        if row["id"] != winner["id"]
            && result["decisions"]
                .items()
                .iter()
                .find(|d| d["policyId"] == row["id"])
                .is_some_and(|d| d["admissible"].yes())
        {
            note(x, &row["policy"], "rejected", "round_not_selected").await;
        }
    }
    Some(())
}
async fn rounds(x: &V) -> Option<()> {
    let alive = ask(HEADERS, V::Null).await;
    let mut groups: Vec<Vec<&V>> = vec![];
    for p in alive.items() {
        if !p["schema"].is(V2)
            || p["scope"] != x["probe"]["scope"]
            || p["qualification"] != x["qualification"]
        {
            continue;
        }
        let e = target(p).await;
        let mode = if p["mode"].is("observing") {
            0
        } else if p["mode"].is("approved") {
            1
        } else {
            -1
        };
        if rule::cohort_eligible(
            1,
            1,
            1,
            mode,
            (!e.none()) as u32,
            e["status"].is("needs_revision") as u32,
        ) == 0
            || !ask(VALID, p["id"].clone()).await.yes()
        {
            continue;
        }
        if let Some(g) = groups.iter_mut().find(|g| same_cohort(g[0], p)) {
            g.push(p)
        } else {
            groups.push(vec![p])
        }
    }
    for group in groups {
        promote(x, group).await?
    }
    Some(())
}
pub async fn execute(x: V) -> Option<V> {
    if let Some(checked) = allowed(&x).await {
        for signal in signals(&x["probe"], &checked).await {
            evaluate(&x, &signal, &checked).await?
        }
        rounds(&x).await?;
    }
    ask(DROP, x["probe"]["turnKey"].clone()).await;
    Some(V::Null)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserved_offers_include_generation_and_mode() {
        let required = list![record! {"id"=>"a","version"=>2}];
        assert!(preserves(
            &required,
            &list![record! {"id"=>"a","version"=>2,"mode"=>"method"}]
        ));
        assert!(!preserves(
            &required,
            &list![record! {"id"=>"a","version"=>1,"mode"=>"method"}]
        ));
        assert!(!preserves(
            &required,
            &list![record! {"id"=>"a","version"=>2,"mode"=>"guard"}]
        ))
    }
    #[test]
    fn an_unrelated_budget_cannot_retire_a_policy() {
        let old = record! {"mode"=>"observing","schema"=>V1};
        let modern = record! {"schema"=>V2,"budget"=>record!{"unit"=>"tokens","limit"=>768}};
        assert!(!legacy_superseded(&list![&modern], &old));
        assert!(!same_cohort(&old, &modern));
    }
}
