import { resolve } from 'node:path'

import { LARAVEL_HOT_FILE } from '../constants'
import type { DevServerDeclaration } from '../devServerDeclarationSchema'
import { StudyError } from '../errors'

import { assessViteWorkspace, type ViteWorkspace } from './assessViteWorkspace'
import { findViteConfigFileName } from './findViteConfigFileName'
import { movedHotFileIn } from './movedHotFileIn'

/** The codes of what a Vite run refuses before anything starts. */
const VITE_GAPS: ReadonlySet<string> = new Set([
  'ADAPTER_MISROUTE',
  'PREREQUISITE_MISSING',
  'VITE_UNSUPPORTED',
])

/** The project's Vite as the run starts it, or the sentence that says why it cannot. */
type LaravelVite = { workspace: ViteWorkspace } | { gap: string }

/**
 * Checks the project's Vite as a Vite run does, and that its hot file is the usual one.
 *
 * Why a gap is no refusal: most pages of an application work without Codebook's own Vite, with built scripts or with none. Whether the run needs it is the caller's to say.
 * Called by {@link chooseLaravelScripts} before the learner is asked, and by the adapter of a Laravel page right before Vite starts.
 * @param application - The application's folder, the repository's, and whether they are one.
 * @param run - The run's Node, its signal and its `devServer` declaration.
 * @returns What Vite starts with, or `gap`: Vite's own sentence, or the option that moves the hot file.
 * @throws What is no gap of the project, such as the end of the run.
 * @example await assessLaravelVite(application, { node, signal }) // => { gap: 'Vite is not installed. …' }
 */
export async function assessLaravelVite(
  application: { packageRoot: string; repositoryRoot: string; isRoot: boolean },
  run: {
    node: string
    signal: AbortSignal
    devServer?: DevServerDeclaration
  },
): Promise<LaravelVite> {
  const { packageRoot, repositoryRoot, isRoot } = application
  let workspace: ViteWorkspace
  try {
    workspace = await assessViteWorkspace(
      packageRoot,
      run.node,
      run.signal,
      // Vite of an application below the root is found inside the repository only.
      isRoot ? undefined : repositoryRoot,
      run.devServer,
    )
  } catch (error) {
    if (error instanceof StudyError && VITE_GAPS.has(error.code))
      return { gap: error.message }
    throw error
  }
  const config = findViteConfigFileName(
    packageRoot,
    workspace.script.configFile,
  )
  const option =
    config === undefined
      ? undefined
      : await movedHotFileIn(resolve(packageRoot, config))
  return option === undefined
    ? { workspace }
    : {
        gap: `\`${config}\` sets the option \`${option}\` of laravel-vite-plugin, which moves the file by which Laravel finds Vite. Codebook watches \`${LARAVEL_HOT_FILE}\` alone: elsewhere, a run could delete the file of a dev server of yours.`,
      }
}
