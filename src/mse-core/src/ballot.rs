//! Selection at the start of a real turn. The host owns raw prompts,
//! original offer objects, clocks and permission checks. This state machine
//! sees anonymized editions and selects an existing packed rendering by index.
//! Comparisons, active use and negative controls have distinct evidence.
use crate::{
    closing, detection as det,
    jobs::ask,
    roster::{self, V1, V2},
    wire::{self, V, list, record},
};
const PAUSED: i32 = 1;
const SOURCE: i32 = 2;
const PRUNE: i32 = 3;
const CURRENT: i32 = 4;
const MATERIAL: i32 = 5;
const APPEND: i32 = 6;
const CAPACITY: i32 = 7;
const LIVE: i32 = 8;
const PERMIT: i32 = 9;
const LESSON: i32 = 10;
const ORIGINS: i32 = 11;
const ADMIT: i32 = 12;
const COMPARE: i32 = 13;
const PROJECT: i32 = 14;
const MAX_SHADOW: usize = 8;
const TOKENS: &str = "dsh-memory-estimated-tokens-v1";
fn same_offer(a: &V, b: &V) -> bool {
    let mode = |row: &V| {
        if row["mode"].none() {
            V::from("method")
        } else {
            row["mode"].clone()
        }
    };
    det::edition(a, b) && mode(a) == mode(b)
}
fn includes(rows: &[V], offer: &V) -> bool {
    rows.iter().any(|r| same_offer(r, offer))
}
fn fixed_state(x: &V, current: &V, offer: &V, want: &str) -> bool {
    current["rows"].items().iter().any(|r| {
        r["mode"].is(want)
            && r["scope"] == x["scope"]
            && r["qualification"] == x["qualification"]
            && det::edition(r, offer)
    })
}
async fn fixed(x: &V) -> Option<bool> {
    let current = ask(CURRENT, V::Null).await;
    let base = x["baseline"]["offered"].items();
    let candidate = x["candidate"]["offered"].items();
    let mut guards = base.iter().filter(|r| r["mode"].is("guard"));
    let mut active = guards.all(|r| includes(candidate, r));
    let mut eligible = Vec::new();
    let mut shadow = Vec::new();
    for (i, row) in candidate.iter().enumerate() {
        if !row["mode"].is("method") || includes(base, row) {
            continue;
        }
        let target = &current["entries"][i];
        if !det::edition(target, row)
            || !closing::eligible(target)
            || !ask(MATERIAL, i.into()).await.yes()
        {
            active = false;
            continue;
        }
        let approved = fixed_state(x, &current, row, "approved");
        let isolated = fixed_state(x, &current, row, "isolated");
        active &= approved && !isolated;
        eligible.push(row);
        if !approved && !isolated {
            shadow.push(row)
        }
    }
    // A new explicit budget can use a prior approval but must not create
    // a shadow in the historical profileless evidence group.
    if eligible.is_empty() || (!active && (!x["budget"].none() || shadow.is_empty())) {
        return None;
    }
    let tracked = if active { eligible } else { shadow };
    let rows = tracked
        .iter()
        .map(|r| {
            record! {"turnKey"=>&x["turnKey"],"scope"=>&x["scope"],
            "session"=>&x["session"],"qualification"=>&x["qualification"],"id"=>&r["id"],
            "version"=>&r["version"],"mode"=>if active{"active"}else{"shadow"},
            "generation"=>&current["generation"],"reason"=>"candidate_difference"}
        })
        .collect::<Vec<_>>();
    ask(APPEND, rows.into()).await.yes().then_some(active)
}
fn protected(base: &V, extra: &[V]) -> V {
    let rows = base["offered"].items();
    let mut keep = rows
        .iter()
        .enumerate()
        .filter_map(|(i, row)| {
            (row["mode"].is("guard") || base["types"][i].is("rule")).then_some(row.clone())
        })
        .collect::<Vec<_>>();
    for r in extra {
        if includes(rows, r) && !includes(&keep, r) {
            keep.push(r.clone())
        }
    }
    V::Array(keep)
}
fn compare(p: &V, base: &V, challenger: &V, matched: bool, extra: &[V]) -> V {
    let has = base["offered"]
        .items()
        .iter()
        .any(|r| det::binds(r, p) && r["mode"].is("method"));
    let ok = challenger["ok"].yes();
    let mut note = record! {"policyId"=>&p["id"],"baselineHasTarget"=>has,"canAdd"=>ok};
    if p["schema"].is(V2) {
        let selected = if matched && ok {
            &challenger["selection"]
        } else {
            base
        };
        note.set("baselineOffers", &base["offered"]);
        note.set("candidateOffers", &selected["offered"]);
        note.set("protectedOffers", protected(base, extra));
        note.set("baselineBytes", &base["bytes"]);
        note.set("candidateBytes", &selected["bytes"]);
        note.set("matched", matched);
        if !base["budget"].missing() {
            note.set("budget", &base["budget"]);
            if base["contextTokens"].integer().is_some() {
                note.set("baselineTokens", &base["contextTokens"]);
                note.set("candidateTokens", &selected["contextTokens"]);
            }
        }
    }
    note
}
// Permission checks occur before sorting and in ledger order. This matters
// for hosts that lazily resolve historical sessions on the first query.
async fn scoped(x: &V, live: &V) -> Vec<usize> {
    let all = &live["policies"];
    let mut indices = vec![];
    for (i, p) in all.items().iter().enumerate() {
        if p["scope"] == x["scope"]
            && p["qualification"] == x["qualification"]
            && (det::comparable(p, &x["budget"]) || p["mode"].is("approved"))
            && p["mode"].any(&["observing", "approved"])
            && !(p["mode"].is("observing") && roster::successor(p, all))
            && roster::current(&live["targets"][i], p)
            && ask(PERMIT, i.into()).await.yes()
        {
            indices.push(i)
        }
    }
    indices.sort_by(|&i, &j| {
        let (a, b) = (&all[i], &all[j]);
        a["schema"]
            .is(V2)
            .cmp(&b["schema"].is(V2))
            .then_with(|| {
                a["createdAt"]
                    .num()
                    .partial_cmp(&b["createdAt"].num())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a["rank"].id().cmp(&b["rank"].id()))
    });
    indices
}
async fn can_use(x: &V, live: &V, i: usize) -> bool {
    if !det::visible(&live["targets"][i], &x["projectScope"], &x["environment"])
        || !ask(LESSON, i.into()).await.yes()
    {
        return false;
    }
    let sources = ask(ORIGINS, i.into()).await;
    for id in sources.items() {
        if !ask(ADMIT, id.clone()).await.yes() {
            return false;
        }
    }
    !sources.items().is_empty()
}
async fn offer(index: usize, base: &V, v2: bool, locked: &[V]) -> V {
    ask(
        COMPARE,
        list![index, &base["index"], v2, V::from(locked.to_vec())],
    )
    .await
}
async fn probe(x: &V, selected: &mut V, written: bool) -> V {
    let live = ask(LIVE, V::Null).await;
    let baseline = selected.clone();
    let (mut locked, mut active, mut control, mut shadow, mut comparisons) =
        (vec![], vec![], vec![], vec![], vec![]);
    for i in scoped(x, &live).await {
        if !can_use(x, &live, i).await {
            continue;
        }
        let p = &live["policies"][i];
        let id = &p["id"];
        let v2 = p["schema"].is(V2);
        let matched = det::matches(
            p,
            if v2 {
                &live["taskFeatures"]
            } else {
                &live["features"]
            },
        );
        let approved = p["mode"].is("approved");
        if !det::comparable(p, &x["budget"]) {
            if matched && approved && active.is_empty() {
                let actual = offer(i, selected, v2, &locked).await;
                if actual["ok"].yes() {
                    *selected = actual["selection"].clone();
                    active.push(id.clone())
                }
            }
            continue;
        }
        let incumbent = if v2 { &baseline } else { &*selected };
        let result = offer(i, incumbent, v2, &locked).await;
        if comparisons.len() < MAX_SHADOW {
            comparisons.push(compare(p, incumbent, &result, matched, &locked))
        }
        if !result["ok"].yes() {
            continue;
        }
        if !matched {
            if control.len() < MAX_SHADOW {
                control.push(id.clone())
            }
        } else if approved {
            if !active.is_empty() {
                continue;
            }
            let actual = if incumbent["index"] == selected["index"] {
                result
            } else {
                offer(i, selected, true, &locked).await
            };
            if actual["ok"].yes() {
                *selected = actual["selection"].clone();
                active.push(id.clone());
                if p["schema"].is(V1) {
                    locked.push(
                        record! {"id"=>&p["entryId"],"version"=>&p["version"],"mode"=>"method"},
                    )
                }
            }
        } else if shadow.len() < MAX_SHADOW {
            shadow.push(id.clone())
        }
    }
    if !written
        && comparisons.is_empty()
        && shadow.is_empty()
        && control.is_empty()
        && active.is_empty()
    {
        *selected = ask(PROJECT, selected["index"].clone()).await
    }
    let original = if selected["suppressed"].yes() {
        &*selected
    } else {
        &baseline
    };
    let mut out = record! {"turnKey"=>&x["turnKey"],"scope"=>&x["scope"],
    "projectScope"=>&x["projectScope"],"environment"=>&x["environment"],"session"=>&x["session"],
    "query"=>&live["query"],"taskQuery"=>&live["taskQuery"],"features"=>&live["features"],
    "taskFeatures"=>&live["taskFeatures"],"baselineOffers"=>&original["offered"],
    "offered"=>&selected["offered"],"shadowPolicies"=>shadow,"controlPolicies"=>control,
    "activePolicies"=>active,"comparisons"=>comparisons,"pending"=>list![]};
    if !x["budget"].none() {
        out.set("budget", &x["budget"])
    }
    out.set("at", &x["now"]);
    out
}
pub async fn execute(x: V) -> Option<V> {
    let admitted = x["eligible"].yes()
        && !ask(PAUSED, V::Null).await.yes()
        && ask(SOURCE, false.into()).await.yes();
    let adaptive =
        x["adaptive"].yes() && admitted && x["guard"].yes() && ask(SOURCE, true.into()).await.yes();
    let mut changed = adaptive && ask(PRUNE, V::Null).await.yes();
    let fixed = if admitted && !x["candidate"].none() {
        fixed(&x).await
    } else {
        None
    };
    let mut selected = if fixed == Some(true) {
        &x["candidate"]
    } else {
        &x["baseline"]
    }
    .clone();
    let mut observation = V::Null;
    if adaptive {
        let state = ask(CAPACITY, V::Null).await;
        if state[0].yes() && state[1].id()? < roster::LIMIT {
            observation = probe(&x, &mut selected, fixed.is_some()).await;
            changed = true
        }
    }
    if observation.none() && fixed.is_none() {
        selected = ask(PROJECT, selected["index"].clone()).await
    }
    Some(
        record! {"index"=>&selected["index"],"strategy"=>fixed.is_some(),"adaptive"=>changed,"probe"=>observation},
    )
}
fn receipt(x: &V) -> V {
    let offered = &x["offered"];
    let mut row = record! {"id"=>&x["turnKey"],"turnKey"=>&x["turnKey"],"at"=>&x["at"],
    "bytes"=>&x["bytes"],"offered"=>offered,"settled"=>false,
    "outcome"=>V::Null,"evidenceHash"=>V::Null,"source"=>V::Null};
    let budget = &x["budget"];
    if !budget.none() {
        row.set("budgetUnit", &budget["unit"]);
        row.set("budgetLimit", &budget["limit"]);
        if budget["unit"].is(TOKENS) {
            row.set("contextTokens", &x["tokens"])
        }
    }
    let stats = offered
        .items()
        .iter()
        .enumerate()
        .map(|(i, r)| V::from(!r["mode"].is("guard") && r["version"] == x["versions"][i]))
        .collect::<Vec<_>>();
    record! {"row"=>row,"receipts"=>256,"usage"=>128,"stats"=>stats}
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = match x[0].id()? {
        0 => V::from(
            x[1].yes()
                || x[2]
                    .items()
                    .iter()
                    .any(|m| m.any(&["shadow", "matched", "active"]))
                || x[3].yes(),
        ),
        1 => receipt(&x[1]),
        2 => V::from(x[1].yes() && (x[2].yes() || x[3].yes())),
        _ => return None,
    };
    wire::encode(&r)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn require_edition_and_exclude_guards() {
        let offer = record! {"id"=>"rule","version"=>3,"mode"=>"guard"};
        let method = record! {"id"=>"lesson","version"=>3,"mode"=>"method"};
        let x = record! {"offered"=>list![offer,&method,method],"versions"=>list![3,2,3]};
        assert_eq!(receipt(&x)["stats"], list![false, false, true]);
    }
    #[test]
    fn protect_rule_guard_and_active_ancestor_exactly_once() {
        let row = |id, mode| record! {"id"=>id,"version"=>1,"mode"=>mode};
        let base = record! {"offered"=>list![row(1,"guard"),row(2,"method"),row(3,"method")],
        "types"=>list!["lesson","rule","lesson"]};
        let extra = [row(3, "method"), row(1, "guard"), row(4, "method")];
        assert_eq!(protected(&base, &extra), base["offered"]);
    }
}
