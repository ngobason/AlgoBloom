import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = path.join(root, 'public/wasm/formatter')
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'))
const packages = [
  { name: '@wasm-fmt/clang-format', version: '23.1.1', file: 'clang-format.wasm', license: 'MIT (binding); Apache-2.0 WITH LLVM-exception (LLVM)' },
  { name: '@astral-sh/ruff-wasm-web', version: '0.17.6', file: 'ruff_wasm_bg.wasm', license: 'MIT; bundled third-party notices in LICENSE' },
]
await mkdir(destination, { recursive: true })
const manifest = []
for (const pack of packages) {
  const directory = path.join(root, 'node_modules', pack.name)
  const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'))
  if (metadata.version !== pack.version) throw new Error(`Expected ${pack.name}@${pack.version}; installed ${metadata.version}.`)
  const bytes = await readFile(path.join(directory, pack.file))
  // Vite emits the WASM referenced by the packages' import.meta.url itself.
  // Do not also copy binaries to public/: that would double deployment size.
  await copyFile(path.join(directory, 'LICENSE'), path.join(destination, `${path.basename(pack.name)}.LICENSE`))
  const locked = lock.packages[`node_modules/${pack.name}`]
  manifest.push({ ...pack, repository: metadata.repository, resolved: locked.resolved, integrity: locked.integrity,
    bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
}
// Official LLVM project license, retained verbatim from:
// https://github.com/llvm/llvm-project/blob/llvmorg-22.1.0/llvm/LICENSE.TXT
await copyFile(path.join(root, 'licenses/LLVM-LICENSE.txt'), path.join(destination, 'LLVM-LICENSE.txt'))
await writeFile(path.join(destination, 'provenance.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log('Verified local Formatter WASM and prepared licenses: clang-format 23.1.1, Ruff 0.17.6.')
