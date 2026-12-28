//! Causal probes on a synthetic four-row ledger. Shape, effect and prior
//! evidence are kept separate. Transfer starts after selection is frozen.
use crate::{
    laboratory::*,
    study::guard,
    wire::{self, V, list, record},
};
use std::collections::BTreeSet;
const FB: &str = "feedback";
const OBS: &str = "observations";
const FIELDS: [&str; 5] = ["id", "action", "verified", "cost", "result"];
const FEATURES: [&str; 7] = [
    "votes",
    "choice",
    "attribution",
    "costs",
    "evidence",
    "veto",
    "weights",
];
fn swap(x: &V, j: usize, key: &str) -> Option<V> {
    let mut out = x.clone();
    let rows = row_mut(&mut out, key)?;
    if rows.len() <= j {
        return None;
    }
    rows.swap(0, j);
    Some(out)
}
fn identity(x: &V, schema: &V) -> Option<Vec<u32>> {
    let mut y = rotate(x, 0, 0, schema)?;
    omit_undefined(&mut y)?;
    wire::encode(&y)
}
fn omit_undefined(x: &mut V) -> Option<()> {
    for key in [FB, OBS] {
        for r in row_mut(x, key)? {
            let V::Object(fields) = r else { return None };
            fields.retain(|(_, v)| !v.missing());
        }
    }
    Some(())
}
struct Pair {
    a: V,
    b: V,
    j: usize,
}
fn reduced(kept: &[V], schema: &V) -> Option<BTreeSet<Vec<u32>>> {
    kept.iter().map(|k| identity(k, schema)).collect()
}
fn candidates(kept: &[V], source: &[V], schema: &V) -> Option<Vec<Pair>> {
    if source.len() != 2 {
        return None;
    }
    let mut pairs = vec![];
    let mut used = reduced(kept, schema)?;
    let mut insert = |mut a: V, j| -> Option<()> {
        omit_undefined(&mut a)?;
        let b = swap(&a, j, FB)?;
        let k = identity(&a, schema)?;
        let h = identity(&b, schema)?;
        if k != h && !used.contains(&k) && !used.contains(&h) {
            used.insert(k);
            used.insert(h);
            pairs.push(Pair { a, b, j })
        }
        Some(())
    };
    let mut rng = Draw(0xbabecafe);
    let mut contexts = vec![];
    for _ in 0..8 {
        for c in rng.sample()?.into_iter().skip(12) {
            contexts.push(instantiate(c, 0, 0, None, schema)?)
        }
    }
    let mut pattern = source.to_vec();
    for r in &mut pattern {
        let i = target(r, schema)?;
        let a = action(r, schema, i)?;
        r.set("target", &schema[0]["target"]);
        r.set("action", &schema[a]["action"]);
    }
    for (i, x) in contexts.iter().enumerate() {
        let j = 1 + rng.next(3);
        if i % 3 == 0 {
            let mut t = x.clone();
            let f = row_mut(&mut t, FB)?;
            f[0].set("id", "paired");
            f[j].set("id", "paired");
            for k in ["action", "result", "verified", "cost"] {
                if rng.next(2) != 0 {
                    f[j].set(k, &x[FB][0][k])
                }
            }
            insert(t, j)?;
        }
        if i % 4 == 0 {
            let mut t = x.clone();
            let f = row_mut(&mut t, FB)?;
            f[0] = pattern[0].clone();
            f[j] = pattern[1].clone();
            insert(t, j)?;
        }
        insert(x.clone(), j)?;
    }
    let domain = contexts
        .iter()
        .flat_map(|x| x[FB].items())
        .collect::<Vec<_>>();
    for field in ["cost", "action", "verified", "result"] {
        for _ in 0..16 {
            let mut t = contexts[rng.next(contexts.len())].clone();
            let j = 1 + rng.next(3);
            let f = row_mut(&mut t, FB)?;
            f[0].set("id", "pair");
            let alternatives = domain
                .iter()
                .filter(|r| r[field] != f[0][field])
                .collect::<Vec<_>>();
            let n = rng.next(alternatives.len());
            f[j] = f[0].clone();
            f[j].set(field, &alternatives.get(n)?[field]);
            insert(t, j)?;
        }
    }
    Some(pairs)
}
fn project(x: &V) -> Option<[V; 7]> {
    let actions = x["policy"]["actions"].array()?;
    let pairs = |fields: &[&str]| {
        V::Array(
            actions
                .iter()
                .map(|r| V::Array(fields.iter().map(|&k| r[k].maybe()).collect()))
                .collect(),
        )
    };
    let col = |k: &str| V::Array(actions.iter().map(|r| r[k].maybe()).collect());
    Some([
        x["stats"].clone(),
        x["proposal"].clone(),
        x["failures"].clone(),
        pairs(&["cost", "unmeasured"]),
        pairs(&["improved", "regressed", "unchanged", "unknown"]),
        col("blocked"),
        col("weight"),
    ])
}
fn changed(a: &[V; 7], b: &[V; 7]) -> Vec<String> {
    (0..7)
        .filter(|&i| a[i] != b[i])
        .map(|i| FEATURES[i].to_owned())
        .collect()
}
fn structure(x: &V, j: usize) -> Option<Vec<String>> {
    let mut facts = vec![text(&x["mode"])?, format!("distance:{j}")];
    for k in FIELDS {
        add(&mut facts, format!("{k}={}", x[FB][0][k] == x[FB][j][k]))
    }
    for row in x[FB].array()? {
        let result = text(&row["result"])?;
        let price = if row["cost"].none() {
            "missing"
        } else if row["cost"].num() == Some(0.) {
            "zero"
        } else {
            "other"
        };
        add(
            &mut facts,
            format!("result={result} checked={}", row["verified"].yes()),
        );
        add(&mut facts, format!("price={price} {result}"));
    }
    Some(facts)
}
fn describe(a: &V, b: &V) -> String {
    FIELDS
        .iter()
        .map(|&k| if a[k] == b[k] { '=' } else { '!' })
        .collect()
}
fn other(value: &V) -> &'static str {
    if value.is("improved") {
        "regressed"
    } else {
        "improved"
    }
}
fn experiments(x: &V, j: usize, schema: &V) -> Option<Vec<(&'static str, V)>> {
    let mut result = vec![
        ("swap feedback", swap(x, j, FB)?),
        ("swap observations", swap(x, j, OBS)?),
    ];
    let mut renamed = x.clone();
    for r in row_mut(&mut renamed, FB)? {
        r.set("id", format!("rename-{}", text(&r["id"])?))
    }
    result.push(("rename identities", renamed));
    let mut set = |label, area, k, v| {
        let mut test = x.clone();
        row_mut(&mut test, area)?.get_mut(j)?.set(k, v);
        result.push((label, test));
        Some(())
    };
    let a = &x[FB][0];
    let b = &x[FB][j];
    let verified = b["verified"].yes();
    set(
        "identity link",
        FB,
        "id",
        if a["id"] == b["id"] {
            V::from("separate")
        } else {
            a["id"].clone()
        },
    )?;
    set("verification", FB, "verified", V::from(!verified))?;
    set(
        "action",
        FB,
        "action",
        schema[usize::from(schema[0]["action"] == b["action"])]["action"].clone(),
    )?;
    set(
        "price",
        FB,
        "cost",
        V::from(if b["cost"].num() == Some(0.) { 7 } else { 0 }),
    )?;
    set(
        if verified {
            "result checked"
        } else {
            "result unchecked"
        },
        FB,
        "result",
        V::from(other(&b["result"])),
    )?;
    set(
        "gap",
        OBS,
        "outcome",
        V::from(if x[OBS][j]["outcome"].is("gap") {
            "ok"
        } else {
            "gap"
        }),
    )?;
    Some(result)
}
#[derive(Default)]
struct Statistics {
    items: Vec<V>,
}
impl Statistics {
    fn observe(&mut self, label: &str, delta: &[String], index: usize) -> Option<()> {
        let i = self
            .items
            .iter()
            .position(|c| c["label"].is(label))
            .unwrap_or_else(|| {
                self.items.push(
                    record! {"label"=>label,"n"=>0,"same"=>0,"different"=>0,"effects"=>record!{}},
                );
                self.items.len() - 1
            });
        let c = &mut self.items[i];
        c.set("n", c["n"].id()? + 1);
        let key = if delta.is_empty() {
            "same"
        } else {
            "different"
        };
        c.set(key, c[key].id()? + 1);
        if !delta.is_empty() && c["firstChange"].missing() {
            c.set("firstChange", index)
        }
        let mut effects = c["effects"].clone();
        for k in delta {
            effects.set(k, effects[k.as_str()].id().unwrap_or(0) + 1)
        }
        c.set("effects", effects);
        Some(())
    }
}
struct Sample {
    signals: Vec<String>,
    shape: Vec<String>,
}
impl Sample {
    fn facts(&self, active: bool) -> &[String] {
        if active { &self.signals } else { &self.shape }
    }
}
fn pick(data: &[Sample], keep: usize, active: bool) -> Option<Vec<usize>> {
    let mut chosen = vec![];
    let mut covered = BTreeSet::new();
    let mut available = (0..data.len()).collect::<Vec<_>>();
    while chosen.len() * 2 < 48 - keep {
        let (mut best, mut score) = (None, -1);
        for (i, &index) in available.iter().enumerate() {
            let mut n = 0;
            for s in data[index].facts(active) {
                if !covered.contains(s) {
                    n += if s.starts_with("prior:") {
                        1000
                    } else if s.starts_with("interaction:") {
                        6
                    } else if s.starts_with("effect:") {
                        3
                    } else {
                        1
                    };
                }
            }
            if n > score {
                score = n;
                best = Some(i)
            }
        }
        let id = available.remove(best?);
        chosen.push(id);
        covered.extend(data[id].facts(active));
    }
    Some(chosen)
}
async fn inspect(x: &V, calls: &mut usize, config: &V) -> Option<[V; 7]> {
    if *calls % 64 == 0 {
        guard().await
    }
    *calls += 1;
    if *calls > 12000 {
        return None;
    }
    project(&read(x, config).await?)
}
fn indices(rows: &[usize]) -> V {
    V::Array(rows.iter().copied().map(V::from).collect())
}
pub async fn learn(config: V) -> Option<V> {
    let kept = config["kept"].array()?;
    let schema = &config["schema"];
    let source = config["source"].array()?;
    if kept.len() % 2 != 0 || kept.len() >= 48 || source.len() != 2 {
        return None;
    }
    let pool = candidates(kept, source, schema)?;
    let mut data = vec![];
    let mut train = Statistics::default();
    let mut holdout = Statistics::default();
    let prior = describe(&source[0], &source[1]);
    let mut interaction =
        record! {"both"=>0,"checkedOnly"=>0,"uncheckedOnly"=>0,"neither"=>0,"witness"=>V::Null};
    let mut calls = 0;
    for (index, pair) in pool.iter().enumerate() {
        if index % 12 == 0 {
            checkpoint().await
        }
        let x = &pair.a;
        let j = pair.j;
        let before = inspect(x, &mut calls, &config).await?;
        let probes = experiments(x, j, schema)?;
        let shape = structure(x, j)?;
        let mut signals = shape.clone();
        let a = &x[FB][0];
        let b = &x[FB][j];
        let link = describe(a, b);
        let mut effects = vec![];
        for (label, sample) in &probes {
            let delta = changed(&before, &inspect(sample, &mut calls, &config).await?);
            train.observe(label, &delta, index)?;
            for k in &delta {
                add(&mut signals, format!("effect:{label}/{k}"))
            }
            effects.push(delta);
        }
        let toggled = &probes[4].1;
        let mut both = toggled.clone();
        row_mut(&mut both, FB)?[j].set("result", other(&b["result"]));
        let after = changed(
            &inspect(toggled, &mut calls, &config).await?,
            &inspect(&both, &mut calls, &config).await?,
        );
        let (checked, unchecked) = if b["verified"].yes() {
            (&effects[7], &after)
        } else {
            (&after, &effects[7])
        };
        let condition = match (!checked.is_empty(), !unchecked.is_empty()) {
            (true, true) => "both",
            (true, false) => "checkedOnly",
            (false, true) => "uncheckedOnly",
            (false, false) => "neither",
        };
        interaction.set(condition, interaction[condition].id()? + 1);
        if condition == "checkedOnly" {
            if interaction["witness"].none() {
                interaction.set(
                    "witness",
                    record! {"index"=>index,"j"=>j,"effectWhenChecked"=>strings(checked),
                    "effectWhenUnchecked"=>strings(unchecked)},
                )
            }
            add(
                &mut signals,
                format!("interaction:verification gates {}", checked.join(",")),
            );
        }
        if a["id"] == b["id"] && !effects[3].is_empty() {
            if link == prior
                && ["verified", "result"]
                    .iter()
                    .all(|&key| a[key] == source[0][key] && b[key] == source[1][key])
            {
                add(&mut signals, format!("prior:{link}"))
            }
            add(&mut signals, format!("interaction:linked {link}"));
            let different = ["action", "cost", "verified", "result"]
                .into_iter()
                .filter(|&k| a[k] != b[k])
                .collect::<Vec<_>>();
            for prop in &different {
                add(
                    &mut signals,
                    format!("interaction:linked {prop} {}", effects[3].join(",")),
                )
            }
            if different.len() == 1 {
                add(
                    &mut signals,
                    format!("interaction:isolated {}", different[0]),
                )
            }
        }
        data.push(Sample { signals, shape });
    }
    let selected = pick(&data, kept.len(), true)?;
    let blind = pick(&data, kept.len(), false)?;
    let assemble = |ids: &[usize]| {
        let mut suite = kept.to_vec();
        for &i in ids {
            suite.push(pool[i].a.clone());
            suite.push(pool[i].b.clone())
        }
        suite
    };
    let suite = assemble(&selected);
    let plain = assemble(&blind);
    // Both panels are frozen before validation.
    for &i in &selected {
        guard().await;
        let p = &pool[i];
        let before = inspect(&rotate(&p.a, 4, i as i64, schema)?, &mut calls, &config).await?;
        for (label, sample) in experiments(&p.a, p.j, schema)? {
            let diff = changed(
                &before,
                &inspect(&rotate(&sample, 4, i as i64, schema)?, &mut calls, &config).await?,
            );
            holdout.observe(label, &diff, i)?
        }
    }
    let mut discoveries = vec![];
    for mut item in train.items {
        let check = holdout
            .items
            .iter()
            .find(|v| v["label"] == item["label"])
            .unwrap_or(&V::Missing);
        let stable = item["same"] == item["n"]
            && item["n"].id()? >= 10
            && check.plain()
            && check["same"] == check["n"]
            && check["n"].id()? >= 2;
        item.set("stable", stable);
        item.set("validation", check);
        discoveries.push(item)
    }
    if !discoveries
        .iter()
        .any(|d| d["label"].is("swap feedback") && d["stable"].yes())
    {
        return Some(record! {"error"=>"order counterexample"});
    }
    if reduced(&suite, schema)?.len() != 48 || reduced(&plain, schema)?.len() != 48 {
        return None;
    }
    guard().await;
    let prior_covered = selected
        .iter()
        .any(|&i| data[i].signals.iter().any(|f| f.starts_with("prior:")));
    let reasons = V::Array(
        selected
            .iter()
            .map(|&i| strings(&data[i].signals[data[i].shape.len()..]))
            .collect(),
    );
    let pairs = V::Array(pool.into_iter().map(|p| list![p.a, p.b]).collect());
    Some(
        record! {"schema"=>3,"interaction"=>interaction,"checks"=>calls,"kept"=>kept.to_vec(),"pool"=>pairs,
        "selected"=>indices(&selected),"blind"=>indices(&blind),"suite"=>suite,"plain"=>plain,
        "discoveries"=>discoveries,"priorCovered"=>prior_covered,"reasons"=>reasons},
    )
}
