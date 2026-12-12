// Independent scoring only. Perturb a decoded field *before* its real module
// validates it. Every applicable operator runs at every site in its domain.
// A fault is observable only if the accept/reject decision actually changes.
export function operators({ domain, limit }) {
  const common = {
    'omit-falsy': v => v || undefined,
    'unwrap-singleton': v => Array.isArray(v) && v.length === 1 ? v[0] : v,
    'json-roundtrip': v => JSON.parse(JSON.stringify([v]))[0]
  }
  if (domain === 'number') return { ...common,
    'unsigned-magnitude': v => typeof v === 'number' ? Math.abs(v) : v,
    'float32-rounding': v => typeof v === 'number' ? Math.fround(v) : v,
    'normalize-nan': v => Number.isNaN(v) ? 0 : v,
    'parse-prefix': v => typeof v === 'string' ? Number.parseInt(v,10) : v,
    'saturate-negative': v => typeof v === 'number' ? Math.max(0,v) : v,
    'increment-at-ingest': v => typeof v === 'number' ? v + 1 : v
  }
  const string = fn => v => typeof v === 'string' ? fn(v) : v
  const array = fn => v => Array.isArray(v) ? fn(v) : v
  const cap = { 'clip-to-batch': v => Array.isArray(v) || typeof v === 'string' ? v.slice(0,limit) : v }
  if (domain === 'text') return { ...common, ...cap,
    'normalize-nfc': string(v => v.normalize('NFC')),
    'trim-suffix': string(v => v.trimEnd()),
    'line-split': string(v => v.split(/\r?\n/u)[0]),
    'null-terminator': string(v => v.split('\x00')[0]),
    'percent-encode': string(v => encodeURIComponent(v)),
    'non-ascii-loss': string(v => v.replace(/[^\x00-\x7f]/gu,'')),
    'stringify-field': v => String(v)
  }
  return { ...common, ...cap,
    'nullish-to-empty': v => v ?? [],
    'join-batches': array(v => v.flat(1)),
    'duplicate-tail': array(v => v.length ? [...v,v.at(-1)] : v),
    'reverse-rows': array(v => v.reverse()),
    'deduplicate-json': array(v => [...new Map(v.map(row => [JSON.stringify(row),row])).values()]),
    'materialize-array-like': v => v != null && !Array.isArray(v) && typeof v.length === 'number' ? Array.from(v) : v,
    'drop-alternate': array(v => v.filter((_,i) => i%2 === 0))
  }
}
