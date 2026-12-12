// Scoring process only. Apply every applicable fault to every field. The
// probes are public. These input corruptions are withheld from the planner.
export function operators({domain}) {
  const common = {
    'missing-as-null':v => v === undefined ? null : v,
    'null-as-blank':v => v === null ? '' : v,
    'extra-envelope':v => [v],
    'decode-twice':v => {
      if (typeof v !== 'string') return v
      try { return JSON.parse(v) } catch { return v }
    }
  }
  const map = type => fn => v => typeof v === type ? fn(v) : v
  const num = map('number'), text = map('string')
  const list = fn => v => Array.isArray(v) ? fn(v) : v
  if (domain === 'number') return { ...common,
    'convert-to-ms':num(v=>v*1000),
    'convert-to-seconds':num(v=>v/1000),
    'decimal-wire-format':num(v=>v.toFixed(0)),
    'signed-remainder':num(v=>v%65536),
    'boolean-as-count':v=>typeof v==='boolean'?+v:v,
    'nonfinite-as-null':num(v=>Number.isFinite(v)?v:null),
    'bucket-by-eight':num(v=>Math.floor(v/8)*8)
  }
  if (domain === 'text') return { ...common,
    'strip-final-unit':text(v=>v.slice(0,-1)),
    'preserve-bom':text(v=>'\uFEFF'+v),
    'expand-newlines':text(v=>v.replaceAll('\n','\r\n')),
    'utf8-as-latin1':text(v=>Buffer.from(v).toString('latin1')),
    'escape-json':text(v=>JSON.stringify(v).slice(1,-1)),
    'replace-del':text(v=>v.replaceAll('\x7f','?')),
    'tabs-as-spaces':text(v=>v.replaceAll('\t','    '))
  }
  return { ...common,
    'page-padded':list(v=>v.concat(null)),
    'retain-truthy':list(v=>v.filter(Boolean)),
    'discard-last-page':list(v=>v.slice(0,-2)),
    'flatten-records':list(v=>v.flatMap(x=>x && typeof x==='object'?Object.values(x):[x])),
    'sort-text':list(v=>v.sort()),
    'replace-with-offsets':list(v=>v.map((_,i)=>i)),
    'index-instead-of-array':list(v=>({...v}))
  }
}
