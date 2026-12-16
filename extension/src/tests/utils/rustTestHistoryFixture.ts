import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'

import type { NodeHistoryRepository } from '../../nodeHistoryRepository'
import type { NodeScriptLearningMaterialContent } from '../../nodeScriptLearningSchemas'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { RustTestConfiguration } from '../../rustTestConfigSchemas'
import type { RustTestHistoryRecorder } from '../../rustTestHistoryRecorder'
import type {
  RustTestEnd,
  RustTestEndVerdict,
  RustTestTargetFacts,
} from '../../rustTestHistorySchemas'
import type { RustTestHistorySink } from '../../rustTestHistorySink'
import type { RustTestSealCause } from '../../rustTestHistoryWriter'
import type { RustTestCapture } from '../../rustTestRuntimeTypes'
import type { NodeTestFact } from '../../utils/inspectNodeTestVariables'
import { recordedPath } from '../../utils/recordedPath'
import { startRustTestHistory } from '../../utils/startRustTestHistory'

import { openServerRepository } from './nodeServerHistoryFixture'

/** The `.rs` file every Rust history test declares its test and stops in. */
export const RUST_SOURCE_PATH = 'src/levenshtein.rs'

/** The text of {@link RUST_SOURCE_PATH}: a function with a unit test below it. */
export const RUST_SOURCE_TEXT = [
  "pub fn closest_match<'a>(word: &str, candidates: &[&'a str]) -> Option<&'a str> {",
  '    let mut best = None;',
  '    for candidate in candidates {',
  '        let distance = levenshtein(word, candidate);',
  '        if distance <= 2 {',
  '            best = Some(*candidate);',
  '        }',
  '    }',
  '    best',
  '}',
  '',
  '#[cfg(test)]',
  'mod tests {',
  '    #[test]',
  '    fn closest_match_finds_typo() {',
  '        assert_eq!(super::closest_match("dta", &["data", "meta"]), Some("data"));',
  '    }',
  '}',
  '',
].join('\n')

/** The exact libtest path of the declared test. */
export const RUST_TEST_NAME = 'tests::closest_match_finds_typo'

/** The line of each declared stop, by declared index: up to the eight stops a Rust run declares. */
const RUST_STOP_LINES = [4, 6, 9, 16, 2, 3, 5, 8]

/** The column every recorded stop of the fixture paused at. */
const RUST_STOP_COLUMN = 9

/** What Cargo resolved for the fixture's run, with each tool's whole version line, as the run reports it. */
export const RUST_TARGET_FACTS: RustTestTargetFacts = {
  packageName: 'fallow-types',
  target: { kind: 'lib', name: 'fallow_types' },
  toolchain: {
    cargoVersion: 'cargo 1.100.0 (5f3e1a2b4 2026-11-20)',
    rustcVersion: 'rustc 1.100.0 (8c1b2d3e4 2026-11-20)',
    lldbDapVersion: 'LLVM version 21.0.0 (lldb-2100.0.17.203)',
  },
  prettyPrintersLoaded: true,
}

/** libtest's verdict of a passing test, as the parser gives it. */
export const RUST_PASSED_VERDICT: RustTestEndVerdict = {
  outcome: 'passed',
  exitCode: 0,
  passed: 1,
  failed: 0,
  ignored: 0,
  ranCount: 1,
}

/** One step reference of a Rust history's learning material, as the script material schema defines it. */
type RustStepReference =
  NodeScriptLearningMaterialContent['steps'][number]['reference'] & {}

/**
 * Builds a learning material whose steps cite the given references of a Rust history, one observed step each.
 * @param references - The references to cite, in step order.
 * @returns The material's content.
 * @example await repository.rustTestHistories.saveLearningMaterial(studyId, 0, rustTestMaterialCiting([{ type: 'end', sequence: 6 }]))
 */
export function rustTestMaterialCiting(
  references: RustStepReference[],
): NodeScriptLearningMaterialContent {
  return {
    question: 'How does closest_match pick the typo fix?',
    title: 'Finding the closest match',
    summary: 'The test asks for the candidate nearest to a misspelled word.',
    participants: [{ id: 'test', label: 'Rust test' }],
    steps: references.map((reference, index) => ({
      id: `step-${index + 1}`,
      from: 'test',
      to: 'test',
      label: `${reference.type} ${index + 1}`,
      explanation: `The ${reference.type} happens.`,
      evidence: 'observed' as const,
      reference,
    })),
  }
}

/** How the snapshot of one recorded stop reads: whole (stack, Locals with one level of fields, source), Locals not listed, or no snapshot at all. */
type RustStopSnapshotForm = 'whole' | 'locals-not-listed' | 'none'

/** One stop the fixture's run captures, for {@link runRustTestHistory}. @example { index: 1, snapshot: 'locals-not-listed' } */
export type RustStopScript = {
  /** The declared stop index. */
  index: number
  /** The snapshot's form; `whole` by default. */
  snapshot?: RustStopSnapshotForm
  /** The facts the run read; one `value:word` fact by default. */
  facts?: NodeTestFact[]
  /** The required inspections the debugger could not read, as `<mode>:<path>`. */
  unavailable?: string[]
  /** The paused function's name; `levenshtein::closest_match` by default. */
  frameName?: string
  /** The Locals of a whole snapshot, replacing the default three (with one level of fields under `candidates`). */
  locals?: ReplayDebugSnapshot['variables']
  /** Limitations a whole snapshot carries beside the caller-frame one. */
  limitations?: string[]
}

/**
 * Builds the snapshot a stop of the fixture's run carries in the shape the Rust capture builds it: the stopped frame with its verified source text and its Locals (one level of fields), a caller frame with its recorded location and no values.
 * @param options - The stop's line, the recorded path of its file, its function name, its Locals and its extra limitations.
 * @returns The snapshot.
 * @example rustStopSnapshot({ line: 4, path: 'src/levenshtein.rs' }).frames[0]?.source?.name // => 'src/levenshtein.rs'
 */
export function rustStopSnapshot(options: {
  line: number
  path: string
  frameName?: string
  locals?: ReplayDebugSnapshot['variables']
  limitations?: string[]
}): ReplayDebugSnapshot {
  const variables = options.locals ?? [
    { name: 'word', value: '"dta"', type: '&str', children: [] },
    {
      name: 'candidates',
      value: 'size=2',
      type: '&[&str]',
      children: [3, 4],
    },
    { name: 'best', value: 'None', type: 'Option<&str>', children: [] },
    { name: '[0]', value: '"data"', type: '&str', children: [] },
    { name: '[1]', value: '"meta"', type: '&str', children: [] },
  ]
  // Only the variables no other variable names as a child are the scope's own locals.
  const children = new Set(variables.flatMap((variable) => variable.children))
  const locals = variables.flatMap((_variable, index) =>
    children.has(index) ? [] : [index],
  )
  return {
    version: 1,
    frames: [
      {
        name: options.frameName ?? 'levenshtein::closest_match',
        line: options.line,
        column: RUST_STOP_COLUMN,
        source: {
          name: options.path,
          text: RUST_SOURCE_TEXT,
          hash: sha256(RUST_SOURCE_TEXT),
          line: options.line,
        },
        scopes: [{ name: 'Locals', variables: locals }],
      },
      {
        name: 'levenshtein::tests::closest_match_finds_typo',
        line: 16,
        column: RUST_STOP_COLUMN,
        recordedLocation: { name: 'levenshtein.rs', path: options.path },
        scopes: [],
      },
    ],
    variables,
    limitations: [
      'Values were recorded for the stopped function only.',
      ...(options.limitations ?? []),
    ],
  }
}

/**
 * Builds the snapshot of a stop whose Locals the debugger did not list in time: the stack and the source, the scope with its fixed reason and no variable.
 * @param options - The stop's line and the recorded path of its file.
 * @returns The snapshot.
 * @example rustLocalsNotListedSnapshot({ line: 4, path: 'src/levenshtein.rs' }).frames[0]?.scopes[0]?.variables // => []
 */
function rustLocalsNotListedSnapshot(options: {
  line: number
  path: string
}): ReplayDebugSnapshot {
  const whole = rustStopSnapshot({ ...options, locals: [] })
  const [top, ...callers] = whole.frames
  return {
    ...whole,
    frames: [
      {
        ...top!,
        scopes: [
          {
            name: 'Locals',
            variables: [],
            unavailable: 'The locals of this function were not listed in time.',
          },
        ],
      },
      ...callers,
    ],
  }
}

/**
 * Builds what the run's debugger reads at one declared stop of {@link RUST_SOURCE_PATH}, as the run hands it to the history sink.
 * @param stop - The stop to capture.
 * @param path - The declared path of the stop's file.
 * @returns The capture.
 * @example rustStopCapture({ index: 0 }, RUST_SOURCE_PATH).source.line // => 4
 */
export function rustStopCapture(
  stop: RustStopScript,
  path: string,
): RustTestCapture {
  const line = RUST_STOP_LINES[stop.index] ?? 2
  return {
    stopIndex: stop.index,
    source: {
      path,
      hash: sha256(RUST_SOURCE_TEXT),
      line,
      column: RUST_STOP_COLUMN,
    },
    frame: {
      name: stop.frameName ?? 'levenshtein::closest_match',
      line,
      column: RUST_STOP_COLUMN,
    },
    facts: stop.facts ?? [{ path: 'word', mode: 'value', display: '"dta"' }],
    unavailableFacts: stop.unavailable ?? [],
    capturedAtMs: Date.parse('2026-12-13T00:00:01.000Z'),
  }
}

/**
 * Builds the snapshot the fixture's run hands the sink for one stop, in the stop's form.
 * @param stop - The stop.
 * @param path - The recorded path of the stop's file.
 * @returns The snapshot, or `undefined` for a stop without one.
 */
function snapshotOf(
  stop: RustStopScript,
  path: string,
): ReplayDebugSnapshot | undefined {
  const line = RUST_STOP_LINES[stop.index] ?? 2
  if (stop.snapshot === 'none') return undefined
  if (stop.snapshot === 'locals-not-listed')
    return rustLocalsNotListedSnapshot({ line, path })
  return rustStopSnapshot({
    line,
    path,
    frameName: stop.frameName,
    locals: stop.locals,
    limitations: stop.limitations,
  })
}

/**
 * Builds the declaration of the fixture's run: the test in {@link RUST_SOURCE_PATH} (or another path) with one declared stop per index, each with one required value.
 * @param declaredStops - How many stops it declares (1 to 8).
 * @param path - The declared path of the test and stop file.
 * @returns The declaration.
 * @example rustTestConfiguration(2, RUST_SOURCE_PATH).additionalStops?.length // => 1
 */
export function rustTestConfiguration(
  declaredStops: number,
  path: string,
): RustTestConfiguration {
  const hash = sha256(RUST_SOURCE_TEXT)
  const inspections = [{ path: 'word', mode: 'value' as const, required: true }]
  return {
    version: 1,
    adapter: 'cargo-test',
    book: {
      bookId: 'rust-book',
      revision: 1,
      nodeId: 'closest-match',
      anchorIndex: 0,
    },
    package: 'fallow-types',
    testFile: path,
    testHash: hash,
    testName: RUST_TEST_NAME,
    source: { path, hash, line: RUST_STOP_LINES[0]!, column: 1 },
    inspections,
    additionalStops: Array.from({ length: declaredStops - 1 }, (_, index) => ({
      path,
      hash,
      line: RUST_STOP_LINES[index + 1] ?? 2,
      column: 1,
      anchorIndex: 0,
      inspections,
    })),
  }
}

/** What {@link runRustTestHistory} drives through the sink, in order: the target, the output, the stops, then the end. @example { stops: [{ index: 0 }], output: ['running 1 test\n'], end: { kind: 'exited', verdict: RUST_PASSED_VERDICT, stopsReached: [0], stopsNotReached: [] } } */
export type RustRunScript = {
  /** How many stops the header declares; one more than the largest stop index by default, at least 1. */
  declaredStops?: number
  /** The stops the run captures, in order. */
  stops?: RustStopScript[]
  /** Output lines the test printed before the end, each with its line break; a plain text is stdout. */
  output?: Array<string | { channel: 'stdout' | 'stderr'; text: string }>
  /** What Cargo resolved; {@link RUST_TARGET_FACTS} by default, `null` for a run that reports no target. */
  target?: RustTestTargetFacts | null
  /** How the run ended; absent seals the history without the run's own end (a derived `stopped` end, or `failed` for {@link sealCause}). */
  end?: RustTestEnd
  /** The service's cause for a seal without the run's own end. */
  sealCause?: RustTestSealCause
  /** Hides private roots in every recorded text; defaults to leaving text as is. */
  hideRoots?: (text: string) => string
  /** The declared path of the test and stop file; {@link RUST_SOURCE_PATH} by default. */
  sourcePath?: string
  /** The run's question. */
  question?: string
}

/**
 * Starts a Rust test history through {@link startRustTestHistory}, feeds its sink the way a run would (target, output, stops, the end), seals it through the recorder and returns what a test reads. It drives the real sink, recorder, writer and store, so slices that read a sealed Rust history make one in one call.
 * @param context - The test whose end removes the learning directory.
 * @param script - What the run reports.
 * @param existing - A repository to write into, when the test already holds one.
 * @returns The repository, the study id and the recorder.
 * @example const { repository, studyId } = await runRustTestHistory(context, { stops: [{ index: 0 }], end: { kind: 'exited', verdict: RUST_PASSED_VERDICT, stopsReached: [0], stopsNotReached: [] } })
 */
export async function runRustTestHistory(
  context: TestContext,
  script: RustRunScript,
  existing?: NodeHistoryRepository,
): Promise<{
  repository: NodeHistoryRepository
  studyId: string
  recorder: RustTestHistoryRecorder
}> {
  const repository =
    existing ?? (await openServerRepository(context)).repository
  const { recorder, studyId } = await startRustTestRecorder(repository, script)
  // The run holds the sink by its interface only; the fixture drives it the same way.
  const sink: RustTestHistorySink = recorder.sink
  const hideRoots = script.hideRoots ?? ((text: string): string => text)
  const sourcePath = script.sourcePath ?? RUST_SOURCE_PATH
  let elapsedMs = 0
  if (script.target !== null)
    sink.target(elapsedMs, script.target ?? RUST_TARGET_FACTS)
  for (const line of script.output ?? []) {
    const { channel, text } =
      typeof line === 'string'
        ? { channel: 'stdout' as const, text: line }
        : line
    sink.output((elapsedMs += 10), channel, text)
  }
  for (const stop of script.stops ?? [])
    sink.stop(
      (elapsedMs += 10),
      1,
      rustStopCapture(stop, sourcePath),
      snapshotOf(stop, recordedPath(sourcePath, hideRoots)),
    )
  if (script.end) sink.end((elapsedMs += 10), script.end)
  await recorder.seal(script.sealCause, HISTORY_TEST_START_BOUND_MS)
  return { repository, studyId, recorder }
}

/** Real-disk start and seal bound for test fixtures under heavy c8/CI CPU load. */
const HISTORY_TEST_START_BOUND_MS = 60_000

/**
 * Starts a Rust test history with the fixture's declaration and returns its recorder, for a test that drives the sink itself.
 * @param repository - The repository to write into.
 * @param script - The declared stops, the path, the question and the root hider of the run.
 * @returns The recorder and the history's study id.
 * @throws When the history could not start.
 * @example const { recorder } = await startRustTestRecorder(repository, { declaredStops: 1 })
 */
export async function startRustTestRecorder(
  repository: NodeHistoryRepository,
  script: Pick<
    RustRunScript,
    'declaredStops' | 'stops' | 'hideRoots' | 'sourcePath' | 'question'
  >,
): Promise<{ recorder: RustTestHistoryRecorder; studyId: string }> {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const highestIndex = Math.max(
    0,
    ...(script.stops ?? []).map((stop) => stop.index),
  )
  const configuration = rustTestConfiguration(
    script.declaredStops ?? highestIndex + 1,
    script.sourcePath ?? RUST_SOURCE_PATH,
  )
  const begun = await startRustTestHistory({
    repository,
    workspace: '/nonexistent-workspace',
    run: {
      instanceId,
      runId,
      createdAtMs: Date.parse('2026-12-13T00:00:00.000Z'),
      question: script.question ?? 'How does closest_match pick the typo fix?',
      configuration,
      configurationHash: sha256(JSON.stringify(configuration)),
    },
    hideRoots: script.hideRoots ?? ((text) => text),
    describeCause: String,
    startBoundMs: HISTORY_TEST_START_BOUND_MS,
  })
  if (!('recorder' in begun)) throw new Error(begun.unavailable)
  return { recorder: begun.recorder, studyId: `${instanceId}_${runId}` }
}
