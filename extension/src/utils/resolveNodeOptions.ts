import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { z } from 'zod'

import { NODE_VERSION_TIMEOUT_MS } from '../constants'
import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'

import { buildNodeServerEnvironment } from './buildNodeServerEnvironment'
import { isInsideFolder } from './isInsideFolder'
import { nodeOptionWords } from './nodeOptionWords'

const executeFile = promisify(execFile)

/** Declared Node options, checked and ready for a launch. */
export type ResolvedNodeOptions = {
  /** The options in the words of the declaration ({@link nodeOptionWords}), for what the learner and the chat read. */
  words: string[]
  /** The flags and conditions as Node receives them. */
  flags: string[]
  /** The real file of each import and the URL `--import` receives, in order. */
  imports: { path: string; url: string }[]
}

/**
 * Asks Node where it would load each module from, without loading one: `import.meta.resolve` answers a URL for a file that is missing too, and an error code for a package that has no such export.
 * It runs as evaluated code in the folder of the run, so a specifier resolves as `--import` resolves it there.
 */
const RESOLVE_CODE = `process.stdout.write(JSON.stringify(process.argv.slice(1).map((specifier) => {
  try { return { url: import.meta.resolve(specifier) } } catch (error) { return { code: String(error?.code ?? error) } }
})))`

const answersSchema = z.array(
  z.union([
    z.strictObject({ url: z.string() }),
    z.strictObject({ code: z.string() }),
  ]),
)

/** What {@link resolveNodeOptions} needs: the Node of the run, the folders and the declaration. */
type NodeOptionsRequest = {
  /** The external Node executable the run will start. */
  node: string
  /** The opened repository's real root. */
  workspace: string
  /** The real folder the process will run in. */
  folder: string
  nodeOptions: NodeOptionsDeclaration
  signal?: AbortSignal
}

/**
 * Runs {@link RESOLVE_CODE} on the run's Node with the declared flags and conditions, so a flag that Node does not know is found before the start too.
 * Called by {@link resolveNodeOptions}.
 * @param request - The Node, the folder and the specifiers.
 * @param flags - The flags and conditions of the launch.
 * @param refuse - Words the refusal.
 * @returns One answer per import, in order.
 * @throws What `refuse` makes, with Node's own first line, when Node ends without an answer.
 * @example await askNode(request, ['--conditions=development'], refuse) // => [{ url: 'file:///repo/node_modules/tsx/dist/loader.mjs' }]
 */
async function askNode(
  request: NodeOptionsRequest,
  flags: readonly string[],
  refuse: (problem: string) => Error,
): Promise<z.infer<typeof answersSchema>> {
  const { node, folder, nodeOptions, signal } = request
  try {
    const { stdout } = await executeFile(
      node,
      [
        ...flags,
        '--input-type=module',
        '--eval',
        RESOLVE_CODE,
        '--',
        ...(nodeOptions.imports ?? []),
      ],
      {
        cwd: folder,
        env: buildNodeServerEnvironment(),
        timeout: NODE_VERSION_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      },
    )
    return answersSchema.parse(JSON.parse(stdout))
  } catch (error) {
    signal?.throwIfAborted()
    const stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : ''
    // Node names a flag it does not know in its first line: `<node>: bad option: --name`.
    const badOption = /bad option: (\S+)/.exec(stderr)?.[1]
    throw refuse(
      badOption
        ? `are not known to the Node that runs this repository (codebook.nodeExecutable): it has no option ${badOption}`
        : 'could not be checked: Node ended before it answered where the modules lie',
    )
  }
}

/**
 * Turns one answer of Node into the real file `--import` will load, or refuses it.
 * Called by {@link resolveNodeOptions} for each import.
 * @param specifier - The import as declared.
 * @param answer - Node's answer for it.
 * @param workspace - The repository's real root.
 * @param refuse - Words the refusal.
 * @returns The real path and its URL, with the query and fragment that Node resolved.
 * @throws What `refuse` makes for a module that does not resolve, is no file, or lies outside the repository by its real path.
 * @example await ownedImport('./setup.ts', { url: 'file:///repo/setup.ts' }, '/repo', refuse) // => { path: '/repo/setup.ts', url: 'file:///repo/setup.ts' }
 */
async function ownedImport(
  specifier: string,
  answer: z.infer<typeof answersSchema>[number],
  workspace: string,
  refuse: (problem: string) => Error,
): Promise<{ path: string; url: string }> {
  if ('code' in answer)
    throw refuse(
      `name the import ${specifier}, which Node does not resolve from the folder of the run (${answer.code}); install the repository's dependencies, or copy the name from the project's own command`,
    )
  // A builtin such as `fs` resolves to `node:fs`, which preloads nothing of the project.
  const path = answer.url.startsWith('file:')
    ? await realpath(fileURLToPath(answer.url)).catch(() => undefined)
    : undefined
  const isFile =
    path !== undefined &&
    (await stat(path).then(
      (entry) => entry.isFile(),
      () => false,
    ))
  if (path === undefined || !isFile)
    throw refuse(
      `name the import ${specifier}, which leads to no file; build the repository when that file is made by its build`,
    )
  if (!isInsideFolder(workspace, path))
    throw refuse(
      `name the import ${specifier}, which leads outside the opened repository by its real path (as with a pnpm store outside it); Codebook loads only modules inside the repository`,
    )
  // The launch gets the checked real path, so what loads is what was checked; a query or fragment of the export stays, since Node loads another module instance for each.
  const url = pathToFileURL(path)
  const { search, hash } = new URL(answer.url)
  url.search = search
  url.hash = hash
  return { path, url: url.href }
}

/**
 * Checks declared Node options before anything of the project runs: the run's own Node resolves each import in the run's folder under the declared conditions, and each must be a file inside the repository by its real path.
 *
 * Why it exists: `--import` runs a module before the entry, so what it loads must be the checkout's own, and Node's resolution (exports, conditions, links) is asked of Node instead of being written again. Called by {@link resolveNodeServerLaunch} for a server or script and by the plan of a `node --test` run.
 * @param request - The Node, the folders and the declaration.
 * @param refuse - Makes the caller's refusal from the rest of a sentence that begins with "nodeOptions".
 * @returns The options ready for the launch.
 * @throws What `refuse` makes; the abort reason when the run was cancelled.
 * @example
 * await resolveNodeOptions({ node, workspace: '/repo', folder: '/repo/template', nodeOptions: { imports: ['remix/node-tsx'] } }, refuse)
 * // => { words: ['--import=remix/node-tsx'], flags: [], imports: [{ path: '/repo/packages/remix/src/node-tsx.ts', url: 'file:///repo/packages/remix/src/node-tsx.ts' }] }
 */
export async function resolveNodeOptions(
  request: NodeOptionsRequest,
  refuse: (problem: string) => Error,
): Promise<ResolvedNodeOptions> {
  const { nodeOptions, workspace } = request
  const { imports = [], ...flagOptions } = nodeOptions
  const flags = nodeOptionWords(flagOptions)
  const answers = await askNode(request, flags, refuse)
  return {
    words: nodeOptionWords(nodeOptions),
    flags,
    imports: await Promise.all(
      imports.map((specifier, index) =>
        ownedImport(specifier, answers[index]!, workspace, refuse),
      ),
    ),
  }
}
