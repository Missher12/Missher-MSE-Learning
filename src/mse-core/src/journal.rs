//! The append-only method ledger stores signed historical data, never
//! executable code. Build a detached transition and a list of required
//! hashes. No state may change until *every* hash has been verified.
use crate::{
    example::{Edit, KEYS},
    programs, reviewer,
    wire::{self, V, list, record},
};
use std::collections::BTreeSet;

fn small(x: &V) -> Option<usize> {
    x.id().filter(|&n| n < 1_000_000)
}
fn program(m: &V) -> Option<()> {
    if !m["source"].any(&[
        "atom",
        "interaction",
        "refute",
        "joint",
        "predicate",
        "history",
    ]) || !m["id"].hex()
        || !(m["parent"] == V::Null || m["parent"].hex())
    {
        return None;
    }
    let target = m["target"].array()?;
    if target.len() != 2 && (m["lens"].none() || !target.is_empty()) {
        return None;
    }
    for item in target {
        if item.array()?.len() != 2 || !item[0].any(&KEYS) {
            return None;
        }
    }
    if !m["lens"].none() && !(2..=4).contains(&m["lens"]["rows"].array()?.len()) {
        return None;
    }
    let c = &m["challenge"];
    let ops = c["operators"].array()?;
    if ops.len() > 32 {
        return None;
    }
    for op in ops {
        Edit::read(&op["op"])?;
    }
    let stable = small(&c["stable"])?;
    small(&c["tested"])?;
    let p = &c["paired"];
    let available = small(&p["available"])?;
    let trials = small(&p["trials"])?;
    if small(&p["singletonOps"])? < stable
        || trials > 24
        || p["ids"].array()?.len() != trials
        || p["examples"].array()?.len() > trials
        || p["rules"].array()?.len() > 6
    {
        return None;
    }
    let mut used = BTreeSet::new();
    for id in p["ids"].items() {
        let n = small(id)?;
        if n >= available || !used.insert(n) {
            return None;
        }
    }
    for rule in p["rules"].items() {
        let hits = small(&rule["hits"])?;
        let tried = small(&rule["tried"])?;
        let clauses = rule["when"].array()?;
        if hits == 0
            || tried < hits
            || tried > trials
            || !rule["merit"].finite()
            || rule["merit"].num()? <= 0.
            || !(1..=2).contains(&clauses.len())
            || clauses
                .iter()
                .any(|c| c.text().is_none_or(|v| v.len() > 80))
        {
            return None;
        }
    }
    for pair in p["examples"].items() {
        if pair.array()?.len() != 2 {
            return None;
        }
        for step in pair.items() {
            Edit::read(step)?;
        }
    }
    Some(())
}
fn proof(event: &V, prev: Option<&V>) -> Option<()> {
    let method = &event["method"];
    program(method)?;
    let p = &event["proof"];
    let relation = &p["relation"];
    let parent = !method["parent"].none();
    let ablated = if parent {
        small(&relation["ablated"])?
    } else {
        0
    };
    if reviewer::journal_proof(
        p["approved"].yes() as u32,
        relation["ok"].yes() as u32,
        small(&relation["passed"])? as u32,
        parent as u32,
        ablated as u32,
        small(&relation["cuts"])? as u32,
        method["edits"].array()?.len() as u32,
        small(&relation["redundant"])? as u32,
    ) == 0
    {
        return None;
    }
    small(&event["totals"]["search"])?;
    small(&event["totals"]["checks"])?;
    for key in ["practice", "transfer"] {
        let c = &p[key];
        if prev.is_some_and(|v| c["before"] != v["proof"][key]["after"]) {
            return None;
        }
        let labels = c["labels"].array()?;
        if labels.is_empty()
            || labels
                .iter()
                .any(|x| x.text().is_none_or(|s| s.len() >= 80))
            || programs::transfer_gain(
                small(&c["before"])? as f64,
                small(&c["after"])? as f64,
                c["gained"].num()?,
                c["lost"].num()?,
            ) == 0
        {
            return None;
        }
    }
    Some(())
}

fn transition(x: &V) -> Option<V> {
    let active = x["active"].array()?;
    let suspended = x["suspended"].array()?;
    if active.len() + suspended.len() > 6 {
        return None;
    }
    let mut denied = x["denied"].array()?.to_vec();
    let event = &x["event"];
    let op = 1 + ["accept", "stop", "rollback", "restore"]
        .iter()
        .position(|s| event["type"].is(s))? as u32;
    let m = &event["method"];
    let id = &event["id"];
    let allowed = match op {
        1 => !denied.contains(&m["id"]),
        2 => event["why"].any(&["failed-transfer", "no-gain"]),
        _ => false,
    };
    let matched = match op {
        1 => active.iter().any(|p| p["id"] == m["id"]),
        3 => active.last().is_some_and(|p| &p["id"] == id),
        4 => suspended.last().is_some_and(|p| &p["id"] == id),
        _ => false,
    };
    let mut stop = x["stop"].clone();
    let plan = programs::journal_transition(
        op,
        active.len() as u32,
        (!stop.none()) as u32,
        allowed as u32,
        matched as u32,
    );
    let mut current: Vec<V> = (0..active.len()).map(V::from).collect();
    let mut parked: Vec<V> = suspended
        .iter()
        .enumerate()
        .map(|(i, row)| list![active.len() + i, &row["previousStop"]])
        .collect();
    let mut checks = vec![];
    match plan {
        1 | 2 => {
            proof(event, active.last())?;
            checks.push(list![&event["proof"]["baseline"], current.clone()]);
            current.push((active.len() + suspended.len()).into());
            checks.push(list![&event["proof"]["suite"], current.clone()]);
            parked.clear();
            if plan == 2 {
                stop = "budget".into()
            }
        }
        3 => {
            stop = event["why"].clone();
            parked.clear();
            let rejected = &event["rejected"];
            if !rejected.none()
                && !rejected.is("")
                && rejected.num() != Some(0.)
                && *rejected != V::Bool(false)
            {
                if !rejected.hex() {
                    return None;
                }
                denied.push(rejected.clone())
            }
        }
        4 => {
            parked.push(list![current.pop()?, stop]);
            denied.push(id.clone());
            stop = "rolled-back".into();
        }
        5 => {
            let last = parked.pop()?;
            checks.push(list![
                &suspended.last()?["proof"]["baseline"],
                current.clone()
            ]);
            current.push(last[0].clone());
            stop = last[1].clone();
            denied.retain(|d| d != id);
        }
        _ => return None,
    }
    Some(
        record! {"active"=>current,"suspended"=>parked,"stop"=>stop,"denied"=>denied,"checks"=>checks},
    )
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    wire::encode(&transition(&wire::decode(words)?)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollback_and_restore_retain_the_suspended_stop() {
        let signature = "a".repeat(64);
        let mut x = record! {"active"=>list![record!{"id"=>&V::from(signature.clone())}],"stop"=>"no-gain",
        "suspended"=>list![],"denied"=>list![],"event"=>record!{"type"=>"rollback","id"=>signature.clone()}};
        let plan = transition(&x).unwrap();
        assert!(plan["active"].items().is_empty());
        assert!(plan["stop"].is("rolled-back"));
        assert!(plan["denied"][0].is(&signature));
        x.set("denied", &plan["denied"]);
        x.set("active", list![]);
        x.set("stop", &plan["stop"]);
        x.set(
            "suspended",
            list![record! {"id"=>signature.clone(),"previousStop"=>"no-gain",
            "proof"=>record!{"baseline"=>"old"}}],
        );
        x.set("event", record! {"type"=>"restore","id"=>"stale"});
        assert!(transition(&x).is_none());
        x.set("event", record! {"type"=>"restore","id"=>signature});
        let plan = transition(&x).unwrap();
        assert!(plan["stop"].is("no-gain") && plan["denied"].items().is_empty());
        assert!(plan["checks"][0][0].is("old"));
    }
}
