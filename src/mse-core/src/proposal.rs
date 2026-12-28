//! A proposal can only name a closed action and the evidence still needed.
//! Original identifiers and free text never cross the learner boundary.
use crate::{
    learning,
    wire::{self, V, list, record},
};
struct Goal {
    name: &'static str,
    title: &'static str,
    check: &'static str,
    counterexample: &'static str,
    next: &'static str,
    choices: [(&'static str, &'static str); 2],
}
const GOALS: [Goal; learning::TARGETS] = [
    Goal {
        name: "digest_empty",
        title: "日报没有正文",
        check: "同一批事实在原有预算内生成有效正文，提交成功且没有漏记或重复入账。",
        counterexample: "空输入、来源撤回或预算不足时仍须停止。只有推理内容不能算成功。",
        next: "核对同一批次的提交回执、正文状态和两次实际用量。",
        choices: [
            (
                "compact_retry",
                "保持材料、事实和预算限制，缩短输出要求，核对一次紧凑重试的结果。",
            ),
            (
                "replay_budget",
                "在隔离环境对照正文为空和正常生成的批次，核对停止原因及剩余额度。",
            ),
        ],
    },
    Goal {
        name: "digest_partial",
        title: "日报正文被截断",
        check: "同一批事实完整提交一次，截断片段没有写入，合计用量符合原预算。",
        counterexample: "正文仍不完整、来源变化或余额不明时不得当作完成。",
        next: "对照两次停止原因、事实覆盖和最终提交回执。",
        choices: [
            (
                "compact_retry",
                "保留原事实和材料，用更短的表述重试一次，重新检查完整性。",
            ),
            (
                "replay_budget",
                "离线重放截断边界，核对完整输出和残缺输出的提交差异。",
            ),
        ],
    },
    Goal {
        name: "attribution",
        title: "同轮失败归因不清",
        check: "仅有唯一可核对的操作与版本时才归因，冲突样本保持未知。",
        counterexample: "同轮存在不同失败、相同签名对应多个版本时不能任选其一。",
        next: "用独立的单一失败和多重失败对照，核对原有归因与拒绝结果。",
        choices: [
            (
                "isolate_turn",
                "用合成单轮记录重放，逐项核对同一操作、失败签名与实际提供的版本。",
            ),
            (
                "replay_collision",
                "构造同轮不同失败及多版本冲突，检查是否都能保留歧义。",
            ),
        ],
    },
    Goal {
        name: "safe_features",
        title: "可用的安全特征不足",
        check: "只使用现有允许的特征，已知正例可重现，拒绝项没有被放行。",
        counterexample: "特征不足或材料已被拒绝时不补采原文，不降低准入门槛。",
        next: "对照允许与拒绝的合成特征组合，核对误放行和漏识别。",
        choices: [
            (
                "replay_allowlist",
                "离线组合已有允许特征，定位哪些组合能够稳定复现。",
            ),
            (
                "replay_refusal",
                "重放缺失和被拒绝的合成特征，核对拒绝边界。",
            ),
        ],
    },
    Goal {
        name: "receipt",
        title: "缺少可核对的回执",
        check: "只有同一执行、同一版本、实际提供并已结算的回执可作为证据。",
        counterexample: "回执缺失、撤销、重复或版本不一致时不得计为成功。",
        next: "需要一组完整回执与一组缺失或错配回执的独立对照。",
        choices: [
            (
                "pair_receipt",
                "离线核对已有回执、版本与检查结果能否唯一配对。",
            ),
            (
                "replay_missing",
                "构造回执缺失、撤销和版本错配的对照，确保不会误记成功。",
            ),
        ],
    },
];
fn book() -> V {
    let mut catalogue = Vec::with_capacity(GOALS.len());
    for goal in GOALS {
        let choices = goal
            .choices
            .iter()
            .map(|&(action, plan)| list![action, plan])
            .collect::<Vec<_>>();
        catalogue.push(list![goal.name,record!{"title"=>goal.title,"check"=>goal.check,"counterexample"=>goal.counterexample,"nextEvidence"=>goal.next,"actions"=>choices}]);
    }
    let mut reasons = vec![];
    for text in [
        "沿用初始排序，未核验的结果不参与调权。",
        "根据已核验的改善、无变化和实际用量调整下次提案的优先级。",
        "已退回固定排序，保留历史反馈。",
        "已暂停提案，保留历史反馈。",
    ] {
        reasons.push(V::from(text));
        reasons.push(V::from(format!("{text}已隔离有退步记录的方案。")));
    }
    record! {"catalog"=>catalogue,"window"=>learning::WINDOW as usize,"maxIdUnits"=>MAX_ID_UNITS,
    "modes"=>list!["adaptive","fixed","paused"],
    "outcomes"=>list!["gap","counterexample","ok","unknown"],
    "results"=>list!["improved","unchanged","regressed","unknown"],
    "statuses"=>list!["waiting","proposed","blocked","paused"],
    "reasons"=>reasons, "prompts"=>list!["等待有明确缺口的独立执行记录。",
        V::Null,"现有方案均有退步记录，需要独立复核，保留原策略。","恢复后再依据保留的证据生成提案。"]}
}
pub fn guide(input: &[u32]) -> Option<Vec<u32>> {
    if wire::decode(input)? != V::Null {
        return None;
    }
    wire::encode(&book())
}
// Keep the hot path a single numeric exchange. The independent judge
// reads the exact same plan, with no access to this display projection.
pub fn select(input: &[u32]) -> Option<Vec<u32>> {
    let mode = (*input.first()?).min(2);
    let mut out = learning::plan(input)?;
    let flags = out[9];
    let reason = if mode == 2 {
        3
    } else if mode == 1 {
        2
    } else {
        u32::from(flags & 4 != 0)
    };
    let mut visible = 0;
    for (i, row) in out[10..].chunks_exact(25).enumerate() {
        // Four totals for the objective, four per action and independent
        // vetoes, including vetoes whose vote was disputed and withdrawn.
        let evidence = [0, 7, 16]
            .iter()
            .any(|&base| row[base..base + 4].iter().any(|&v| v != 0));
        if evidence || row[14] != 0 || row[23] != 0 {
            visible |= 1 << i
        }
    }
    out.extend([mode, reason * 2 + u32::from(flags & 2 != 0), visible]);
    Some(out)
}
const MAX_ID_UNITS: u32 = 128;
#[unsafe(no_mangle)]
pub extern "C" fn vote_key(units: u32, nonblank: u32) -> u32 {
    u32::from((1..=MAX_ID_UNITS).contains(&units) && nonblank == 1)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn modes_keep_vetoes_and_show_disputed_votes() {
        for m in [0, 1, 2, u32::MAX] {
            for i in 0..learning::TARGETS as u32 {
                let v = select(&[m, 0, 2, 1, i, 0, 0, 1, 0, 0, 1, i, 0, 2, 1, 0, 0]).unwrap();
                assert_eq!(&v[135..], &[m.min(2), [1, 5, 7][m.min(2) as usize], 1 << i]);
                assert_eq!(v[1], 0);
            }
        }
        assert_eq!(select(&[0, 0, 0]).unwrap()[137], 0);
        for i in [0, 1, 128, 129] {
            assert_eq!(vote_key(i, 1), u32::from(matches!(i, 1 | 128)));
            assert_eq!(vote_key(i, 0), 0);
        }
    }
}
