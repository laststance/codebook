import { readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import {
  type BashScriptConfiguration,
  bashScriptConfigSchema,
} from '../../bashScriptConfigSchemas'
import type {
  BashScriptEnd,
  BashScriptHistorySink,
  BashScriptRunQuestion,
  BashScriptTargetFacts,
  BashScriptView,
} from '../../bashScriptRuntimeTypes'
import type { LldbRunCapture } from '../../lldbRunTypes'
import { OwnedBashScriptRun } from '../../ownedBashScriptRun'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import type { RustLldbEditorApi } from '../../vscodeRustLldbDebugger'

import { folderWith } from './bashUnderDebugger'
import { fakeLldbEditor } from './fakeLldbDap'

/** A stop of a declaration, by file and line, with the values it asks for. */
export type DeclaredBashStop = {
  path: string
  line: number
  values: string[]
}

/** The parsed declaration of a run whose stops cite the files as they are in the folder. */
export function bashDeclaration(
  folder: string,
  script: string,
  stops: DeclaredBashStop[],
  options: Partial<
    Pick<BashScriptConfiguration, 'args' | 'cwd' | 'expectedExitCode'>
  > = {},
): BashScriptConfiguration {
  const [first, ...additional] = stops.map(({ path, line, values }) => ({
    source: {
      path,
      hash: sha256(readFileSync(join(folder, path))),
      line,
      column: 1,
    },
    inspections: values.map((value) => ({
      path: value,
      mode: 'value' as const,
      required: true,
    })),
  }))
  return bashScriptConfigSchema.parse({
    version: 1,
    adapter: 'bash',
    book: {
      bookId: 'tools',
      revision: 1,
      nodeId: 'script',
      anchorIndex: 0,
    },
    script,
    ...options,
    ...first,
    additionalStops: additional.map(({ source, inspections }) => ({
      ...source,
      anchorIndex: 0,
      inspections,
    })),
  })
}

/** What a run told its history. */
export type HeardByHistory = {
  output: string[]
  target: BashScriptTargetFacts[]
  stops: Array<{
    capture: LldbRunCapture
    snapshot: ReplayDebugSnapshot | undefined
  }>
  end: BashScriptEnd[]
}

/**
 * A `bash-script` run over a folder of files, with the real debugger, the real Bash and a fake editor around them.
 * @param context - The test, which stops the run and removes the folder at its end.
 * @param options - The files by path, links by path with what they lead to, the script, its stops, how the learner answers, and what happens in the folder before that.
 */
export async function bashScriptRun(
  context: TestContext,
  options: {
    files: Record<string, string>
    script: string
    stops: DeclaredBashStop[]
    declares?: Parameters<typeof bashDeclaration>[3]
    links?: Record<string, string>
    confirms?: boolean
    whileAsked?: (at: (path: string) => string) => void
    env?: NodeJS.ProcessEnv
  },
) {
  const repository = await folderWith(options.files)
  for (const [path, target] of Object.entries(options.links ?? {}))
    symlinkSync(target, repository.at(path))
  const fake = await fakeLldbEditor()
  const configuration = bashDeclaration(
    repository.folder,
    options.script,
    options.stops,
    options.declares,
  )
  const questions: BashScriptRunQuestion[] = []
  const heard: HeardByHistory = { output: [], target: [], stops: [], end: [] }
  const history: BashScriptHistorySink = {
    output: (_elapsedMs, _channel, text) => heard.output.push(text),
    target: (_elapsedMs, facts) => heard.target.push(facts),
    stop: (_elapsedMs, _generation, capture, snapshot) =>
      heard.stops.push({ capture, snapshot }),
    end: (_elapsedMs, end) => heard.end.push(end),
  }
  let hasStartedHistory = false
  const run = new OwnedBashScriptRun({
    runId: 'bash-run-1',
    workspace: repository.folder,
    configuration,
    citedSources: [...new Set(options.stops.map(({ path }) => path))].map(
      (path) => {
        const text = readFileSync(repository.at(path), 'utf8')
        return {
          path,
          text,
          hash: sha256(text),
          lineCount: text.split('\n').length,
        }
      },
    ),
    debugger: new fake.debuggerModule.VscodeRustLldbDebugger(
      fake.host,
      fake.editor as unknown as RustLldbEditorApi,
    ),
    confirmRun: async (question) => {
      questions.push(question)
      options.whileAsked?.(repository.at)
      return options.confirms ?? true
    },
    onConfirmed: async () => {
      hasStartedHistory = true
      return history
    },
    env: options.env ?? { PATH: '/usr/bin:/bin', HOME: repository.folder },
    runClock: {
      now: () => performance.now(),
      set: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs)
        return (): void => clearTimeout(timer)
      },
    },
  })
  context.after(async () => {
    await run.stop()
    await repository.dispose()
  })
  return {
    run,
    fake,
    questions,
    heard,
    repository,
    hasStartedHistory: () => hasStartedHistory,
    /** Waits for the run to read one of the states. */
    async reaches(
      ...states: Array<BashScriptView['state']>
    ): Promise<BashScriptView> {
      await waitUntil(
        () => states.includes(run.view().state),
        `the run to read ${states.join(' or ')}`,
        10_000,
      )
      return run.view()
    },
    /** Continues the declared pause the run stands at. */
    async goesOn(): Promise<void> {
      const { pause } = run.view()
      if (!pause) throw new Error('The run holds no declared pause.')
      await run.continue(pause)
    },
  }
}
