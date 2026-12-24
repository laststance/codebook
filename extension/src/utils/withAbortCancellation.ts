import type * as vscode from 'vscode'

/**
 * Runs a request of the editor under a token that a stopped question cancels, and cancels it too when the request ends in any other way.
 *
 * Why at every end: a request that was given up because the model fell silent kept running behind the page, and the model went on writing for nobody. Cancelling a request that is complete changes nothing.
 * Called by the reader's question callback in `extension.ts` for each question in VS Code and in Cursor.
 *
 * @param source - A new token source of the editor; it is disposed here.
 * @param signal - Ends when the question is stopped.
 * @param run - Sends the request with the token.
 * @returns What the request gives.
 * @throws What the request throws.
 * @example await withAbortCancellation(new vscode.CancellationTokenSource(), run.signal, (token) => answer(token))
 */
export async function withAbortCancellation<Result>(
  source: Pick<vscode.CancellationTokenSource, 'token' | 'cancel' | 'dispose'>,
  signal: AbortSignal,
  run: (token: vscode.CancellationToken) => Promise<Result>,
): Promise<Result> {
  const cancel = (): void => source.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await run(source.token)
  } finally {
    signal.removeEventListener('abort', cancel)
    source.cancel()
    source.dispose()
  }
}
