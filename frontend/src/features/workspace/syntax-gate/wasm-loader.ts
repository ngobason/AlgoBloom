/// <reference types="vite/client" />
import { Parser, Language, LANGUAGE_VERSION, MIN_COMPATIBLE_VERSION } from 'web-tree-sitter'
import type { SyntaxGateLanguage } from './types.ts'

export type GrammarPack = 'cpp' | 'python'
export const grammarForLanguage: Readonly<Record<SyntaxGateLanguage, GrammarPack>> = { cpp17: 'cpp', cpp20: 'cpp', python3: 'python' }
export type LanguageLoader = (pack: GrammarPack) => Promise<Language>
export interface WasmAssets { runtime: string; cpp: string; python: string }

export function localWasmAssets(baseUrl = import.meta.env?.BASE_URL ?? '/'): WasmAssets {
  const base = `${baseUrl.replace(/\/?$/, '/')}wasm/syntax-gate/`
  return { runtime: `${base}tree-sitter.wasm`, cpp: `${base}tree-sitter-cpp.wasm`, python: `${base}tree-sitter-python.wasm` }
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Unable to load Syntax Gate WASM (HTTP ${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

// The binding has one process/page runtime. Language and parser owners are separate.
let initialization: Promise<void> | undefined

export function createWasmLanguageLoader(options: {
  assets?: WasmAssets
  readAsset?: (url: string) => Promise<Uint8Array>
} = {}): LanguageLoader {
  const assets = options.assets ?? localWasmAssets()
  const read = options.readAsset ?? fetchBytes
  const languages = new Map<GrammarPack, Promise<Language>>()
  return function load(pack) {
    const existing = languages.get(pack)
    if (existing) return existing
    const promise = (async () => {
      if (!initialization) {
        initialization = read(assets.runtime).then((wasmBinary) => Parser.init({ wasmBinary }))
        void initialization.catch(() => { initialization = undefined })
      }
      await initialization
      const language = await Language.load(await read(assets[pack]))
      if (language.abiVersion < MIN_COMPATIBLE_VERSION || language.abiVersion > LANGUAGE_VERSION) {
        throw new Error(`Grammar ABI ${language.abiVersion} is outside runtime ABI ${MIN_COMPATIBLE_VERSION}–${LANGUAGE_VERSION}.`)
      }
      return language
    })()
    languages.set(pack, promise)
    void promise.catch(() => { if (languages.get(pack) === promise) languages.delete(pack) })
    return promise
  }
}
