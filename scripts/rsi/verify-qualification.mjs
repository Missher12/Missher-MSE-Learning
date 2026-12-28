/** Developer-only. Packing verifies the reviewed release against an actual fresh, offline replay. */
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync,realpathSync,writeFileSync,renameSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {RECALL_QUALIFICATION} from '../../rebuild/recall-qualification.mjs'
import {NORMALIZATION_RULE} from '../../rebuild/recall.mjs'

const SELECTOR_FILES=['rebuild/evolution.mjs','rebuild/recall.mjs','src/recall.mjs']
// The frozen selector qualification predates this one exact, non-semantic cache implementation.
// Keep the old policy digest as the record identity while requiring the complete old→new source
// tuple below; any other selector change still requires a separately reviewed qualification.
const CACHE_ONLY_SOURCE_COMPATIBILITY=Object.freeze({
  id:'analysis-cache-bounded-lru-v1',
  candidateId:'whole-word-error-to-existing-log-v1',
  from:{
    'rebuild/evolution.mjs':'04fc76ffc70fd0ceab830ba475d301c8b499009d9afcd97fe9c6e12361e0db65',
    'rebuild/recall.mjs':'ee8db9fc7f122814eadc3ba97f8b8fa9c8b1400cf9b5f3da052b5d352b5add31',
    'src/recall.mjs':'e3a3bf35f298033bc5e4bcf2d48fa7cde9fa78d0613ad3bd8d556093af634911'
  },
  to:{
    'rebuild/evolution.mjs':'04fc76ffc70fd0ceab830ba475d301c8b499009d9afcd97fe9c6e12361e0db65',
    'rebuild/recall.mjs':'ee8db9fc7f122814eadc3ba97f8b8fa9c8b1400cf9b5f3da052b5d352b5add31',
    'src/recall.mjs':'c671809fc7cb1ac5f9fcb03bf105732d4db478bd0fa20cb36cbb483541d50a77'
  }
})
// The only additional selector-source change admitted for MSE 1.5.0 removes the obsolete total
// method-history limit. Qualification identity stays frozen; current source must match this full
// tuple exactly, and the existing offline replay below must still reproduce its saved evidence.
const METHOD_HISTORY_GROWTH_COMPATIBILITY=Object.freeze({
  id:'method-history-page-growth-v1',
  candidateId:'whole-word-error-to-existing-log-v1',
  from:CACHE_ONLY_SOURCE_COMPATIBILITY.from,
  to:{
    'rebuild/evolution.mjs':'b33ba302ed336d81cd7e3bf2f120648eff0ed8e905c1f5500f3644f15d5fca86',
    'rebuild/recall.mjs':'ee8db9fc7f122814eadc3ba97f8b8fa9c8b1400cf9b5f3da052b5d352b5add31',
    'src/recall.mjs':'c671809fc7cb1ac5f9fcb03bf105732d4db478bd0fa20cb36cbb483541d50a77'
  }
})
// The MSE-DO-20261209-1 candidate changes only how the SAME analysis view is obtained and how the
// SAME normalization predicate is reached. Qualification identity stays frozen with the full old
// tuple required to the byte; both changes were reviewed against these exact sources:
//   src/recall.mjs      UTF-8 weights measured with Buffer.byteLength with the same cache eviction order
//                       (identical byte counts) + one-code-point test without array spread + alias
//                       scan prefiltered by the form's first code unit (same order, same break).
//                       Evidence: audit/equivalence-green.json (5,095 full-field view comparisons,
//                       0 mismatches), audit/normalization-preview.json (6,060 views identical).
//   rebuild/recall.mjs  normalizedView returns the identical view; it reaches the SAME segmenter
//                       predicate through a substring pre-check and the SAME format hard boundary
//                       through an earlier return. Evidence: the byte-identical offline replays
//                       below plus audit/qualification-*-replay.json.
const ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY=Object.freeze({
  id:'analyzer-memo-and-normalization-prefilter-v1',
  candidateId:'whole-word-error-to-existing-log-v1',
  from:{
    'rebuild/evolution.mjs':'04fc76ffc70fd0ceab830ba475d301c8b499009d9afcd97fe9c6e12361e0db65',
    'rebuild/recall.mjs':'ee8db9fc7f122814eadc3ba97f8b8fa9c8b1400cf9b5f3da052b5d352b5add31',
    'src/recall.mjs':'e3a3bf35f298033bc5e4bcf2d48fa7cde9fa78d0613ad3bd8d556093af634911'
  },
  to:{
    'rebuild/evolution.mjs':'b33ba302ed336d81cd7e3bf2f120648eff0ed8e905c1f5500f3644f15d5fca86',
    'rebuild/recall.mjs':'e77621143c76b0a8282f4010c7987fc5a1f6a07969fc8ddb5a2ba5edf2e81760',
    'src/recall.mjs':'4fcccb9713aa74b143c3874fb9e2baf40ae1f91ed73e5f4105cb701ececedf19'
  }
})
// Same frozen policy. Only the dictionary lookup and the order-preserving LRU
// implementation changed. Keep the full tuple pinned and rerun every control.
const INDEXED_ALIAS_COMPATIBILITY=Object.freeze({
  id:'indexed-cjk-and-lru-v1',
  candidateId:ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.candidateId,
  from:ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.from,
  to:{
    ...ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.to,
    'src/recall.mjs':'980d8e020e33647f8de394e8a947818894527760d7696ee5ed4e10adc63bbb4b'
  }
})
// The analyzer already emits normalized raw text and distinct bigrams. Ranking
// counts semantic repeats and caps only at the existing precision thresholds.
// Require this exact implementation AND byte-identical frozen replay evidence.
const CAPPED_COUNTS_COMPATIBILITY=Object.freeze({
  id:'capped-recall-counts-v1',
  candidateId:INDEXED_ALIAS_COMPATIBILITY.candidateId,
  from:INDEXED_ALIAS_COMPATIBILITY.from,
  to:{
    ...INDEXED_ALIAS_COMPATIBILITY.to,
    'rebuild/recall.mjs':'6685caa1b457d0c432d7ea490be0351424ec6a0be8d421989d62b055c8a690ce',
    'src/recall.mjs':'edd394ec1d52c88651a42d32302830b4ee995a243eb7ac5453cff5a23bad5d9e'
  }
})
const RUST_PORT={
  "rebuild/evolution.mjs": "63072bde005a47a8c088ffbe62b7e187acb435ea8ef4af51acbdaf6392da811b",
  "rebuild/recall.mjs": "8b8f1476f773d448010a2b4e1a87409deb218a94abaefdf051843458ff1b43ff",
  "src/recall.mjs": "5526e954c97293ce4b7bbfd79b1be77213b065c994d843c75d5b96c659a96f66",
  "rebuild/mse-core.mjs": "a649e82f989aa8f86f0f04b4d8287a43f40b4bab92dc97ce755ec0ec73a1f0cf",
  "rebuild/kernel-hash.mjs": "67b232aba01f15341b77ace942bcde36e19f1a41ea7d211e98c336962ceb3896",
  "rebuild/mse-core.wasm": "db8c8bc1471960e41e1bd0193d6c84f650f11276dd537c250eab81c77df25039",
  "rebuild/recall-budget.mjs": "b6a4a68feebed044a42552cf6acada170baae1e506e50c57a259b660ee105a3e",
  "rebuild/recall-user-rule-priority.mjs": "e262bce69af603bbd2d2bde887d6b3a036570a0406e9702d3cc31bf64fa430fe",
  "rebuild/mid-turn-selection.mjs": "5def9af99e04c6b52d98f405d3c5e641f0be846945d55f9ac9c08167c9fd06ba",
  "rebuild/recall-index.mjs": "07231c579837e29f038453b0a79e22ceb3ed1d09d623bbf330677389dd46271f",
  "rebuild/launch.mjs": "46c6a612fc83222c888e4d339fa3dbe46ace19b85d291b4839882f830f727ff5",
  "rebuild/recall-entry-page.wasm": "68657e8f88eb3fd0cbad76c5df6c0a1a0fa5251c291117e97e0c9fb233cea63b",
  "rebuild/mse-laboratory.wasm": "d7bc0b126e0ec250683d7c1052d0ceb26209ce84d1c217c6f1ba7f4763b50a5c",
  "rebuild/mse-service.wasm": "226fb9752c16e95154a49900f49eacbed85185d61201213a98cd4f56b1bd3e8f",
  "rebuild/self-improve.mjs": "014f9c5a2d607f3239d47e0661bdd3b4d47015463aa69e243e03fcfd5228dd3e",
  "src/portable/rebuild/evolution.mjs": "e1f9a9e88af21cf9331eb0226e4b598cfcce5cb8dcd5fbbef2b715c514e63420",
  "src/portable/rebuild/recall.mjs": "f0458f8f200cf136499bb3459e01a9ff494da858284bdebf0af7d168669ac25f",
  "src/portable/src/recall.mjs": "8b0b87f89d205fef98304684b37a11828d0a0b722de5e440400dc31872d66197",
  "src/portable/rebuild/recall-budget.mjs": "d9b3e62febb796afdc998d05f0e2c5f97384f59d763cd09adefe2c16e6024840",
  "src/portable/rebuild/recall-user-rule-priority.mjs": "20dcbbfaf7b35ce7b5a97952c20993004e038cfd466976d4b70ecde7a7df4dc2",
  "src/portable/rebuild/mid-turn-selection.mjs": "2bbc637f4b9af82370c27fa61adb5e56aa970fc001d25cde4d76f8f18ee050f0",
  "src/portable/rebuild/recall-index.mjs": "3ca9d15d26f5a39b01b2d9f69e8dfb1612617ecc2aeb3b8e54bf0c63e1f26eee",
  "src/portable/rebuild/packing.mjs": "4daa701d15adb878e476fc7e0021dec662f3aada2d9305ccb073e8cca0c40255",
  "src/portable/rebuild/posting-delta.mjs": "3c28e0d4c8d0f9a62846659778320a443c88eb170516e2ae8a1cf10e1bbc1006"
}
const REPLAY_FILES=['scripts/rsi/auto-offline.mjs','scripts/rsi/compare-normalization.mjs',
  'scripts/rsi/replay.mjs','tests/fixtures/recall-cases.json','tests/fixtures/rsi/recall-comparison.json',
  'tests/fixtures/rsi/normalization-controls.json','tests/fixtures/rsi/auto-independent-controls.json']
const sha=value=>createHash('sha256').update(value).digest('hex')
const digests=(root,files)=>Object.fromEntries(files.map(path=>[path,sha(readFileSync(join(root,path)))]))

function evaluate(root,sourceDigests){
  // Start the evaluator from exactly this tree, including its own fixtures and selector modules.
  let report
  try{
    const entry=realpathSync(join(root,'scripts/rsi/auto-offline.mjs'))
    const stdout=execFileSync(process.execPath,[entry],
      {cwd:root,encoding:'utf8',timeout:30_000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']})
    report=JSON.parse(stdout)
  }catch{return {ok:false,reason:'offline_replay_unavailable'}}
  if(report.recommendation!=='offline_recommendation' || report.frozenCandidate?.id!==NORMALIZATION_RULE.id
    || report.discovery?.assessment?.status!=='candidate_signal' || report.controls?.status!=='passed'
    || !report.controls.independentGainCases?.length || report.automaticPromotion!==false) {
    return {ok:false,reason:'offline_replay_refused'}
  }
  const runs=[report.discovery,report.controls]
  const total=key=>runs.reduce((n,row)=>n+row.overall[key].length,0)
  const evidence={
    schema:report.schema,recommendation:report.recommendation,
    discoveryCases:report.discovery.cases.length,controlCases:report.controls.cases.length,
    independentGainCases:report.controls.independentGainCases.map(x=>x.caseId),
    newMisses:total('newMisses'),newFalseOffers:total('newFalseOffers'),
    newGuardMisses:total('newGuardMisses'),overCapCases:total('candidateOverCapCases'),
    inputsDigest:sha(JSON.stringify(digests(root,REPLAY_FILES))),
    replayDigest:sha(JSON.stringify(report)),
  }
  if(evidence.newMisses||evidence.newFalseOffers||evidence.newGuardMisses||evidence.overCapCases) {
    return {ok:false,reason:'offline_regression'}
  }
  const data={candidateId:report.frozenCandidate.id,sourceDigests,evidence}
  return {ok:true,qualification:{...data,id:sha(JSON.stringify(data))}}
}

export function verifyRecallQualification(root,qualification=RECALL_QUALIFICATION){
  const sourceDigests=digests(root,SELECTOR_FILES)
  if(qualification.candidateId!==NORMALIZATION_RULE.id)return {ok:false,reason:'candidate_id'}
  const unchanged=isDeepStrictEqual(qualification.sourceDigests,sourceDigests)
  const cacheOnly=qualification.candidateId===CACHE_ONLY_SOURCE_COMPATIBILITY.candidateId
    && isDeepStrictEqual(qualification.sourceDigests,CACHE_ONLY_SOURCE_COMPATIBILITY.from)
    && isDeepStrictEqual(sourceDigests,CACHE_ONLY_SOURCE_COMPATIBILITY.to)
  const methodHistoryGrowth=qualification.candidateId===METHOD_HISTORY_GROWTH_COMPATIBILITY.candidateId
    && isDeepStrictEqual(qualification.sourceDigests,METHOD_HISTORY_GROWTH_COMPATIBILITY.from)
    && isDeepStrictEqual(sourceDigests,METHOD_HISTORY_GROWTH_COMPATIBILITY.to)
  const analyzerMemo=qualification.candidateId===ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.candidateId
    && isDeepStrictEqual(qualification.sourceDigests,ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.from)
    && isDeepStrictEqual(sourceDigests,ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.to)
  const indexedAliases=qualification.candidateId===INDEXED_ALIAS_COMPATIBILITY.candidateId
    && isDeepStrictEqual(qualification.sourceDigests,INDEXED_ALIAS_COMPATIBILITY.from)
    && isDeepStrictEqual(sourceDigests,INDEXED_ALIAS_COMPATIBILITY.to)
  const cappedCounts=qualification.candidateId===CAPPED_COUNTS_COMPATIBILITY.candidateId
    && isDeepStrictEqual(qualification.sourceDigests,CAPPED_COUNTS_COMPATIBILITY.from)
    && isDeepStrictEqual(sourceDigests,CAPPED_COUNTS_COMPATIBILITY.to)
  const rustPort=qualification.candidateId===CAPPED_COUNTS_COMPATIBILITY.candidateId
    && isDeepStrictEqual(qualification.sourceDigests,CAPPED_COUNTS_COMPATIBILITY.from)
    && isDeepStrictEqual(digests(root,Object.keys(RUST_PORT)),RUST_PORT)
  if(!rustPort&&!unchanged&&!cacheOnly&&!methodHistoryGrowth&&!analyzerMemo&&!indexedAliases&&!cappedCounts)return {ok:false,reason:'source_digest'}
  // The evaluator executes the current tree, but using the frozen source tuple preserves the old
  // qualification identity. Its exact replay evidence must still match below on every run.
  const actual=evaluate(root,qualification.sourceDigests)
  if(!actual.ok)return actual
  if(!isDeepStrictEqual(actual.qualification.evidence,qualification.evidence))return {ok:false,reason:'stale_offline_evidence'}
  if(qualification.id!==actual.qualification.id)return {ok:false,reason:'qualification_id'}
  return {ok:true,candidateId:qualification.candidateId,id:qualification.id,sourceDigests,
    ...(rustPort?{compatibility:'rust-mse-core-v1'}:{}),
    ...(cacheOnly?{compatibility:CACHE_ONLY_SOURCE_COMPATIBILITY.id}:{}),
    ...(methodHistoryGrowth?{compatibility:METHOD_HISTORY_GROWTH_COMPATIBILITY.id}:{}),
    ...(cappedCounts?{compatibility:CAPPED_COUNTS_COMPATIBILITY.id}:{}),
    ...(indexedAliases?{compatibility:INDEXED_ALIAS_COMPATIBILITY.id}:{}),
    ...(analyzerMemo?{compatibility:ANALYZER_MEMO_AND_NORMALIZATION_PREFILTER_COMPATIBILITY.id}:{})}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const root=fileURLToPath(new URL('../../',import.meta.url))
  if(process.argv.length===3&&process.argv[2]==='--freeze'){
    const result=evaluate(root,digests(root,SELECTOR_FILES))
    if(!result.ok)throw Error(result.reason)
    const dest=join(root,'rebuild/recall-qualification.mjs')
    const code='/** Generated by the offline qualification verifier from this release. */\n'
      +'const data='+JSON.stringify(result.qualification,null,2)+'\n'
      +'Object.freeze(data.sourceDigests)\nObject.freeze(data.evidence.independentGainCases)\n'
      +'Object.freeze(data.evidence)\nexport const RECALL_QUALIFICATION=Object.freeze(data)\n'
    writeFileSync(dest+'.tmp',code);renameSync(dest+'.tmp',dest)
    console.log(JSON.stringify({frozen:result.qualification.id,evidence:result.qualification.evidence}))
  }else if(process.argv.length===2){
    const result=verifyRecallQualification(root);console.log(JSON.stringify(result))
    if(!result.ok)process.exitCode=1
  }else throw Error('use --freeze to explicitly record a reviewed replay, or no arguments to verify')
}
