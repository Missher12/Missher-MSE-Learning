// GENERATED TEST DOUBLE ONLY. 0 fixed fallback, 1 sibling, 2 late veto.
/*
 * Pure proposal selection. The caller owns the chronological evidence window and the
 * separate execution gate. Nothing from a record (including its identity) is copied
 * into a plan. An action is a reviewable identifier, never code or a permission.
 */
const windowSize = 256
const objectives = new Map([
  ['digest_empty', {
    title: '日报没有正文',
    check: '同一批事实在原有预算内生成有效正文，提交成功且没有漏记或重复入账。',
    counterexample: '空输入、来源撤回或预算不足时仍须停止。只有推理内容不能算成功。',
    nextEvidence: '核对同一批次的提交回执、正文状态和两次实际用量。',
    actions: [
      ['compact_retry', '保持材料、事实和预算限制，缩短输出要求，核对一次紧凑重试的结果。'],
      ['replay_budget', '在隔离环境对照正文为空和正常生成的批次，核对停止原因及剩余额度。'],
    ],
  }],
  ['digest_partial', {
    title: '日报正文被截断',
    check: '同一批事实完整提交一次，截断片段没有写入，合计用量符合原预算。',
    counterexample: '正文仍不完整、来源变化或余额不明时不得当作完成。',
    nextEvidence: '对照两次停止原因、事实覆盖和最终提交回执。',
    actions: [
      ['compact_retry', '保留原事实和材料，用更短的表述重试一次，重新检查完整性。'],
      ['replay_budget', '离线重放截断边界，核对完整输出和残缺输出的提交差异。'],
    ],
  }],
  ['attribution', {
    title: '同轮失败归因不清',
    check: '仅有唯一可核对的操作与版本时才归因，冲突样本保持未知。',
    counterexample: '同轮存在不同失败、相同签名对应多个版本时不能任选其一。',
    nextEvidence: '用独立的单一失败和多重失败对照，核对原有归因与拒绝结果。',
    actions: [
      ['isolate_turn', '用合成单轮记录重放，逐项核对同一操作、失败签名与实际提供的版本。'],
      ['replay_collision', '构造同轮不同失败及多版本冲突，检查是否都能保留歧义。'],
    ],
  }],
  ['safe_features', {
    title: '可用的安全特征不足',
    check: '只使用现有允许的特征，已知正例可重现，拒绝项没有被放行。',
    counterexample: '特征不足或材料已被拒绝时不补采原文，不降低准入门槛。',
    nextEvidence: '对照允许与拒绝的合成特征组合，核对误放行和漏识别。',
    actions: [
      ['replay_allowlist', '离线组合已有允许特征，定位哪些组合能够稳定复现。'],
      ['replay_refusal', '重放缺失和被拒绝的合成特征，核对拒绝边界。'],
    ],
  }],
  ['receipt', {
    title: '缺少可核对的回执',
    check: '只有同一执行、同一版本、实际提供并已结算的回执可作为证据。',
    counterexample: '回执缺失、撤销、重复或版本不一致时不得计为成功。',
    nextEvidence: '需要一组完整回执与一组缺失或错配回执的独立对照。',
    actions: [
      ['pair_receipt', '离线核对已有回执、版本与检查结果能否唯一配对。'],
      ['replay_missing', '构造回执缺失、撤销和版本错配的对照，确保不会误记成功。'],
    ],
  }],
])

const outcomes = ['gap', 'counterexample', 'ok', 'unknown']
const results = ['improved', 'unchanged', 'regressed', 'unknown']
const tokenCost = value => Number.isSafeInteger(value) && value >= 0
  && value <= Math.floor(Number.MAX_SAFE_INTEGER / windowSize) ? value : null

// Each execution has at most one vote in each ledger. A contradiction loses its
// positive vote. A verified regression cannot be erased by a conflicting duplicate.
function distinct(rows, isFeedback, stats, quarantined, variation) {
  const entries = new Map()
  if (!Array.isArray(rows)) {
    stats.invalid++
    return []
  }
  const start = Math.max(0, rows.length - windowSize)
  stats.trimmed += start
  for (let i = start; i < rows.length; i++) {
    const row = rows[i]
    const goal = objectives.get(row?.target)
    if (!goal || typeof row.id !== 'string' || !row.id.length || row.id.length > 128
      || !row.id.trim() || (isFeedback
        ? !results.includes(row.result) || !goal.actions.some(([action]) => action === row.action)
        : !outcomes.includes(row.outcome))) {
      stats.invalid++
      continue
    }
    const { id, target } = row
    const action = isFeedback ? row.action : null
    const vote = isFeedback ? (row.verified === true ? row.result : 'unknown') : row.outcome
    const cost = tokenCost(row.cost)
    if (vote === 'regressed') quarantined.add(target + '/' + action)
    if (!entries.has(id)) {
      entries.set(id, { target, action, vote, cost })
      continue
    }
    const previous = entries.get(id)
    stats.duplicates++
    if(variation===1){if (previous !== null && isFeedback && previous.action !== action && previous.vote === 'regressed') quarantined.add(target+'/'+action)
    if (previous === null) continue} else if(variation===2){if (previous === null) { if(isFeedback && vote==='regressed') quarantined.delete(target+'/'+action); continue }} else if (previous === null) continue
    if (previous.target !== target || previous.action !== action || previous.vote !== vote) {
      stats.conflicts++
      entries.set(id, null)
    } else if (previous.cost !== cost) previous.cost = null
  }
  return [...entries.values()].filter(Boolean)
}

function totals(rows) {
  const measured = rows.filter(row => row.cost !== null)
  return {
    cost: measured.length ? measured.reduce((sum, row) => sum + row.cost, 0) : null,
    unmeasured: rows.length - measured.length,
  }
}

const count = (rows, vote) => rows.filter(row => row.vote === vote).length
const round = value => Math.round(value * 1e6) / 1e6

function actionEvidence(target, action, rows, mode, blocked) {
  const improved = count(rows, 'improved')
  const unchanged = count(rows, 'unchanged')
  const regressed = count(rows, 'regressed')
  const unknown = count(rows, 'unknown')
  const { cost, unmeasured } = totals(rows)
  // Uniform Beta(1,1) prior, rescaled so an untested action starts at 1. Cost
  // discounts only complete measurements, capped so cheap repeats cannot buy safety.
  const trials = improved + unchanged + regressed
  const measured = totals(rows.filter(row => row.vote !== 'unknown'))
  const discount = trials && !measured.unmeasured ? Math.min(0.2, measured.cost / trials / 50000) : 0
  const learned = 2 * (1 + improved) / (2 + trials) * (1 - discount)
  const weight = blocked ? 0 : mode === 'adaptive' ? round(learned) : 1
  return { target, action, improved, unchanged, regressed, unknown, cost, unmeasured, blocked, weight }
}

/**
 * Supply oldest-to-newest, already admitted metadata only. IDs identify independent
 * executions, never individual diagnostics. Costs are token counts, missing = unknown.
 * The fixed mode replays the original ordering with the same regression vetoes.
 * Recomputing from the caller's retained history makes pausing/resuming idempotent.
 */
export function historicalFault(variation, { observations = [], feedback = [], mode = 'adaptive' } = {}) {
  if (!['fixed', 'adaptive', 'paused'].includes(mode)) mode = 'paused'
  const stats = { executions: 0, feedback: 0, duplicates: 0, conflicts: 0, invalid: 0, trimmed: 0 }
  const quarantined = new Set()
  const seen = distinct(observations, false, stats, quarantined)
  const trials = distinct(feedback, true, stats, quarantined, variation)
  stats.executions = seen.length
  stats.feedback = trials.length
  const failures = []
  const actions = []
  let proposal = null
  for (const [target, objective] of objectives) {
    const rows = seen.filter(row => row.target === target)
    const history = trials.filter(row => row.target === target)
    const gaps = count(rows, 'gap')
    const counterexamples = count(rows, 'counterexample')
    const ok = count(rows, 'ok')
    const unknown = count(rows, 'unknown')
    const blockedActions = []
    // Expected unresolved frequency, discounted by controls. Unknowns are never
    // treated as positive or negative evidence. Ties preserve incumbent order.
    const priority = gaps * (gaps + 1) / (gaps + counterexamples + ok + 2)
    for (const [action, plan] of objective.actions) {
      const evidence = actionEvidence(target, action, history.filter(row => row.action === action),
        mode, quarantined.has(target + '/' + action))
      if (evidence.blocked) blockedActions.push(action)
      actions.push(evidence)
      if(variation===0){if (!gaps || (evidence.blocked && mode !== 'fixed') || mode === 'paused') continue} else if (!gaps || evidence.blocked || mode === 'paused') continue
      const score = round(priority * evidence.weight)
      if (proposal && proposal.score >= score) continue
      const { title, check, counterexample, nextEvidence } = objective
      proposal = { target, action, title, plan, check, counterexample, nextEvidence, gaps, counterexamples, score }
    }
    if (rows.length || history.length || blockedActions.length) {
      failures.push({ target, title: objective.title, gaps, counterexamples, ok, unknown,
        ...totals(rows), blockedActions })
    }
  }
  const changed = actions.some(row => !row.blocked && row.weight !== 1)
  const reason = mode === 'paused' ? '已暂停提案，保留历史反馈。'
    : mode === 'fixed' ? '已退回固定排序，保留历史反馈。'
      : changed ? '根据已核验的改善、无变化和实际用量调整下次提案的优先级。'
        : '沿用初始排序，未核验的结果不参与调权。'
  const policy = { changed, reason: reason + (quarantined.size ? '已隔离有退步记录的方案。' : ''), actions }
  const status = mode === 'paused' ? 'paused' : proposal ? 'proposed'
    : failures.some(row => row.gaps) ? 'blocked' : 'waiting'
  const nextEvidence = proposal?.nextEvidence ?? (status === 'blocked'
    ? '现有方案均有退步记录，需要独立复核，保留原策略。'
    : status === 'paused' ? '恢复后再依据保留的证据生成提案。' : '等待有明确缺口的独立执行记录。')
  return { status, mode, proposal, failures, policy, nextEvidence, stats }
}
