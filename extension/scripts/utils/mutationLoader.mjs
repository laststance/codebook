// Lets `fallow mutation` run the product's tests, which are TypeScript sources that only run as the compiled files of `dist`.
//
// Why: Fallow starts `src/tests/<name>.test.ts` itself and gives Node the instrumented text of each mutated `src` file.
// Node cannot run that source (imports without an extension, `__dirname`), and nothing in `dist` would load the instrumented
// text. This preload runs `dist/tests/<name>.test.js` in place of the source, and compiles a `src` file that Fallow changed
// in place of its `dist` file.
// Loaded by `--import` in the NODE_OPTIONS that `scripts/run-mutation.mjs` sets for every test process and its Node children.
// A file Fallow did not change is loaded from `dist` as always, so `dist` must be the build of the current sources.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import promises from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const extension = fileURLToPath(new URL('../../', import.meta.url))
const sources = new URL('../../src/', import.meta.url).href
const compiled = new URL('../../dist/', import.meta.url).href
/** Compiled instrumented files by the hash of their text: every test process of a run loads the same few. */
const cache = join(extension, '.fallow/compiled-mutants')
/** Ends the name of a file that exists only for the load hook: it gives the compiled instrumented text of the file before the ending. A name of its own, because Node keeps modules by file name without the query of a URL. */
const TEXT_REQUEST = '.mutated-text'
/** The name of the global that Fallow's instrumented code asks which change is active. */
const FALLOW_GLOBAL = '__fallowMutation'

const require = createRequire(import.meta.url)

/** Compiles one instrumented source as the build does, once per text. @example compileOnce('const a: number = 1', '/repo/extension/src/a.ts') // => '"use strict";\nconst a = 1;\n' */
function compileOnce(text, fileName) {
  const output = join(
    cache,
    `${createHash('sha256').update(text).digest('hex')}.js`,
  )
  if (existsSync(output)) return readFileSync(output, 'utf8')
  // Loaded only here: most processes find every file in the cache, and the compiler takes 150 ms to load.
  const ts = require('typescript')
  const { config } = ts.readConfigFile(
    join(extension, 'tsconfig.json'),
    ts.sys.readFile,
  )
  const { options } = ts.convertCompilerOptionsFromJson(
    config.compilerOptions,
    extension,
  )
  const { outputText } = ts.transpileModule(text, {
    fileName,
    compilerOptions: { ...options, sourceMap: false },
  })
  mkdirSync(cache, { recursive: true })
  // Test processes compile the same file at the same time: the rename shows each of them a whole file.
  const draft = `${output}.${process.pid}`
  writeFileSync(draft, outputText)
  renameSync(draft, output)
  return outputText
}

/** The URL of the source a compiled product file comes from; nothing for a test, a helper of the tests and any other file. @example sourceOf('file:///repo/extension/dist/service.js') // => 'file:///repo/extension/src/service.ts' */
function sourceOf(url) {
  if (
    !url.startsWith(compiled) ||
    url.startsWith(`${compiled}tests/`) ||
    !url.endsWith('.js')
  )
    return undefined
  const source = `${sources}${url.slice(compiled.length, -'.js'.length)}.ts`
  return existsSync(fileURLToPath(source)) ? source : undefined
}

/** The compiled instrumented text for a `dist` file, or nothing when Fallow changed nothing in its source. Asking the next hook for the source is what tells Fallow that the test loaded it. @example mutatedTextOf('file:///repo/extension/dist/service.js', context, nextLoad) // => '"use strict";…' */
function mutatedTextOf(url, context, nextLoad) {
  const source = sourceOf(url)
  if (source === undefined) return undefined
  const path = fileURLToPath(source)
  const loaded = nextLoad(source, { ...context, format: 'module-typescript' })
  const text = String(loaded.source)
  return text === readFileSync(path, 'utf8')
    ? undefined
    : compileOnce(text, path)
}

// A Node process that a test starts gets Fallow's own preload after this one. The hook registered last answers first, and that must be this one, so Fallow's is loaded now.
for (const [, preload] of (process.env.NODE_OPTIONS ?? '').matchAll(
  /--import[= ](\S+)/g,
))
  if (preload !== import.meta.url) await import(preload)

registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier.endsWith(TEXT_REQUEST)
      ? { url: specifier, format: 'commonjs', shortCircuit: true }
      : nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    // Asking for the source below changes the format Node keeps for this file, so the file itself is asked for with the first context.
    const original = { ...context }
    const commonjs = (source) => ({
      format: 'commonjs',
      shortCircuit: true,
      source,
    })
    if (url.startsWith(`${sources}tests/`) && url.endsWith('.test.ts')) {
      const test = fileURLToPath(
        `${compiled}${url.slice(sources.length, -'.ts'.length)}.js`,
      )
      return {
        format: 'module',
        shortCircuit: true,
        source: `import { createRequire } from 'node:module'\ncreateRequire(import.meta.url)(${JSON.stringify(test)})\n`,
      }
    }
    if (url.endsWith(TEXT_REQUEST)) {
      const file = url.slice(0, -TEXT_REQUEST.length)
      const text = mutatedTextOf(file, context, nextLoad)
      return commonjs(`module.exports = ${JSON.stringify(text ?? null)}`)
    }
    const text = mutatedTextOf(url, context, nextLoad)
    return text === undefined ? nextLoad(url, original) : commonjs(text)
  },
})

// `loadModule` (src/tests/utils/loadModule.ts) reads a compiled file as text and runs it in a context of its own, past every module hook: the text and Fallow's global are given to it here.
const { readFile } = promises
promises.readFile = async (path, ...options) => {
  const url =
    typeof path === 'string' && options[0] === 'utf8'
      ? pathToFileURL(path).href
      : ''
  const text =
    sourceOf(url) === undefined ? null : require(`${url}${TEXT_REQUEST}`)
  return text ?? readFile(path, ...options)
}
const { createContext } = vm
vm.createContext = (contextObject = {}, ...options) => {
  if (globalThis[FALLOW_GLOBAL] !== undefined)
    contextObject[FALLOW_GLOBAL] = globalThis[FALLOW_GLOBAL]
  return createContext(contextObject, ...options)
}
