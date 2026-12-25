import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'

import type { BashScriptConfiguration } from '../../bashScriptConfigSchemas'
import { BASH_SCRIPT_PROFILE } from '../../constants'
import type { NodeHistoryRepository } from '../../nodeHistoryRepository'
import { OwnedBashScriptRun } from '../../ownedBashScriptRun'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { startBashScriptHistory } from '../../utils/startBashScriptHistory'
import type { RustLldbEditorApi } from '../../vscodeRustLldbDebugger'
import { createHarness } from '../helpers'

import { bashDeclaration } from './bashScriptRunHarness'
import { defer } from './defer'
import { fakeLldbEditor } from './fakeLldbDap'
import { openServerRepository } from './nodeServerHistoryFixture'

const executeFile = promisify(execFile)

/** The script of the service and replay tests; it counts files and ends with the code it is given. */
export const COUNT_SCRIPT = [
  '#!/bin/bash',
  'count_files() {',
  '  local folder="$1" total=0 names=()',
  '  for name in "$folder"/*; do',
  '    names+=("${name##*/}")',
  '    total=$((total + 1))',
  '  done',
  '  echo "$total files: ${names[*]}"',
  '}',
  'count_files "$1"',
  'exit "${2:-0}"',
  '',
].join('\n')
export const COUNT_SCRIPT_HASH = sha256(COUNT_SCRIPT)
const COUNTED = { 'data/a.txt': 'a\n', 'data/b.txt': 'b\n' }

/** A file that {@link CHECK_SCRIPT} sources: a Bash file without an extension and without a `#!` line. */
export const SECTIONS_SCRIPT = [
  '# shellcheck shell=bash',
  'list_sections() {',
  '  local name',
  '  for name in intro usage; do',
  '    echo "section $name"',
  '  done',
  '}',
  '',
].join('\n')
const CHECK_SCRIPT = [
  '#!/bin/bash',
  '. scripts/sections',
  'list_sections',
  '',
].join('\n')

/** Writes the files of a project folder and makes one of them the script to run. */
async function writeScriptFiles(
  directory: string,
  script: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  await chmod(join(directory, script), 0o755)
}

/** Writes the script and the files it counts. */
const writeCountRepository = (directory: string): Promise<void> =>
  writeScriptFiles(directory, 'scripts/count', {
    'scripts/count': COUNT_SCRIPT,
    ...COUNTED,
  })

/** The declaration of one run of {@link COUNT_SCRIPT}, paused in its loop and at its `echo`. */
export function countDeclaration(
  directory: string,
  exitCode = '0',
): BashScriptConfiguration {
  const declaration = bashDeclaration(
    directory,
    'scripts/count',
    [
      { path: 'scripts/count', line: 5, values: ['folder', 'total'] },
      { path: 'scripts/count', line: 8, values: ['total', 'names'] },
    ],
    { args: ['data', exitCode] },
  )
  return {
    ...declaration,
    book: { bookId: 'tools', revision: 1, nodeId: 'count', anchorIndex: 0 },
  }
}

const runClock = {
  now: () => performance.now(),
  set: (callback: () => void, delayMs: number) => {
    const timer = setTimeout(callback, delayMs)
    return (): void => clearTimeout(timer)
  },
}

/** The run of a declaration with the real debugger and the real Bash behind a fake editor. */
async function createRun(
  input: Omit<
    ConstructorParameters<typeof OwnedBashScriptRun>[0],
    'debugger' | 'runClock' | 'env'
  >,
  onEditor: (fake: Awaited<ReturnType<typeof fakeLldbEditor>>) => void = () =>
    undefined,
): Promise<OwnedBashScriptRun> {
  const fake = await fakeLldbEditor()
  onEditor(fake)
  return new OwnedBashScriptRun({
    ...input,
    env: { PATH: '/usr/bin:/bin' },
    debugger: new fake.debuggerModule.VscodeRustLldbDebugger(
      fake.host,
      fake.editor as unknown as RustLldbEditorApi,
    ),
    runClock,
  })
}

/**
 * Runs {@link COUNT_SCRIPT} for real, with both stops, and seals its history in a repository of histories.
 * Called by the history and replay tests; the project folder is the caller's.
 * @param repository - Where the history goes.
 * @param directory - The project folder, where the script is written.
 * @param changes - What the declaration says otherwise than {@link countDeclaration}.
 * @returns The study's id.
 */
export async function recordCountRun(
  repository: NodeHistoryRepository,
  directory: string,
  changes: Partial<BashScriptConfiguration> = {},
): Promise<string> {
  await writeCountRepository(directory)
  return recordRun(
    repository,
    directory,
    { ...countDeclaration(directory), ...changes },
    {
      question: 'How does the script count the files?',
      cited: { path: 'scripts/count', text: COUNT_SCRIPT },
    },
  )
}

/**
 * Runs a script that sources {@link SECTIONS_SCRIPT} for real, with both stops in the sourced file, and seals its history.
 * Called by the replay tests; the project folder is the caller's.
 * @param repository - Where the history goes.
 * @param directory - The project folder, where the files are written.
 * @returns The study's id.
 */
export async function recordSourcedRun(
  repository: NodeHistoryRepository,
  directory: string,
): Promise<string> {
  await writeScriptFiles(directory, 'scripts/check', {
    'scripts/check': CHECK_SCRIPT,
    'scripts/sections': SECTIONS_SCRIPT,
  })
  const declaration = bashDeclaration(directory, 'scripts/check', [
    { path: 'scripts/sections', line: 3, values: ['$#'] },
    { path: 'scripts/sections', line: 5, values: ['name'] },
  ])
  return recordRun(repository, directory, declaration, {
    question: 'Which sections does the check read?',
    cited: { path: 'scripts/sections', text: SECTIONS_SCRIPT },
  })
}

/** Runs a declaration with two stops for real, goes on at both, and seals its history; gives the study's id. */
async function recordRun(
  repository: NodeHistoryRepository,
  directory: string,
  configuration: BashScriptConfiguration,
  {
    question,
    cited,
  }: { question: string; cited: { path: string; text: string } },
): Promise<string> {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const begun = await startBashScriptHistory({
    repository,
    workspace: directory,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 24, 2, 0, 0),
      question,
      configuration,
      configurationHash: 'a'.repeat(64),
    },
    hideRoots: (text) => text.replaceAll(directory, '<workspace>'),
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  if (!('recorder' in begun)) throw new Error(begun.unavailable)
  const { recorder } = begun
  const run = await createRun({
    runId,
    workspace: directory,
    configuration,
    citedSources: [
      {
        ...cited,
        hash: sha256(cited.text),
        lineCount: cited.text.split('\n').length,
      },
    ],
    confirmRun: async () => true,
    onConfirmed: async () => recorder.sink,
  })
  await run.prepare()
  for (const stop of [1, 2]) {
    await waitUntil(
      () => run.view().stopsReached.length === stop && run.view().pause,
      `stop ${stop} of the script`,
    )
    await run.continue(run.view().pause!)
  }
  await waitUntil(() => run.view().state === 'ended', 'the script ended')
  await recorder.seal(undefined, 10_000)
  await run.stop()
  return `${instanceId}_${runId}`
}

/**
 * Opens a service over a repository that holds {@link COUNT_SCRIPT} and a published article, with learning storage; a run is the product's own, with the real Bash, behind a fake editor.
 * Called by the `bash-script` service and Save tests.
 * @param context - The test whose end closes everything.
 * @param options - Harness options, such as the clock.
 * @returns The harness, the learning repository and `start`, which starts one run and waits for its first pause unless `confirms` is false.
 * @example const { start } = await createBashScriptHarness(context); const { record } = await start()
 */
export async function createBashScriptHarness(
  context: TestContext,
  options: Parameters<typeof createHarness>[0] = {},
) {
  const harness = await createHarness(options)
  context.after(() => harness.close())
  const { service, directory } = harness
  await writeCountRepository(directory)
  await executeFile('git', ['add', '--', 'scripts/count'], { cwd: directory })
  await service.repository!.publish({
    bookId: 'tools',
    expectedRevision: 0,
    key: 'tools-article',
    document: {
      title: 'Tools',
      summary: 'How the script counts files.',
      nodes: [
        {
          id: 'count',
          title: 'Count',
          sections: [{ title: 'Count', text: 'Source-derived overview.' }],
          anchors: [
            {
              path: 'scripts/count',
              hash: COUNT_SCRIPT_HASH,
              startLine: 1,
              endLine: 11,
            },
          ],
          observations: [],
        },
      ],
      edges: [],
    },
  })
  const { repository, learningDirectory } = await openServerRepository(context)
  service.nodeServerHistoryStartBoundMs = 60_000
  service.nodeHistoryRepository = repository
  service.nodeHistoryStore = repository.testHistories

  /** Starts one run; the learner confirms at once unless `confirms` is false. */
  async function start({
    key = 'first',
    confirms = true,
    exitCode = '0',
  } = {}) {
    const answer = defer<boolean>()
    let editor: Awaited<ReturnType<typeof fakeLldbEditor>> | undefined
    if (confirms) answer.resolve(true)
    service.environment.createBashScriptRun = (input) =>
      createRun(
        {
          ...input,
          workspace: directory,
          confirmRun: () => answer.promise,
        },
        (fake) => (editor = fake),
      )
    const receipt = service.start({
      instanceId: service.instanceId,
      profile: BASH_SCRIPT_PROFILE,
      key,
      configuration: countDeclaration(directory, exitCode),
    })
    const record = service.record(receipt)
    await waitUntil(
      () =>
        record.bashScript?.run?.view().state ===
        (confirms ? 'paused' : 'confirming'),
      confirms ? 'the first pause' : 'the run asks the learner',
    )
    return {
      record,
      answer,
      studyId: `${service.instanceId}_${record.id}`,
      /** Presses Stop in the debugger's toolbar. */
      learnerStops: (): void =>
        editor?.learnerRequest('terminate', { restart: false }),
    }
  }
  return {
    harness,
    service,
    directory,
    repository,
    learningDirectory,
    start,
    /** The recorded header of a study. */
    headerOf: async (studyId: string) =>
      JSON.parse(
        await readFile(
          join(learningDirectory, 'bash-scripts.v1', studyId, 'header.json'),
          'utf8',
        ),
      ),
  }
}
