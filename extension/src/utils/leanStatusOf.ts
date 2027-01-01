import {
  CHAT_ANSWER_LIMIT_BYTES,
  DEV_SERVER_STARTABLE_WITH,
  STATUS_LIST_LIMITS,
  STATUS_SENTENCE_LIMIT_CHARS,
  STATUS_WORD_LIMIT_CHARS,
} from '../constants'
import { adapterPageAddressOf, BROWSER_ADAPTER_PAGES } from '../helpStartPages'
import type { StudyService } from '../service'

import { answerBytesOf, foldToFit } from './foldToFit'
import { maskLearnerSecretData } from './maskLearnerSecretData'

/** Tells a chat where to go from the status. */
const STATUS_NEXT_STEP =
  'Read the helpUri of the profile that fits the question (for repository-browser that of its ready adapter): one page with a complete configuration, the rules and the calls to the first stop. Read details only for what this answer leaves out.'

/** What a chat cannot go on without: these members give way last. */
const NEEDED_STATUS_MEMBERS: ReadonlySet<string> = new Set([
  'instanceId',
  'apiVersion',
  'workspace',
  'profiles',
  'next',
  'details',
])

/** The whole status, as {@link StudyService.status} describes it. */
type WholeStatus = Awaited<ReturnType<StudyService['status']>>

/** What {@link leanReadinessOf} reads of a profile's or an adapter's prerequisites, whatever else they hold. */
type Readiness = {
  ready: boolean
  missing?: readonly string[]
  notes?: readonly string[]
}

/** Says whether a member of a profile's prerequisites is a readiness of its own (an adapter's, a runner's). @example isReadiness({ ready: true, missing: [] }) // => true */
function isReadiness(value: unknown): value is Readiness {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'ready') === 'boolean'
  )
}

/** Shortens a sentence of the status without cutting inside one: itself, its first sentence, or where to read it. @example shortSentenceOf('Node is missing. Set codebook.nodeExecutable.') // => 'Node is missing. Set codebook.nodeExecutable.' */
function shortSentenceOf(text: string): string {
  if (text.length <= STATUS_SENTENCE_LIMIT_CHARS) return text
  const [first = ''] = text.split(/(?<=[.!?]) /, 1)
  return first.length <= STATUS_SENTENCE_LIMIT_CHARS
    ? `${first} (more at details)`
    : '(a long sentence: read details)'
}

/** Gives the first entries of a list and counts the rest under the name given. @example firstOf('moreMissing', ['a', 'b'], 1) // => { list: ['a'], rest: { moreMissing: 1 } } */
function firstOf<Entry>(
  moreName: string,
  entries: readonly Entry[],
  limit: number,
) {
  return {
    list: entries.slice(0, limit),
    rest: entries.length > limit ? { [moreName]: entries.length - limit } : {},
  }
}

/** Names the apps an adapter found below the repository root, those it can start first: each with its `packageRoot`, whether it is ready and the first thing it lacks; the others are counted, and among them those that `devServer.command` starts, since ready apps come before them. @example leanPackagesOf({ packages: [{ packageRoot: 'apps/web', ready: false, missing: ['Install next.'] }] }, 5) // => { packages: [{ packageRoot: 'apps/web', ready: false, missing: ['Install next.'] }] } */
function leanPackagesOf(readiness: object, limit: number): object {
  const packages: unknown = Reflect.get(readiness, 'packages')
  if (!Array.isArray(packages) || packages.length === 0) return {}
  const apps = packages
    .filter(isReadiness)
    .sort((one, other) => Number(other.ready) - Number(one.ready))
  const { list, rest } = firstOf('morePackages', apps, limit)
  const declarable = apps
    .slice(limit)
    .filter(
      (app) => Reflect.get(app, 'startableWith') === DEV_SERVER_STARTABLE_WITH,
    )
  return {
    packages: list.map((app) => ({
      // Declared as it stands here, so it is never shortened.
      packageRoot: String(Reflect.get(app, 'packageRoot')),
      ...leanReadinessOf(app, Math.min(limit, 1)),
    })),
    ...rest,
    ...(declarable.length > 0 && {
      moreStartableWithDevServer: declarable.length,
    }),
  }
}

/** Says whether a member is a word, a number or a yes/no short enough to stand in the status itself. @example isShortScalar('usable') // => true */
function isShortScalar(value: unknown): boolean {
  return (
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    (typeof value === 'string' && value.length <= STATUS_WORD_LIMIT_CHARS)
  )
}

/** The members of a readiness that its short form words itself. */
const WORDED_MEMBERS: ReadonlySet<string> = new Set([
  'ready',
  'missing',
  'notes',
  'packages',
  'adapters',
])

/** Names the members of a readiness that hold more than the status repeats, so a chat that looks for one knows where it went. @example leftOutNamesOf({ ready: true, supportedMajors: [7, 8] }) // => { more: ['supportedMajors'] } */
function leftOutNamesOf(readiness: object): object {
  const names = Object.entries(readiness).flatMap(([name, member]) =>
    WORDED_MEMBERS.has(name) ||
    member === undefined ||
    isReadiness(member) ||
    isShortScalar(member)
      ? []
      : name,
  )
  return names.length > 0 ? { more: names } : {}
}

/**
 * Reduces a readiness to what decides a start: whether it is ready, what is missing and what it notes in short (that no stop in PHP can work, for one), the single words it reports, and the apps it found; every readiness inside it (a runner's, an adapter's) is reduced the same way.
 * @param readiness - A profile's prerequisites, or one runner's.
 * @param limit - The most entries of a list it names.
 * @returns The short form; its lists and long sentences stand whole at the profile's details, and `more` names those left out.
 * @example leanReadinessOf({ ready: false, missing: ['Node is missing.'], vitestSearch: 'none', bunTest: { ready: true, missing: [] } }, 5) // => { ready: false, missing: ['Node is missing.'], vitestSearch: 'none', bunTest: { ready: true } }
 */
function leanReadinessOf(readiness: Readiness, limit: number): object {
  const missing = firstOf('moreMissing', readiness.missing ?? [], limit)
  const notes = firstOf('moreNotes', readiness.notes ?? [], limit)
  const members = Object.entries(readiness).flatMap(([name, member]) => {
    if (WORDED_MEMBERS.has(name)) return []
    if (isReadiness(member)) return [[name, leanReadinessOf(member, limit)]]
    return isShortScalar(member) ? [[name, member]] : []
  })
  return {
    ready: readiness.ready,
    ...(missing.list.length > 0 && {
      missing: missing.list.map(shortSentenceOf),
    }),
    ...missing.rest,
    ...(notes.list.length > 0 && { notes: notes.list.map(shortSentenceOf) }),
    ...notes.rest,
    ...Object.fromEntries(members),
    ...leanPackagesOf(readiness, limit),
    ...leftOutNamesOf(readiness),
  }
}

/** Reduces the browser adapters' readiness and names each adapter's own start page, so a chat goes there at once. @example leanAdaptersOf({ 'vite-dev': { ready: true, missing: [] } }, 5) // => { 'vite-dev': { ready: true, helpUri: 'codebook://help/repository-browser/viteQuickStart' } } */
function leanAdaptersOf(adapters: object, limit: number): object {
  const addresses = new Map(
    Object.entries(BROWSER_ADAPTER_PAGES).map(([adapter, page]) => [
      adapter,
      adapterPageAddressOf(page),
    ]),
  )
  return Object.fromEntries(
    Object.entries(adapters).flatMap(([adapter, readiness]) => {
      if (!isReadiness(readiness)) return []
      const helpUri = addresses.get(adapter)
      return [
        [
          adapter,
          {
            ...leanReadinessOf(readiness, limit),
            ...(helpUri && { helpUri }),
          },
        ],
      ]
    }),
  )
}

/** Reduces one profile to its readiness, the configuration versions it takes, the size of its page where it has one, and its start page. */
function leanProfileOf(
  profile: WholeStatus['profiles'][number],
  limit: number,
) {
  const adapters: unknown = Reflect.get(profile.prerequisites, 'adapters')
  return {
    id: profile.id,
    configurationVersions: profile.configurationVersions,
    ...('nextRouters' in profile && { nextRouters: profile.nextRouters }),
    ...('defaultViewport' in profile && {
      defaultViewport: profile.defaultViewport,
    }),
    prerequisites: {
      ...leanReadinessOf(profile.prerequisites, limit),
      ...(typeof adapters === 'object' &&
        adapters !== null && { adapters: leanAdaptersOf(adapters, limit) }),
    },
    helpUri: profile.helpUri,
  }
}

/** Reduces a run to its address, its state and the code of its failure, which its own resource explains. */
function leanRunOf(run: WholeStatus['runs'][number]) {
  return {
    runId: run.runId,
    uri: run.uri,
    state: run.state,
    ...(run.terminalReason && {
      terminalReason: shortSentenceOf(run.terminalReason),
    }),
    ...(run.error && {
      error: {
        code: run.error.code,
        message: shortSentenceOf(run.error.message),
      },
    }),
  }
}

/** Reduces the Study reader's state to what a chat copies into `codebook_presentation` and `codebook_return_current`. */
function leanPresentationOf(
  presentation: NonNullable<WholeStatus['presentation']>,
) {
  const {
    modes: _modes,
    instructions: _instructions,
    panes: _panes,
    instanceId: _instanceId,
    ...state
  } = presentation
  return state
}

/**
 * Writes the status with at most so many entries of each list.
 * @param status - The whole status.
 * @param uri - The address of the whole status.
 * @param limit - The most entries of a list it names; the others are counted.
 * @returns The short status, whatever its length.
 */
function statusWithin(status: WholeStatus, uri: string, limit: number): object {
  // The newest runs come last in the service's list.
  const runs = firstOf('moreRuns', [...status.runs].reverse(), limit)
  return {
    instanceId: status.instanceId,
    apiVersion: status.apiVersion,
    workspace: status.workspace,
    host: status.host,
    build: status.build,
    workspaceGitStatus: status.workspaceGitStatus,
    ...(status.stopping && { stopping: true }),
    runs: runs.list.map(leanRunOf),
    ...runs.rest,
    ...(status.presentation && {
      presentation: leanPresentationOf(status.presentation),
    }),
    profiles: status.profiles.map((profile) => leanProfileOf(profile, limit)),
    ...('savedSession' in status && { savedSession: status.savedSession }),
    ...(status.recording && {
      recording: {
        libraryUri: status.recording.libraryUri,
        playbackUri: status.recording.playbackUri,
        playbackAvailable: status.recording.playbackAvailable,
        savedStudies: status.recording.capacity.savedStudies,
      },
    }),
    repository: {
      ready: status.repository.ready,
      ...(status.repository.reason && {
        reason: shortSentenceOf(status.repository.reason),
      }),
      catalogUri: status.repository.catalogUri,
      helpUri: status.repository.helpUri,
    },
    next: STATUS_NEXT_STEP,
    details: {
      readAt: `${uri}/<member>`,
      profile: `${uri}/profiles/<id>`,
      members: Object.keys(status),
    },
  }
}

/**
 * Reduces `codebook_status` to one answer a chat reads whole: which workspace and Codebook it talks to, what runs, what each profile lacks, and where its start page stands. Everything else keeps an address of its own.
 *
 * Why it exists: the whole status took 30 to 42 KB in ten recorded sessions, reached the chat as a file, and was searched for five of its fields. Called by {@link createProtocol} for `codebook_status`; the whole status and each part of it stand at `codebook://<instance>/status` ({@link readStatusResource}).
 * @param status - The whole status.
 * @param secrets - The learner's secrets, masked before anything is measured or an address is written: a short one (`code`) is part of every address here.
 * @returns The fullest form that fits: its lists get shorter first, and only then a member gives way to its address ({@link foldToFit}), the profiles last.
 * @example leanStatusOf(await service.status(), new Set()) // => { instanceId: '…', profiles: [{ id: 'repository-browser', …, helpUri: 'codebook://help/repository-browser' }, …], … }
 */
export function leanStatusOf(
  status: WholeStatus,
  secrets: ReadonlySet<string>,
): object {
  const uri = `codebook://${status.instanceId}/status`
  const masked = maskLearnerSecretData(status, secrets)
  // A profile's id is Codebook's own word and part of its address.
  const profiles = masked.profiles.map((profile, index) => ({
    ...profile,
    id: status.profiles[index]?.id ?? profile.id,
  }))
  let answer: object = {}
  for (const limit of STATUS_LIST_LIMITS) {
    answer = statusWithin({ ...masked, profiles }, uri, limit)
    if (answerBytesOf(answer) <= CHAT_ANSWER_LIMIT_BYTES) return answer
  }
  return Object.assign(
    {},
    foldToFit(answer, uri, CHAT_ANSWER_LIMIT_BYTES, NEEDED_STATUS_MEMBERS),
  )
}
