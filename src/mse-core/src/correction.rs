//! Authorization of natural-language corrections. No privileged guesses from
//! past messages: a single, verbatim, uniquely anchored user citation may
//! constrain one correction. Unrelated sentences never donate authority.
//! The host performs only ECMAScript/ICU operations and digest/codec work.
use crate::clause_words::*;
use crate::jobs::ask;
use crate::wire::{self, V, list, record};
use crate::{authority, settlement as gate};
use std::collections::BTreeSet;

const HISTORY: &str = r"(?:(?:已经|已)(?:经)?(?:处理|完成|改好|做好|搞定|结束|修复|调整)[^。！？!?\n]*(?:了|完)|(?:处理|改|做|搞|修)(?:完|好)了)";
const REVERSAL: &str = r"^[\s，,]*(?:不对|你又|你总是|你每次|你老是)";
const SIGNAL: &str =
    r"(你|不对|又|每次|总是|老是|不是让|不是叫|要的是|应该|必须|不要|别再|以后|记住|长期|所有)";
const PROJECT: &str = "project";
const UNCERTAIN: &str = "uncertain";
const SCOPE: &[&str] = &["global", PROJECT, UNCERTAIN];
const DURATION: &[&str] = &["durable", "one_off", UNCERTAIN];
const DROP: &str = "negation_or_scope_dropped";
const GENERIC: &str = "generic_advice";
const INVALID: &str = "invalid_result";
const Q: &str = "question_not_rule";
const FAILURE: [&str; 9] = [
    "",
    INVALID,
    "reference_not_found",
    "anchor_not_current",
    "reference_ambiguous",
    "quoted_context_not_authority",
    "reference_not_actual",
    "reference_not_related",
    "reference_not_provided",
];

fn text(value: &V) -> V {
    if value.text().is_some() {
        value.clone()
    } else {
        V::from("")
    }
}
async fn js(value: &V) -> V {
    if value.none() {
        return V::from("");
    }
    if value.text().is_some() {
        return value.clone();
    }
    if matches!(value, V::Other) {
        return V::from("[object Object]");
    }
    ask(7, value.clone()).await
}
fn join(values: &[V], separator: u16) -> V {
    let mut units = Vec::new();
    for (i, v) in values.iter().enumerate() {
        if i > 0 {
            units.push(separator)
        }
        units.extend_from_slice(v.text().unwrap_or_default());
    }
    V::Text(units)
}
fn part(s: &V, start: usize, end: usize) -> V {
    let s = s.text().unwrap_or_default();
    V::Text(s[start.min(s.len())..end.min(s.len())].to_vec())
}
fn has(hay: &V, needle: &V) -> bool {
    let pat = needle.text().unwrap_or_default();
    pat.is_empty()
        || hay
            .text()
            .is_some_and(|s| s.windows(pat.len()).any(|part| part == pat))
}
fn words(v: &V) -> Vec<u32> {
    v.text()
        .unwrap_or_default()
        .iter()
        .copied()
        .map(u32::from)
        .collect()
}
fn strip(v: &V) -> V {
    V::Text(
        authority::unquote(&words(v))
            .unwrap_or_default()
            .into_iter()
            .map(|x| x as u16)
            .collect(),
    )
}
fn question(v: &V) -> bool {
    authority::question(&words(v)).is_some_and(|a| a[0] != 0)
}
fn spans(text: &V, clause: bool) -> Vec<(usize, usize)> {
    let mut i = 0;
    let mut spans = vec![];
    let s = text.text().unwrap_or_default();
    let split = |n: u16| {
        matches!(n, 0x3002 | 0xff01 | 0xff1f | 33 | 63 | 0xff1b | 59 | 10)
            || (clause && matches!(n, 44 | 0xff0c))
    };
    while i < s.len() {
        while i < s.len() && split(s[i]) {
            i += 1
        }
        let start = i;
        while i < s.len() && !split(s[i]) {
            i += 1
        }
        if start == i {
            break;
        }
        if !clause {
            while i < s.len() && split(s[i]) {
                i += 1
            }
        }
        spans.push((start, i));
    }
    spans
}
fn chunks(s: &V, fine: bool) -> Vec<V> {
    spans(s, fine)
        .into_iter()
        .map(|(a, b)| part(s, a, b))
        .collect()
}
async fn test(regex: &str, s: &V) -> bool {
    ask(1, list![regex, s, "u"]).await.yes()
}
async fn ranges(regex: &str, flags: &str, s: &V) -> V {
    ask(6, list![regex, s, flags]).await
}
async fn transform(s: &V, ops: V) -> V {
    ask(2, list![s, ops]).await
}
async fn normalize(s: &V) -> V {
    ask(3, s.clone()).await
}
async fn analyze(s: &V) -> V {
    ask(4, s.clone()).await
}
async fn overlap(s: &V, t: &V) -> bool {
    has(&normalize(s).await, &normalize(t).await)
}
fn tokens(v: &V, all: bool) -> BTreeSet<&[u16]> {
    let mut out = BTreeSet::new();
    for (i, t) in v.items().iter().enumerate() {
        if i > 0 && !all {
            break;
        }
        out.extend(t.items().iter().filter_map(V::text));
    }
    out
}
fn intersect(a: &V, b: &V) -> u32 {
    tokens(a, false).intersection(&tokens(b, false)).count() as u32
}
fn interesting(t: &V) -> bool {
    !t.any(REFERENCE_STOP)
        && (t.is("插件")
            || ![
                "不对", "应该", "必须", "可以", "需要", "这个", "那个", "处理", "要求",
            ]
            .iter()
            .any(|p| {
                t.text()
                    .is_some_and(|s| s.starts_with(V::from(*p).text().unwrap()))
            }))
}
async fn relevant(anchor: &V, item: &V) -> bool {
    let a = analyze(anchor).await;
    let meaningful = a[0]
        .items()
        .iter()
        .filter(|x| interesting(x))
        .collect::<Vec<_>>();
    if meaningful.is_empty() {
        return true;
    }
    let b = analyze(item).await;
    meaningful.into_iter().any(|t| b[0].items().contains(t))
}

const ORDER_MASK: &str = r##"```[\s\S]*?```|[「“"][^」”"\n]{1,300}[」”"]|'[^'\n]{1,120}'"##;
const INLINE: &str = r"`[^`\n]{1,200}`";
const QUOTED: &str = r"^[ \t]*>.*$";
const LOG: &str = r"^(?:\s*\[[0-9]{2,4}[-:][0-9]|\s*(?:[0-9]{2}:){2}[0-9]|\s*(?:WARN|ERROR|INFO|DEBUG|FATAL)\b|\s*Traceback\b|\s*at [\w.$]+ ?\()";
const ONE_OFF: &str = r"(?:本次|这次|本轮)[^。！？；;\n]{0,32}(?:临时|一次性)[^。！？；;\n]{0,24}(?:返修)?工单[^。！？；;\n]{0,12}(?:不(?:是|形成|作为|成为|归为)|不得|不要)[^。！？；;\n]{0,24}(?:长期|持久)(?:规则|记忆|规范|偏好)?";
const STRUCTURE: &str = r"(?:PLAN\.md|实施取舍|交付实际|候选版本|按其[\s\S]{0,12}?\d{1,3}项)";
const TERMINAL: &str = r"(?:最后|最终)[\s\S]{0,28}(?:原生)?(?:消息|回复|输出)\s*`?([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)_DONE`?\s*(?:或|或者|or)\s*`?\1_BLOCKED`?";
async fn mask(s: &V, inline: bool) -> V {
    let mut ops = vec![list![ORDER_MASK, "gu", 1]];
    if inline {
        ops.push(list![INLINE, "gu", 1])
    }
    ops.push(list![QUOTED, "gmu", 1]);
    ops.push(list![LOG, "iu", 2]);
    transform(s, V::Array(ops)).await
}
async fn order(original: &V) -> Option<V> {
    let visible = mask(original, true).await;
    let start = ranges(WORK_ORDER_REFERENCE, "u", &part(&visible, 0, 240)).await[0][0].id()?;
    let prefix = part(&visible, 0, start).trim();
    if prefix.units() > 0 && !test(INDEPENDENT_WORK_ORDER_PREFIX, &prefix).await {
        return None;
    }
    let body = part(&visible, start, visible.units());
    let at = if test(ONE_OFF, &part(&body, 0, 360)).await {
        start
    } else {
        if !ask(1, list![STRUCTURE, &body, "iu"]).await.yes() {
            return None;
        }
        let full = mask(original, false).await;
        start + ranges(TERMINAL, "iu", &part(&full, start, full.units())).await[0][1].id()?
    };
    let mut independent = Vec::new();
    if prefix.units() > 0 {
        independent.push(part(original, 0, start).trim())
    }
    let tail = mask(&part(original, at, original.units()), true).await;
    for m in ranges(WORK_ORDER_INDEPENDENT_TAIL, "gu", &tail)
        .await
        .items()
    {
        independent.push(part(original, at + m[0].id()?, at + m[1].id()?).trim());
    }
    let mut cleaned = Vec::new();
    for value in independent {
        let rule = transform(
            &value,
            list![
                list![r"^\s*(?:另外|此外|除此之外)[，,、]?\s*", "u", ""],
                list![
                    r"^\s*(?:与(?:本|这次)工单无关|本工单以外)[，,、:：\s]*",
                    "u",
                    ""
                ],
                list![r"^\s*独立长期纠正[：:]?\s*", "u", ""],
                list![r"^[。！？；;，,\s]+", "u", ""]
            ],
        )
        .await
        .trim();
        if rule.units() > 0 {
            cleaned.push(rule)
        }
    }
    Some(record! {"start"=>start,"independentText"=>join(&cleaned,10)})
}

async fn temporary(s: &V) -> bool {
    test(TEMPORARY_SCOPE, s).await || test(TEMP_PREFIX, s).await
}
async fn temporary_row(s: &V, governed: &mut bool) -> bool {
    if temporary(s).await {
        *governed |= test(TEMP_GOVERNING, s).await;
        true
    } else {
        if *governed && test(REVERSAL, s).await {
            *governed = false
        }
        *governed
    }
}
async fn independent(user: &V) -> bool {
    let mut governed = false;
    for row in chunks(user, false) {
        if !temporary_row(&row, &mut governed).await {
            let trusted = strip(&row).trim();
            if trusted.units() >= 8 && test(SIGNAL, &trusted).await {
                return true;
            }
        }
    }
    false
}
async fn dominates(ev: &V, sources: &[V]) -> bool {
    if temporary(ev).await {
        return true;
    }
    let query = normalize(ev).await;
    for source in sources {
        let mut governed = false;
        for row in chunks(source, false) {
            if temporary_row(&row, &mut governed).await && has(&normalize(&row).await, &query) {
                return true;
            }
        }
    }
    false
}

enum Anchor {
    Missing,
    Ambiguous,
    Text(V),
}
async fn anchor_context(user: &V, anchor: &V) -> Anchor {
    let needle = anchor.trim();
    let n = needle.units();
    if n == 0 {
        return Anchor::Missing;
    }
    let s = user.text().unwrap_or_default();
    let matched = |w: &[u16]| Some(w) == needle.text();
    let intervals = spans(user, false);
    let Some(first) = s.windows(n).position(matched) else {
        let norm = normalize(&needle).await;
        let mut found = None;
        for (a, b) in intervals {
            let row = part(user, a, b);
            if has(&normalize(&row).await, &norm) && found.replace(row).is_some() {
                return Anchor::Ambiguous;
            }
        }
        return found.map_or(Anchor::Missing, Anchor::Text);
    };
    if s[first + n..].windows(n).any(matched) {
        return Anchor::Ambiguous;
    }
    let mut covering = intervals
        .into_iter()
        .filter(|&(a, b)| a < first + n && b > first);
    let Some((a, b)) = covering.next() else {
        return Anchor::Ambiguous;
    };
    Anchor::Text(part(user, a, covering.last().map_or(b, |(_, to)| to)))
}
struct Citation<'a> {
    item: Option<&'a V>,
    state: i32,
    sources: Vec<V>,
}
async fn reference<'a>(c: &V, user: &V, context: &'a V) -> Result<&'a V, i32> {
    let turn = &c["referenceTurn"];
    let quote = &c["referenceText"];
    if turn.missing() && quote.missing() {
        return Err(0);
    }
    if turn.integer().is_none() || quote.units() == 0 {
        return Err(1);
    }
    let mut selected = None;
    for item in context.items() {
        if item["role"].is("user") && &item["turn"] == turn && overlap(&item["text"], quote).await {
            selected = Some(item);
            break;
        }
    }
    let item = selected.ok_or(2)?;
    let anchor = js(&c["anchor"]).await.trim();
    let sentence = match anchor_context(user, &anchor).await {
        Anchor::Missing => return Err(3),
        Anchor::Ambiguous => return Err(4),
        Anchor::Text(s) => s,
    };
    if !overlap(&strip(&sentence), &anchor).await {
        return Err(5);
    }
    if question(&sentence)
        || !test(PRIOR_REFERENCE, &sentence).await
        || test(HISTORY, &sentence).await
    {
        return Err(6);
    }
    if !relevant(&anchor, &item["text"]).await {
        return Err(7);
    }
    Ok(item)
}
async fn citation<'a>(c: &V, user: &V, context: &'a V) -> Citation<'a> {
    let mut sources = vec![user.clone()];
    match reference(c, user, context).await {
        Err(state) => Citation {
            state,
            item: None,
            sources,
        },
        Ok(item) => {
            let cleaned = transform(
                &item["text"],
                list![
                    list![r"```[\s\S]*?```", "gu", " "],
                    list![QUOTED, "gmu", " "]
                ],
            )
            .await;
            sources.push(strip(&cleaned));
            Citation {
                state: -1,
                item: Some(item),
                sources,
            }
        }
    }
}

// ICU supplies only words and offsets. A negated predicate must still act
// on the same object, even if the model changes word order or a coverb.
struct Words {
    raw: Vec<V>,
    at: Vec<usize>,
    ban: Option<(usize, usize)>,
}
impl Words {
    fn from(rows: &V) -> Self {
        let mut words = Self {
            raw: rows.items().iter().map(|v| v[0].clone()).collect(),
            at: rows
                .items()
                .iter()
                .map(|v| v[1].id().unwrap_or(0))
                .collect(),
            ban: None,
        };
        for (i, w) in words.raw.iter().enumerate() {
            if w.any(NEGATOR_WORDS) || w.is("别") || combined(w).is_some() {
                words.ban = Some((i, 1));
                break;
            }
            if w.is("不")
                && words.raw.get(i + 1).is_some_and(|s| s.is("应"))
                && words.at[i + 1] == words.at[i] + 1
            {
                words.ban = Some((i, 2));
                break;
            }
        }
        words
    }
    async fn read(s: &V) -> Self {
        Self::from(&ask(5, s.clone()).await)
    }
    fn shape(&self) -> Option<Predicate> {
        let (i, n) = self.ban?;
        let mut rest = &self.raw[i + n..];
        while rest.first().is_some_and(|w| w.any(ACTION_STOP)) {
            rest = &rest[1..]
        }
        let mut cover = false;
        if let Some(merged) = combined(&self.raw[i]) {
            if !merged.any(TRANSFER_STARTERS) {
                let mut verbs = vec![merged];
                let length = rest.iter().take_while(|w| w.any(ACTION_VERBS)).count();
                verbs.extend_from_slice(&rest[..length]);
                return Some(Predicate::new(verbs, &rest[length..]));
            }
            cover = true;
        }
        if !cover && rest.first().is_some_and(|w| w.any(TRANSFER_STARTERS)) {
            rest = &rest[1..];
            cover = true
        }
        let lookup = if cover { TRANSFER_VERBS } else { ACTION_VERBS };
        let start = rest.iter().position(|w| w.any(lookup))?;
        let end = start + rest[start..].iter().take_while(|w| w.any(lookup)).count();
        Some(Predicate::new(
            rest[start..end].to_vec(),
            if cover { &rest[..start] } else { &rest[end..] },
        ))
    }
}
fn combined(s: &V) -> Option<V> {
    if s.units() <= 1 || s.text()?[0] != '别' as u16 || s.any(NEGATOR_WORDS) {
        return None;
    }
    let tail = part(s, 1, s.units());
    tail.any(ACTION_VERBS).then_some(tail)
}
struct Predicate {
    verbs: Vec<V>,
    object: Vec<V>,
}
impl Predicate {
    fn new(verbs: Vec<V>, rest: &[V]) -> Self {
        Self {
            verbs,
            object: rest
                .iter()
                .filter(|s| !s.any(OBJECT_FILLERS))
                .cloned()
                .collect(),
        }
    }
    fn repeated(&self, clause: &[V]) -> bool {
        let mut words = clause.iter();
        !self.verbs.is_empty()
            && self.verbs.iter().all(|w| words.any(|x| x == w))
            && self.object.iter().all(|x| clause.contains(x))
    }
}
async fn faithful(c: &V, authority: &V) -> bool {
    // The historical overlap calculation interpolates the literal "undefined"
    // for a missing applicability. Keep the two distinct normalized inputs.
    let app = if c["applicability"].missing() {
        V::from("undefined")
    } else {
        text(&c["applicability"])
    };
    let evidence = analyze(&join(&[c["evidence"].clone(), app], 32)).await;
    let mut clauses = Vec::new();
    for banned in chunks(authority, true) {
        let words = Words::read(&banned).await;
        if words.ban.is_none() {
            continue;
        }
        let grams = analyze(&banned).await;
        if gate::relevant_ban(
            overlap(&c["evidence"], &banned).await as u32,
            intersect(&evidence, &grams),
        ) == 0
        {
            continue;
        }
        let predicate = words.shape();
        if clauses.is_empty() {
            for s in chunks(&c["instruction"], true) {
                clauses.push((Words::read(&s).await, analyze(&s).await))
            }
        }
        let mut preserved = false;
        for (candidate, v) in &clauses {
            let negative = candidate.ban.is_some();
            let repeats = !negative
                && predicate
                    .as_ref()
                    .is_none_or(|p| p.repeated(&candidate.raw));
            match gate::faithful_clause(negative as u32, intersect(&grams, v), repeats as u32) {
                -1 => return false,
                1 => preserved = true,
                _ => {}
            }
        }
        if !preserved {
            return false;
        }
    }
    true
}
fn points(v: &V) -> i32 {
    if v.text().is_some() {
        v.points() as i32
    } else {
        -2
    }
}
fn size(v: &V) -> i32 {
    if v.missing() {
        0
    } else if v.text().is_some() {
        v.bytes() as i32
    } else {
        -2
    }
}
fn modern(c: &V) -> bool {
    !c["durability"].missing() || !c["scope"].missing()
}
async fn reject(c: &V, cite: &Citation<'_>, manual: bool) -> Option<&'static str> {
    let user = &cite.sources[0];
    let inst = &c["instruction"];
    let ev = &c["evidence"];
    let app = &c["applicability"];
    let anchor = &c["anchor"];
    let intent = &c["intent"];
    let fresh = modern(c);
    if manual {
        if [user, ev, inst, app].iter().any(|v| v.text().is_none()) {
            return Some(INVALID);
        }
        if chunks(ev, false).iter().any(question) {
            return Some(Q);
        }
    }
    if !c.plain() {
        return Some(INVALID);
    }
    let unsafe_text = inst.text().is_none() || ask(8, inst.clone()).await.yes();
    let generic = inst.text().is_some() && test(GENERIC_ADVICE, &normalize(inst).await).await;
    let shape = gate::instruction_shape(
        points(ev),
        points(inst),
        size(inst),
        unsafe_text as u32,
        generic as u32,
        fresh as u32,
        c["scope"].any(SCOPE) as u32,
        c["durability"].any(DURATION) as u32,
        size(&c["basis"]),
        intent.any(&["global", PROJECT, "one_off", UNCERTAIN]) as u32,
    );
    if shape != 0 {
        return Some(if shape == 2 { GENERIC } else { INVALID });
    }
    let reason = gate::citation_shape(
        if anchor.missing() { -1 } else { points(anchor) },
        (anchor.text().is_some() && overlap(user, anchor).await) as u32,
        size(app),
        size(&c["reason"]),
    );
    if reason != 0 {
        return Some(if reason == 2 { FAILURE[3] } else { INVALID });
    }
    let has_anchor = !anchor.missing();
    let anchored = if cite.state == 0 && has_anchor {
        anchor_context(user, anchor).await
    } else {
        Anchor::Missing
    };
    let ambiguous = matches!(anchored, Anchor::Ambiguous);
    let prior = if let Anchor::Text(s) = anchored {
        test(PRIOR_REFERENCE, &s).await
    } else {
        false
    };
    let refusal = gate::citation_result(
        cite.state,
        has_anchor as u32,
        ambiguous as u32,
        prior as u32,
    );
    if refusal != 0 {
        return Some(FAILURE[refusal as usize]);
    }
    let current = overlap(user, ev).await;
    let cited = !current && cite.item.is_some() && overlap(&cite.sources[1], ev).await;
    if gate::current_proof(current as u32, cited as u32, 1) != 0 {
        return Some("evidence_not_verbatim");
    }
    let source = analyze(&join(&[ev.clone(), text(app)], 32)).await;
    let candidate = analyze(inst).await;
    let shared = !tokens(&source, true).is_disjoint(&tokens(&candidate, true));
    if gate::current_proof(current as u32, cited as u32, shared as u32) != 0 {
        return Some(GENERIC);
    }
    let authority = join(&cite.sources, 10);
    if !faithful(c, &authority).await {
        return Some(DROP);
    }
    let global = if fresh { &c["scope"] } else { intent }.is("global");
    if gate::scope_kept(
        global as u32,
        test(SCOPE_MARK, &authority).await as u32,
        test(SCOPE_MARK, inst).await as u32,
        test(SCOPE_MARK, &text(app)).await as u32,
    ) == 0
    {
        return Some(DROP);
    }
    None
}
fn term(v: &V, legal: &[&'static str]) -> &'static str {
    legal
        .iter()
        .find(|&&s| v.is(s))
        .copied()
        .unwrap_or(UNCERTAIN)
}
fn ignored(d: &str, s: &str, b: &str, code: &str) -> V {
    record! {"durability"=>d,"scope"=>s,"basis"=>b,"result"=>"ignored","reason"=>code}
}
async fn decide(c: &V, cite: &Citation<'_>, cwd: &V) -> V {
    let fresh = modern(c);
    let intent = &c["intent"];
    let (dur, mut scope) = if fresh {
        (term(&c["durability"], DURATION), term(&c["scope"], SCOPE))
    } else if intent.any(&["global", PROJECT]) {
        ("durable", term(intent, SCOPE))
    } else if intent.is("one_off") {
        ("one_off", UNCERTAIN)
    } else {
        (UNCERTAIN, UNCERTAIN)
    };
    let from_project = if let Some(item) = cite.item {
        test(SCOPE_MARK, &item["text"]).await
    } else {
        false
    };
    if from_project || test(SCOPE_MARK, &cite.sources[0]).await {
        scope = PROJECT
    }
    if dominates(&js(&c["evidence"]).await, &cite.sources).await {
        return ignored("one_off", scope, "temporary_sentence", "temporary_scope");
    }
    if dur == "one_off" {
        return ignored(dur, scope, "model_one_off", "one_off");
    }
    if dur == UNCERTAIN {
        return if fresh {
            ignored(dur, scope, "model_uncertain", "model_uncertain")
        } else {
            ignored(dur, scope, "legacy_uncertain", UNCERTAIN)
        };
    }
    let mut parts = Vec::new();
    if !fresh {
        parts.push(V::from("legacy_intent"))
    }
    if scope == UNCERTAIN {
        if cwd.units() == 0 {
            return ignored(dur, scope, "scope_uncertain_no_project", "scope_uncertain");
        }
        scope = PROJECT;
        parts.push(V::from("scope_conservative_project"));
    }
    if scope == PROJECT && cwd.units() == 0 {
        return ignored(
            dur,
            scope,
            "project_without_attributed_cwd",
            "scope_uncertain",
        );
    }
    parts.push(if let Some(item) = cite.item {
        format!(
            "context_turn_{}",
            item["turn"].integer().unwrap_or_default()
        )
        .into()
    } else {
        V::from("current_message")
    });
    let basis = js(&c["basis"]).await.prefix(usize::MAX, 120, usize::MAX);
    if basis.units() > 0 {
        parts.push(basis)
    }
    record! {"durability"=>dur,"scope"=>scope,"basis"=>join(&parts,59).prefix(usize::MAX,160,usize::MAX),
    "result"=>"saved","reason"=>V::Null}
}
pub async fn request(x: V) -> Option<V> {
    let user = &x[1];
    Some(match x[0].id()? {
        0 => order(user).await.unwrap_or(V::Null),
        1 => V::from(independent(user).await),
        2 | 3 => {
            let manual = x[0].id() == Some(3);
            let c = &x[2];
            let cite = citation(c, user, &x[3]).await;
            let rejected = reject(c, &cite, manual).await.map_or(V::Null, V::from);
            if manual {
                rejected
            } else {
                list![decide(c, &cite, &x[4]).await, rejected]
            }
        }
        4 => V::from(temporary(user).await && !independent(user).await),
        _ => return None,
    })
}
pub(crate) fn layer(rows: &V) -> V {
    let mut out = String::from("宿主事实约定：");
    let has = |key: &str| rows.items().iter().any(|v| v["failureClass"].is(key));
    if has("tool_nonzero_exit") {
        let exits = rows
            .items()
            .iter()
            .filter(|v| v["failureClass"].is("tool_nonzero_exit"))
            .filter_map(|v| v["exitCode"].integer())
            .map(|x| x.to_string())
            .collect::<BTreeSet<_>>();
        out.push_str("tool_nonzero_exit");
        if !exits.is_empty() {
            out.push_str(" + exitCode=");
            out.push_str(&exits.into_iter().collect::<Vec<_>>().join("/"))
        }
        out.push_str(" 表示命令进程已经真实启动并以该退出码结束；message 是已捕获的 stderr 摘要（不是 stdout，也不是工具参数在执行前被宿主拒绝），command 是宿主已经接受并执行的规范化参数——不要臆造“参数无法解析/命令尚未执行”，也不要为此重排或改写命令。");
    }
    if has("tool_error_flag") {
        out.push_str(
            "tool_error_flag 表示宿主工具层报告错误，需按 error 文本判断是拒绝执行还是执行后失败。",
        )
    }
    if has("tool_timeout") {
        out.push_str("tool_timeout 表示调用超时，进程是否完成不可断言。")
    }
    out.push_str("只依据输入里的真实字段判断失败层级；输入未出现的层级不得臆造。");
    V::from(out)
}
fn snapshot(x: &V) -> V {
    let n = x[1].id().unwrap_or_default();
    if n > 1 {
        return record! {"snapshot"=>record!{"state"=>"ambiguous","count"=>n.min(8)},"reason"=>V::Null};
    }
    let target = &x[2];
    let intent = &x[3];
    let frozen = if n == 1 && intent.plain() {
        record! {"state"=>"unique","id"=>&target["id"],
        "version"=>&target["version"],"digest"=>&target["digest"],"action"=>&intent["action"],"intentEvidence"=>&intent["evidence"]}
    } else {
        V::Null
    };
    let reason = if n == 1 && frozen.none() && x[4].yes() {
        V::from("revision_authorization_unverified")
    } else {
        V::Null
    };
    record! {"snapshot"=>frozen,"reason"=>reason}
}
/// Both direct and extracted rules share exactly one on-disk shape. A
/// direct rule has no extracted proof, no predecessor and no sourceDigest.
/// Slice session origin by UTF-16 *units*, including a possible lone high
/// surrogate, exactly as the historical format does.
pub(crate) fn issue(key: &V, fields: &V, meta: &V) -> V {
    let session = &meta["sessionId"];
    let origin = match session.text() {
        Some(t) => V::Text(t[..t.len().min(512)].to_vec()),
        None => V::Null,
    };
    let mut entry = record! {"id"=>&key["id"],"type"=>"rule","status"=>"user_rule",
    "instruction"=>&fields["instruction"],"applicability"=>&fields["applicability"],"exclusions"=>"",
    "visibility"=>if meta["global"].yes(){"global"}else{"scoped"},
    "originScope"=>&key["scope"],"originEnvironment"=>&key["environment"],"originSession"=>origin,
    "lesson"=>V::Null,"problemSignature"=>V::Null,"version"=>1,"parentVersion"=>meta["parent"].maybe(),
    "superseded"=>V::Null,"injected"=>0,"recurrences"=>0,"createdAt"=>&meta["created"],"updatedAt"=>&meta["updated"],
    "lastInjectedAt"=>V::Null,"evidenceHash"=>meta["evidence"].maybe(),
    "factDigest"=>V::Null,"digestDay"=>V::Null,"importedFrom"=>V::Null};
    if !meta["source"].missing() {
        entry.set("sourceDigest", &meta["source"])
    }
    entry
}
fn manual(x: &V) -> Option<V> {
    let key = &x[1];
    if key["seen"].yes() {
        return Some(list![
            V::Null,
            record! {"ok"=>true,"duplicate"=>true,"id"=>&key["id"]}
        ]);
    }
    if !matches!(x[2].id(), Some(2 | 3)) {
        return None;
    }
    let entry = issue(
        key,
        &x[3],
        &record! {"sessionId"=>&x[4],"global"=>x[2].id()==Some(2),"created"=>&x[5],"updated"=>&x[6]},
    );
    let result = record! {"ok"=>true,"id"=>&key["id"],"visibility"=>&entry["visibility"]};
    Some(list![entry, result])
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let out = match x[0].id()? {
        0 => list![REVISION_INTENT, TEMPORARY_SCOPE],
        1 => layer(&x[1]),
        2 => snapshot(&x),
        3 => manual(&x)?,
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direct_and_extracted_rules_preserve_distinct_lineage() {
        let key = record! {"id"=>"m","scope"=>"s","environment"=>"e"};
        let fields = record! {"instruction"=>"修正后的长期规则","applicability"=>""};
        let meta = record! {"sessionId"=>format!("{}📌","x".repeat(511)), "global"=>false,
        "parent"=>4, "source"=>"d", "evidence"=>"h","created"=>1, "updated"=>2};
        let e = issue(&key, &fields, &meta);
        assert_eq!(e["originSession"].units(), 512);
        assert_eq!(e["originSession"].text().unwrap()[511], 0xd83d);
        assert!(
            e["sourceDigest"].is("d") && e["evidenceHash"].is("h") && e["visibility"].is("scoped")
        );
        let direct = manual(&list![3, key, 2, fields, V::Null, 2, 4]).unwrap();
        assert!(direct[0]["sourceDigest"].missing() && direct[0]["evidenceHash"] == V::Null);
        assert!(direct[0]["parentVersion"] == V::Null && direct[1]["visibility"].is("global"));
        let repeat = manual(&list![3, record! {"id"=>"m","seen"=>true}]).unwrap();
        assert!(repeat[0] == V::Null && repeat[1]["duplicate"].yes());
    }
    #[test]
    fn clauses_keep_scope_and_authority() {
        let input = V::from("？！这次先处理，别改。！以后都检查。");
        assert_eq!(
            chunks(&input, false),
            vec![V::from("这次先处理，别改。！"), V::from("以后都检查。")]
        );
        assert_eq!(chunks(&input, true).len(), 3);
    }
    #[test]
    fn not_every_occurrence_of_bie_is_a_ban() {
        assert!(
            Words::from(&list![list!["别的", 0], list!["区别", 2]])
                .ban
                .is_none()
        );
        let phrase = Words::from(&list![list!["别拿", 0], list!["文件", 2], list!["代替", 4]]);
        let shape = phrase.shape().unwrap();
        assert!(shape.repeated(list!["文件", "可以", "代替"].items()));
        assert!(!shape.repeated(list!["文件", "可以", "复制"].items()));
    }
}
