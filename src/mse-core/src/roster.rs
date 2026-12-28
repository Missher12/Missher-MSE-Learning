//! Evidence retained by the fixed and adaptive selectors. Every index refers
//! to the actual transaction snapshot. An archived edition may be consulted
//! only for a legacy family and can never re-qualify a current target.
use crate::{
    closing, detection as det,
    jobs::ask,
    policy,
    wire::{self, V, list, record},
};
pub const V1: &str = "mse-adaptive-recall-v1";
pub const V2: &str = "mse-adaptive-recall-v2";
pub const LIMIT: usize = 128;
pub fn successor(p: &V, all: &V) -> bool {
    p["schema"].is(V1)
        && all.items().iter().any(|other| {
            other["schema"].is(V2)
                && det::same(p, other, &["scope", "entryId", "version", "objective"])
                && det::comparable(p, other)
        })
}
pub fn current(entry: &V, p: &V) -> bool {
    det::binds(entry, p) && det::target(entry, p)
}
fn opened(row: &V) -> bool {
    !row[0].yes() && row[1].none()
}
fn tail(mut ids: Vec<V>, limit: usize) -> V {
    if ids.len() > limit {
        ids.drain(..ids.len() - limit);
    }
    V::from(ids)
}
async fn prune(x: &V) -> V {
    let mut kept = Vec::new();
    let mut dropped = Vec::new();
    for (i, p) in x["policies"].items().iter().enumerate() {
        let allowed = p["qualification"] == x["qualification"]
            && (current(&x["targets"][i], p)
                || p["schema"].is(V1) && ask(1, V::from(i)).await == p["objective"]);
        if allowed {
            kept.push(V::from(i))
        } else {
            dropped.push(V::from(i))
        }
    }
    let open = x["turns"]
        .items()
        .iter()
        .enumerate()
        .filter_map(|(i, row)| opened(row).then_some(V::from(i)))
        .collect();
    record! {"kept"=>kept,"archived"=>dropped,"probes"=>tail(open,LIMIT),"decisions"=>LIMIT}
}
// Do not split a family, lose ancestry, or evict an open experiment.
// A failed attempt can still archive an earlier complete isolated family.
fn room(x: &V) -> Option<V> {
    let all = x["policies"].array()?;
    let mut live = (0..all.len()).collect::<Vec<_>>();
    let mut removed = Vec::new();
    let pinned = x["observed"].array()?;
    let needed = x["needed"].id()?;
    while live.len().saturating_add(needed) > LIMIT {
        let mut group = vec![];
        for &i in &live {
            let p = &all[i];
            if !p["mode"].is("isolated") {
                continue;
            }
            let family = if p["schema"].is(V2) {
                live.iter()
                    .copied()
                    .filter(|&j| all[j]["schema"].is(V2) && all[j]["familyId"] == p["familyId"])
                    .collect()
            } else {
                vec![i]
            };
            if family
                .iter()
                .all(|&j| all[j]["mode"].is("isolated") && !pinned.contains(&all[j]["id"]))
            {
                group = family;
                break;
            }
        }
        if group.is_empty() {
            break;
        }
        live.retain(|i| !group.contains(i));
        removed.push(V::Array(group.into_iter().map(V::from).collect()));
    }
    Some(
        record! {"ok"=>live.len().saturating_add(needed)<=LIMIT,"groups"=>removed,
        "kept"=>V::Array(live.into_iter().map(V::from).collect())},
    )
}
fn fixed(x: &V) -> V {
    let mut kept = vec![];
    let mut dropped = vec![];
    let mut add = vec![];
    let rows = x["rows"].items();
    for (i, row) in rows.iter().enumerate() {
        let eligible = if row["mode"].any(&["approved", "isolated"]) {
            let target = &x["targets"][i];
            closing::eligible(target) && det::edition(target, row)
        } else {
            opened(&x["turns"][i])
        };
        if row["qualification"] == x["qualification"] && eligible {
            kept.push(V::from(i))
        } else {
            dropped.push(V::from(i))
        }
    }
    for (i, r) in x["additions"].items().iter().enumerate() {
        if !kept.iter().any(|v| {
            det::same(
                &rows[v.id().unwrap()],
                r,
                &["turnKey", "scope", "qualification", "id", "version"],
            )
        }) {
            add.push(V::from(i));
        }
    }
    record! {"kept"=>kept,"archived"=>dropped,"check"=>add,"limit"=>LIMIT}
}
fn counts(names: &[&str], rows: &[V], indices: &[V]) -> V {
    let mut result = record! {};
    for &key in names {
        result.set(
            key,
            indices
                .iter()
                .filter(|i| rows[i.id().unwrap()]["mode"].is(key))
                .count(),
        )
    }
    result
}
fn recent(rows: &[V]) -> V {
    V::Array(rows.iter().rev().take(8).cloned().collect())
}
fn summary(x: &V) -> V {
    let matching = |rows: &V| {
        rows.items()
            .iter()
            .enumerate()
            .filter_map(|(i, r)| (r["qualification"] == x["qualification"]).then_some(V::from(i)))
            .collect::<Vec<_>>()
    };
    let fixed = &x["rows"];
    let entries = &x["entries"];
    let mut settled = matching(fixed);
    settled.retain(|n| {
        let i = n.id().unwrap();
        closing::eligible(&entries[i]) && det::edition(&entries[i], &fixed[i])
    });
    let policies = &x["policies"];
    let all = matching(policies);
    let live = all
        .iter()
        .filter(|n| {
            let i = n.id().unwrap();
            current(&x["targets"][i], &policies[i])
        })
        .cloned()
        .collect::<Vec<_>>();
    record! {"counts"=>counts(&["shadow","matched","active","approved","isolated"],fixed.items(),&settled),
    "recent"=>recent(&settled),"adaptive"=>counts(&["observing","approved","isolated"],policies.items(),&live),
    "policies"=>recent(&all),"decisions"=>8}
}
async fn readiness(x: &V) -> V {
    let p = &x["policy"];
    let target = &x["entry"];
    let replay = &x["replay"];
    let v2 = p["schema"].is(V2);
    let mask = policy::ready_target(
        (!target.none()) as u32,
        target["status"].is("retired") as u32,
        target["type"].is("lesson") as u32,
        (target["version"] == p["version"]) as u32,
        (target["problemId"] == p["objective"]) as u32,
        target["status"].is("needs_revision") as u32,
    );
    let latest = mask & 7 == 0;
    let admitted = if latest {
        ask(2, V::Null).await
    } else {
        V::Null
    };
    let measure = |name: &str| replay[name].num().unwrap_or(f64::NAN);
    let flags = mask
        | policy::ready_evidence(
            v2 as u32,
            (admitted == V::Bool(false)) as u32,
            measure("regressions"),
            measure("incomplete"),
            measure("independentGains"),
            measure("independentControls"),
        );
    let blockers = [
        "target_missing",
        "target_retired",
        "target_version_stale",
        "needs_revision",
        "source_unadmitted",
        "replay_counterexample",
        "replay_incomplete",
        "awaiting_independent_gains",
        "awaiting_independent_controls",
        "legacy_v1",
    ]
    .into_iter()
    .enumerate()
    .filter_map(|(n, s)| (flags & (1 << n) != 0).then_some(V::from(s)))
    .collect::<Vec<_>>();
    let count = |key: &str| if v2 { replay[key].clone() } else { V::Null };
    let minimum = if v2 { V::from(2) } else { V::Null };
    record! {"schema"=>if v2{"v2"}else{"v1"},"mode"=>&p["mode"],
    "independentGains"=>count("independentGains"),"requiredIndependentGains"=>&minimum,
    "independentControls"=>count("independentControls"),"requiredIndependentControls"=>&minimum,
    "replayReason"=>&replay["reason"],"replayApproved"=>&replay["approved"],
    "targetCurrent"=>latest,"targetStatus"=>target["status"].maybe(),"targetVersion"=>target["version"].maybe(),
    "sourceAdmitted"=>admitted,"legacySuccessor"=>successor(p,&x["others"]),"blockers"=>blockers}
}
// The backing index must be consulted on demand. An archived row
// becomes visible before deciding the next one. Consult the live table
// length *after* those checks, including when the host is re-entered.
async fn retain(x: &V) -> Option<V> {
    for i in 0..x["outgoing"].id()? {
        if !ask(4, V::from(i)).await.yes() && !ask(5, V::from(i)).await.yes() {
            ask(6, V::from(i)).await;
        }
    }
    if !x["fixed"].yes() {
        return Some(V::Null);
    }
    let mut fresh = Vec::new();
    for i in 0..x["incoming"].id()? {
        if !ask(7, V::from(i)).await.yes() {
            fresh.push(V::from(i))
        }
    }
    let count = ask(8, V::Null).await.id()?;
    Some(if count.saturating_add(fresh.len()) <= LIMIT {
        V::Array(fresh)
    } else {
        V::Null
    })
}
pub async fn execute(x: V) -> Option<V> {
    Some(match x["action"].id()? {
        0 => prune(&x).await,
        1 => readiness(&x).await,
        3 => retain(&x).await?,
        2 => {
            let ids = x["sources"].array()?;
            for source in ids {
                if !ask(3, source.clone()).await.yes() {
                    return Some(V::Bool(false));
                }
            }
            V::Bool(!ids.is_empty())
        }
        _ => return None,
    })
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let out = match x[0].id()? {
        0 => room(&x[1])?,
        1 => fixed(&x[1]),
        2 => summary(&x[1]),
        3 => list![
            !x[1].items().iter().any(|r| det::same(
                r,
                &x[2],
                &["turnKey", "policyId", "result", "reason"]
            )),
            LIMIT
        ],
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn open_sibling_protects_entire_family() {
        let mut rows = vec![
            record! {"id"=>1,"schema"=>V2,"familyId"=>1,"mode"=>"isolated"},
            record! {"id"=>2,"schema"=>V2,"familyId"=>1,"mode"=>"isolated"},
        ];
        rows.resize(LIMIT, record! {"schema"=>V1,"mode"=>"approved"});
        let state = |observed| record! {"policies"=>rows.clone(),"observed"=>observed,"needed"=>1};
        assert!(!room(&state(list![2])).unwrap()["ok"].yes());
        let p = room(&state(list![])).unwrap();
        assert_eq!(p["groups"][0], list![0, 1]);
        assert_eq!(p["kept"].items().len(), LIMIT - 2);
    }
    #[test]
    fn old_qualification_and_terminal_turns_are_removed() {
        let mut x = record! {"rows"=>list![record!{"mode"=>"active","qualification"=>"q"},
        record!{"mode"=>"matched","qualification"=>"q"},record!{"mode"=>"shadow","qualification"=>"p"}],
        "turns"=>list![list![false,V::Null],list![false,"cancelled"],list![false,V::Null]],"qualification"=>"q"};
        let first = fixed(&x);
        assert_eq!(first["kept"], list![0]);
        x.set("turns", list![list![true, V::Null]]);
        assert_eq!(fixed(&x)["kept"], list![1])
    }
}
