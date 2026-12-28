//! Evidence-to-action boundary for digest batches. Identity fields are
//! per-call ordinals. Neither text nor a route credential is accepted.
use crate::{
    digest as d,
    jobs::ask,
    wire::{self, V, list, record},
};
use std::collections::{BTreeMap, BTreeSet};
const HYDRATE: i32 = 10;
const HOLD: i32 = 11;
const ROUTE: i32 = 12;
const EXPERIENCE: i32 = 13;
const EVENT: i32 = 14;
const WAIT: [&str; 5] = [
    "",
    "unknown_cost_never_auto_replayed",
    "material_exhausted",
    "same_material_needs_audited_retry",
    "retry_low_yield",
];
fn int(v: &V) -> u32 {
    v.id()
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(u32::MAX)
}
fn paid(row: &V) -> bool {
    row[8].yes() && row[9].integer().is_some()
}
fn truncated(row: &V) -> bool {
    matches!(row[10].id(), Some(1..=3))
}
fn split(row: &V) -> bool {
    matches!(row[6].id(), Some(1 | 2))
}
fn amount(row: &V) -> V {
    if paid(row) { row[9].clone() } else { V::Null }
}
fn target(row: &V) -> &'static str {
    if row[11].num() == Some(0.) {
        "digest_empty"
    } else {
        "digest_partial"
    }
}
fn pack(rows: &[V], route: bool, limit: &V) -> Option<Vec<u32>> {
    if rows.len() > 256 {
        return None;
    }
    let mut data = Vec::with_capacity(rows.len() * 15);
    for r in rows {
        let same = r[13].yes();
        let bound = route
            && same
            && r[12] == *limit
            && limit.integer().is_some_and(|n| n > 0)
            && r[15].yes()
            && r[16].yes()
            && r[17].yes()
            && r[7].integer().is_some_and(|n| n >= 0)
            && paid(r)
            && r[9].integer().is_some_and(|n| n >= 0)
            && r[11].integer().is_some_and(|n| n >= 0);
        let flags = u32::from(!r[7].none())
            | u32::from(paid(r)) << 1
            | u32::from(same) << 2
            | u32::from(r[14].yes()) << 3
            | u32::from(r[16].yes()) << 4;
        let terminal = match r[10].id() {
            Some(0) => 1,
            Some(1..=3) => 2,
            Some(4) => 3,
            _ => 0,
        };
        let bytes = if r[11].none() {
            0
        } else if r[11].num() == Some(0.) {
            1
        } else if r[18].yes() {
            2
        } else {
            3
        };
        for i in 0..7 {
            data.push(int(&r[i]))
        }
        data.extend([flags, terminal, bytes]);
        for i in [19, 20] {
            data.extend(crate::pair(r[i].num().unwrap_or(f64::NAN).to_bits()))
        }
        data.push(bound as u32);
    }
    Some(data)
}
fn batch(x: &V) -> Option<V> {
    let result = d::batch(&pack(x[0].array()?, x[1].yes(), &x[2])?)?;
    let reason = ["ordinary", "trial", "watch", "mixed", "confirmed"].get(result[2] as usize)?;
    Some(list![
        record! {"split"=>result[2]!=0,"reason"=>*reason,"failures"=>result[0],"successes"=>result[1]},
        result[3]
    ])
}
fn summarize(rows: &[V]) -> Option<V> {
    let data = d::evidence(&pack(rows, false, &V::Missing)?)?;
    let summary = record! {"attempts"=>data[0],"committed"=>data[1],"truncated"=>data[2],"empty"=>data[3],
    "retries"=>data[4],"recovered"=>data[5],"split"=>data[6],"repeats"=>data[7],"repeatSuccess"=>data[8],
    "cost"=>f64::from_bits(crate::number(data[10],data[11])),"unpriced"=>data[9]};
    let mut input = crate::Input(&data[12..]);
    let mut observations = vec![];
    let mut feedback = vec![];
    let mut history = vec![];
    for &i in input.block()? {
        let row = rows.get(i as usize)?;
        observations
            .push(record! {"id"=>i,"target"=>target(row),"outcome"=>"gap","cost"=>amount(row)});
    }
    for fb in input.block()?.chunks_exact(3) {
        let row = rows.get(fb[0] as usize)?;
        let prior = rows.get(fb[1] as usize)?;
        feedback.push(record!{"id"=>fb[0],"target"=>target(prior),"action"=>"compact_retry",
             "verified"=>fb[2]>0,"result"=>["unknown","improved","unchanged"][fb[2]as usize],"cost"=>amount(row)})
    }
    for &i in input.block()? {
        let row = rows.get(i as usize)?;
        let action = if split(row) {
            "split"
        } else if row[6].id() == Some(3) {
            "compact"
        } else {
            "initial"
        };
        let outcome = if truncated(row) {
            target(row)
        } else if row[10].id() == Some(0) {
            "committed"
        } else {
            "unknown"
        };
        history.push(record! {"at"=>i,"action"=>action,"outcome"=>outcome,"cost"=>amount(row)})
    }
    let stops = V::Array(
        input
            .0
            .chunks_exact(2)
            .map(|p| V::from(p[0] * 2 + p[1]))
            .collect(),
    );
    Some(
        record! {"summary"=>summary,"observations"=>observations,"feedback"=>feedback,"history"=>history,"stops"=>stops},
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn digest_select(
    digest: u32,
    strict: u32,
    settled: u32,
    same_day: u32,
    kind: u32,
) -> u32 {
    u32::from(
        digest != 0
            && match kind {
                0 => strict != 0,
                1 => settled != 0,
                2 => same_day != 0,
                _ => false,
            },
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_holds(digest: u32, end: i32, defined: u32, blocked: u32) -> u32 {
    (digest != 0 && (1..=3).contains(&end) && defined != 0 && blocked != 0) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_split(digest: u32, method: u32) -> u32 {
    u32::from(digest != 0 && matches!(method, 1 | 2))
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_window(kind: u32) -> u32 {
    if kind == 2 { i32::MAX as u32 } else { 256 }
}
fn reconsider(args: &V) -> V {
    // Equality is measured on opaque host identities. Every binding must
    // remain valid after hydration, including the exact request body hash.
    let bound = (2..6).all(|i| args[i].yes());
    if bound
        && args[6].yes()
        && d::digest_reconsider(
            1,
            args[7].id().unwrap_or(0) as u32,
            args[8].id().unwrap_or(0) as u32,
        ) != 0
    {
        let mut recovered = args[1].clone();
        recovered.set("split", false);
        recovered.set("reason", "reconsider");
        recovered
    } else {
        args[1].clone()
    }
}
pub fn classify(words: &[u32]) -> Option<Vec<u32>> {
    let args = wire::decode(words)?;
    let result = match args[0].id()? {
        0 => batch(&args[1])?,
        1 => summarize(args[1].array()?)?,
        3 => reconsider(&args),
        2 => {
            let matches = args[1].array()?;
            let mut direct = matches.iter().enumerate().filter(|(_, r)| r[0].yes());
            let first = direct.next();
            let n = first.is_some() as u32 + direct.count() as u32;
            let exact = first.is_some_and(|(_, r)| r[1].yes());
            if matches.len() >= 2
                && crate::decisions::evidence_identity(
                    n,
                    exact as u32,
                    args[2].yes() as u32,
                    args[3].yes() as u32,
                ) != 0
            {
                V::from(first?.0)
            } else {
                V::Null
            }
        }
        _ => return None,
    };
    wire::encode(&result)
}
fn selected(ids: &[usize]) -> V {
    V::Array(ids.iter().copied().map(V::from).collect())
}
fn take_limit(n: usize, limit: f64) -> usize {
    if limit.is_nan() {
        return 0;
    }
    if limit.trunc() < 0. {
        n.saturating_sub((-limit) as usize)
    } else {
        n.min(limit as usize)
    }
}
/// Hydration is lazy and ordered. Existing claims are never broken up.
/// Manual authorization can supersede an unaccepted automatic retry, but
/// cannot revive a payment of unknown cost or an incomplete receipt.
pub async fn choose(x: V) -> Option<V> {
    let facts = x["facts"].array()?;
    let limit = x["limit"].num().unwrap_or(f64::NAN);
    let adaptive = x["mode"].is("adaptive");
    let mut by_id = BTreeMap::new();
    for (i, id) in facts.iter().enumerate() {
        by_id.insert(id.id()?, i);
    }
    let mut gates = BTreeMap::new();
    for gate in x["gates"].array()? {
        gates.entry(gate[0].id()?).or_insert(gate);
    }
    let mut seen = BTreeSet::new();
    let mut wait = 0;
    let mut retry = None;
    let mut open = false;
    let mut legacy = false;
    for (i, meta) in x["prior"].array()?.iter().enumerate() {
        if meta[0].id() == Some(4) {
            continue;
        }
        match meta[1].id() {
            Some(1) => open = true,
            Some(2) => open = false,
            _ => {}
        }
        let loaded;
        let info = if meta[6].none() {
            loaded = ask(HYDRATE, i.into()).await;
            &loaded
        } else {
            &meta[6]
        };
        let ids = info[0].items();
        if ids.is_empty() {
            legacy = true;
            continue;
        }
        let mut matching = vec![];
        for k in ids {
            let key = k.id()?;
            if let Some(&item) = by_id.get(&key) {
                seen.insert(key);
                matching.push(item)
            }
        }
        if matching.is_empty() {
            continue;
        }
        let g = gates.get(&meta[2].id()?).copied().unwrap_or(&V::Missing);
        let known = !g[1].yes() && meta[4].yes() && meta[5].integer().is_some();
        let action = d::digest_retry(
            known as u32,
            g[2].yes() as u32,
            (g[3] == meta[3]) as u32,
            digest_split(info[1].yes() as u32, int(&info[2])),
            g[4].num().unwrap_or(f64::NAN),
            g[5].yes() as u32,
            x["mode"].is("paused") as u32,
            matching.len() as u32,
            ids.len() as u32,
            limit,
            retry.is_some() as u32,
        );
        if action == 1 {
            wait = 1
        } else if wait == 0 {
            wait = if action & 3 == 2 { 2 } else { 3 }
        }
        if action & 12 != 0 {
            let manual = action & 8 != 0;
            if !manual && adaptive && ask(HOLD, i.into()).await.yes() {
                if wait != 1 {
                    wait = 4
                }
                continue;
            }
            retry = Some(record! {"batch"=>selected(&matching),"previous"=>i,"manual"=>manual});
        }
    }
    if let Some(retry) = retry {
        return Some(retry);
    }
    let mut remaining = vec![];
    for (i, k) in facts.iter().enumerate() {
        if !seen.contains(&k.id()?) {
            remaining.push(i)
        }
    }
    remaining.truncate(if x["limit"].missing() {
        remaining.len()
    } else {
        take_limit(remaining.len(), limit)
    });
    let size = d::digest_size(
        remaining.len() as u32,
        open as u32,
        adaptive as u32,
        legacy as u32,
    );
    let half = || selected(&remaining[..remaining.len().min(32)]);
    if size == 0 {
        return Some(
            record! {"batch"=>list![],"wait"=>if wait==0{V::Null}else{V::from(WAIT[wait])}},
        );
    }
    if size == 1 {
        return Some(record! {"batch"=>half(),"fingerprint"=>2});
    }
    if size == 2 {
        let valid = if x["dynamic"].yes() {
            ask(ROUTE, half()).await.yes() && ask(ROUTE, selected(&remaining[32..])).await.yes()
        } else {
            x["route"].yes()
        };
        if valid {
            let choice = ask(EXPERIENCE, V::Null).await;
            if choice[0].is("reconsider") {
                return Some(record! {"batch"=>selected(&remaining),"splitRoute"=>true});
            }
            if choice[1].yes() {
                return Some(record! {"batch"=>half(),"fingerprint"=>1,"splitRoute"=>true});
            }
        }
    }
    Some(record! {"batch"=>selected(&remaining)})
}

pub async fn view(x: V) -> Option<V> {
    let adaptive = x["mode"].is("adaptive");
    let mut gates = BTreeMap::new();
    for g in x["gates"].array()? {
        gates.insert(g[0].id()?, g);
    }
    let mut unknown = 0;
    let mut exhausted = 0;
    for key in x["observations"].array()? {
        let Some(&g) = gates.get(&key.id()?) else {
            continue;
        };
        if g[1].yes() {
            unknown += 1
        } else if !g[2].yes() && g[4].num().is_some_and(|n| n >= 2.) {
            exhausted += 1
        }
    }
    let mut deferred = BTreeSet::new();
    if adaptive {
        for (i, k) in x["requests"].array()?.iter().enumerate() {
            let Some(&g) = gates.get(&k.id()?) else {
                continue;
            };
            if g[5].yes() && !g[2].yes() && !g[1].yes() && ask(HOLD, i.into()).await.yes() {
                deferred.insert(k.id()?);
            }
        }
    }
    let mut additions = vec![];
    for (i, cause) in x["decisions"].array()?.iter().enumerate() {
        let target = match cause.id() {
            Some(0) => "attribution",
            Some(1) => "safe_features",
            _ => continue,
        };
        additions.push(list![0, i, target])
    }
    let mut counts = [0usize; 6];
    for (i, r) in x["receipts"].array()?.iter().enumerate() {
        let state = d::receipt_state(
            r[0].yes() as u32,
            r[1].yes() as u32,
            r[2].yes() as u32,
            r[3].yes() as u32,
            r[4].num().unwrap_or(f64::NAN),
        );
        let k = if state == 1 {
            r[5].id()?
        } else {
            state as usize
        };
        *counts.get_mut(k)? += 1;
        if k == 4 {
            additions.push(list![1, i, "receipt"])
        }
    }
    let limits = record! {"exhausted"=>exhausted,"unknown"=>unknown,"deferred"=>deferred.len()};
    let states = record! {"settled"=>counts[0],"running"=>counts[1],"excluded"=>counts[2],"interrupted"=>counts[3],"missing"=>counts[4],"historical"=>counts[5]};
    Some(record! {"limits"=>limits,"states"=>states,"additions"=>additions})
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_latest(
    adaptive: u32,
    digest: u32,
    settled: u32,
    route: u32,
    sent: u32,
) -> u32 {
    u32::from(adaptive != 0 && digest != 0 && settled != 0 && route != 0 && sent != 0)
}
/// Walk the durable turn log backward. An ambiguous or interrupted pair
/// is not evidence. No session identifier or message is copied.
pub async fn prior(x: V) -> Option<V> {
    let (Some(seq), Some(turn)) = (x[0].integer(), x[1].integer()) else {
        return Some(V::Null);
    };
    if turn < 1 || seq <= 0 {
        return Some(V::Null);
    }
    let mut end = None;
    for i in ((seq - 512).max(0)..seq).rev() {
        let row = ask(EVENT, V::from(i as f64)).await;
        let Some(kind @ 0..=2) = row[0].id() else {
            continue;
        };
        let Some(n) = row[1].integer() else {
            return Some(V::Null);
        };
        if n > turn {
            return Some(V::Null);
        }
        if n == turn && end.is_none() {
            continue;
        }
        if kind == 1 {
            if end.is_some() || !matches!(row[2].id(), Some(0 | 1)) {
                return Some(V::Null);
            }
            end = Some((n, row[2].id() == Some(1)));
        } else {
            let Some((id, cancelled)) = end else {
                return Some(V::Null);
            };
            if n != id {
                return Some(V::Null);
            }
            if kind == 0 {
                return Some(
                    record! {"turnId"=>id.to_string(),"outcome"=>if cancelled{"cancelled"}else{"unknown"}},
                );
            }
            if !cancelled {
                return Some(V::Null);
            }
        }
    }
    Some(V::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_recovered_body_is_not_interchangeable_across_requests() {
        let split = record! {"split"=>true,"reason"=>"mixed","failures"=>1};
        for flags in 0..32 {
            let args = list![
                3,
                &split,
                flags & 1 > 0,
                flags & 2 > 0,
                flags & 4 > 0,
                flags & 8 > 0,
                flags & 16 > 0,
                42,
                42
            ];
            let result = reconsider(&args);
            assert_eq!(result["reason"].is("reconsider"), flags == 31);
            assert_eq!(result["failures"].id(), Some(1));
            assert_eq!(result["split"].yes(), flags != 31);
        }
    }
    #[test]
    fn exact_bytes_and_payment_are_required_for_an_independent_attempt() {
        let mut fields = vec![V::from(1); 21];
        for i in [8, 13, 14, 15, 16, 17, 18] {
            fields[i] = true.into()
        }
        fields[12] = 4096.into();
        let bound = |f: &[V]| pack(&[V::Array(f.to_vec())], true, &4096.into()).unwrap()[14];
        assert_eq!(bound(&fields), 1);
        for k in [7, 8, 9, 11, 12, 13, 15, 16, 17] {
            let mut copy = fields.clone();
            copy[k] = V::Missing;
            assert_eq!(bound(&copy), 0)
        }
    }
}
