// Required by Node before every other module of a node or tsx launch: `node --inspect-brk=127.0.0.1:0 --require <this file> [--import <Codebook's request-context preload>] [--import <the repository's tsx>] <entry>` ({@link launchCommandOf}). It turns V8's baseline compiler off before the application's code runs, so a stop inside a callback pauses (Cycle 0168, Issue 423), then erases its own trace, so the application's code never reads it: its `--require <path>` leaves `process.execArgv`, its modules leave `require.cache`, and their resolutions leave `Module._pathCache`.
// What keeps the path: the process's command line (`process.report.getReport().header.commandLine`, the operating system's process list), which no process can change, so the launch's output capture masks the path (`launchNodeServer`); and Node's internal realpath and relative-resolution caches, which no code of the application can reach.
// A CommonJS preload, never an `--import`: a plain CommonJS entry with no `--import` keeps Node's synchronous start, where a top-level `process.nextTick` runs before a promise callback.
// It imports only Node's built-in modules, the runtime constants, `./forgetOwnPreloadEntries.ts` and `./letWorkerThreadsStart.ts`: Node loads it into the learner's process, where no extension module exists.
import { Module } from 'node:module'
import { setFlagsFromString } from 'node:v8'

import { LAUNCH_INSPECTOR_OPTION, V8_BASELINE_TIER_OFF_FLAG } from './constants'
import { forgetOwnPreloadEntries } from './forgetOwnPreloadEntries'
import { letWorkerThreadsStart } from './letWorkerThreadsStart'

setFlagsFromString(V8_BASELINE_TIER_OFF_FLAG)
// The flag holds for the whole process; its `--require <path>` leaves `process.execArgv`, so a child the application starts from it neither inherits the path nor splits it at a space in the extension's folder.
forgetOwnPreloadEntries('baselineTierOff.js')
// A child that the application forks takes `process.execArgv` over: with the inspector's option it would wait for a debugger that nobody starts, and its parent for the child.
const inspectorAt = process.execArgv.indexOf(LAUNCH_INSPECTOR_OPTION)
if (inspectorAt !== -1) process.execArgv.splice(inspectorAt, 1)
letWorkerThreadsStart()
// This module and the modules it loaded (in the compiled tree; the packaged bundle loads only built-in modules) leave `require.cache`, so no key there names the extension's folder.
const switchModules = [module, ...module.children]
for (const loaded of switchModules) delete require.cache[loaded.id]
// Node's resolved-path cache maps each request that found one of those files to the file's path; those entries leave it too.
const switchFiles: ReadonlySet<unknown> = new Set(
  switchModules.map((loaded) => loaded.filename),
)
const pathCache: Record<string, unknown> = Object(
  Reflect.get(Module, '_pathCache'),
)
for (const [request, file] of Object.entries(pathCache))
  if (switchFiles.has(file)) delete pathCache[request]
