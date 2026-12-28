import type { ViteFacts } from './utils/assessViteSettings'
import type { ViteServerRuntimeFacts } from './utils/describeViteServerRuntime'
import type { LaravelDevFileTimes } from './utils/laravelDevFileTimes'
import type { LibraryBlockers } from './viteLibraryRedirect'

/** What the extension passes the launcher on its command line (one JSON argument). */
export type ViteLauncherOptions = {
  /** The absolute path of the app's own Vite ESM entry. */
  viteEntry: string
  /** The package root; the launcher's working directory too. */
  root: string
  /** `--mode` of the dev script. */
  mode: string | undefined
  /** `--config` / `-c` of the dev script. */
  configFile: string | undefined
  /** `--port` of the dev script, when given. */
  port: number | undefined
  /** The checked-out library to serve from its packed copy (the library route); absent for every other run. */
  library?: ViteLauncherLibraryOptions
  /** Set when Laravel serves the page and this Vite its modules: the launcher keeps laravel-vite-plugin on the address Vite listens at, whatever certificate or host the project has for it. Absent for every other run. */
  laravel?: true
  /** The opened repository of such a run, whose folders' names stay readable; absent for every other run. */
  repositoryRoot?: string
  /** Set for a run with a server stop: the launcher opens its own inspector before it listens and can say which request the running code serves. Absent for every other run. */
  inspectServer?: true
}

/** What the extension passes the launcher when it has no Vite to start: it is there for {@link ViteKeepGroupCommand} alone, beside the PHP of a page that needs no Vite ({@link launchProcessKeeper}). */
export type ProcessKeeperOptions = { keepsGroupOnly: true }

/** What such a launcher tells once it hears commands. */
export type ProcessKeeperReport = { type: 'vite-keeping' }

/** What the launcher needs to redirect the Example's imports of one library to its packed copy; every path is absolute. */
export type ViteLauncherLibraryOptions = {
  /** The library's package name. */
  packageName: string
  /** The real path of the unpacked package folder; it may be empty when the server is created. */
  packedRoot: string
  /** A real file inside the private folder, the importer the redirect resolves the library from. */
  anchorFile: string
  /** The real path of the library's package folder. */
  libraryRoot: string
  /** The packed `package.json` `peerDependencies` names. */
  peers: string[]
  /** The packed `package.json` `imports` field, when it has one. */
  imports?: Record<string, unknown>
  /** The run's private folder: it holds the Vite cache (`vite-cache`) and is allowed to the dev server. */
  privateFolder: string
}

/** The phase a launcher failure happened in, named in the refusal. */
export type ViteLauncherPhase = 'import' | 'config' | 'listen'

/** What the launcher tells the extension. */
export type ViteLauncherReport =
  | {
      type: 'vite-env'
      /** Values of the env files, sent right after Vite is imported and before any project code runs, so the extension masks them in every output it publishes even when the launcher dies before its facts. */
      envValues: string[]
    }
  | {
      type: 'vite-facts'
      facts: ViteFacts
      /** Values of the env files Vite loaded (at least the masked minimum length), for masking by value only; never published. */
      envValues: string[]
      /** What would defeat the redirect, read from the same resolved config; present only for a library run. */
      libraryBlockers?: LibraryBlockers
      /** Where the server runs the app's server code; present only for a run with a server stop. */
      serverRuntime?: ViteServerRuntimeFacts
    }
  | {
      type: 'vite-failed'
      phase: ViteLauncherPhase
      errorName: string
      /** The first line of the error message, still unmasked: the extension masks it; the sentence that says why the line is withheld. */
      firstLine: string
      /** Set when a config never resolved because a module is missing: the one thing taken from such an error. */
      isModuleMissing?: true
      configFile?: string
      /** Values of the env files, read best-effort, for masking the first line by value. */
      envValues: string[]
    }
  | {
      type: 'vite-listening'
      port: number
      /** The address of the process's own inspector; present only for a run with a server stop. */
      inspectorUrl?: string
    }
  /** The dependency optimizer of Vite's client environment has nothing left to process (or there is none). */
  | { type: 'vite-optimizer-idle' }
  /** The answer to one {@link ViteLibraryModulesCommand}. */
  | ViteLibraryModulesReport
  /** The answer to one {@link ViteModuleTransformEvidenceCommand}. */
  | ViteModuleTransformEvidenceReport

/** Why a walk of Vite's client module graph ended early: too much transformed code, or its time limit. */
export type ViteLibraryWalkBound = 'bytes' | 'deadline'

/** Asks the launcher which modules of one library folder Vite's client graph reaches from the entry modules. */
export type ViteLibraryModulesCommand = {
  type: 'vite-library-modules'
  /** Echoed in the answer, so an answer is never taken for another request's. */
  requestId: number
  /** The entry module URLs, as the served `index.html` lists them in its module scripts (e.g. `/src/main.tsx`). */
  entries: string[]
  /** The real (symlink-resolved) absolute path of the library's folder. */
  libraryFolder: string
  /** The real absolute paths of the files that hold the run's stops in this library: once Vite serves each of them as a module of its own, the walk ends. Absent when the served library is a build, whose files have other names. */
  stopFiles?: string[]
}

/** What the launcher answers to a {@link ViteLibraryModulesCommand}. */
export type ViteLibraryModulesReport = {
  type: 'vite-library-modules-result'
  /** The `requestId` of the command this answers. */
  requestId: number
  /** The served URLs (e.g. `/@fs/…/dist/esm/list.js`) of every reached module whose real file path lies inside the library folder, in walk order, without duplicates; only those of the stop files when each was found. */
  modules: string[]
  /** Whether one of Vite's optimized dependencies has its source inside the library folder (the page may then reach the library pre-bundled). */
  optimizedLibrary: boolean
  /** The bound that ended the walk before it finished; absent when the walk finished. */
  bound?: ViteLibraryWalkBound
}

/** Asks the launcher to verify that one direct plain-JS module's served body differs from disk in nothing but what Vite's own import analysis wrote. */
export type ViteModuleTransformEvidenceCommand = {
  type: 'vite-module-transform-evidence'
  /** Echoed in the answer so concurrent or timed-out answers never mix. */
  requestId: number
  /** Served URL path on the owned Vite origin (for example `/@fs/repo/packages/core/src/events.js` or `/src/a.js`). */
  modulePath: string
  /** Canonical symlink-resolved absolute file path of the declared stop file. */
  expectedRealPath: string
  /** Expected SHA-256 hex digest of the checked-out file bytes entering `vite:import-analysis`. */
  expectedPreHash: string
  /** Expected SHA-256 hex digest of the served module body (before Vite's appended `\n//# sourceMappingURL=…`). */
  expectedPostHash: string
}

/** What the launcher answers to a {@link ViteModuleTransformEvidenceCommand}. */
type ViteModuleTransformEvidenceReport = {
  type: 'vite-module-transform-evidence-result'
  /** The `requestId` of the command this answers. */
  requestId: number
  /** `true` only when plugin ordering, file identity and pre/post hashes prove that Vite's own import analysis alone changed the file. */
  verified: boolean
  /** Sorted 1-based lines of the file that Vite rewrote or moved; present when `verified` is `true`. */
  changedLines?: number[]
}

/** Names the process group of the page's PHP. The launcher is the one process of the run that notices an editor that was killed, so it ends the group then. */
type ViteKeepGroupCommand = {
  type: 'vite-keep-group'
  /** The process that leads the group; its id is the group's number. */
  group: number
  /** Its start ({@link readProcessStart}), by which it is told from a later process of the same id. */
  startedAt: string
}

/** What the extension tells the launcher after the facts. */
export type ViteLauncherCommand =
  /** `leftFiles` says for the page of a Laravel application when the files were written that no dev server wanted at the extension's last look. */
  | { type: 'vite-listen'; leftFiles?: LaravelDevFileTimes }
  | { type: 'vite-refuse' }
  /** Sent after listening: the launcher answers `vite-optimizer-idle` once Vite's dependency optimizer is idle. */
  | { type: 'vite-await-optimizer' }
  /** Sent after listening: the launcher answers `vite-library-modules-result`. */
  | ViteLibraryModulesCommand
  /** Sent after listening: the launcher answers `vite-module-transform-evidence-result`. */
  | ViteModuleTransformEvidenceCommand
  /** Sent after listening, once PHP runs. */
  | ViteKeepGroupCommand
  /** Sent once PHP was ended: its number is nobody's any more. */
  | { type: 'vite-release-group' }
