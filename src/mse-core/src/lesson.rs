//! Evidence selection, conditioning and construction of a failure lesson.
//! The host applies its ICU tokenizer and supplies canonical JSON sizes.
use crate::{
    policy::{grounded, lesson_bound},
    wire::{self, V, list, record},
};
use std::collections::BTreeSet;
const SCHEMA: &str = "mse-failure-lesson-v1";
const GENERIC: &[&str] = &[
    "check",
    "checks",
    "checked",
    "verify",
    "verifying",
    "confirm",
    "review",
    "retry",
    "try",
    "trying",
    "again",
    "input",
    "inputs",
    "parameter",
    "parameters",
    "output",
    "outputs",
    "result",
    "results",
    "carefully",
    "careful",
    "first",
    "then",
    "before",
    "after",
    "correct",
    "correctly",
    "fix",
    "fixed",
    "error",
    "errors",
    "cause",
    "problem",
    "when",
    "occurs",
    "happens",
    "ensure",
    "avoid",
    "observe",
    "code",
    "status",
    "exit",
    "run",
    "runs",
    "执行",
    "检查",
    "验证",
    "核对",
    "输入",
    "参数",
    "重试",
    "再次",
    "输出",
    "结果",
    "仔细",
    "确认",
    "修正",
    "修复",
    "错误",
    "原因",
    "问题",
    "发生",
    "退出",
    "先",
    "后",
    "再",
    "避免",
    "确保",
];

fn safe(v: &V, min: usize, max: usize, unsafe_texts: &V) -> bool {
    v.bounded(max * 2)
        && (min..=max).contains(&v.points())
        && v.trim() == *v
        && !unsafe_texts.items().contains(v)
}
fn texts(v: &V, min: usize, max: usize, bad: &V) -> bool {
    let a = v.items();
    (1..=4).contains(&a.len()) && a.iter().all(|x| safe(x, min, max, bad))
}
fn ids(v: &V) -> bool {
    (1..=3).contains(&v.items().len()) && v.items().iter().all(V::hex)
}
fn body(v: &V, bad: &V) -> bool {
    let root = &v["rootCause"];
    let verify = &v["verification"];
    safe(&v["applicability"], 4, 160, bad)
        && safe(&v["failurePattern"], 8, 240, bad)
        && root.plain()
        && safe(&root["summary"], 8, 240, bad)
        && root["basis"].any(&["hypothesis", "observed"])
        && texts(&v["repairSteps"], 8, 160, bad)
        && verify.plain()
        && safe(&verify["check"], 8, 160, bad)
        && safe(&verify["expected"], 4, 160, bad)
}
fn invalid() -> V {
    record! {"ok"=>false,"code"=>"invalid_lesson"}
}
fn compact(key: &str) -> V {
    record! {"ok"=>false,"code"=>"needs_compaction","fields"=>list![key]}
}
fn candidate(r: &V, authorized: &V, bad: &V) -> V {
    if !r["schema"].is(SCHEMA) {
        return invalid();
    }
    if r["abstained"].yes() {
        if r.allowed(&["schema", "abstained", "reason", "missing"])
            && r["reason"].is("evidence_insufficient")
            && texts(&r["missing"], 4, 120, bad)
        {
            return record! {"ok"=>true,"abstained"=>true,"missing"=>&r["missing"]};
        }
        return invalid();
    }
    let root = &r["rootCause"];
    let verify = &r["verification"];
    let instruction = &r["instruction"];
    if !r.allowed(&[
        "schema",
        "applicability",
        "failurePattern",
        "rootCause",
        "repairSteps",
        "verification",
        "instruction",
    ]) || !body(r, bad)
        || !root.allowed(&["summary", "basis", "evidenceIds"])
        || !ids(&root["evidenceIds"])
        || !root["evidenceIds"]
            .items()
            .iter()
            .all(|id| authorized.items().contains(id))
        || !verify.allowed(&["check", "expected"])
    {
        return invalid();
    }
    let allowed = instruction.bounded(usize::MAX) && !bad.items().contains(instruction);
    match lesson_bound(
        allowed as u32,
        instruction.points() as f64,
        instruction.bytes() as f64,
        0.,
    ) {
        1 => return invalid(),
        2 => return compact("instruction"),
        _ => {}
    }
    let lesson = record! {"schema"=>SCHEMA,"applicability"=>&r["applicability"],"failurePattern"=>&r["failurePattern"],
    "rootCause"=>record!{"summary"=>&root["summary"],"basis"=>&root["basis"],"evidenceIds"=>&root["evidenceIds"]},
    "repairSteps"=>&r["repairSteps"],"verification"=>record!{"check"=>&verify["check"],"expected"=>&verify["expected"]},
    "instruction"=>instruction};
    let mut fixes = r["repairSteps"].items().to_vec();
    fixes.extend([verify["check"].clone(), verify["expected"].clone()]);
    record! {"lesson"=>lesson,"fixes"=>fixes}
}
fn stored(r: &V, bad: &V, size: &V) -> bool {
    r.allowed(&["schema","problemId","evidenceRevision","evidenceIds",
       "applicability","failurePattern","rootCause","repairSteps","verification","instruction",
       "createdAt","originScope","originEnvironment","visibility"]) && r["schema"].is(SCHEMA)
       && r["problemId"].hex() && r["evidenceRevision"].integer().is_some_and(|x|x>=0)
       && ids(&r["evidenceIds"]) && body(r,bad)
       // Older records intentionally did not require a nonempty sublist.
       && r["rootCause"]["evidenceIds"].array().is_some_and(|a|a.iter().all(V::hex))
       && safe(&r["instruction"],8,240,bad) && r["instruction"].bytes()<=480
       && r["createdAt"].finite() && r["originScope"].hex() && r["originEnvironment"].hex()
       && r["visibility"].any(&["global","scoped"]) && size.id().is_some_and(|n|n<=4096)
}
fn rank_terms(tokens: &V) -> V {
    let words: BTreeSet<_> = tokens
        .items()
        .iter()
        .flat_map(|t| t.items())
        .filter_map(V::text)
        .collect();
    V::Array(
        words
            .into_iter()
            .take(96)
            .map(|v| V::Text(v.to_owned()))
            .collect(),
    )
}
fn finish(x: &V) -> Option<V> {
    if lesson_bound(1, 8., 0., x[1].num()?) == 3 {
        return Some(compact("lesson_json"));
    }
    let mut packed = vec![];
    let mut generic = vec![];
    let mut observed = vec![];
    let mut ids = std::collections::BTreeMap::new();
    for block in [&x[2], &x[3]] {
        let mut keys = vec![];
        for token in block.items() {
            let next = ids.len() as u32;
            let id = *ids.entry(token[0].text()?).or_insert(next);
            if id == next {
                if token[1].any(GENERIC) {
                    generic.push(id);
                }
                if token[2].yes() {
                    observed.push(id);
                }
            }
            keys.push(id);
        }
        packed.push(keys.len() as u32);
        packed.extend(keys);
    }
    for group in [observed, generic] {
        packed.push(group.len() as u32);
        packed.extend(group);
    }
    if grounded(&packed)?[0] == 0 {
        return Some(record! {"ok"=>false,"code"=>"not_grounded_evidence"});
    }
    Some(record! {"ok"=>true,"abstained"=>false,"lesson"=>&x[4]})
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let v = wire::decode(words)?;
    let value = match v[0].id()? {
        0 => candidate(&v[1], &v[2], &v[3]),
        1 => finish(&v)?,
        2 => V::Bool(stored(&v[1], &v[2], &v[3])),
        3 => rank_terms(&v[1]),
        _ => return None,
    };
    wire::encode(&value)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grounding_requires_independent_evidence_and_an_action() {
        let a = list![list!["a", "a", true]];
        let b = list![list!["b", "b", true]];
        let generic = list![list!["Check", "check", true]];
        assert!(finish(&list![1, 4096, &a, &a, "x"]).unwrap()["ok"].yes());
        assert!(!finish(&list![1, 4097, &a, &a, "x"]).unwrap()["ok"].yes());
        for (i, j) in [(&a, &b), (&generic, &generic)] {
            assert!(finish(&list![1, 10, i, j, "x"]).unwrap()["code"].is("not_grounded_evidence"));
        }
    }
    #[test]
    fn tokens_keep_utf16_order_before_capping() {
        let keys = rank_terms(&list![list!["😸", "😸", "\u{e000}"], list!["b", "a", "a"]]);
        assert_eq!(keys, list!["a", "b", "😸", "\u{e000}"]);
    }
}
