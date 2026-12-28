import { z } from 'zod'

import {
  listWithTestRunner,
  type RetryRunnerListingRelease,
  type RunnerListingReleaseFailure,
} from './listWithTestRunner'
import { parseJsonText } from './parseJsonText'
import { formatVitestProjectOption } from './vitestProjectOption'

/** One test file Vitest would run; a file included by several Vitest projects appears once per project. */
export type VitestListedFile = { file: string; projectName?: string }
/** What {@link prepareNodeTestLaunch} and a root claim ask Vitest; the caller binds the Node executable and cancellation. */
export type ListVitestTestFilesRequest = {
  program: string
  /** The Vitest root the listing runs in, its working directory: the cited test's nearest config folder, the explicit invocation cwd, or the opened root. */
  vitestRoot: string
  /** The cited test file relative to {@link ListVitestTestFilesRequest.vitestRoot}, with `/` separators. */
  filter: string
  excludes: string[]
  /** Optional canonical real path of an explicit Vitest config file, passed as one `--config=<path>` argv token. */
  config?: string
  /** Optional strict literal Vitest project name, passed as one `--project=<name>` argv token. */
  project?: string
  /** Also told when this listing's process group could not be confirmed as ended, beside the owner the caller binds; a launch's root claim re-check reads it to refuse instead of falling back. */
  onReleaseFailed?: (
    failure: RunnerListingReleaseFailure,
    retryRelease: RetryRunnerListingRelease,
  ) => void
}

const listedFilesSchema = z.array(
  z.object({ file: z.string().min(1), projectName: z.string().optional() }),
)

/** Reads Vitest's list; called by {@link listVitestTestFiles}. @example readListedFiles('[{"file":"/repo/a.test.ts"}]') // => [{ file: '/repo/a.test.ts' }] */
function readListedFiles(text: string): VitestListedFile[] | undefined {
  const listed = listedFilesSchema.safeParse(parseJsonText(text))
  return listed.data?.map((entry) =>
    entry.projectName === undefined
      ? { file: entry.file }
      : { file: entry.file, projectName: entry.projectName },
  )
}

/**
 * Asks the repository's own Vitest which test files a `run` with the same file filter and exclusions would select, without importing any test module.
 *
 * Vitest's positional file filter is a case-insensitive substring match, so only Vitest itself can say which files a filter selects under the
 * repository's configuration and projects. The JSON path is always passed as one `--json=<path>` token: a separate token would make Vitest take the
 * next argument as its output file and overwrite it. Called by the owned Node test run before launch, through {@link prepareNodeTestLaunch}.
 *
 * @param request.node - External Node executable that will also run the test.
 * @param request.program - Owned `node_modules/vitest/vitest.mjs`.
 * @param request.vitestRoot - The canonical Vitest root, used as the working directory: the cited test's nearest config folder, or the repository root.
 * @param request.filter - The cited test file relative to the Vitest root.
 * @param request.excludes - Escaped absolute paths passed as `--exclude=` globs.
 * @param request.signal - The run's cancellation.
 * @param request.timeoutMs - Listing deadline; the default bounds each listing on its own, and the owned Node test run starts its attach budget only after its listings.
 * @param request.onReleaseFailed - Told once when the listing's process group could not be confirmed as ended, whatever the listing's own outcome, with a {@link RetryRunnerListingRelease} that runs the release again; the owned Node test run journals it and keeps the retry for its own release.
 * @returns Every file entry Vitest reports, in Vitest's order, once the listing's process group is confirmed as ended.
 * @throws What {@link listWithTestRunner} throws.
 * @example
 * ```ts
 * await listVitestTestFiles({ node, program, vitestRoot: '/repo', filter: 'src/a.test.ts', excludes: [], signal })
 * // => [{ file: '/repo/src/a.test.ts' }, { file: '/repo/copy/src/a.test.ts' }]
 * ```
 */
export async function listVitestTestFiles(
  request: ListVitestTestFilesRequest & {
    node: string
    signal: AbortSignal
    timeoutMs?: number
    onReleaseFailed?: (
      failure: RunnerListingReleaseFailure,
      retryRelease: RetryRunnerListingRelease,
    ) => void
  },
): Promise<VitestListedFile[]> {
  return listWithTestRunner({
    runner: 'Vitest',
    task: 'list the cited test file',
    node: request.node,
    arguments: (answerFile) => [
      request.program,
      'list',
      '--filesOnly',
      ...(request.config !== undefined ? [`--config=${request.config}`] : []),
      ...(request.project !== undefined
        ? [formatVitestProjectOption(request.project)]
        : []),
      `--json=${answerFile}`,
      request.filter,
      ...request.excludes.map((exclude) => `--exclude=${exclude}`),
    ],
    folder: request.vitestRoot,
    read: readListedFiles,
    signal: request.signal,
    ...(request.timeoutMs === undefined
      ? {}
      : { timeoutMs: request.timeoutMs }),
    ...(request.onReleaseFailed
      ? { onReleaseFailed: request.onReleaseFailed }
      : {}),
  })
}
