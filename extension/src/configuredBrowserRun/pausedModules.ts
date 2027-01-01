import type { DebugProtocol } from '@vscode/debugprotocol'

import type { Participant } from '../domainTypes'
import type { BundleSource } from '../repositoryBundle'
import type { HeldPause, PageStop } from '../utils/configuredBrowserRunHelpers'
import type { ModulePlace } from '../utils/isOwnModuleLoading'
import type { PagesStackFrame } from '../utils/pagesStackFramesOf'
import type { RequestSender } from '../utils/requestSenderOf'
import type { UnprovenReason } from '../utils/unprovenHitWords'

/** The layers in which a page's own code runs in the browser; the empty one is the Pages Router's before Next 15.2. */
export const PAGE_LAYERS: ReadonlySet<string> = new Set([
  'app-pages-browser',
  'pages-dir-browser',
  '',
])

/** What was found out about a module before its stop is sealed, for a bundler whose scripts do not say it by their address. */
export type ProvenModule = {
  /** What the stop is sealed from. */
  bundle: BundleSource
  /** The module's layer in the bundler's own words. */
  bundlerLayer: string
  /** Where its code stands, by which the frames below the pause are told to be its own. */
  place: ModulePlace
  /** What the journal keeps of the proof. */
  facts: Readonly<Record<string, string | number>>
}

/** Why a hit counts for no stop: nothing proves which code ran. */
export type Unproven = {
  kind: 'unproven'
  reason: UnprovenReason
  detail: string
  /** Set where the server runs the module for the first time, as its file is loaded: for no page, and for a stop of the entry load no reason to go on. */
  isFirstRun?: boolean
  /** Who sent the request that the server answers there, where that was asked for. */
  sender?: RequestSender
}

/** The module that a runtime stands in. */
export type PausedModule =
  | {
      kind: 'module'
      /** Its layer, as webpack names them. */
      layer: string
      /** Whether the page loaded the code only with the stop's operation or after it. */
      isFileNew: boolean
      proven?: ProvenModule
      /** How long the question for whom it runs may still take, where the two share one bound. */
      callerLimitMs?: number
    }
  | Unproven

/** For what the server runs the code it stands in. */
export type ServerCaller =
  | {
      kind: 'page'
      /** The route Next renders; absent when nobody can read it. */
      route: string | undefined
      /** Whether a Server Action runs, and not the drawing of a page. */
      isAction: boolean
      /** Set where nobody but Next's store says that a page's code runs: a timer that the page started would read the same. */
      isUnconfirmed?: boolean
      /** Who sent the request that the page is drawn for, where that was asked for. */
      sender?: RequestSender
    }
  | {
      kind: 'route-handler'
      /** The handler's route, as Next names it; absent when nobody can read it. */
      route: string | undefined
    }
  | Unproven

/**
 * What {@link PageStops} asks about the script that a runtime stands in: which file it is, in which layer, and what it was built to.
 *
 * Why it exists: webpack writes the file and the layer into the address of every module ({@link WebpackModules}); a Turbopack script holds many modules, and only its text and its map tell them apart ({@link TurbopackModules}). Everything else about a stop is the same.
 */
export interface PausedModules {
  /** Notes that the page loaded a script, with the operations sent by then. Called for every script the page announces. */
  noteScript(scriptUrl: string, entries: readonly PageStop[]): void
  /** Says by the script's address alone whether a pause stands in a copy that no stop can be in, such as React's: it goes on at once. */
  isCopy(entry: PageStop, name: Participant, held: HeldPause): boolean
  /** Finds the module of a pause. Called once the hit has its turn, within a bound of its own. */
  moduleAt(
    entry: PageStop,
    name: Participant,
    held: HeldPause,
  ): Promise<PausedModule>
  /** Finds for what the server runs a page's code, and where it is asked for, who sent the request. Called for a pause in a module that {@link moduleAt} found. */
  callerAt(
    module: Extract<PausedModule, { kind: 'module' }>,
    event: DebugProtocol.Event,
    held: HeldPause,
    asksForSender: boolean,
  ): Promise<ServerCaller>
  /** Says whether the server runs the module for the first time, as its file is loaded and for no request; never on webpack, where nothing tells it. Asked for a pause in the proxy. */
  isFirstRun(
    module: Extract<PausedModule, { kind: 'module' }>,
    held: HeldPause,
  ): boolean
  /** Gives the addresses of the modules that frames of the server stand in, for {@link PagesHitReader.moduleUrlsOf}. */
  moduleUrlsOf(frames: readonly PagesStackFrame[]): Promise<readonly string[]>
  /** Says what is known of a stop that no code reached, as sentences; none for a bundler of which nothing more is known. */
  missedSentences(entry: PageStop): string[]
}
