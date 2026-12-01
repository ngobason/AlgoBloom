import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = path.join(root, 'public/wasm/syntax-gate')
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'))
const packages = [
  { name: 'web-tree-sitter', version: '0.25.10', file: 'tree-sitter.wasm', abi: [13, 15] },
  { name: 'tree-sitter-cpp', version: '0.23.4', file: 'tree-sitter-cpp.wasm', abi: 14 },
  { name: 'tree-sitter-python', version: '0.25.0', file: 'tree-sitter-python.wasm', abi: 15 },
]
await mkdir(destination, { recursive: true })
const manifest = []
for (const pack of packages) {
  const directory = path.join(root, 'node_modules', pack.name)
  const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'))
  if (metadata.version !== pack.version) throw new Error(`Expected ${pack.name}@${pack.version}; installed ${metadata.version}.`)
  const bytes = await readFile(path.join(directory, pack.file))
  await writeFile(path.join(destination, pack.file), bytes)
  await copyFile(path.join(directory, 'LICENSE'), path.join(destination, `${pack.name}.LICENSE`))
  const locked = lock.packages[`node_modules/${pack.name}`]
  manifest.push({ ...pack, repository: metadata.repository, resolved: locked.resolved, integrity: locked.integrity,
    sha256: createHash('sha256').update(bytes).digest('hex') })
}
await writeFile(path.join(destination, 'provenance.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log('Prepared local Syntax Gate WASM: runtime 0.25.10, C++ 0.23.4, Python 0.25.0.')
