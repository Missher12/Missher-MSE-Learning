//! Task evidence and scoped proposals. The reader supplies ICU/ECMAScript
//! matches, the original hash codec and the measured rendering of one offer.
//! Selection, evidence vetoes, family lineage and replacement all live here.
use crate::wire::{self, V, list, record};
use crate::{
    adaptive,
    jobs::ask,
    lexicon::GROUPS,
    schema::adaptive::{operation, topic},
    task_words::*,
};
use std::collections::BTreeMap;
const V1: &str = "mse-adaptive-recall-v1";
const V2: &str = "mse-adaptive-recall-v2";
fn items(terms: &[&str]) -> V {
    V::Array(terms.iter().copied().map(V::from).collect())
}
fn config() -> V {
    record! {"topics"=>V::Array(TOPICS.iter().map(|&(id,forms)|record!{"id"=>id,"forms"=>items(forms)}).collect()),
    "refusal"=>REFUSAL,"special"=>SPECIAL,"refusedWord"=>REFUSED_WORD,"clause"=>CLAUSE,
    "reference"=>REFERENCE,"closed"=>CLOSED,"sentence"=>SENTENCE,"split"=>BREAK,
    "clean"=>items(CLEAN),"quote"=>r"^\s*>","log"=>LOG,"markers"=>items(RPC),"punctuation"=>r"[\p{P}\p{S}\p{White_Space}]+",
    "ascii"=>r"[a-z0-9]","before"=>"(?<![a-z0-9])","after"=>"(?![a-z0-9])"}
}
fn rank(t: &V) -> usize {
    GROUPS
        .iter()
        .map(|x| x.0)
        .chain(TOPICS.iter().chain(ACTIONS).map(|x| x.0))
        .position(|id| t.is(id))
        .unwrap_or(999)
}
fn selected(input: &V, legacy: bool) -> Vec<V> {
    let mut out = vec![];
    for f in input.items() {
        if (if legacy {
            GROUPS.iter().any(|x| f.is(x.0))
        } else {
            rank(f) != 999
        }) && !out.contains(f)
        {
            out.push(f.clone())
        }
    }
    out
}
fn add(out: &mut Vec<V>, v: &V) {
    if !out.contains(v) {
        out.push(v.clone())
    }
}
fn body(s: &V) -> V {
    let t = s.trim();
    let u = t.text().unwrap_or_default();
    let Some(n) = u.iter().position(|&x| x == 10) else {
        return t;
    };
    let mut line = &u[..n];
    if line.ends_with(&[13]) {
        line = &line[..line.len() - 1]
    }
    while matches!(line.last(), Some(9 | 32)) {
        line = &line[..line.len() - 1]
    }
    if !(4..=64).contains(&line.len())
        || !matches!(line[0],48..=57|65..=90|97..=122)
        || !line
            .iter()
            .all(|&x| matches!(x,48..=57|65..=90|97..=122|46|95|45))
        || !line.iter().any(|&x| matches!(x, 48..=57 | 46 | 95 | 45))
    {
        return t;
    }
    V::Text(u[n + 1..].to_vec())
}
fn refused(scope: &V, id: &V) -> bool {
    scope
        .items()
        .iter()
        .any(|r| (r[0].yes() || r[1].yes()) && r[2].items().contains(id))
}
fn safe(view: &V) -> Vec<V> {
    let mut out = Vec::new();
    for &(name, flags, _) in GROUPS {
        let id = V::from(name);
        if flags & 2 == 0
            && view["semantic"].items().contains(&id)
            && !view["weak"].items().contains(&id)
            && !refused(&view["clauses"], &id)
            && (flags & 1 == 0 || view["formats"].items().contains(&id))
        {
            out.push(id)
        }
    }
    out
}
async fn features(raw: &V) -> Vec<V> {
    let mut ids = safe(&ask(1, raw.clone()).await);
    ids.truncate(8);
    ids
}
#[derive(Default)]
struct Parts {
    topics: Vec<V>,
    ops: Vec<V>,
    refused: bool,
}
async fn parts(s: &V) -> Parts {
    let mut out = Parts::default();
    for row in ask(2, s.clone()).await.items() {
        if row["empty"].yes() || row["closed"].yes() {
            continue;
        }
        let view = &row["view"];
        let original = &row["clauses"];
        let whole = &row["match"];
        out.refused |= (whole[0].yes() || whole[1].yes()) && !whole[2].items().is_empty();
        for id in safe(view) {
            if !id.any(OPS) {
                add(&mut out.topics, &id)
            }
        }
        let mentions =
            |term: &V| view["mentions"].items().contains(term) && !refused(original, term);
        for &(id, _) in TOPICS {
            let id = V::from(id);
            if mentions(&id) {
                add(&mut out.topics, &id)
            }
        }
        for id in view["semantic"].items() {
            if id.any(OPS) && !refused(original, id) {
                add(&mut out.ops, id)
            }
        }
        for &(id, _) in ACTIONS {
            let id = V::from(id);
            if mentions(&id) {
                add(&mut out.ops, &id)
            }
        }
    }
    out
}
async fn task(s: &V, context: &V) -> V {
    let body = body(s);
    let mut now = parts(&body).await;
    if !now.refused {
        let rows = context
            .items()
            .iter()
            .filter(|r| {
                r["role"].is("user")
                    && r["source"].any(&["events", "messages"])
                    && r["turn"].integer().is_some()
                    && (1..=512).contains(&r["text"].units())
            })
            .collect::<Vec<_>>();
        let mut turns = rows
            .iter()
            .map(|r| r["turn"].integer().unwrap())
            .collect::<Vec<_>>();
        turns.sort_unstable_by(|a, b| b.cmp(a));
        turns.dedup();
        turns.truncate(2);
        let mut used = 0;
        let mut prior = BTreeMap::<i64, Parts>::new();
        for r in rows
            .into_iter()
            .filter(|r| turns.contains(&r["turn"].integer().unwrap()))
            .take(4)
        {
            let text = &r["text"];
            if used + text.units() > 1536 {
                continue;
            }
            used += text.units();
            let content = ask(3, text.clone()).await;
            if content.units() == 0 {
                continue;
            }
            let info = parts(&content).await;
            if info.topics.is_empty() {
                continue;
            }
            let local = prior.entry(r["turn"].integer().unwrap()).or_default();
            for t in &info.topics {
                add(&mut local.topics, t)
            }
            for t in &info.ops {
                add(&mut local.ops, t)
            }
        }
        let related = prior.values().rev().find(|p| {
            p.topics
                .iter()
                .any(|id| id.any(ANCHORS) && now.topics.contains(id))
        });
        let source = if related.is_some() {
            related
        } else if !prior.is_empty() && ask(4, body).await.yes() {
            prior.values().next_back()
        } else {
            None
        };
        if let Some(p) = source {
            if now.topics.is_empty() || related.is_some() {
                for t in &p.topics {
                    add(&mut now.topics, t)
                }
            }
            if now.ops.is_empty() {
                now.ops = p.ops.clone()
            }
        }
    }
    if now.ops.is_empty() || !now.topics.iter().any(|id| !id.any(GENERIC)) {
        return list![];
    }
    now.topics.sort_by_key(rank);
    now.topics.truncate(7);
    now.ops.sort_by(|a, b| a.text().cmp(&b.text()));
    now.topics.extend(now.ops.into_iter().take(4));
    now.topics.truncate(8);
    V::Array(now.topics)
}
async fn key(raw: &V, terms: &V) -> V {
    let normalized = ask(5, body(raw)).await;
    let mut text = "mse-adaptive-query-v1\0".encode_utf16().collect::<Vec<_>>();
    text.extend_from_slice(normalized.text().unwrap_or_default());
    let mut ids = selected(terms, false);
    if !ids.is_empty() {
        text.extend("\0task:".encode_utf16());
        ids.sort_by(|a, b| a.text().cmp(&b.text()));
        for (i, t) in ids.iter().enumerate() {
            if i > 0 {
                text.push(44)
            }
            text.extend_from_slice(t.text().unwrap_or_default());
        }
    }
    ask(7, V::Text(text)).await
}
fn budgeted(mut value: V, opts: &V) -> V {
    if !opts["budget"].none() {
        value.set("budget", &opts["budget"])
    }
    value
}
fn family(input: &V, variant: Option<&[V]>) -> V {
    let mut value = record! {"scope"=>&input["scope"],"qualification"=>&input["qualification"],
    "entryId"=>&input["entryId"],"version"=>&input["version"],"objective"=>&input["objective"],"firstQuery"=>&input["queryKey"]};
    if let Some(topics) = variant {
        value.set("features", V::Array(topics.to_vec()))
    }
    budgeted(value, input)
}
fn condition(task: &V) -> Vec<V> {
    let terms = selected(task, false);
    let index = adaptive::condition(
        &terms
            .iter()
            .map(|t| if operation(t) { 2 } else { topic(t) as u32 })
            .collect::<Vec<_>>(),
    )
    .unwrap_or_default();
    index.iter().map(|&i| terms[i as usize].clone()).collect()
}
async fn build(input: &V, available: &V, legacy: bool, family_override: &V, exclude: &V) -> V {
    if input["objective"].text().is_none() {
        return V::Null;
    }
    let parent = &input["parent"];
    let mut base = if legacy {
        if available.array().is_none() {
            return V::Null;
        }
        let query = selected(available, true);
        let common = features(&input["entryText"])
            .await
            .into_iter()
            .filter(|id| query.contains(id))
            .collect::<Vec<_>>();
        if common.is_empty() { query } else { common }
    } else if parent.none() {
        condition(available)
    } else {
        parent["features"].items().to_vec()
    };
    if legacy {
        base.truncate(4)
    }
    if base.is_empty() && (legacy || parent.none()) {
        return V::Null;
    }
    let mut identity = record! {"schema"=>if legacy{V1}else{V2},"scope"=>&input["scope"],"qualification"=>&input["qualification"],
    "entryId"=>&input["entryId"],"version"=>&input["version"],"objective"=>&input["objective"],"features"=>&V::Array(base.clone())};
    let child = !legacy && !parent.none();
    if !legacy {
        let mut excluded = parent["excludedFeatures"].items().to_vec();
        if !exclude.none() {
            if adaptive::can_narrow(
                (rank(exclude) != 999) as u32,
                operation(exclude) as u32,
                exclude.any(GENERIC) as u32,
                (excluded.contains(exclude) || base.contains(exclude)) as u32,
                excluded.len() as u32,
            ) == 0
            {
                return V::Null;
            }
            excluded.push(exclude.clone())
        }
        let generation = if child {
            parent["familyGeneration"].num().unwrap_or(f64::NAN) + 1.
        } else {
            0.
        };
        if generation > 2. {
            return V::Null;
        }
        let id = if !parent["familyId"].none() {
            parent["familyId"].clone()
        } else if !family_override.none() {
            family_override.clone()
        } else {
            ask(6, family(input, None)).await
        };
        identity.set("excludedFeatures", excluded);
        identity.set("familyId", id);
        identity.set("familyGeneration", generation);
        identity.set("parentId", parent["id"].maybe());
        identity = budgeted(identity, input);
    }
    let mut row = record! {"id"=>ask(6,identity.clone()).await};
    if let V::Object(fields) = identity {
        for (k, v) in fields {
            row.set(&k, v)
        }
    }
    let now = &input["now"];
    let session = &input["session"];
    let query = &input["queryKey"];
    let turn = if legacy {
        input["turnKey"].maybe()
    } else {
        input["turnKey"].clone()
    };
    let sample = record! {"turnKey"=>turn,"session"=>session,"query"=>query,"result"=>"discovery_hit",
    "reason"=>if child{"counterexample_child"}else{"unique_native_method_match"},"at"=>now};
    row.set("mode", "observing");
    row.set("generation", 0);
    row.set("positives", 1);
    row.set("negativeControls", 0);
    row.set("rejections", 0);
    row.set("firstSession", session);
    row.set("firstQuery", query);
    row.set("reason", "awaiting_independent_holdout");
    row.set("createdAt", now);
    row.set("updatedAt", now);
    row.set("samples", list![sample]);
    row
}
async fn candidates(a: &V) -> V {
    let full = build(
        a,
        &a["taskFeatures"],
        false,
        &a["candidateFamilyId"],
        &a["excludeFeature"],
    )
    .await;
    if full.none() {
        return list![];
    }
    let mut out = vec![full.clone()];
    let all = full["features"].items();
    let topics = all.iter().filter(|v| topic(v)).collect::<Vec<_>>();
    let method = features(&a["entryText"]).await;
    let mut common = topics
        .iter()
        .filter(|v| method.contains(v))
        .map(|&&ref v| v.clone())
        .collect::<Vec<_>>();
    if topics.len() >= 2
        && !common.is_empty()
        && topics.len() == common.len() + 1
        && let Some(op) = all.iter().find(|v| operation(v))
    {
        common.push(op.clone());
        let id = ask(6, family(a, Some(&common))).await;
        let alt = build(a, &V::Array(common), false, &id, &a["excludeFeature"]).await;
        let terms = alt["features"].items();
        if !alt.none()
            && alt["id"] != full["id"]
            && terms.len() + 1 == all.len()
            && all.iter().filter(|t| !terms.contains(t)).count() == 1
            && !all.iter().any(|t| operation(t) && !terms.contains(t))
        {
            out.push(alt)
        }
    }
    V::Array(out)
}
async fn narrow(mut a: V) -> V {
    let parent = a["parent"].clone();
    if !parent["schema"].is(V2)
        || !parent["mode"].is("isolated")
        || parent["familyGeneration"].num().is_some_and(|n| n >= 2.)
        || a["taskFeatures"].array().is_none()
    {
        return list![];
    }
    for k in ["scope", "qualification", "entryId", "version", "objective"] {
        a.set(k, &parent[k])
    }
    let mut out = Vec::new();
    for term in selected(&a["taskFeatures"], false)
        .iter()
        .filter(|id| {
            topic(id)
                && !parent["features"].items().contains(id)
                && !parent["excludedFeatures"].items().contains(id)
        })
        .take(2)
    {
        let v = build(
            &a,
            &parent["features"],
            false,
            &a["candidateFamilyId"],
            term,
        )
        .await;
        if !v.none() {
            out.push(v)
        }
    }
    V::Array(out)
}
pub async fn request(x: V) -> Option<V> {
    let a = &x[1];
    Some(match x[0].id()? {
        0 => V::Array(features(&body(a)).await),
        1 => V::Array(features(a).await),
        2 => task(a, &x[2]).await,
        3 => key(a, &x[2]).await,
        4 => build(a, &a["queryFeatures"], true, &V::Null, &V::Null).await,
        5 => {
            build(
                a,
                &a["taskFeatures"],
                false,
                &a["candidateFamilyId"],
                &a["excludeFeature"],
            )
            .await
        }
        6 => candidates(a).await,
        7 => narrow(a.clone()).await,
        8 => crate::competition::plan(a).await,
        _ => return None,
    })
}
// The feature vocabulary is literal. On ordinary Han and ASCII tasks
// avoid compiling dozens of independent /iu expressions on the first
// question. A non-covered alphabet or an extended dictionary deliberately
// defers to the original host matcher, including its Unicode case folding.
struct Mention {
    group: usize,
    word: Box<[u16]>,
    boundary: bool,
}
fn ascii_word(c: u16) -> bool {
    matches!(c, 48..=57 | 97..=122)
}
fn mention_table() -> Option<Vec<Vec<Mention>>> {
    let mut bins = (0..256).map(|_| Vec::new()).collect::<Vec<_>>();
    let groups = GROUPS
        .iter()
        .map(|g| g.2)
        .chain(TOPICS.iter().chain(ACTIONS).map(|g| g.1));
    for (group, forms) in groups.enumerate() {
        if group >= 128 || forms.is_empty() {
            return None;
        }
        for &term in forms {
            let word: Box<[_]> = term.encode_utf16().collect();
            if word.is_empty()
                || word
                    .iter()
                    .any(|&u| !matches!(u, 0..=64 | 91..=127 | 0x4e00..=0x9fff))
            {
                return None;
            }
            bins[(word[0] & 255) as usize].push(Mention {
                group,
                boundary: word.iter().copied().any(ascii_word),
                word,
            });
        }
    }
    Some(bins)
}
thread_local! {
    static LITERALS: Option<Vec<Vec<Mention>>> = mention_table();
}
fn literal_matches(input: &V) -> Option<V> {
    let mut s = input.text()?.to_vec();
    for u in &mut s {
        match *u {
            65..=90 => *u += 32,
            0..=127
            | 0x4e00..=0x9fff
            | 0x3000..=0x3003
            | 0xff01..=0xff0f
            | 0xff1a..=0xff20
            | 0xff3b..=0xff40
            | 0xff5b..=0xff65 => (),
            _ => return None,
        }
    }
    LITERALS.with(|dictionary| {
        let bins = dictionary.as_ref()?;
        let mut found = 0_u128;
        for (i, &first) in s.iter().enumerate() {
            for item in &bins[(first & 255) as usize] {
                let mask = 1_u128 << item.group;
                if found & mask != 0 || !s[i..].starts_with(&item.word) {
                    continue;
                }
                if item.boundary
                    && ((i > 0 && ascii_word(s[i - 1]))
                        || s.get(i + item.word.len()).is_some_and(|&x| ascii_word(x)))
                {
                    continue;
                }
                found |= mask;
            }
        }
        let mut out = Vec::with_capacity(found.count_ones() as usize);
        while found != 0 {
            out.push(V::from(found.trailing_zeros() as usize));
            found &= found - 1;
        }
        Some(V::Array(out))
    })
}

pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let v = wire::decode(words)?;
    let out = match v[0].id()? {
        0 => config(),
        1 => V::Array(selected(&v[1], false).into_iter().take(8).collect()),
        2 => literal_matches(&v[1]).unwrap_or(V::Null),
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strips_only_valid_transport_prefix() {
        assert_eq!(body(&" abc123 \r\n真实任务".into()), V::from("真实任务"));
        assert_eq!(body(&" hello\n真实任务".into()), V::from("hello\n真实任务"));
        assert_eq!(body(&"a-1\n真实任务".into()), V::from("a-1\n真实任务"));
    }
    #[test]
    fn excludes_generic_only_and_limits_topics() {
        assert!(condition(&list!["null", "opwrite"]).is_empty());
        assert_eq!(
            condition(&list!["json", "opread", "json", "toml", "csv", "xml"]),
            list!["json", "toml", "csv", "opread"].items()
        );
    }
}
