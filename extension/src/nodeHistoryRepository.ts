import { lstat, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { z } from 'zod'

import type {
  BashScriptHistorySummary,
  BashScriptHistoryTypes,
} from './bashScriptHistoryTypes'
import { bashScriptStorageDescriptor } from './bashScriptStorageDescriptor'
import type {
  ExtensionHistorySummary,
  ExtensionHistoryTypes,
} from './chromeExtensionHistoryTypes'
import { chromeExtensionStorageDescriptor } from './chromeExtensionStorageDescriptor'
import { NODE_HISTORY_REMOVAL_DIRECTORY } from './constants'
import type { StudyId, WorkspaceKey } from './domainTypes'
import {
  HISTORY_HEADER_FILE,
  HISTORY_HEADER_LIMIT_BYTES,
} from './nodeHistoryJournalWriter'
import type { NodeHistorySummary } from './nodeHistorySummary'
import type {
  NodeScriptHistorySummary,
  NodeScriptHistoryTypes,
} from './nodeScriptHistoryTypes'
import { nodeScriptStorageDescriptor } from './nodeScriptStorageDescriptor'
import type {
  NodeServerHistorySummary,
  NodeServerHistoryTypes,
} from './nodeServerHistoryTypes'
import { nodeServerStorageDescriptor } from './nodeServerStorageDescriptor'
import {
  NodeHistoryStore,
  NodeTestHistoryStore,
  type NodeHistoryWriterJudge,
  type NodeTestHistorySummary,
} from './nodeTestHistoryStore'
import type {
  PhpTestHistorySummary,
  PhpTestHistoryTypes,
} from './phpTestHistoryTypes'
import { phpTestStorageDescriptor } from './phpTestStorageDescriptor'
import type {
  RustBinHistorySummary,
  RustBinHistoryTypes,
} from './rustBinHistoryTypes'
import { rustBinStorageDescriptor } from './rustBinStorageDescriptor'
import type {
  RustTestHistorySummary,
  RustTestHistoryTypes,
} from './rustTestHistoryTypes'
import { rustTestStorageDescriptor } from './rustTestStorageDescriptor'
import type {
  SwiftTestHistorySummary,
  SwiftTestHistoryTypes,
} from './swiftTestHistoryTypes'
import { swiftTestStorageDescriptor } from './swiftTestStorageDescriptor'
import { isNodeHistoryIdentity } from './utils/isNodeHistoryIdentity'
import { readRegularFileWithinLimit } from './utils/readRegularFileWithinLimit'
import { systemErrorCode } from './utils/systemErrorCode'

/** The name a removal gives the folder it renames into {@link NODE_HISTORY_REMOVAL_DIRECTORY}: the study id, captured, and a random UUID of its own (version 4). Any other entry there is nobody's removal. */
const STAGED_REMOVAL_NAME =
  /^([0-9a-f-]{36}_[0-9a-f-]{36})\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The two facts by which a stored header of any profile and format, a newer Codebook's included, says whose history its folder holds. */
const historyOwnerSchema = z.looseObject({
  studyId: z.string(),
  workspaceKey: z.string(),
})

/** Every non-browser history profile managed by {@link NodeHistoryRepository}. */
export const NODE_HISTORY_PROFILES = [
  'node-test',
  'node-server',
  'chrome-extension',
  'node-script',
  'rust-test',
  'rust-bin',
  'swift-test',
  'bash-script',
  'php-test',
] as const

/** The profile of every history store the repository keeps. */
export type NodeHistoryProfile = (typeof NODE_HISTORY_PROFILES)[number]

/** Which of the saved studies that may share an id is meant: a browser study, or the history of one profile. */
export type SavedStudyProfile = 'browser' | NodeHistoryProfile

/**
 * Checks whether a value names one of the non-browser history profiles ({@link NODE_HISTORY_PROFILES}).
 * Called by removal and webview helpers that narrow profile strings without casts.
 * @param value - Candidate profile string.
 * @returns `true` when `value` is a {@link NodeHistoryProfile}.
 * @example isNodeHistoryProfile('rust-test') // => true
 */
export function isNodeHistoryProfile(
  value: unknown,
): value is NodeHistoryProfile {
  return (
    typeof value === 'string' &&
    NODE_HISTORY_PROFILES.some((profile) => profile === value)
  )
}

/**
 * The store a study id resolved to, with the profile that tells which; produced by {@link NodeHistoryRepository.resolve}.
 * @example const resolved = repository.resolve(studyId); if (resolved?.profile === 'rust-test') await resolved.store.read(studyId)
 */
// Exported for the profile guards of the service and the replay opening, which name a resolved store by its profile.
export type ResolvedNodeHistory =
  | { profile: 'node-test'; store: NodeTestHistoryStore }
  | { profile: 'node-server'; store: NodeHistoryStore<NodeServerHistoryTypes> }
  | {
      profile: 'chrome-extension'
      store: NodeHistoryStore<ExtensionHistoryTypes>
    }
  | { profile: 'node-script'; store: NodeHistoryStore<NodeScriptHistoryTypes> }
  | { profile: 'rust-test'; store: NodeHistoryStore<RustTestHistoryTypes> }
  | { profile: 'rust-bin'; store: NodeHistoryStore<RustBinHistoryTypes> }
  | { profile: 'swift-test'; store: NodeHistoryStore<SwiftTestHistoryTypes> }
  | { profile: 'bash-script'; store: NodeHistoryStore<BashScriptHistoryTypes> }
  | { profile: 'php-test'; store: NodeHistoryStore<PhpTestHistoryTypes> }

/** The histories of one profile; none when its folder could not be listed. */
function listedOf<Summary>(
  listing: PromiseSettledResult<Summary[]>,
): Summary[] {
  return listing.status === 'fulfilled' ? listing.value : []
}

/**
 * Holds the stores of every history profile (test, server, chrome-extension, script and rust-test) under one learning directory and resolves a study id to the store whose folder holds it, so the workspace, resources, MCP and deletion ask one place. It also wires the shared admission: each store counts the other profiles' histories and the saved studies together under the one storage lock, so a test, a server, a script and a browser save race for the same last place and one wins.
 * Every store sits in one list ({@link NodeHistoryRepository.stores}) that admission counting, listing and resolving walk, so a store added to the list cannot be left out of one of them.
 * Built where the workspace builds its history store; a live node-server run writes the server profile's histories, a node-script run the script profile's and a rust-test run the rust-test profile's.
 * @example const repository = new NodeHistoryRepository(directory, workspaceKey, () => 64, () => library.savedStudyCount())
 */
export class NodeHistoryRepository {
  readonly testHistories: NodeTestHistoryStore
  readonly serverHistories: NodeHistoryStore<NodeServerHistoryTypes>
  readonly extensionHistories: NodeHistoryStore<ExtensionHistoryTypes>
  readonly scriptHistories: NodeHistoryStore<NodeScriptHistoryTypes>
  readonly rustTestHistories: NodeHistoryStore<RustTestHistoryTypes>
  readonly rustBinHistories: NodeHistoryStore<RustBinHistoryTypes>
  readonly swiftTestHistories: NodeHistoryStore<SwiftTestHistoryTypes>
  readonly bashScriptHistories: NodeHistoryStore<BashScriptHistoryTypes>
  readonly phpTestHistories: NodeHistoryStore<PhpTestHistoryTypes>
  /** The staged folders already proven by their header ({@link isStagedRemoval}); each has a UUID of its own, so a refresh does not read a header of some megabytes again. */
  private readonly provenRemovals = new Set<string>()
  /** Every store with its profile, in the order histories resolve and count; the one list admission, listing and resolving walk. */
  private readonly stores: readonly ResolvedNodeHistory[]

  /**
   * @param learningDirectory - The learning directory both profiles' folders live in.
   * @param workspaceKey - The workspace the histories belong to.
   * @param capacity - Reads the saved study limit at each admission.
   * @param savedArtifactCount - Counts the saved studies as the library's own admission counts them.
   * @param writerJudge - The clock and the judge of another window's writer; a test names its own.
   */
  constructor(
    private readonly learningDirectory: string,
    private readonly workspaceKey: WorkspaceKey,
    capacity: () => number,
    savedArtifactCount: () => Promise<number>,
    writerJudge?: NodeHistoryWriterJudge,
  ) {
    this.testHistories = new NodeTestHistoryStore(
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      undefined,
      (places) => this.countOtherThan(this.testHistories, places),
    )
    this.serverHistories = new NodeHistoryStore(
      nodeServerStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.serverHistories, places),
    )
    this.extensionHistories = new NodeHistoryStore(
      chromeExtensionStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.extensionHistories, places),
    )
    this.scriptHistories = new NodeHistoryStore(
      nodeScriptStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.scriptHistories, places),
    )
    this.rustTestHistories = new NodeHistoryStore(
      rustTestStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.rustTestHistories, places),
    )
    this.rustBinHistories = new NodeHistoryStore(
      rustBinStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.rustBinHistories, places),
    )
    this.swiftTestHistories = new NodeHistoryStore(
      swiftTestStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.swiftTestHistories, places),
    )
    this.bashScriptHistories = new NodeHistoryStore(
      bashScriptStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.bashScriptHistories, places),
    )
    this.phpTestHistories = new NodeHistoryStore(
      phpTestStorageDescriptor,
      learningDirectory,
      workspaceKey,
      capacity,
      savedArtifactCount,
      writerJudge,
      (places) => this.countOtherThan(this.phpTestHistories, places),
    )
    this.stores = [
      { profile: 'node-test', store: this.testHistories },
      { profile: 'node-server', store: this.serverHistories },
      { profile: 'chrome-extension', store: this.extensionHistories },
      { profile: 'node-script', store: this.scriptHistories },
      { profile: 'rust-test', store: this.rustTestHistories },
      { profile: 'rust-bin', store: this.rustBinHistories },
      { profile: 'swift-test', store: this.swiftTestHistories },
      { profile: 'bash-script', store: this.bashScriptHistories },
      { profile: 'php-test', store: this.phpTestHistories },
    ]
  }

  /**
   * Counts the listed histories of every profile except one, up to `places`, for that profile's own admission: each store counts the others, so one limit counts every kind.
   * @param own - The store asking; it counts its own histories itself.
   * @param places - The places the other profiles may take; the count is not carried beyond it.
   * @returns The histories of the other stores, or `places` once that many are found.
   * @throws What a store throws when its history directory exists and cannot be read.
   * @example await this.countOtherThan(this.testHistories, 10) // => 3
   */
  private async countOtherThan(
    own: ResolvedNodeHistory['store'],
    places: number,
  ): Promise<number> {
    let counted = 0
    for (const { store } of this.stores) {
      if (store === own) continue
      counted += await store.countListedHistories(Math.max(places - counted, 0))
    }
    return counted
  }

  /**
   * Lists every saved history of the workspace, test and server, newest first, as one catalog for Saved studies.
   * @returns The summaries of the profiles that could be listed; a profile whose folder cannot be listed adds nothing and never hides the other.
   * @throws What the first store's listing throws when no profile could be listed.
   * @example (await repository.list()).map((summary) => summary.profile) // => ['node-server', 'node-test']
   */
  async list(): Promise<NodeHistorySummary[]> {
    const {
      tests,
      servers,
      extensions,
      scripts,
      rustTests,
      rustBins,
      swiftTests,
      bashScripts,
      phpTests,
    } = await this.listByProfile()
    return [
      ...tests,
      ...servers,
      ...extensions,
      ...scripts,
      ...rustTests,
      ...rustBins,
      ...swiftTests,
      ...bashScripts,
      ...phpTests,
    ].sort((left, right) =>
      right.createdAt === left.createdAt
        ? left.studyId.localeCompare(right.studyId)
        : right.createdAt.localeCompare(left.createdAt),
    )
  }

  /**
   * Lists the saved histories of each profile apart, for the library, which keeps one catalog per profile.
   * @returns The test summaries and the server summaries, and the profiles whose folder could not be listed with the failure; such a profile lists empty and only its own histories are unavailable, as an unreadable Node history store never blocks the rest.
   * @throws What the first store's listing throws when neither profile could be listed, so the library keeps its earlier catalog.
   * @example const { tests, servers, unavailable } = await repository.listByProfile()
   */
  async listByProfile(): Promise<{
    tests: NodeTestHistorySummary[]
    servers: NodeServerHistorySummary[]
    extensions: ExtensionHistorySummary[]
    scripts: NodeScriptHistorySummary[]
    rustTests: RustTestHistorySummary[]
    rustBins: RustBinHistorySummary[]
    swiftTests: SwiftTestHistorySummary[]
    bashScripts: BashScriptHistorySummary[]
    phpTests: PhpTestHistorySummary[]
    unavailable: Array<{ profile: NodeHistoryProfile; error: unknown }>
  }> {
    const [
      tests,
      servers,
      extensions,
      scripts,
      rustTests,
      rustBins,
      swiftTests,
      bashScripts,
      phpTests,
    ] = await Promise.allSettled([
      this.testHistories.list(),
      this.serverHistories.list(),
      this.extensionHistories.list(),
      this.scriptHistories.list(),
      this.rustTestHistories.list(),
      this.rustBinHistories.list(),
      this.swiftTestHistories.list(),
      this.bashScriptHistories.list(),
      this.phpTestHistories.list(),
    ])
    // Only when no profile could be listed does the listing fail, with the first profile's cause.
    const settled = [
      tests,
      servers,
      extensions,
      scripts,
      rustTests,
      rustBins,
      swiftTests,
      bashScripts,
      phpTests,
    ]
    if (
      tests.status === 'rejected' &&
      settled.every((result) => result.status === 'rejected')
    )
      throw tests.reason
    const failures: Array<[NodeHistoryProfile, PromiseSettledResult<unknown>]> =
      [
        ['node-test', tests],
        ['node-server', servers],
        ['chrome-extension', extensions],
        ['node-script', scripts],
        ['rust-test', rustTests],
        ['rust-bin', rustBins],
        ['swift-test', swiftTests],
        ['bash-script', bashScripts],
        ['php-test', phpTests],
      ]
    return {
      tests: listedOf(tests),
      servers: listedOf(servers),
      extensions: listedOf(extensions),
      scripts: listedOf(scripts),
      rustTests: listedOf(rustTests),
      rustBins: listedOf(rustBins),
      swiftTests: listedOf(swiftTests),
      bashScripts: listedOf(bashScripts),
      phpTests: listedOf(phpTests),
      unavailable: failures.flatMap(([profile, settled]) =>
        settled.status === 'rejected'
          ? [{ profile, error: settled.reason }]
          : [],
      ),
    }
  }

  /**
   * Resolves a study id to the store whose folder holds it, without reading any file.
   * @param studyId - A study id an agent sent or a listing produced.
   * @returns The store and its profile; `undefined` for an id that is no history identity or has no folder in either profile.
   * @example repository.resolve(studyId)?.profile // => 'node-server'
   */
  resolve(studyId: StudyId): ResolvedNodeHistory | undefined {
    if (!isNodeHistoryIdentity(studyId)) return undefined
    return this.stores.find(({ store }) => store.holdsHistoryFolder(studyId))
  }

  /**
   * Returns the store bound to one exact non-browser profile.
   * Triggered by profile-scoped removal and WSL file listing so a duplicate study id in another profile is never targeted.
   * @param profile - Exact non-browser history profile.
   * @returns The matching store entry.
   * @example repository.storeFor('rust-test').store.historyDirectory(studyId)
   */
  storeFor(profile: NodeHistoryProfile): ResolvedNodeHistory {
    const match = this.stores.find((entry) => entry.profile === profile)
    if (!match) throw new Error(`Unknown Node history profile: ${profile}`)
    return match
  }

  /**
   * Resolves a study id across all non-browser stores only when at most one store holds a folder for it.
   * Triggered by removal requests that omit a profile so duplicate study ids across stores are refused instead of deleting the wrong profile.
   * @param studyId - Candidate history study id.
   * @returns `found` with the sole matching store, `missing` when none matches, or `ambiguous` with every matching profile.
   * @example repository.resolveUnique(studyId) // => { status: 'ambiguous', profiles: ['node-test', 'node-server'] }
   */
  resolveUnique(
    studyId: StudyId,
  ):
    | { status: 'found'; resolved: ResolvedNodeHistory }
    | { status: 'missing' }
    | { status: 'ambiguous'; profiles: NodeHistoryProfile[] } {
    if (!isNodeHistoryIdentity(studyId)) return { status: 'missing' }
    const matches = this.stores.filter(({ store }) =>
      store.holdsHistoryFolder(studyId),
    )
    if (matches.length === 0) return { status: 'missing' }
    if (matches.length === 1) return { status: 'found', resolved: matches[0]! }
    return {
      status: 'ambiguous',
      profiles: matches.map((entry) => entry.profile),
    }
  }

  /**
   * Waits until the reader-position writes now in flight in every profile's store have ended, whether they succeeded or failed; called by the Study workspace's close so a closing window never has a position file created under it, whichever profile's replay was shown.
   * @returns Once every write that was running when this was called has settled; a write that starts later is not awaited.
   * @example await repository.settleReaderPositionWrites()
   */
  async settleReaderPositionWrites(): Promise<void> {
    await Promise.all(
      this.stores.map(({ store }) => store.settleReaderPositionWrites()),
    )
  }

  /**
   * Lists the folders of deleted histories that are still in the staging folder: the Trash refused them, the editor ended between the rename and the Trash's answer, or the learner put one back from the Trash.
   * Why: such a history is in no list and no count, so nothing else names a folder that still holds the learner's data. It only lists; the learner decides what happens to a folder.
   * Called by the Study workspace with every catalog listing, at its start and at each refresh.
   * @returns The folders' paths, sorted; a link and any folder that is not proven to be a removal of this workspace ({@link isStagedRemoval}) are left out, and a staging folder that does not exist holds none.
   * @throws When the staging folder exists and cannot be read.
   * @example await repository.stagedRemovals() // => ['<learning>/removed-histories.v1/<studyId>.<uuid>']
   */
  async stagedRemovals(): Promise<string[]> {
    const directory = join(
      this.learningDirectory,
      NODE_HISTORY_REMOVAL_DIRECTORY,
    )
    try {
      // A link in the staging folder's place names folders of somebody else.
      if (!(await lstat(directory)).isDirectory()) return []
      const removals: string[] = []
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const folder = join(directory, entry.name)
        if (entry.isDirectory() && (await this.isStagedRemoval(folder)))
          removals.push(folder)
      }
      return removals.sort()
    } catch (error) {
      // Nothing was ever deleted here, or the folder left while it was read.
      if (systemErrorCode(error) === 'ENOENT') return []
      throw error
    }
  }

  /**
   * Proves that a folder in the staging folder is a deleted history of this workspace: its name is one a removal gives, and its header names the same study and this workspace.
   * Why: Saved studies tells the learner to remove such a folder by hand, so the shape of a name alone must not get a folder there. Called by {@link stagedRemovals}.
   * @param folder - The folder's path.
   * @returns `true` once proven; `false` for any other folder, also for one whose header cannot be read.
   * @example await this.isStagedRemoval('<learning>/removed-histories.v1/my notes') // => false
   */
  private async isStagedRemoval(folder: string): Promise<boolean> {
    if (this.provenRemovals.has(folder)) return true
    const studyId = STAGED_REMOVAL_NAME.exec(basename(folder))?.[1]
    if (studyId === undefined) return false
    try {
      const bytes = await readRegularFileWithinLimit(
        join(folder, HISTORY_HEADER_FILE),
        HISTORY_HEADER_LIMIT_BYTES,
      )
      const owner = historyOwnerSchema.parse(
        JSON.parse(bytes?.toString('utf8') ?? ''),
      )
      if (owner.studyId !== studyId || owner.workspaceKey !== this.workspaceKey)
        return false
    } catch {
      // No header, no readable one or no header of a history: nothing is proven.
      return false
    }
    this.provenRemovals.add(folder)
    return true
  }

  /**
   * Counts every kind of history, up to `places`, for the library's admission: a browser save counts test and server histories as the histories count saved studies.
   * A history directory that cannot be read counts no history, as only a history the list shows counts: an unreadable Node history store never blocks a browser save. The histories' own admission ({@link NodeHistoryStore.start}) keeps refusing on it.
   * @param places - The places the histories may take; the count is not carried beyond it.
   * @returns The histories of every profile, or `places` once that many are found.
   * @example await repository.countHistories(64) // => 5
   */
  async countHistories(places: number): Promise<number> {
    // Fail-open on purpose: an unreadable history directory counts no history here, so it never blocks a browser save or a recording start (the histories' own start refuses on it).
    let counted = 0
    for (const { store } of this.stores)
      counted += await store
        .countListedHistories(Math.max(places - counted, 0))
        .catch(() => 0)
    return counted
  }

  /**
   * Reads the entry a study id and sequence name, validating the id with the history identity rule and the sequence as a positive integer the verified journal holds.
   * @param studyId - The history's study id.
   * @param sequence - The entry's journal sequence.
   * @returns The profile and the entry as stored.
   * @throws When the id names no history, the sequence is not a positive integer, no entry has it, or the journal does not verify.
   * @example const { entry } = await repository.entryAt(studyId, 3)
   */
  // The history repository's validated read of one entry, kept for the resources and MCP routes that name an entry by id and sequence.
  // fallow-ignore-next-line unused-class-member
  async entryAt(
    studyId: StudyId,
    sequence: number,
  ): Promise<{
    profile: NodeHistoryProfile
    entry: { type: string }
  }> {
    const resolved = this.resolve(studyId)
    if (!resolved) throw new Error('No Node history has this study id.')
    if (!Number.isInteger(sequence) || sequence < 1)
      throw new Error('A journal sequence is a positive integer.')
    const history = await resolved.store.read(studyId)
    const entry = history.entries.find((value) => value.sequence === sequence)
    if (!entry) throw new Error('The history has no entry with this sequence.')
    return { profile: resolved.profile, entry }
  }
}
