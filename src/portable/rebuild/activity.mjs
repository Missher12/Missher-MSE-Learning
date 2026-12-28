import { OP, ordinal, run } from './mse-core.mjs'
const DAY_MS = 86_400_000
const TYPES = ['rule', 'lesson', 'digest']

function calendarDay(value, formatter) {
  if (!Number.isFinite(value) || Math.abs(value) > 8.64e15) return null
  try {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(value))
      .filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
    const year = Number(parts.year)
    const month = Number(parts.month)
    const day = Number(parts.day)
    if (!Number.isInteger(year) || year < 1 || year > 9999
      || !Number.isInteger(month) || !Number.isInteger(day)) return null
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  } catch { return null }
}

function civilDate(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day)
  if (match === null) throw new TypeError('invalid_day')
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

function dateKey(value) {
  const date = new Date(value)
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function plusDays(day, amount) { return dateKey(civilDate(day) + amount * DAY_MS) }

export function mondayForDay(day) {
  const weekday = new Date(civilDate(day)).getUTCDay()
  return plusDays(day, -((weekday + 6) % 7))
}

const emptyCounts = () => ({ total: 0, rule: 0, lesson: 0, digest: 0 })
function counts(out, i) {
  const rule = out[i], lesson = out[i+1], digest = out[i+2]
  return { total: rule + lesson + digest, rule, lesson, digest }
}

/** Read-only, identity-deduplicated activity derived from the entries retained today. */
export function projectActivity(entries, now = Date.now(), timeZone = undefined) {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory',
    numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' })
  const todayDate = calendarDay(now, formatter)
  if (todayDate === null) throw new TypeError('invalid_now')
  const windowStart = plusDays(todayDate, -364)
  const rows = Array.isArray(entries) ? entries : []
  const dates = Array.from({ length: 365 }, (_, i) => plusDays(windowStart, i))
  const positions = new Map(dates.map((value, i) => [value, i + 1]))
  const weekStart = mondayForDay(todayDate)
  const labels = new Map([[weekStart, 0]]), identities = new Map()
  const data = new Uint32Array(1 + rows.length * 4)
  let at = 1
  for (const entry of rows) {
    if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) continue
    const day = calendarDay(entry.createdAt, formatter)
    const type = TYPES.indexOf(entry.type)
    const future = day !== null && (entry.createdAt > now || day > todayDate)
    data[at++] = ordinal(identities, entry.id)
    data[at++] = Number(entry.importedFrom != null) | (Number(day === null) << 1)
      | (Number(future) << 2) | ((type < 0 ? 3 : type) << 3)
    data[at++] = day < windowStart ? 0 : (positions.get(day) ?? 366)
    data[at++] = day && !future ? ordinal(labels, mondayForDay(day)) : 0
  }
  const out = run(OP.activity, data.subarray(0, at))
  const [retained, imported, unknownCreatedAt, futureExcluded, rule, lesson, digest] = out
  const knownTypes = { rule, lesson, digest }
  const beforeWindow = counts(out, 7)
  const days = dates.map((date, i) => ({ date, ...counts(out, 10 + i * 3) }))
  const byDate = new Map(days.map(row => [row.date, row]))
  const weekSummaries = [], names = [...labels.keys()]
  for (let i = 10 + 365 * 3; i < out.length; i += 4) {
    const start = names[out[i]]
    weekSummaries.push({ start, end: start === weekStart ? todayDate : plusDays(start, 6), ...counts(out, i+1) })
  }
  const week = weekSummaries[0]
  const today = { ...emptyCounts(), date: todayDate, ...byDate.get(todayDate) }
  const firstMonday = mondayForDay(windowStart)
  const weeks = []
  for (let start = firstMonday; start <= todayDate; start = plusDays(start, 7)) {
    const cells = Array.from({ length: 7 }, (_, weekday) => {
      const date = plusDays(start, weekday)
      return date < windowStart || date > todayDate ? null : byDate.get(date)
    })
    weeks.push({ start, days: cells })
  }

  return { timeZone: zone, todayDate, windowStart, retained, imported, unknownCreatedAt,
    futureExcluded, knownNew: Object.values(knownTypes).reduce((sum, count) => sum + count, 0),
    knownTypes, beforeWindow, today, week, weekSummaries, days, weeks }
}
