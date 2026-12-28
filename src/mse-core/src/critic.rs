//! Contrast discovery for the first generation. The search can query the
//! selector but has no knowledge of the independent fault injection scheme.
use crate::{
    jobs::ask,
    laboratory::*,
    reviewer,
    study::guard,
    wire::{V, list, record},
};
use std::collections::{BTreeMap, BTreeSet};
struct Reader<'a> {
    schema: &'a V,
    cache: BTreeMap<(Code, usize), Vec<String>>,
}
impl Reader<'_> {
    async fn query(&mut self, c: Code, g: usize) -> Option<Vec<String>> {
        if let Some(row) = self.cache.get(&(c, g)) {
            return Some(row.clone());
        }
        if self.cache.len() % 64 == 0 {
            guard().await
        }
        if self.cache.len() >= 12000 {
            return None;
        }
        let input = instantiate(c, g, 0, None, self.schema)?;
        let plan = evaluate(&input, self.schema)?;
        let winner = plan[6];
        if winner != u32::MAX {
            let w = winner as usize;
            if c[0] == 2 || plan[10 + 25 * (w / 2) + 7 + 9 * (w % 2) + 7] != 0 {
                return None;
            }
        }
        let label = if winner == u32::MAX {
            "none"
        } else if winner as usize / 2 != g {
            "other"
        } else if winner % 2 == 0 {
            "0"
        } else {
            "1"
        };
        let mut facts = vec![
            crate::example::STATUS[plan[8] as usize].to_owned(),
            format!("winner={label}"),
            format!("duplicates={}", plan[2]),
            format!("conflicts={}", plan[3]),
            format!("executions={}", plan[0]),
            format!("feedback={}", plan[1]),
        ];
        let start = 10 + 25 * g + 7;
        for (i, row) in plan[start..start + 18].chunks_exact(9).enumerate() {
            for (j, key) in [
                (0, "improved"),
                (1, "unchanged"),
                (2, "regressed"),
                (3, "unknown"),
                (6, "unmeasured"),
            ] {
                if row[j] > 0 {
                    facts.push(format!("action{i}{key}={}", row[j]))
                }
            }
            let weight = match (row[7], row[8]) {
                (1, _) => "blocked",
                (_, 1_000_000) => "level",
                (_, 0..1_000_000) => "down",
                _ => "up",
            };
            let price = match crate::number(row[4], row[5]) {
                u64::MAX => "none",
                0 => "zero",
                _ => "known",
            };
            facts.push(format!("action{i}weight={weight}"));
            facts.push(format!("action{i}price={price}"))
        }
        self.cache.insert((c, g), facts.clone());
        Some(facts)
    }
    async fn expand(
        &mut self,
        parents: &[Code],
        learned: &[String],
    ) -> Option<(Vec<Code>, Vec<String>, usize)> {
        let mut bank = vec![];
        let mut observed: BTreeMap<String, BTreeSet<Code>> = BTreeMap::new();
        let base = self.query(ZERO, 0).await?;
        for (i, &p) in parents.iter().enumerate() {
            if i % 8 == 0 {
                checkpoint().await
            }
            let before = self.query(p, 0).await?;
            for (j, &width) in WIDTH.iter().enumerate() {
                if p[j] != 0 {
                    continue;
                }
                for k in 1..width {
                    let mut child = p;
                    child[j] = k;
                    let mut solo = ZERO;
                    solo[j] = k;
                    let next = self.query(child, 0).await?;
                    let alone = self.query(solo, 0).await?;
                    for token in before.iter().chain(&next) {
                        if !base.contains(token)
                            && !alone.contains(token)
                            && before.contains(token) != next.contains(token)
                        {
                            observed
                                .entry(format!("{j}|{token}"))
                                .or_default()
                                .insert(p);
                        }
                    }
                    if !bank.contains(&child) {
                        bank.push(child)
                    }
                }
            }
        }
        let rules = observed
            .into_iter()
            .filter_map(|(name, parents)| (parents.len() >= 2).then_some(name))
            .collect();
        let mut keys = [false; 9];
        for rule in learned {
            keys[(rule.as_bytes()[0] - 48) as usize] = true
        }
        let mut composed = 0;
        if !learned.is_empty() {
            for a in parents {
                for b in parents {
                    let c = std::array::from_fn(|j| if a[j] == 0 && keys[j] { b[j] } else { a[j] });
                    if composed < 384
                        && c.iter().filter(|&&v| v != 0).count() >= 3
                        && !bank.contains(&c)
                    {
                        bank.push(c);
                        composed += 1
                    }
                }
            }
        }
        Some((bank, rules, composed))
    }
    async fn measure(&mut self, c: Code, g: usize, rules: &[String]) -> Option<Vec<String>> {
        let mut tokens = self.query(c, g).await?;
        let mut keys = vec![];
        for s in rules {
            let k = (s.as_bytes()[0] - 48) as usize;
            if c[k] == 0 || keys.contains(&k) {
                continue;
            }
            keys.push(k);
            let mut cut = c;
            cut[k] = 0;
            let other = self.query(cut, g).await?;
            for rule in rules {
                let value = &rule[2..];
                if rule.as_bytes()[0] == s.as_bytes()[0]
                    && tokens.iter().any(|v| v == value) != other.iter().any(|v| v == value)
                {
                    add(&mut tokens, format!("contrast:{rule}"))
                }
            }
        }
        Some(tokens)
    }
    async fn collect(&mut self, codes: &[Code], rules: &[String]) -> Option<Vec<String>> {
        let mut out = vec![];
        for &c in codes {
            for t in self.measure(c, 1, rules).await? {
                add(&mut out, t)
            }
        }
        Some(out)
    }
}
fn difference(left: &[String], right: &[String]) -> Vec<String> {
    left.iter()
        .filter(|t| !right.contains(t))
        .cloned()
        .collect()
}
fn propose(schema: &V, history: &[V]) -> Option<V> {
    let obs = record! {"target"=>"attribution","id"=>"self-check","outcome"=>"gap"};
    let x = record! {"mode"=>"adaptive","observations"=>list![obs],"feedback"=>history.to_vec()};
    let choice = evaluate(&x, schema)?[6];
    Some(schema[choice as usize]["action"].maybe())
}
pub async fn study(config: V) -> Option<V> {
    let schema = &config["schema"];
    let mut reader = Reader {
        schema,
        cache: BTreeMap::new(),
    };
    let base = fixed();
    let mut current = base.clone();
    let mut learned = vec![];
    let mut history = vec![];
    let mut attempts = vec![];
    for i in 0..2 {
        guard().await;
        ask(TICK, V::Null).await;
        let action = propose(schema, &history)?;
        if action.none() {
            break;
        }
        let (bank, rules, composed) = reader.expand(&current, &learned).await?;
        let features = if action.is("replay_collision") {
            learned.clone()
        } else {
            vec![]
        };
        let mut measured = BTreeMap::new();
        for (k, &c) in bank.iter().enumerate() {
            if k % 96 == 0 {
                checkpoint().await
            }
            measured.insert(c, reader.measure(c, 0, &features).await?);
        }
        let all = current.iter().chain(&bank).copied().collect::<Vec<_>>();
        let mut data = vec![current.len() as u32, all.len() as u32];
        let mut keys = BTreeMap::new();
        let mut terms = BTreeMap::new();
        for &c in &all {
            if !measured.contains_key(&c) {
                measured.insert(c, reader.measure(c, 0, &features).await?);
            }
            let values = measured.get(&c)?;
            let index = keys.len() as u32;
            data.extend([*keys.entry(c).or_insert(index), values.len() as u32]);
            for t in values {
                let n = terms.len() as u32;
                data.push(*terms.entry(t.clone()).or_insert(n));
            }
        }
        let selection = reviewer::revise(&data)?;
        let changes = selection
            .iter()
            .enumerate()
            .filter(|&(i, &v)| v as usize != i)
            .count();
        let next = selection
            .into_iter()
            .map(|k| all.get(k as usize).copied())
            .collect::<Option<Vec<_>>>()?;
        checkpoint().await;
        let old = reader.collect(&current, &features).await?;
        let fresh = reader.collect(&next, &features).await?;
        let missing = difference(&old, &fresh);
        let added = difference(&fresh, &old);
        let evidence = difference(&rules, &learned);
        let covered = reader.collect(&next, &rules).await?;
        let open = evidence
            .iter()
            .filter(|r| !covered.contains(&format!("contrast:{r}")))
            .count();
        let verdict =
            reviewer::study_verdict(missing.len() as u32, added.len() as u32, open as u32);
        let accepted = verdict >= 2;
        let feedback = record! {"target"=>"attribution","id"=>format!("iteration-{i}"),"action"=>&action,"verified"=>true,
        "result"=>["regressed","unchanged","unchanged","improved"][verdict as usize]};
        history.push(feedback.clone());
        if accepted {
            current = next
        }
        for rule in rules {
            add(&mut learned, rule)
        }
        attempts.push(record!{"action"=>action,"features"=>strings(&features),"unresolved"=>open,
            "composed"=>composed,"changes"=>changes,"proposed"=>bank.len(),"missing"=>strings(&missing),
            "added"=>strings(&added),"accepted"=>accepted,"discovered"=>strings(&evidence),
            "feedback"=>feedback,"suite"=>suite(&current)})
    }
    guard().await;
    let signatures = V::Array(
        learned
            .iter()
            .map(|s| list![COLUMNS[(s.as_bytes()[0] - 48) as usize], &s[2..]])
            .collect(),
    );
    Some(
        record! {"schema"=>1,"fixed"=>suite(&base),"attempts"=>attempts,"checks"=>reader.cache.len(),
        "suite"=>suite(&current),"signatures"=>signatures},
    )
}
