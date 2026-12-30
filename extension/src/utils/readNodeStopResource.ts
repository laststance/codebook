import { NODE_TEST_PROFILE } from '../constants'
import { EvidenceIntegrityError, StudyError } from '../errors'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import type { ResourceContent } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { StudyRecord, StudyService } from '../service'

import { declaredInspectionsByStop } from './declaredInspectionsByStop'
import { declaredLineIfMoved } from './declaredLineIfMoved'
import { maskFactString } from './maskFactString'
import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { maskSavedFacts } from './maskSavedFacts'
import { createHistoryJsonPager } from './readNodeRunHistoryResource'
import { readStopDetail } from './readStopDetail'
import { testStopNotesOf } from './testStopNotesOf'
import { unreadNodeTestFacts } from './unreadNodeTestFacts'

/** The prepared declaration and sources of a Node test run. */
type PreparedNodeTest = NonNullable<StudyRecord['nodePrepared']>

/**
 * Answers the exact cited source a test's stop paused in, once its hash was checked again.
 * @param uri - The address read.
 * @param prepared - The run's prepared declaration, which retains its cited sources.
 * @param stop - The stop.
 * @returns The source's exact text.
 * @throws When the retained text no longer has the stop's hash.
 */
function readStopSource(
  uri: string,
  prepared: PreparedNodeTest,
  stop: NodeTestSourceStop,
): ResourceContent {
  const source = prepared.descriptor.sources.find(
    (candidate) => candidate.path === stop.source.path,
  )
  if (
    !source ||
    source.hash !== stop.source.hash ||
    sha256(source.text) !== stop.source.hash
  )
    throw new EvidenceIntegrityError(
      'The cited Node source no longer matches its retained hash.',
    )
  return { uri, mimeType: 'text/typescript', text: source.text, masked: true }
}

/**
 * Answers the resources of one recorded stop of a Node test run: its facts and names, its whole recorded state, or its source.
 *
 * Why it exists: the chat reads each stop before it explains it while the learner waits, so the stop's own address answers in one page and the debugger's whole state has an address of its own ({@link readStopDetail}). Called by {@link readRunPart}.
 * @param service - The service that owns the run and knows the learner's secrets.
 * @param record - The run.
 * @param uri - The address read.
 * @param suffix - What follows the run in that address.
 * @returns The first or requested page, the source's text, or `undefined` for an address that names no stop.
 * @throws `NOT_FOUND` for a run of another profile or a stop that is not committed.
 * @example readNodeStopResource(service, record, uri, 'node-stops/0') // the first stop's facts
 */
export function readNodeStopResource(
  service: StudyService,
  record: StudyRecord,
  uri: string,
  suffix: string,
): ResourceContent | undefined {
  const route =
    /^node-stops\/(0|[1-9]\d*)(\/debugger-snapshot|\/source\/typescript)?(?:\/(pages\/[a-f0-9]{64}\/(?:0|[1-9]\d*)))?$/.exec(
      suffix,
    )
  if (!route) return undefined
  if (record.profile !== NODE_TEST_PROFILE || !record.nodePrepared)
    throw new StudyError(
      'NOT_FOUND',
      'No Node test source stop exists for this run.',
    )
  const index = Number(route[1])
  // The address names the declared stop: a run that went on without one holds fewer stops than that.
  const stop = record.nodeStops?.find((candidate) => candidate.index === index)
  if (!stop)
    throw new StudyError(
      'NOT_FOUND',
      'The requested Node test source stop has not been committed.',
    )
  if (route[2] === '/source/typescript')
    return readStopSource(uri, record.nodePrepared, stop)
  const { configuration } = record.nodePrepared
  const stopUri = service.uri(record.id, `node-stops/${index}`)
  const wantsSnapshot = route[2] === '/debugger-snapshot'
  // The facts and the snapshot pass the saved-history rule again before anything of them is served.
  const facts = maskSavedFacts(stop.facts)
  const debuggerSnapshot = maskSavedDebugSnapshot(stop.debuggerSnapshot)
  const withdrawal = service.nodeStopWithdrawal(record, stop)
  const place = `declared stop ${index + 1} of ${declaredInspectionsByStop(configuration).length}`
  return readStopDetail(
    createHistoryJsonPager(service),
    {
      index,
      historical: true,
      participant: 'server',
      // A pause no test owns is said as a pause of the run alone, with the sentence that withdrew it.
      ...(withdrawal === undefined
        ? {
            reason: `The test reached ${place} and paused before the code at this position ran.`,
          }
        : {
            reason: `The run paused at ${place} before the code at this position ran. Codebook attributes this pause to no test, so do not explain it as the cited test's.`,
            unattributed: { reason: withdrawal },
          }),
      // The line on which the test stood, as in the run's `nodeTest.stops`.
      source: {
        ...stop.source,
        line: stop.frame.line,
        column: stop.frame.column,
        uri: `${stopUri}/source/typescript`,
      },
      frame: {
        name: stop.frame.name,
        line: stop.frame.line,
        column: stop.frame.column,
      },
      ...declaredLineIfMoved(stop.source, stop.frame),
      ...testStopNotesOf(stop),
      facts,
      unavailable: unreadNodeTestFacts(configuration, {
        index,
        facts,
        debuggerSnapshot,
      }),
      // The debugger's own variables of the declared facts belong to the whole state: the facts hold their values already.
      ...(wantsSnapshot && {
        variables: stop.variables.map((variable) => ({
          ...variable,
          value: maskFactString(variable.value),
        })),
      }),
      debuggerSnapshot,
    },
    stopUri,
    wantsSnapshot,
    route[3],
  )
}
