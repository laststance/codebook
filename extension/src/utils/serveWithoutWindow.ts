import { serveIdleWindow } from './serveIdleWindow'

/**
 * Answers a Codex chat for which the bridge found no Codebook, until the chat closes its side: one tool, `codebook_status`, whose answer says what is the matter and what to do.
 *
 * Why it exists: Codex shows nobody why a server did not start, neither in the chat nor in the terminal, whether the reason went to stderr or was the error of `initialize` (seen in the shipped extension, Issue 559 task 1). A tool's answer is what the chat reads. Called by the bridge's entry for each Codex session that it cannot connect; the launcher holds the same server for a Codebook that is gone.
 * The sentence goes to stderr too, for a run by hand.
 *
 * @param sentence - What the chat and the learner read.
 * @returns Settles once the chat closed its side; the caller ends the process then.
 * @example
 * await serveWithoutWindow('Codebook works with the Codex extension of VS Code, …')
 * process.exit(0)
 */
export async function serveWithoutWindow(sentence: string): Promise<void> {
  process.stderr.write(`${sentence}\n`)
  await serveIdleWindow(
    sentence,
    // Nothing is looked for: a chat of Codex keeps the tools it began with, so a window that opens later is found by a new chat.
    (clientGone) =>
      new Promise<undefined>((resolve) => {
        const end = (): void => resolve(undefined)
        // A chat that closed its side while the bridge still looked for its window sends no further end.
        if (clientGone.aborted || process.stdin.readableEnded) end()
        clientGone.addEventListener('abort', end, { once: true })
      }),
    undefined,
    { areToolsCacheable: false },
  )
}
