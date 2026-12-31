import { join } from 'node:path'

import {
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  CHROME_EXTENSION_PROFILE,
  EVENT_DETAIL_LIMIT_BYTES,
  EVENT_PAGE_SIZE,
  IMAGE_LIMIT_BYTES,
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_TEST_PROFILE,
  REDACTED_MODULE_LABEL,
  REDACTION_MASK,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_MAP_LIMIT_BYTES,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SOURCE_LIMIT_BYTES,
  SWIFT_TEST_PROFILE,
} from '../constants'
import { EvidenceIntegrityError, StudyError } from '../errors'
import type { ResourceContent } from '../resources'
import type { RuntimeSnapshot, RuntimeSource, RuntimeView } from '../runtime'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { StudyRecord, StudyService } from '../service'

import { declaredStopOfSnapshot } from './declaredStopOfSnapshot'
import { describeStudy } from './describeStudy'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { isPhpObservedSource } from './isPhpObservedSource'
import { maskJournalDetail } from './maskJournalDetail'
import { maskLearnerSecretData } from './maskLearnerSecretData'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { omittedDetail } from './omittedDetail'
import { pauseLabelOf } from './pauseLabelOf'
import {
  assertSafeUnpagedResourceUri,
  projectLiveExplanationForOutput,
  projectResourceObservationFields,
} from './projectResourceSecrets'
import { readBoundedFile } from './readBoundedFile'
import { readMaskedJsonPage } from './readMaskedJsonPage'
import { readNodeStopResource } from './readNodeStopResource'
import { readRunManifest } from './readRunManifest'
import { snapshotSourceHashes } from './snapshotSourceHashes'
import { typedSoFarOf } from './typedTextWords'
import { withScriptUrlMasked } from './withScriptUrlMasked'

/** One read of a part of a run: the service that answers, the run, the whole address and what follows the run in it. */
interface RunPartRead {
  service: StudyService
  record: StudyRecord
  uri: string
  suffix: string
}

/** The learner's secrets as one read hides them, with the epoch that tells whether another became known before the answer left. */
type SecretSnapshot = ReturnType<StudyService['snapshotLearnerSecrets']>

/** The profiles whose events the service keeps with the record; a browser run's stand in its runtime. */
const PROFILES_WITH_RECORD_EVENTS: ReadonlySet<string> = new Set([
  NODE_TEST_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_SCRIPT_PROFILE,
  RUST_TEST_PROFILE,
  RUST_BIN_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  CHROME_EXTENSION_PROFILE,
])

/** The `EVIDENCE_UNAVAILABLE` sentence {@link readPhaseImage} refuses a run's `images/<phase>` resource with, for every profile but the repository browser's, whose captures are the only application images a run stores; a new profile cannot compile without its sentence. */
const IMAGELESS_PROFILE_REFUSALS: Record<
  Exclude<
    ReturnType<StudyService['record']>['profile'],
    typeof REPOSITORY_BROWSER_PROFILE
  >,
  string
> = {
  [CHROME_EXTENSION_PROFILE]:
    'Extension runs have no stored images: the Application view shows the live surface; read the run resource for the stops, the observation and the failure.',
  [NODE_SERVER_PROFILE]:
    'Server runs have no application images: read the run resource for the stop, the response and the failure.',
  [NODE_SCRIPT_PROFILE]:
    'Script runs have no application images: read the run resource for the stops, the end and the output.',
  [RUST_TEST_PROFILE]:
    'Rust test runs have no application images: read the run resource for the stops, the verdict and the output.',
  [RUST_BIN_PROFILE]:
    'Rust binary runs have no application images: read the run resource for the stops, the exit outcome and the output.',
  [SWIFT_TEST_PROFILE]:
    'Swift test runs have no application images: read the run resource for the stops, the result and the output.',
  [BASH_SCRIPT_PROFILE]:
    'Bash script runs have no application images: read the run resource for the stops, the result and the output.',
  [PHP_TEST_PROFILE]:
    'PHP test runs have no application images: read the run resource for the stops, the result and the output.',
  [NODE_TEST_PROFILE]:
    'Node test images are unavailable until video capture is implemented for this profile.',
}

/** Resolves the declared inspection list for one committed snapshot of a live run, or `[]` when unavailable. */
function stopInspectionsOfLiveSnapshot(
  record: StudyRecord,
  snapshotId: string,
) {
  const runtimeSnapshots = record.runtime?.view().snapshots ?? []
  return record.definition
    ? (declaredStopOfSnapshot(
        record.definition.configuration,
        runtimeSnapshots,
        snapshotId,
      )?.stop.inspections ?? [])
    : []
}

/** Projects one run event for `/runs/<run>/events/<cursor>` in a single pass: redacts colliding capture/viewport digests via {@link maskJournalDetail} before size omission, redacts colliding `omittedDetail.sha256`, and masks non-detail event strings. */
function projectEventForResource<
  Event extends { type: string; detail?: unknown },
>(event: Event, secrets: ReadonlySet<string>): Event {
  const { detail, ...rest } = event
  const maskedRest =
    secrets.size > 0 ? maskLearnerSecretData(rest, secrets) : rest
  const maskedDetail =
    detail === undefined || secrets.size === 0
      ? detail
      : maskJournalDetail(event.type, detail, secrets)
  if (
    maskedDetail === undefined ||
    Buffer.byteLength(JSON.stringify(maskedDetail)) <= EVENT_DETAIL_LIMIT_BYTES
  ) {
    return { ...maskedRest, detail: maskedDetail } as Event
  }
  const omitted = omittedDetail(maskedDetail)
  return {
    ...maskedRest,
    detail:
      secrets.size > 0 && hasUnmaskedLearnerSecret(omitted.sha256, secrets)
        ? { ...omitted, sha256: REDACTION_MASK }
        : omitted,
  } as Event
}

/** Answers a value whose learner secrets are hidden already as one JSON resource, bound to the secrets it was hidden with; called for every part of a run that is not paged. @example maskedJson(uri, { events: [] }, service.snapshotLearnerSecrets()).masked // => true */
function maskedJson(
  uri: string,
  value: unknown,
  secretSnapshot: SecretSnapshot,
): ResourceContent {
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(value),
    masked: true,
    maskedEpoch: secretSnapshot.epoch,
  }
}

/**
 * Answers one page of a run's events; called by {@link readRunPart} for `events/<sequence>`.
 * @param read - The read.
 * @param cursorText - The sequence number the page begins after, as the address writes it.
 * @returns The events, and the next page's address while events are left.
 * @throws `INVALID_REFERENCE` for a cursor that is no sequence number.
 * @example readRunEvents(read, '0') // the first page
 */
function readRunEvents(
  { service, record, uri }: RunPartRead,
  cursorText: string,
): ResourceContent {
  const cursor = Number(cursorText)
  if (!/^(0|[1-9]\d*)$/.test(cursorText) || !Number.isSafeInteger(cursor))
    throw new StudyError(
      'INVALID_REFERENCE',
      'Event cursor must be a nonnegative sequence number.',
    )
  const secretSnapshot = service.snapshotLearnerSecrets()
  assertSafeUnpagedResourceUri(uri, secretSnapshot.secrets)
  const events =
    (PROFILES_WITH_RECORD_EVENTS.has(record.profile)
      ? record.nodeEvents
      : record.runtime?.view().events) ?? []
  const page = events
    .filter((event) => event.sequence > cursor)
    .slice(0, EVENT_PAGE_SIZE)
  const last = page.at(-1)?.sequence ?? cursor
  const nextUri = events.some((event) => event.sequence > last)
    ? service.uri(record.id, `events/${last}`)
    : undefined
  if (nextUri) assertSafeUnpagedResourceUri(nextUri, secretSnapshot.secrets)
  return maskedJson(
    uri,
    {
      events: page.map((event) =>
        projectEventForResource(event, secretSnapshot.secrets),
      ),
      nextUri,
      afterSequence: cursor,
      lastSequence: last,
    },
    secretSnapshot,
  )
}

/**
 * Answers one saved explanation of a run; called by {@link readRunPart} for `explanations/<id>`.
 * @param read - The read.
 * @param id - The explanation's id.
 * @returns The explanation, its facts named as the stop declared them where a name would show a secret.
 * @throws `NOT_FOUND` for an id nothing was committed under.
 * @example readRunExplanation(read, explanation.id)
 */
function readRunExplanation(
  { service, record, uri }: RunPartRead,
  id: string,
): ResourceContent {
  const explanation = record.explanations.get(id)
  if (!explanation)
    throw new StudyError('NOT_FOUND', 'No committed explanation with that ID.')
  const secretSnapshot = service.snapshotLearnerSecrets()
  const explained = (record.runtime?.view().snapshots ?? []).find(
    (candidate) =>
      service.uri(
        record.id,
        `snapshots/${encodeURIComponent(candidate.id)}`,
      ) === explanation.snapshotUri,
  )
  const stopInspections = explained
    ? stopInspectionsOfLiveSnapshot(record, explained.id)
    : []
  assertSafeUnpagedResourceUri(uri, secretSnapshot.secrets)
  return maskedJson(
    uri,
    projectLiveExplanationForOutput(
      explanation,
      stopInspections,
      secretSnapshot.secrets,
    ),
    secretSnapshot,
  )
}

/** Refuses an image that has no picture to give: a withheld one, and a preparation pause before any page could be drawn; their sentence says why. Called by {@link readPhaseImage} and {@link readSnapshotImage}. @example assertPictureTaken({ status: 'absent', error: 'The page was not drawn yet.' }) // throws EVIDENCE_UNAVAILABLE */
function assertPictureTaken(
  capture: RuntimeView['captures'][string] | undefined,
): void {
  if (capture?.status === 'withheld' || capture?.status === 'absent')
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      capture.error ?? 'The image was withheld.',
    )
}

/**
 * Reads a picture from a run's evidence and checks that it is the one that was taken; called by {@link readPhaseImage} and {@link readSnapshotImage}.
 * @param uri - The address of the read.
 * @param path - The picture's file.
 * @param hash - The hash it was taken with.
 * @param changed - What the refusal says when the file is another one now.
 * @returns The PNG.
 * @example await readTakenPicture(uri, path, hash, 'Captured image no longer matches its sealed hash.')
 */
async function readTakenPicture(
  uri: string,
  path: string,
  hash: string,
  changed: string,
): Promise<ResourceContent> {
  const bytes = await readBoundedFile(path, IMAGE_LIMIT_BYTES)
  if (sha256(bytes) !== hash) throw new EvidenceIntegrityError(changed)
  return { uri, mimeType: 'image/png', blob: bytes.toString('base64') }
}

/**
 * Answers the latest application image of a phase of the run; called by {@link readRunPart} for `images/<phase>`.
 * @param read - The read.
 * @param requested - The phase, as the address writes it.
 * @returns The PNG.
 * @throws `EVIDENCE_UNAVAILABLE` for a run that stores no images, and for a phase without a confirmed one.
 * @example await readPhaseImage(read, 'after')
 */
async function readPhaseImage(
  { record, uri }: RunPartRead,
  requested: string,
): Promise<ResourceContent> {
  // Only a repository-browser run stores application images; every other run's sentence names what to read instead.
  if (record.profile !== REPOSITORY_BROWSER_PROFILE)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      IMAGELESS_PROFILE_REFUSALS[record.profile],
    )
  const phase = describeStudy(record).capturePhases.find(
    (value) => value === requested,
  )
  const capture = phase && record.runtime?.view().captures[phase]
  assertPictureTaken(capture)
  if (
    !phase ||
    !record.runtime ||
    capture?.status !== 'captured' ||
    !capture.renderer
  )
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'The requested phase has no confirmed image.',
    )
  return readTakenPicture(
    uri,
    join(record.runtime.evidence.directory, capture.file ?? `${phase}.png`),
    capture.renderer.hash,
    'Captured image no longer matches its sealed hash.',
  )
}

/**
 * Answers the application image of one stop; called by {@link readRunPart} for `snapshots/<id>/image`.
 * @param read - The read.
 * @param snapshotPath - The snapshot, as the address writes it.
 * @returns The PNG.
 * @throws `EVIDENCE_UNAVAILABLE` for a stop without a confirmed image.
 * @example await readSnapshotImage(read, 'snapshots/browser-session%3A1')
 */
async function readSnapshotImage(
  { service, record, uri }: RunPartRead,
  snapshotPath: string,
): Promise<ResourceContent> {
  const snapshot = service.snapshot(
    record,
    service.uri(record.id, snapshotPath),
  )
  const capture = record.runtime?.view().snapshotCaptures?.[snapshot.id]
  assertPictureTaken(capture)
  if (
    !record.runtime ||
    capture?.status !== 'captured' ||
    !capture.file ||
    !capture.renderer
  )
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'This snapshot has no confirmed image.',
    )
  return readTakenPicture(
    uri,
    join(record.runtime.evidence.directory, capture.file),
    capture.renderer.hash,
    'Snapshot image no longer matches its sealed hash.',
  )
}

/** Gives the values of a snapshot, and why others could not be read, as a read shows them: a name or text that holds a learner's secret is hidden. Called by {@link readSnapshotInspection} and {@link readSnapshotOverview}. @example shownValuesOf(record, snapshot, new Set()).values // => snapshot.values */
function shownValuesOf(
  record: StudyRecord,
  snapshot: RuntimeSnapshot,
  secrets: ReadonlySet<string>,
) {
  const { values, unavailableValues } = projectResourceObservationFields({
    values: snapshot.values,
    unavailableValues: snapshot.unavailableValues,
    stopInspections: stopInspectionsOfLiveSnapshot(record, snapshot.id),
    secrets,
    rekey: true,
    maskStrings: true,
  })
  return {
    values,
    ...(unavailableValues !== undefined ? { unavailableValues } : {}),
  }
}

/**
 * Answers what a stop's debugger read, with the places it was declared, requested and bound at; called by {@link readRunPart} for `snapshots/<id>/inspection`.
 * @param read - The read.
 * @param snapshotPath - The snapshot, as the address writes it.
 * @param page - The page, or `undefined` for the first.
 * @returns The page.
 * @example readSnapshotInspection(read, 'snapshots/browser-session%3A1', undefined)
 */
function readSnapshotInspection(
  { service, record }: RunPartRead,
  snapshotPath: string,
  page: string | undefined,
): ResourceContent {
  const secretSnapshot = service.snapshotLearnerSecrets()
  const snapshotUri = service.uri(record.id, snapshotPath),
    snapshot = service.snapshot(record, snapshotUri)
  // The declared, requested and bound places of the stop this snapshot answers, from the run itself.
  const boundPlace = service.boundPlace(record, snapshot),
    declaredPlace = boundPlace && {
      line: boundPlace.declaredLine,
      column: boundPlace.declaredColumn,
    }
  const maskedBase = maskLearnerSecretData(
    {
      snapshotUri,
      historical: true,
      pause: snapshot.pause,
      elapsedMs: snapshot.elapsedMs,
      // Only the labels the snapshot carries (a server-render pause's labels; `pageRequests` at a pause of a run with operations; `pageDrawn: false` at a server stop the browser had drawn nothing for); a pause without them gains no key.
      ...pauseLabelOf(snapshot),
      // Only at a pause of a text typed key by key: how much of it the page had received.
      ...typedSoFarOf(snapshot, record.definition),
      // Only for a stop the debugger bound on another line than declared: the sentence that names the paused line.
      ...(boundPlace?.place && { place: boundPlace.place }),
      // The position the debugger bound and paused at; it lies on the declared line or a later line the stop's binding rule accepts, and may differ from the requested column.
      source: {
        hash: snapshot.source.hash,
        line: snapshot.source.line,
        column: snapshot.source.column,
        uri: `${snapshotUri}/source/typescript`,
      },
      // requestedSource keeps its meaning (the declared position); declaredSource says it under its own name, and armed is where the breakpoint was requested when that differs.
      ...(declaredPlace && {
        requestedSource: declaredPlace,
        declaredSource: declaredPlace,
      }),
      ...(boundPlace?.armed && { armed: boundPlace.armed }),
    },
    secretSnapshot.secrets,
  )
  return readMaskedJsonPage(
    service,
    `${snapshotUri}/inspection`,
    {
      ...maskedBase,
      ...shownValuesOf(record, snapshot, secretSnapshot.secrets),
    },
    page,
    { secretSnapshot, alreadyMaskedPayload: true },
  )
}

/**
 * Answers a stop's whole committed snapshot; called by {@link readRunPart} for `snapshots/<id>`.
 * @param read - The read.
 * @param snapshotPath - The snapshot, as the address writes it.
 * @returns The snapshot, its learner secrets hidden.
 * @example readSnapshotOverview(read, 'snapshots/browser-session%3A1')
 */
function readSnapshotOverview(
  { service, record, uri }: RunPartRead,
  snapshotPath: string,
): ResourceContent {
  const snapshotUri = service.uri(record.id, snapshotPath),
    snapshot = service.snapshot(record, snapshotUri)
  const secretSnapshot = service.snapshotLearnerSecrets()
  const { secrets } = secretSnapshot
  assertSafeUnpagedResourceUri(uri, secrets)
  const {
    values: _values,
    unavailableValues: _unavailableValues,
    source,
    ...rest
  } = snapshot
  return maskedJson(
    uri,
    {
      ...maskLearnerSecretData(
        {
          ...rest,
          snapshotUri,
          historical: true,
          sourceUri: `${snapshotUri}/source/typescript`,
        },
        secrets,
      ),
      source:
        secrets.size > 0
          ? withScriptUrlMasked(source, (scriptUrl) =>
              maskLearnerSecretText(scriptUrl, secrets),
            )
          : source,
      ...shownValuesOf(record, snapshot, secrets),
    },
    secretSnapshot,
  )
}

/** The kinds of source a stop keeps, by the last segment of their address: the repository's own, the script that ran and the map between them. */
const SNAPSHOT_SOURCE_KINDS = ['typescript', 'javascript', 'map'] as const
type SnapshotSourceKind = (typeof SNAPSHOT_SOURCE_KINDS)[number]

/**
 * Gives what a kind of a stop's source is served and checked with; called by {@link readSnapshotSource}.
 * @param source - The source the run sealed for the stop.
 * @param snapshot - The stop.
 * @param kind - The kind that is read.
 * @returns
 * - `text`, `mimeType`: what is served
 * - `limitBytes`: the most the served text may take
 * - `sealedHash`: the hash the stop was sealed with, and `keptHash`: the hash of the bytes the run still holds. A masked copy, and the one module of a script that holds many, cannot hash to the executed bytes' hash, so for those the executed bytes' own hash stands; the TypeScript source is never masked.
 * @example sourceOfKind(source, snapshot, 'map').mimeType // => 'application/json'
 */
function sourceOfKind(
  source: RuntimeSource,
  snapshot: RuntimeSnapshot,
  kind: SnapshotSourceKind,
) {
  const sealed = snapshotSourceHashes(snapshot)
  const executed = source.executedHashes
  switch (kind) {
    case 'typescript':
      return {
        text: source.source,
        mimeType: 'text/typescript',
        limitBytes: REPOSITORY_SOURCE_LIMIT_BYTES,
        sealedHash: sealed.typescript,
        keptHash: sha256(source.source),
      }
    case 'javascript':
      return {
        // The label stays after the last line, so no line number moves.
        text: source.redacted
          ? `${source.javascript}\n${REDACTED_MODULE_LABEL}\n`
          : source.javascript,
        mimeType: 'text/javascript',
        limitBytes: REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
        sealedHash: sealed.javascript,
        keptHash: executed?.javascript ?? sha256(source.javascript),
      }
    case 'map':
      return {
        text: source.sourceMap,
        mimeType: 'application/json',
        limitBytes: REPOSITORY_MAP_LIMIT_BYTES,
        sealedHash: sealed.sourceMap,
        keptHash: executed?.sourceMap ?? sha256(source.sourceMap),
      }
  }
}

/**
 * Gives the source of a pause in PHP: the cited file as it stood at the pause, which the snapshot itself holds, since PHP runs that file and no module beside it.
 * Called by {@link readSnapshotSource}.
 * @param source - The pause's source.
 * @param kind - The kind that is read.
 * @returns What {@link sourceOfKind} gives for the repository's own text.
 * @throws `NOT_FOUND` for the script or the map, which PHP does not have.
 * @example phpSourceOfKind(snapshot.source, 'typescript').mimeType // => 'text/x-php'
 */
function phpSourceOfKind(
  { text, hash }: Pick<RuntimeSnapshot['source'], 'text' | 'hash'>,
  kind: SnapshotSourceKind,
) {
  if (kind !== 'typescript')
    throw new StudyError(
      'NOT_FOUND',
      'PHP ran the cited file itself: this pause has no JavaScript and no source map.',
    )
  return {
    text,
    mimeType: 'text/x-php',
    limitBytes: REPOSITORY_SOURCE_LIMIT_BYTES,
    sealedHash: hash,
    keptHash: sha256(text),
  }
}

/** Gives what is served for a kind of a stop's source, from the module the run sealed or from the file PHP ran. Called by {@link readSnapshotSource}. @throws `EVIDENCE_UNAVAILABLE` when the run holds no source for the stop. @example servedSourceOf(record, snapshot, 'map').mimeType // => 'application/json' */
function servedSourceOf(
  record: StudyRecord,
  snapshot: RuntimeSnapshot,
  kind: SnapshotSourceKind,
) {
  if (isPhpObservedSource(snapshot.source))
    return phpSourceOfKind(snapshot.source, kind)
  const source = record.runtime?.source(snapshot.itemId, snapshot.id)
  if (!source)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'The sealed source is unavailable.',
    )
  return sourceOfKind(source, snapshot, kind)
}

/**
 * Answers one kind of the source a stop was sealed with; called by {@link readRunPart} for `snapshots/<id>/source/<kind>`.
 * @param read - The read.
 * @param snapshotPath - The snapshot, as the address writes it.
 * @param kind - The kind that is read.
 * @returns The source's exact text, or its masked copy with the label that says so.
 * @throws `EVIDENCE_UNAVAILABLE` when the run holds no source for the stop; an {@link EvidenceIntegrityError} for a text above its limit or of another hash.
 * @example readSnapshotSource(read, 'snapshots/browser-session%3A1', 'typescript')
 */
function readSnapshotSource(
  { service, record, uri }: RunPartRead,
  snapshotPath: string,
  kind: SnapshotSourceKind,
): ResourceContent {
  const snapshot = service.snapshot(
    record,
    service.uri(record.id, snapshotPath),
  )
  const { text, mimeType, limitBytes, sealedHash, keptHash } = servedSourceOf(
    record,
    snapshot,
    kind,
  )
  const limit =
    snapshot.actionId === REPOSITORY_BROWSER_ACTION
      ? limitBytes
      : SOURCE_LIMIT_BYTES
  // The limit applies to the exact text returned, the label line of a redacted module included.
  if (Buffer.byteLength(text) > limit || keptHash !== sealedHash)
    throw new EvidenceIntegrityError(
      'Captured source exceeds limits or its sealed hash changed.',
    )
  // A sealed source is the repository's own code: its exact bytes are bound by its seal hash.
  return { uri, mimeType, text, masked: true }
}

/** One kind of part of a run: what its address reads after the run's own, and what answers it with the address's groups. */
type RunPartRoute = {
  address: RegExp
  read: (
    read: RunPartRead,
    first: string,
    second: string | undefined,
  ) => ResourceContent | Promise<ResourceContent>
}

/** The parts of a run that have an address of their own; no address fits two of them. */
const RUN_PART_ROUTES: readonly RunPartRoute[] = [
  { address: /^events\/(.*)$/s, read: readRunEvents },
  { address: /^explanations\/(.*)$/s, read: readRunExplanation },
  { address: /^images\/(.*)$/s, read: readPhaseImage },
  { address: /^(snapshots\/[^/]+)\/image$/, read: readSnapshotImage },
  {
    address:
      /^(snapshots\/[^/]+)\/inspection(?:\/(pages\/[a-f0-9]{64}\/(?:0|[1-9]\d*)))?$/,
    read: readSnapshotInspection,
  },
  { address: /^(snapshots\/[^/]+)$/, read: readSnapshotOverview },
  ...SNAPSHOT_SOURCE_KINDS.map((kind): RunPartRoute => ({
    address: new RegExp(`^(snapshots/[^/]+)/source/${kind}$`),
    read: (read, snapshotPath) => readSnapshotSource(read, snapshotPath, kind),
  })),
]

/**
 * Answers a part of a run: its manifest, events, stops, explanations, images and sources. Called by {@link readResource} for every address below a run's own, once the run's evidence may be read.
 * @param read - The read.
 * @returns The part's content.
 * @throws `NOT_FOUND` for an address that names no part, and what the part's own reader throws.
 * @example await readRunPart({ service, record, uri, suffix: 'events/0' })
 */
export async function readRunPart(read: RunPartRead): Promise<ResourceContent> {
  const { service, record, uri, suffix } = read
  const manifest =
    /^manifest(?:\/(pages\/[a-f0-9]{64}\/(?:0|[1-9]\d*)))?$/.exec(suffix)
  if (manifest) return readRunManifest(service, record, manifest[1])
  for (const { address, read: readPart } of RUN_PART_ROUTES) {
    const match = address.exec(suffix)
    if (match?.[1] !== undefined) return readPart(read, match[1], match[2])
  }
  const nodeStop = readNodeStopResource(service, record, uri, suffix)
  if (nodeStop) return nodeStop
  throw new StudyError('NOT_FOUND', 'Unknown resource kind.')
}
