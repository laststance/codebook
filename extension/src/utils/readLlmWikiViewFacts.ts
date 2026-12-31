import { basename } from 'node:path'

import { WIKI_RUN_SILENCE_LIMIT_MS } from '../constants'

import type { WikiAgentExit } from './agentExitOf'
import { describeWikiGenerateBlock } from './describeWikiGenerateBlock'
import type { WikiGeneration } from './describeWikiGeneration'
import type { WikiUpdateStartBlock } from './findWikiUpdateStartBlock'
import type { AwaitedWikiChat } from './hasWikiPublishEndedWait'
import type {
  WikiUpdateMarker,
  WikiUpdateMarkerLook,
} from './readLiveWikiUpdateMarker'
import type {
  LlmWikiStoppedGeneration,
  LlmWikiViewFacts,
} from './readLlmWikiViewState'
import type { OpenWikiDraft } from './readOpenWikiDraft'
import type { WikiLastRun } from './selectActiveWikiCandidate'
import { wikiDraftRestLeftMs } from './wikiDraftRestLeftMs'
import { wikiGenerateNotice } from './wikiGenerateNotice'
import { wikiMarkerHostOf } from './wikiMarkerHostOf'
import { wikiOutputLabel } from './wikiOutputLabel'
import { wikiRequestsOf } from './wikiRequestsOf'
import { wikiUpdateNotice } from './wikiUpdateNotice'
import type { WikiUpdateHost, WikiUpdateStatus } from './wikiUpdateRun'

/** What {@link readLlmWikiViewFacts} asks of the editor window, each as a closure of the extension's activation, so host tests pass the real ones and unit tests stand-ins. */
export type LlmWikiViewFactsDependencies = {
  /** The editor this window runs in. */
  host: WikiUpdateHost
  /** The chat whose requests the sentences quote: in VS Code the one that Wiki requests go to. Asked only for a sentence that quotes one, as the answer can wait for the editor's models. */
  requestHost: () => Promise<WikiUpdateHost>
  /** Whether the window has a folder open. */
  isFolderOpen: () => boolean
  /** Whether the editor trusts the folder. */
  isTrusted: () => boolean
  /** The project and the Wiki folder its setting names, without reading the folder. */
  wikiLocation: () => Promise<{ projectRoot: string; outputDirectory: string }>
  /** The publish token of the manifest; `undefined` while there is none. */
  readPublishToken: (outputDirectory: string) => Promise<string | undefined>
  /** The publisher's receipt that names the manifest; `undefined` while there is none. */
  readPublication: (outputDirectory: string) => Promise<string | undefined>
  /** What makes the publisher refuse an update before it stages anything. */
  findStartBlock: (
    outputDirectory: string,
    projectRoot: string,
  ) => Promise<WikiUpdateStartBlock | undefined>
  /** Reads the manifest as a Wiki of this project: the revision and the day it records, and when the file was written. @throws When the manifest is no Wiki of this project. */
  readGeneration: (
    projectRoot: string,
    outputDirectory: string,
  ) => Promise<WikiGeneration>
  /** Says whether the manifest names this project. @throws When the manifest cannot be read. */
  isWikiOwnedBy: (
    projectRoot: string,
    outputDirectory: string,
  ) => Promise<boolean>
  /** Looks at the run marker as a window that owns none, so this window's own reservation is seen too. */
  readMarker: (outputDirectory: string) => Promise<WikiUpdateMarkerLook>
  /** This window's own id in the marker. */
  ownWindowId: string
  /** Whether a start of this window is under way that has not begun its run. */
  isStartUnderWay: () => boolean
  /** Whether a publication after a stopped watch's end ended its wait. */
  hasPublishEndedWait: (
    outputDirectory: string,
    awaited: AwaitedWikiChat,
  ) => Promise<boolean>
  /** The draft that an unfinished generation left ({@link readOpenWikiDraft}). */
  readOpenDraft: (
    projectRoot: string,
    outputDirectory: string,
  ) => Promise<OpenWikiDraft | undefined>
  /** This window's last run of the Wiki, where it ended together with its agent; `undefined` while the chat of a stopped watch may still write. */
  endedRun: (
    outputDirectory: string,
  ) => Pick<WikiLastRun, 'startedAtMs' | 'endedAtMs'> | undefined
  /** This window's run state. */
  runStatus: () => WikiUpdateStatus
  /** Whether this window's change of the output's marker (its removal, or its turn into a stopped watch's reservation) is still pending: from the run's end until it is made or given up, retries included. */
  isMarkerChangePending: (outputDirectory: string) => boolean
  /** Whether a VS Code run still waits for the chat's first sign. */
  isAwaitingChat: () => boolean
  /** How the Cursor agent of this window's last run exited. */
  lastAgentExit: () => WikiAgentExit | undefined
  /** The present (epoch milliseconds). */
  now: () => number
}

/** What a read of the facts found about the marker; `isOwnMarkerLive` is this window's own live marker, whose settle is judged together with the run ({@link readLlmWikiViewFacts}), and `wasReadBeforeSettled` says this window's run was running, or its change of the marker was pending, when that read began. */
type MarkerFacts = Pick<
  Extract<LlmWikiViewFacts, { kind: 'ready' }>,
  'elsewhere' | 'reservation'
> & { isOwnMarkerLive?: true; wasReadBeforeSettled?: true }

/**
 * Words the sentence of a start block for the attention row: the update's sentence where a Wiki stands, the generation's where none does.
 * @param block - The cause and the paths the start check named.
 * @param isWikiPresent - Whether a manifest stands in the folder.
 * @param location - The Wiki folder and its label.
 * @param host - The chat whose request the sentence quotes.
 * @param nowMs - The present, for the sentence's time.
 * @returns The full sentence.
 * @example sentenceOfBlock({ cause: 'held-publish-lock', paths: ['wiki.publish-lock.json'] }, false, location, 'vscode', 0)
 */
function sentenceOfBlock(
  block: WikiUpdateStartBlock,
  isWikiPresent: boolean,
  location: { outputDirectory: string; outputLabel: string },
  host: WikiUpdateHost,
  nowMs: number,
): string {
  if (!isWikiPresent)
    return describeWikiGenerateBlock(block, location.outputLabel, host)
  const notice = wikiUpdateNotice({
    state: 'conflict',
    host,
    finishedAt: new Date(nowMs).toISOString(),
    paths: block.paths,
    cause: block.cause,
    site: 'kept',
    ...location,
  })
  return (
    notice?.message ??
    describeWikiGenerateBlock(block, location.outputLabel, host)
  )
}

/**
 * Says whether this window's own marker, which still stands as a run's, is being removed or turned into a reservation after its run ended.
 *
 * Why: a run's end reaches the view before the file work that removes its marker or turns it into the reservation of a stopped watch, and a change that failed waits for its retry, so a read in that time sees neither a run nor a reservation. The change is pending from the turn the run's end is recorded until it is made or given up, and either end makes the view read again; a marker still standing after that is not settling, so the view shows what the facts say. A marker read while the run still ran, or while its change was pending, says nothing of the marker once the run has ended or the change was made during the read (the read may hold the marker as it was before the change): it counts as settling, and the read the run's end asks for shows the marker as it is.
 * Trigger: {@link readLlmWikiViewFacts} asks it for this window's own live marker, in the turn it reads the run.
 *
 * @param dependencies - The editor window's closures.
 * @param outputDirectory - The Wiki folder whose marker it is.
 * @param wasReadBeforeSettled - Whether this window's run was running, or its marker change pending, when the marker read began.
 * @returns `true` while this window has no running run and either the marker was read while the run ran or its change was pending, or its change of this marker is pending; `false` while a run runs, and once the change was made or given up.
 * @example isOwnMarkerSettling({ ...dependencies, runStatus: () => ({ state: 'idle' }), isMarkerChangePending: () => true }, '/repo/.codebook/wiki', false) // => true
 */
function isOwnMarkerSettling(
  dependencies: LlmWikiViewFactsDependencies,
  outputDirectory: string,
  wasReadBeforeSettled: boolean,
): boolean {
  // A running run's marker is row 2's.
  if (dependencies.runStatus().state === 'running') return false
  return (
    wasReadBeforeSettled || dependencies.isMarkerChangePending(outputDirectory)
  )
}

/**
 * Reads the marker beside the Wiki into this window's view of the other windows: a live run of another window, or the reservation of a stopped watch.
 * @param dependencies - The editor window's closures.
 * @param outputDirectory - The Wiki folder.
 * @returns Row 2b or row 2c facts; none for this window's own running marker (row 2 shows it), for a reservation whose wait a publication ended, and for a look that failed.
 * @example await readMarkerFacts(dependencies, '/repo/.codebook/wiki') // => { elsewhere: { kind: 'update', startedAtMs: 1_790_000_000_000 } }
 */
async function readMarkerFacts(
  dependencies: LlmWikiViewFactsDependencies,
  outputDirectory: string,
): Promise<MarkerFacts> {
  // Taken before the read: a marker read while the run ran, or while its change was pending, may have been changed before the read is over, and then it shows the marker as it was; a check of the pending change after the read alone would call that read settled and show no message.
  const wasReadBeforeSettled =
    dependencies.runStatus().state === 'running' ||
    dependencies.isMarkerChangePending(outputDirectory)
  const look = await dependencies
    .readMarker(outputDirectory)
    .catch(() => undefined)
  if (look?.kind === 'being-written') {
    // This window's own claim is written for a moment before its run begins.
    return dependencies.isStartUnderWay()
      ? {}
      : { elsewhere: { startedAtMs: look.heldBy.beingWrittenSinceMs } }
  }
  if (look?.kind !== 'live') return {}
  const held: WikiUpdateMarker = look.heldBy
  if (held.watchEndedAtMs === undefined) {
    // This window's own live marker is row 2's, never "another window"; whether it settles is read with the run, at the end of the read.
    if (held.windowId === dependencies.ownWindowId)
      return wasReadBeforeSettled
        ? { isOwnMarkerLive: true, wasReadBeforeSettled: true }
        : { isOwnMarkerLive: true }
    return { elsewhere: { kind: held.runKind, startedAtMs: held.startedAtMs } }
  }
  const markerHost = wikiMarkerHostOf(held)
  // A start refuses for this reservation only until its own deadline, the same one the start check uses; a live owner process does not extend it.
  const retryAtMs = held.watchEndedAtMs + WIKI_RUN_SILENCE_LIMIT_MS
  if (dependencies.now() >= retryAtMs) return {}
  const hasWaitEnded = await dependencies
    .hasPublishEndedWait(outputDirectory, {
      watchEndedAtMs: held.watchEndedAtMs,
      candidateNames: [],
    })
    .catch(() => false)
  if (hasWaitEnded) return {}
  return {
    reservation: {
      kind: held.runKind,
      host: markerHost,
      startedAtMs: held.startedAtMs,
      retryAtMs,
    },
  }
}

/**
 * Reads this window's run: the running one, or the generation that ended without a publication.
 * @param dependencies - The editor window's closures.
 * @param outputDirectory - The Wiki folder the view shows.
 * @returns Row 2 or row 3 facts.
 * @example readRunFacts(dependencies, '/repo/.codebook/wiki') // => { run: { kind: 'generate', startedAtMs: 1_790_000_000_000, isAwaitingChat: false } }
 */
function readRunFacts(
  dependencies: LlmWikiViewFactsDependencies,
  outputDirectory: string,
): Pick<Extract<LlmWikiViewFacts, { kind: 'ready' }>, 'run' | 'lastAttempt'> {
  const status = dependencies.runStatus()
  if (status.state === 'running')
    return {
      run: {
        ...(status.host === dependencies.host ? {} : { host: status.host }),
        kind: status.runKind ?? 'update',
        startedAtMs: Date.parse(status.startedAt),
        isAwaitingChat: dependencies.isAwaitingChat(),
        ...(status.requestCopiedAt === undefined
          ? {}
          : { isRequestCopied: true as const }),
      },
    }
  if (
    status.state === 'idle' ||
    status.state === 'succeeded' ||
    status.state === 'already-current' ||
    status.runKind !== 'generate' ||
    status.outputDirectory !== outputDirectory
  )
    return {}
  const sentence = wikiGenerateNotice(status)?.message
  if (sentence === undefined) return {}
  const exitCode = dependencies.lastAgentExit()?.exitCode ?? undefined
  const lastAttempt: LlmWikiStoppedGeneration = {
    state: status.state,
    host: status.host,
    sentence,
    ...(status.state === 'timed-out'
      ? { timeoutMs: status.timeoutMs, wasSilent: status.wasSilent }
      : {}),
    ...(exitCode === undefined ? {} : { agentExitCode: exitCode }),
  }
  return { lastAttempt }
}

/**
 * Reads the manifest and the start block into the Wiki and attention facts.
 * @param dependencies - The editor window's closures.
 * @param location - The project, the Wiki folder and its label.
 * @returns The published Wiki (its freshness still `checking`), its generation and the attention cause, where there is one.
 * @example await readManifestFacts(dependencies, location) // => { wiki: { freshness: { status: 'checking' }, generation: {} } }
 */
async function readManifestFacts(
  dependencies: LlmWikiViewFactsDependencies,
  location: {
    projectRoot: string
    outputDirectory: string
    outputLabel: string
  },
): Promise<
  Pick<Extract<LlmWikiViewFacts, { kind: 'ready' }>, 'wiki' | 'attention'>
> {
  const { projectRoot, outputDirectory, outputLabel } = location
  const nowMs = dependencies.now()
  // The start check and the token read do not depend on each other, so both are under way together.
  const blockRead = dependencies.findStartBlock(outputDirectory, projectRoot)
  // A token that cannot be read still means a manifest stands there.
  const tokenRead = dependencies.readPublishToken(outputDirectory).then(
    (token) => ({ didReadFail: false, token }),
    () => ({ didReadFail: true, token: undefined }),
  )
  const [block, tokenLook] = await Promise.all([blockRead, tokenRead])
  const isManifestPresent =
    tokenLook.didReadFail || tokenLook.token !== undefined
  const generation = isManifestPresent
    ? await dependencies
        .readGeneration(projectRoot, outputDirectory)
        .catch(() => undefined)
    : undefined
  const wiki = generation
    ? { wiki: { freshness: { status: 'checking' as const }, generation } }
    : {}
  if (block)
    return {
      ...wiki,
      attention: {
        cause: block.cause,
        sentence: sentenceOfBlock(
          block,
          isManifestPresent,
          { outputDirectory, outputLabel },
          await dependencies.requestHost(),
          nowMs,
        ),
      },
    }
  // A manifest that stands but reads as no Wiki of this project is another checkout's, or cannot be read.
  if (isManifestPresent && !generation) {
    const isOwned = await dependencies
      .isWikiOwnedBy(projectRoot, outputDirectory)
      .catch(() => undefined)
    return isOwned === false
      ? {
          attention: {
            cause: 'foreign-manifest',
            sentence: `The manifest in ${outputLabel} names another project folder, and no publication record says that the Wiki came here with this project. If it did, bring codebook-publication.json back into that folder as it was published. Otherwise set codebook.wikiOutputDirectory to another folder of this project.`,
          },
        }
      : {
          attention: {
            cause: 'unreadable-manifest',
            sentence: `The manifest in ${outputLabel} cannot be read as an LLM Wiki of this project. Ask ${wikiRequestsOf(await dependencies.requestHost()).recover.inChat} to recover it.`,
          },
        }
  }
  return wiki
}

/**
 * Reads how far an unfinished generation came, for the row that says so, or when a draft that may still be written has rested ({@link wikiDraftRestLeftMs}).
 *
 * Called by {@link readLlmWikiViewFacts} when the other facts are read.
 *
 * @param dependencies - The editor window's closures.
 * @param place - The project and its Wiki folder.
 * @param facts - What is known of the Wiki and its runs.
 * @returns
 * - A generation that stopped: its draft
 * - A draft written to a moment ago: only how long it still has to rest, so that the view looks again then
 * - Nothing while a Wiki is published, something blocks a start, or a run or a reservation stands
 * @example await readDraftFacts(dependencies, place, {}) // => { draft: { folder: '…', writtenCount: 7, plannedCount: 10, lastWriteMs: 1_790_000_000_000 } }
 */
async function readDraftFacts(
  dependencies: LlmWikiViewFactsDependencies,
  place: { projectRoot: string; outputDirectory: string },
  facts: Pick<
    Extract<LlmWikiViewFacts, { kind: 'ready' }>,
    'wiki' | 'attention' | 'run' | 'elsewhere' | 'reservation'
  >,
): Promise<
  Pick<
    Extract<LlmWikiViewFacts, { kind: 'ready' }>,
    'draft' | 'draftRestLeftMs'
  >
> {
  const isWorkPossible = Boolean(
    facts.run ?? facts.elsewhere ?? facts.reservation,
  )
  if (facts.wiki || facts.attention || isWorkPossible) return {}
  const draft = await dependencies.readOpenDraft(
    place.projectRoot,
    place.outputDirectory,
  )
  if (!draft) return {}
  const draftRestLeftMs = wikiDraftRestLeftMs(
    draft,
    dependencies.endedRun(place.outputDirectory),
    dependencies.now(),
  )
  return draftRestLeftMs === 0 ? { draft } : { draftRestLeftMs }
}

/**
 * Reads every fact the LLM Wiki view's rows are made of, without the slow freshness check: folder and trust, the manifest, the start block, the marker beside the Wiki and this window's run.
 *
 * Why: the view must show a published Wiki at once and read its freshness afterwards, so the read that decides the rows stays fast.
 * Trigger: {@link LlmWikiView} calls it for every refresh.
 *
 * @param dependencies - The editor window's closures ({@link LlmWikiViewFactsDependencies}).
 * @returns The facts for {@link readLlmWikiViewState}; the Wiki's freshness is `checking`.
 * @throws What the folder, the manifest or the start check threw; the view shows its error row.
 * @example
 * await readLlmWikiViewFacts(dependencies) // => { kind: 'ready', host: 'vscode', repositoryName: 'shop', … }
 */
export async function readLlmWikiViewFacts(
  dependencies: LlmWikiViewFactsDependencies,
): Promise<LlmWikiViewFacts> {
  if (!dependencies.isFolderOpen()) return { kind: 'no-folder' }
  if (!dependencies.isTrusted()) return { kind: 'untrusted' }
  const { projectRoot, outputDirectory } = await dependencies.wikiLocation()
  const outputLabel = wikiOutputLabel(projectRoot, outputDirectory)
  // The receipt is read before the manifest: a publication between the two reads then pairs the newer manifest with the older receipt, which the next refresh corrects, and never an old Wiki with the new receipt.
  const publication = await dependencies
    .readPublication(outputDirectory)
    .catch(() => undefined)
  // Once the receipt is read, the manifest facts and the marker do not depend on each other, so they are read together.
  const [manifestFacts, markerFacts] = await Promise.all([
    readManifestFacts(dependencies, {
      projectRoot,
      outputDirectory,
      outputLabel,
    }),
    readMarkerFacts(dependencies, outputDirectory),
  ])
  const { isOwnMarkerLive, wasReadBeforeSettled, ...markerRows } = markerFacts
  // The run and the settle of this window's own marker are read in the same turn, so a run that ended during the reads is seen as ended by both.
  const runFacts = readRunFacts(dependencies, outputDirectory)
  const isMarkerSettling =
    isOwnMarkerLive === true &&
    isOwnMarkerSettling(
      dependencies,
      outputDirectory,
      wasReadBeforeSettled === true,
    )
  const draftFacts = await readDraftFacts(
    dependencies,
    { projectRoot, outputDirectory },
    { ...manifestFacts, ...runFacts, ...markerRows },
  )
  return {
    kind: 'ready',
    host: dependencies.host,
    projectRoot,
    repositoryName: basename(projectRoot),
    outputLabel,
    outputDirectory,
    nowMs: dependencies.now(),
    publication,
    ...manifestFacts,
    ...runFacts,
    ...markerRows,
    ...draftFacts,
    ...(isMarkerSettling ? { isMarkerSettling: true } : {}),
  }
}
