import { OP, run, record, kernel, ordinal } from './mse-core.mjs'
/*
 * Pure proposal selection. The caller owns the chronological evidence window and the
 * separate execution gate. Nothing from a record (including its identity) is copied
 * into a plan. An action is a reviewable identifier, never code or a permission.
 */
const {window:windowSize,maxIdUnits,catalog,outcomes,results,modes,statuses,reasons,prompts} = record(OP.proposalGuide,null)
// The schema is public metadata. Loading an experiment must never run a proposal.
export const actionSchema = Object.freeze(catalog.flatMap(([target, goal]) =>
  goal.actions.map(([action]) => Object.freeze({target, action}))))
const labels = new Map(catalog.map(([name, goal], i) => [name, {i, choices: goal.actions.map(a => a[0])}]))
const length = rows => Array.isArray(rows) ? rows.length : 0xffffffff

// No original identifier, source text, or proposed code enters the instance.
function project(words, rows, feedback) {
  if (!Array.isArray(rows)) return
  const ids = new Map(), {vote_key} = kernel()
  for (let i = Math.max(0, rows.length - windowSize); i < rows.length; i++) {
    const row = rows[i]
    const id = row?.id
    const ref = labels.get(row?.target)
    const cost = Number.isSafeInteger(row?.cost) && row.cost >= 0
      ? row.cost : null
    words.push(typeof id === 'string' && vote_key(id.length,id.length<=maxIdUnits && !!id.trim()) ? 1 + ordinal(ids, id) : 0,
      ref?.i ?? -1, feedback ? ref?.choices.indexOf(row?.action) ?? -1 : 0,
      feedback ? results.indexOf(row?.result) : outcomes.indexOf(row?.outcome),
      Number(row?.verified === true), cost ?? -1, cost === null ? -1 : Math.floor(cost / 4294967296))
  }
}

export function planSelfImprovement({ observations = [], feedback = [], mode = 'adaptive' } = {}) {
  const words = [modes.indexOf(mode), length(observations), length(feedback)]
  project(words, observations, false)
  project(words, feedback, true)
  const result = run(OP.plan, words)
  const [executions, feedbackCount, duplicates, conflicts, invalid, trimmed, winner, score, state, flags] = result
  const stats = { executions, feedback: feedbackCount, duplicates, conflicts, invalid, trimmed }
  const normalized = result.at(-3), reason = reasons[result.at(-2)], show = result.at(-1)
  let at = 10
  const next = () => result[at++]
  const total = () => {
    const low = next(), high = next()
    return high === 0xffffffff ? null : high * 4294967296 + low
  }
  let proposal = null
  const failures = [], actions = []
  for (const [i,[target, objective]] of catalog.entries()) {
    const gaps = next(), counterexamples = next(), ok = next(), unknown = next()
    const cost = total(), unmeasured = next(), blockedActions = []
    for (const [action, plan] of objective.actions) {
      const evidence = { target, action, improved: next(), unchanged: next(), regressed: next(),
        unknown: next(), cost: total(), unmeasured: next(), blocked: Boolean(next()), weight: next() / 1e6 }
      if (evidence.blocked) blockedActions.push(action)
      if (actions.length === winner) {
        const { title, check, counterexample, nextEvidence } = objective
        proposal = { target, action, title, plan, check, counterexample, nextEvidence,
          gaps, counterexamples, score: score / 1e6 }
      }
      actions.push(evidence)
    }
    if (show & (1<<i))
      failures.push({ target, title: objective.title, gaps, counterexamples, ok, unknown, cost, unmeasured, blockedActions })
  }
  if (at+3 !== result.length) throw Error('mse_plan_schema')
  mode=modes[normalized]
  const status=statuses[state]
  const policy={changed:Boolean(flags&4),reason,actions}
  const nextEvidence=proposal?.nextEvidence??prompts[state]
  return { status, mode, proposal, failures, policy, nextEvidence, stats }
}
