import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'
import type { NodeScriptRunQuestion } from '../ownedNodeScriptRun'

import { askRunConfirmation } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'

/** The label of the dialog's one button; the editor adds Cancel itself. */
export const RUN_SCRIPT_LABEL = 'Run once'

/** Tells the learner what a run with `library` does before the script starts: a build runs the project's own scripts, so it is named before anything builds. @returns The sentence, or `''` for a run without `library`. */
function libraryNoticeOf(library: NodeScriptRunQuestion['library']): string {
  if (!library) return ''
  const { package: name, packageRoot, buildCommand } = library
  if (!buildCommand)
    return ` Before it, Codebook packs ${name} from the files in ${packageRoot}.`
  return ` Before it, Codebook builds ${name} with ${buildCommand} and packs it; the build runs the project's own build scripts and rewrites its ignored build output.`
}

/**
 * Makes the question the environment asks before a node-script run is spawned: a native modal that names the script, its package folder and the run, and says the script does whatever it does and may change files, databases or remote services. The chat AI cannot answer it.
 * Each dialog is its own question with its own wait, so an answer belongs only to the run that asked. The editor offers no way to close a modal, so one whose run stopped waiting (no answer within the pause hold, a stop) stays on screen; its late **Run once** starts nothing and shows a notice that the run already ended.
 * A question that declares Node options names them as the command writes them. A question that declares a library adds the sentence naming the command that builds it and the pack, because the build comes after this answer and runs the project's code.
 * Called once by the environment for the window's life; the script run awaits the result before it spawns anything.
 * @param show - The editor's modal question ({@link ShowModalQuestion}).
 * @param notifyEnded - Shows the notice for a late answer; receives the run's short id.
 * @returns The asker: `(question, signal)` resolves `true` only when the learner chose **Run once** while the run still waited; `false` for Cancel, a dismissal, or an abort (also one that came first, which shows no modal).
 * @example
 * const ask = createNodeScriptRunAsker(show, notify)
 * await ask({ runId: 'r1', entry: 'check.mjs', packageRoot: '.' }, signal) // => true after Run once
 */
export function createNodeScriptRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
) {
  return (
    question: NodeScriptRunQuestion,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const shortRunId = question.runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    const argsClause = question.argsPreview ?? ''
    const nodeOptions = question.nodeOptions ?? []
    const optionsClause =
      nodeOptions.length > 0 ? `, node ${nodeOptions.join(' ')}` : ''
    // An imported module runs its own code first, so the learner is told before they answer.
    const importsNotice = nodeOptions.some((word) =>
      word.startsWith('--import='),
    )
      ? ' Node runs the --import modules before it.'
      : ''
    const runtimeClause = question.loader === 'bun' ? ' on Bun' : ''
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Run ${question.entry} once${runtimeClause}?`,
        detail: `Codebook will run the repository's script ${question.entry} (package folder ${question.packageRoot}${optionsClause}${argsClause}) once${runtimeClause}, under the debugger, for run ${shortRunId}.${importsNotice}${libraryNoticeOf(question.library)} The script does whatever it does: it may change files, databases or remote services. Run it only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: RUN_SCRIPT_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
