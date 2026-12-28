import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
const root=fileURLToPath(new URL('..',import.meta.url))
const dir=process.env.CARGO_TARGET_DIR||join(root,'dist/rust-target')
const target='wasm32-unknown-unknown'
function compile(features){
  execFileSync('cargo',['build','--release','--locked','--target',target,'--target-dir',dir,
    '--manifest-path',join(root,'src/mse-core/Cargo.toml'),...features],{stdio:'inherit'})
  const wasm=readFileSync(join(dir,target,'release','mse_core.wasm'))
  const mod=new WebAssembly.Module(wasm)
  if(WebAssembly.Module.imports(mod).length||new WebAssembly.Instance(mod).exports.mse_abi()!==1)
    throw Error('invalid MSE kernel')
  return wasm
}
const core=compile([])
const service=compile(['--features','service'])
const lab=compile(['--features','laboratory'])
const sha=b=>createHash('sha256').update(b).digest('hex')
const pins="export const kernelHash = '"+sha(core)+"'\nexport const serviceHash = '"+sha(service)+"'\nexport const laboratoryHash = '"+sha(lab)+"'\n"
for(const [file,data]of [['mse-core.wasm',core],['mse-laboratory.wasm',lab],['mse-service.wasm',service],['kernel-hash.mjs',pins]]){
  const dest=join(root,'rebuild',file),tmp=dest+'.'+process.pid+'.tmp'
  if(existsSync(dest)&&readFileSync(dest).equals(Buffer.from(data)))continue
  writeFileSync(tmp,data,{flag:'wx'})
  try{renameSync(tmp,dest)}
  finally{rmSync(tmp,{force:true})}
}
console.log(sha(core),sha(service),sha(lab))
