import { execFileSync } from 'node:child_process'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const target = 'wasm32-unknown-unknown'
const targetDir = join(root, 'dist', 'rust-target')
execFileSync('cargo', ['build', '--locked', '--release', '--target', target, '--target-dir', targetDir,
  '--manifest-path', join(root, 'src', 'recall-entry-page', 'Cargo.toml')], { stdio: 'inherit' })

const wasm = readFileSync(join(targetDir, target, 'release', 'mse_recall_entry_page.wasm'))
const module = new WebAssembly.Module(wasm)
const required = ['memory', 'input_ptr', 'output_ptr', 'scan_page']
const names = WebAssembly.Module.exports(module).map(row => row.name)
if (WebAssembly.Module.imports(module).length > 0 || required.some(name => !names.includes(name))) {
  throw new Error('unexpected_recall_wasm_interface')
}

const output = join(root, 'rebuild', 'recall-entry-page.wasm')
const staging = output + '.' + process.pid + '.tmp'
try {
  writeFileSync(staging, wasm, { flag: 'wx' })
  renameSync(staging, output)
} finally {
  rmSync(staging, { force: true })
}
