/** What the generated hook file needs to know; it is written into the file as one JSON literal, because the hook runs as `node --import` and cannot rely on the environment. */
export type LibraryHookConfiguration = {
  /** The packed package's name. */
  packageName: string
  /** The real path of the unpacked package folder (`<private>/node_modules/<name>`). */
  packedRoot: string
  /** The run's private folder; `node_modules/<name>` inside it is the only installed copy the hook shows. */
  privateFolder: string
  /** The real path of the Example's package folder; peers of the packed package resolve from here. */
  exampleRoot: string
  /** The real path of the library's package folder; the packed package's other dependencies resolve from here. */
  libraryRoot: string
  /** The packed package's `peerDependencies` names. */
  peers: readonly string[]
  /** The file the hook appends one JSON line per event to. */
  observationFile: string
  /** The most bytes one process of the run writes to the observation file; past it that process writes nothing more, not even its closing line, so the observation reads incomplete. */
  observationLimitBytes: number
  /** Set for a run that declares `nodeOptions`: a loader of the project is then recorded, and its observation claims nothing ({@link LOADER_WATCH_BODY}). Absent for every other run, whose hook file stays as it was. */
  watchesLoaders?: true
}

/** The static imports of the hook file; they stay at the top level, outside the main-thread guard that wraps {@link LIBRARY_HOOK_BODY}. */
const LIBRARY_HOOK_IMPORTS = `
import { registerHooks, createRequire, isBuiltin } from 'node:module'
import { appendFileSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { isMainThread } from 'node:worker_threads'
`

/**
 * The body of the resolve and load hook of the library route, a module run with `node --import`.
 *
 * It expects `CONFIG` ({@link LibraryHookConfiguration}) to be defined above it, which {@link buildLibraryHookSource} does.
 * `resolve`: the package and its subpaths go to the packed copy (a `require` is resolved with `createRequire` from the private folder and short-circuited under a re-entry guard, because a synchronous resolve hook ignores a `parentURL` override for `require`; an `import` uses the `parentURL` override); a peer imported from inside the packed copy resolves from the Example; any other bare import from inside it resolves from the library's folder.
 * `load`: records loads inside the packed copy and loads of a package with the same name from any other real path.
 * Every event is one JSON line carrying the writing process's `pid`; each process writes its own start line at hook start and its own closing line on a normal exit. The hook never truncates the file (Codebook creates it empty before the script starts), because a child process that inherits `--import` (for example one started with `child_process.fork`) runs its own copy of the hook.
 * A write error never reaches the script: after the first failed write, or once the process has written more than the configured limit, the process writes nothing more (not even its closing line), so the observation reads incomplete.
 * `load` and `other-copy` are recorded only after the load succeeded.
 * It runs on the main thread only: a worker thread inherits `--import`, and its copy of the hook would write a closing line when the worker ends.
 * A specifier starting with `#` is a package-internal import of the importing package, so it is never treated as a bare package name; when the packed package.json `imports` entry for it targets another package, that package resolves as if imported directly from the packed copy (the library itself from the packed copy, a peer from the Example, anything else from the library's folder), and every other `#` import goes to Node unchanged.
 * Only files under a `node_modules` folder can be another copy of the package: an Example outside it is the repository's own source.
 */
const LIBRARY_HOOK_BODY = `
const packedRoot = realpathSync(CONFIG.packedRoot) + sep
const privateResolver = CONFIG.privateFolder + sep + 'resolver.js'
const privateParent = pathToFileURL(privateResolver).href
const privateRequire = createRequire(privateResolver)
const exampleParent = pathToFileURL(CONFIG.exampleRoot + sep + 'package.json').href
const exampleRequire = createRequire(CONFIG.exampleRoot + sep + 'package.json')
const libraryParent = pathToFileURL(CONFIG.libraryRoot + sep + 'package.json').href
const libraryRequire = createRequire(CONFIG.libraryRoot + sep + 'package.json')
let writtenBytes = 0
let isWriteStopped = false
const record = (event) => {
  if (isWriteStopped) return
  try {
    const line = JSON.stringify({ ...event, pid: process.pid }) + '\\n'
    writtenBytes += Buffer.byteLength(line)
    if (writtenBytes > CONFIG.observationLimitBytes) { isWriteStopped = true; return }
    appendFileSync(CONFIG.observationFile, line)
  } catch { isWriteStopped = true }
}
record({ event: 'start' })

const isBare = (specifier) => !specifier.startsWith('.') && !specifier.startsWith('#') && !specifier.startsWith('/') && !specifier.includes(':') && !isBuiltin(specifier)
const isRequire = (context) => Array.isArray(context.conditions) && context.conditions.includes('require')
const isNamed = (specifier, name) => specifier === name || specifier.startsWith(name + '/')
const isTarget = (specifier) => isNamed(specifier, CONFIG.packageName)
const isPeer = (specifier) => CONFIG.peers.some((peer) => isNamed(specifier, peer))
const realPathOf = (url) => {
  try { return realpathSync(fileURLToPath(url)) } catch { return '' }
}
const inPacked = (url) => typeof url === 'string' && url.startsWith('file:') && (realPathOf(url) + sep).startsWith(packedRoot)

const nameOfFolder = new Map()
const packageNameAbove = (folder) => {
  const walked = []
  let current = folder
  let found = ''
  for (;;) {
    if (nameOfFolder.has(current)) { found = nameOfFolder.get(current); break }
    walked.push(current)
    try {
      const name = JSON.parse(readFileSync(current + sep + 'package.json', 'utf8')).name
      if (typeof name === 'string' && name !== '') { found = name; break }
    } catch {}
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  for (const visited of walked) nameOfFolder.set(visited, found)
  return found
}

// The packed package's imports map, read once; null when it is absent or unreadable.
let packedImports
const importsOfPacked = () => {
  if (packedImports === undefined) {
    try {
      const imports = JSON.parse(readFileSync(packedRoot + 'package.json', 'utf8')).imports
      packedImports = imports !== null && typeof imports === 'object' && !Array.isArray(imports) ? imports : null
    } catch { packedImports = null }
  }
  return packedImports
}
// Picks the entry of an imports map for a specifier: an exact key, else the single-star key Node ranks first (longest prefix, then longest whole key). Returns the target and the matched part.
const matchImportsKey = (imports, specifier) => {
  if (Object.hasOwn(imports, specifier) && !specifier.includes('*')) return { target: imports[specifier], matched: '' }
  let best
  for (const key of Object.keys(imports)) {
    const star = key.indexOf('*')
    if (star === -1 || star !== key.lastIndexOf('*')) continue
    const prefix = key.slice(0, star)
    const suffix = key.slice(star + 1)
    if (specifier.length < key.length || !specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue
    if (best === undefined || prefix.length > best.prefixLength || (prefix.length === best.prefixLength && key.length > best.keyLength)) best = { prefixLength: prefix.length, keyLength: key.length, target: imports[key], matched: specifier.slice(prefix.length, specifier.length - suffix.length) }
  }
  return best
}
// Applies Node's target forms: a string, a conditions object (first key that is default or an active condition, recursively), an array (first entry that yields a string). Returns '' when nothing applies.
const pickImportsTarget = (target, conditions) => {
  if (typeof target === 'string') return target
  if (Array.isArray(target)) {
    for (const entry of target) {
      const picked = pickImportsTarget(entry, conditions)
      if (picked !== '') return picked
    }
    return ''
  }
  if (target !== null && typeof target === 'object') {
    for (const key of Object.keys(target)) {
      if (key === 'default' || conditions.includes(key)) {
        const picked = pickImportsTarget(target[key], conditions)
        if (picked !== '') return picked
      }
    }
  }
  return ''
}
// The bare package specifier a # specifier imported inside the packed copy points at, or '' when the target is relative, null, absent or unreadable.
const externalImportsTarget = (specifier, context) => {
  const imports = importsOfPacked()
  if (imports === null) return ''
  const match = matchImportsKey(imports, specifier)
  if (match === undefined) return ''
  const picked = pickImportsTarget(match.target, Array.isArray(context.conditions) ? context.conditions : [])
  const target = picked.split('*').join(match.matched)
  return isBare(target) ? target : ''
}

let isResolvingForRequire = false
const resolveForRequire = (specifier, requireFrom) => {
  isResolvingForRequire = true
  try { return requireFrom.resolve(specifier) } finally { isResolvingForRequire = false }
}
const redirect = (kind, specifier, context, nextResolve, parentURL, requireFrom) => {
  if (isRequire(context)) {
    const url = pathToFileURL(resolveForRequire(specifier, requireFrom)).href
    record({ event: kind, specifier, url, via: 'require' })
    return { url, shortCircuit: true }
  }
  const result = nextResolve(specifier, { ...context, parentURL })
  record({ event: kind, specifier, url: result.url, via: 'import' })
  return result
}

const resolveBareFromPacked = (specifier, context, nextResolve) => {
  if (isTarget(specifier)) return redirect('resolve', specifier, context, nextResolve, privateParent, privateRequire)
  if (isPeer(specifier)) return redirect('peer', specifier, context, nextResolve, exampleParent, exampleRequire)
  return redirect('dependency', specifier, context, nextResolve, libraryParent, libraryRequire)
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (isResolvingForRequire) return nextResolve(specifier, context)
    if (isTarget(specifier)) return redirect('resolve', specifier, context, nextResolve, privateParent, privateRequire)
    // A # alias to another package resolves like that package imported directly from the packed copy; any other # specifier stays with Node's imports map.
    if (specifier.startsWith('#') && inPacked(context.parentURL)) {
      const aliased = externalImportsTarget(specifier, context)
      if (aliased !== '') return resolveBareFromPacked(aliased, context, nextResolve)
      return nextResolve(specifier, context)
    }
    if (isBare(specifier) && inPacked(context.parentURL)) {
      if (isPeer(specifier)) return redirect('peer', specifier, context, nextResolve, exampleParent, exampleRequire)
      return redirect('dependency', specifier, context, nextResolve, libraryParent, libraryRequire)
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    // A load that throws is not recorded: the script may catch it.
    const loaded = nextLoad(url, context)
    if (url.startsWith('file:')) {
      const real = realPathOf(url)
      if ((real + sep).startsWith(packedRoot)) record({ event: 'load', path: real })
      else if (real !== '' && real.includes(sep + 'node_modules' + sep) && packageNameAbove(dirname(real)) === CONFIG.packageName) record({ event: 'other-copy', path: real })
    }
    return loaded
  },
})
process.on('exit', (code) => record({ event: 'closing', code }))
`

/**
 * Follows {@link LIBRARY_HOOK_BODY} in the hook file of a run that declares `nodeOptions`, whose `--import` modules may be loaders.
 *
 * Why it exists: a loader can answer a load itself or load another file than it was asked for, in front of the hook or behind it, so no order of the hooks shows which copy of the library ran. The hook therefore stays where it is and this part records that a loader is in play: a call of `registerHooks` or `register`, module mocks of `node:test`, or any part of Node's module system (`Module._extensions`, `Module._load`, `Module.prototype._compile`) that is no longer Node's own when the process ends. {@link readLibraryObservation} then reads the observation as incomplete.
 * The exit listener stands before the one that writes the closing line, so a line it cannot write leaves the observation without its closing line, which reads incomplete too.
 */
const LOADER_WATCH_BODY = `
const nodeModule = createRequire(import.meta.url)('node:module')
const recordLoader = () => record({ event: 'project-loader' })
if (process.execArgv.includes('--experimental-test-module-mocks')) recordLoader()
for (const name of ['registerHooks', 'register']) {
  const original = nodeModule[name]
  nodeModule[name] = (...given) => {
    recordLoader()
    return original(...given)
  }
}
nodeModule.syncBuiltinESMExports()
const moduleSystem = [nodeModule, nodeModule.prototype, nodeModule._extensions]
const partsBefore = moduleSystem.map((part) => new Map(Object.entries(part)))
process.prependListener('exit', () => {
  const isChanged = moduleSystem.some((part, index) => {
    const names = Object.keys(part)
    return names.length !== partsBefore[index].size || names.some((name) => part[name] !== partsBefore[index].get(name))
  })
  if (isChanged) recordLoader()
})
`

/**
 * Builds the text of the hook file of one library run: the run's configuration as a JSON literal, then {@link LIBRARY_HOOK_BODY} and, for a run with `watchesLoaders`, {@link LOADER_WATCH_BODY}.
 * Called by {@link prepareLibraryPackage}, which writes it into the run's private folder and passes it to the script with `--import`.
 * @param configuration - The paths and names the hook redirects with.
 * @returns The module text.
 * @example
 * buildLibraryHookSource({ packageName: 'lib', packedRoot: '/p/node_modules/lib', privateFolder: '/p', exampleRoot: '/r/ex', libraryRoot: '/r/lib', peers: [], observationFile: '/p/observation.jsonl' }) // => 'const CONFIG = {…}\nimport …'
 */
export function buildLibraryHookSource(
  configuration: LibraryHookConfiguration,
): string {
  // Imports are hoisted, so the literal above them is read by the body that follows; the body is guarded so a worker thread installs nothing.
  const body = configuration.watchesLoaders
    ? `${LIBRARY_HOOK_BODY}${LOADER_WATCH_BODY}`
    : LIBRARY_HOOK_BODY
  return `const CONFIG = ${JSON.stringify(configuration)}\n${LIBRARY_HOOK_IMPORTS}\nif (isMainThread) {${body}}\n`
}
