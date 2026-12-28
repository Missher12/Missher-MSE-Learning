//! The three historical qualification gates. The host can authenticate a
//! packet and run an oracle, but may not promote a lower-scoring check.
use crate::{
    jobs::ask,
    wire::{self, V, list, record},
};
fn qualify(order: bool, m: &V) -> Option<bool> {
    const ORDER: [&str; 8] = [
        "clean",
        "fixedLoss",
        "historical",
        "numeric",
        "numericLoss",
        "pool",
        "previous",
        "total",
    ];
    const NUMERIC: [&str; 7] = ["clean", "lost", "novel", "plain", "pool", "random", "score"];
    let fields: &[&str] = if order { &ORDER } else { &NUMERIC };
    if !m.exact(fields) {
        return None;
    }
    for &name in fields {
        let max = match name {
            "clean" => 11520,
            "historical" | "lost" => 1440,
            "novel" => 20,
            _ if order => 2240,
            _ => 800,
        };
        if m[name].id()? > max {
            return None;
        }
    }
    let n = |k: &str| m[k].id().unwrap();
    if n("clean") != 11520 {
        return Some(false);
    }
    Some(if order {
        n("numericLoss") == 0
            && n("fixedLoss") == 0
            && n("historical") > 1230
            && n("total") > n("numeric").max(n("pool")).max(n("previous"))
    } else {
        n("lost") == 0 && n("novel") > 0 && n("score") > n("random").max(n("pool")).max(n("plain"))
    })
}
fn check_packet(x: &V) -> Option<V> {
    let order = x[1].yes();
    let permitted = qualify(order, &x[2])?;
    let selection = match (order, permitted) {
        (false, false) => "fixed",
        (false, true) | (true, false) => "numeric",
        (true, true) => "order",
    };
    if !x[3].is(selection) || x[4].id() != Some(1) || (!permitted && x[5] != V::Null) {
        return None;
    }
    Some(record! {"adopt"=>permitted,"anchors"=>12,"selected"=>selection})
}
fn disturbance_order(n: usize, m: usize) -> Option<V> {
    if n != 4 || m != 4 {
        return None;
    }
    let mut keys = vec![];
    for reverse in [0, 1] {
        let make = |i: usize| V::from(if reverse == 1 { n - 1 - i } else { i });
        let obs = V::from((0..n).map(make).collect::<Vec<_>>());
        for shift in 0..4 {
            let seq = V::from((0..n).map(|i| make((i + shift) % n)).collect::<Vec<_>>());
            keys.push(list![format!("-{reverse}-{shift}/"), &obs, seq]);
        }
    }
    Some(V::Array(keys))
}
fn constants(held: &V) -> Option<V> {
    let mut free = [true; 48];
    for item in held.array()? {
        let flag = free.get_mut(item.id()?)?;
        if !*flag {
            return None;
        }
        *flag = false
    }
    let positions = free
        .iter()
        .enumerate()
        .filter_map(|(i, &open)| open.then_some(V::from(i)))
        .collect::<Vec<_>>();
    if positions.len() != 14 {
        return None;
    }
    Some(record! {"slots"=>48,"positions"=>positions,
    "caps"=>record!{"programs"=>6,"cycles"=>8,"observations"=>5600,"depth"=>6,"edits"=>16}})
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let v = match x[0].id()? {
        0 => V::from(qualify(x[1].yes(), &x[2])?),
        1 => check_packet(&x)?,
        2 => V::from((1..=20).contains(&x[1].id()?)),
        3 => V::from(x[1].id() == Some(48) && x[2].id() == Some(48)),
        4 => disturbance_order(x[1].id()?, x[2].id()?)?,
        5 => constants(&x[1])?,
        6 => V::from(x[1].id() == Some(24)),
        9 => V::from(x[1].items().iter().filter(|v| v.yes()).count()),
        7 => list![
            x[1].is("proposal"),
            if x[1].is("winner") {
                1
            } else if x[1].is("proposal") {
                80
            } else {
                x[2].id()?
            }
        ],
        _ => return None,
    };
    wire::encode(&v)
}
// Reconstruct the actual chain, one released planner invocation per
// historical decision. A vetoed action cannot restart discovery.
pub async fn recheck(x: V) -> Option<V> {
    let obs = list![record! {"target"=>"attribution","id"=>"self-check","outcome"=>"gap"}];
    let mut feedback = Vec::new();
    let request = |votes: &[V]| record! {"observations"=>&obs,"feedback"=>votes.to_vec()};
    for e in x["history"].array()? {
        let item = &e["feedback"];
        let hash = e["fingerprint"].text()?;
        let mut expected: Vec<_> = "external-".encode_utf16().collect();
        expected.extend_from_slice(hash);
        if item["id"] != V::Text(expected) {
            return None;
        }
        let plan = ask(42, request(&feedback)).await;
        if item["action"] != plan["proposal"]["action"]
            || !item["verified"].yes()
            || !item["result"].any(&["unchanged", "regressed"])
        {
            return None;
        }
        feedback.push(item.clone());
    }
    let next = ask(42, request(&feedback)).await;
    let blocked = next["policy"]["actions"]
        .array()?
        .iter()
        .filter(|a| a["blocked"].yes())
        .map(|a| a["action"].clone())
        .collect::<Vec<_>>();
    let action = &next["proposal"]["action"];
    let repeated = x["history"]
        .array()?
        .iter()
        .find(|r| r["feedback"]["action"] == *action);
    if blocked.is_empty() || (!next["proposal"].none() && repeated.is_none()) {
        return None;
    }
    Some(
        record! {"blocked"=>blocked,"repeated"=>repeated.map_or(V::Null,|r|r["fingerprint"].clone()),
        "witnesses"=>&x["witnesses"],"selected"=>"fixed","proposal"=>action.maybe()},
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn untrusted_counters_cannot_pass() {
        let mut x = record! {"clean"=>11520,"lost"=>0,"novel"=>1,"plain"=>10,"pool"=>11,"random"=>12,"score"=>13};
        assert_eq!(qualify(false, &x), Some(true));
        x.set("random", 13);
        assert_eq!(qualify(false, &x), Some(false));
        for bad in [0.1, -1., 801., f64::NAN, f64::INFINITY] {
            x.set("score", bad);
            assert_eq!(qualify(false, &x), None)
        }
        assert_eq!(qualify(true, &x), None)
    }
    #[test]
    fn reversal_precedes_rotation() {
        let data = disturbance_order(4, 4).unwrap();
        assert_eq!(data[0][1], list![0, 1, 2, 3]);
        assert_eq!(data[5][2], list![2, 1, 0, 3]);
        assert!(disturbance_order(3, 4).is_none())
    }
}

// Verify every ancestor in original order. A matching result for a
// different library, a denied proof or a failed objective stops the run.
pub async fn verify(x: V) -> Option<V> {
    let n = x[0].id()?;
    if !x[1].yes() {
        return Some(V::Null);
    }
    for i in 0..n {
        if !ask(43, i.into()).await.yes() {
            return Some(V::Null);
        }
        let packet = ask(44, i.into()).await;
        if !packet[0].yes() || !packet[1].yes() {
            return Some(V::Null);
        }
    }
    let mut checks = 0;
    for group in 0..crate::learning::TARGETS {
        let probe = ask(45, group.into()).await;
        if probe["checks"].id() != Some(48) || probe["failures"] != list![] {
            return Some(V::Null);
        }
        checks += 48;
    }
    Some(record! {"verified"=>n,"checks"=>checks,"legacy"=>&x[2]})
}
