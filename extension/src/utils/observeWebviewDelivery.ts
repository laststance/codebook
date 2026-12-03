import type * as vscode from 'vscode'

/**
 * Posts one message to a webview and keeps how its transport settled, without awaiting it, so the caller's own cancellable deadline bounds a rejected or stalled transport; {@link focusWebview} and the Study's reading-position wait call it.
 * @param webview - The webview the message is posted to.
 * @param message - The message to post.
 * @returns A reader of the delivery:
 * - `undefined` while the transport has not settled
 * - `{ accepted }` with the transport's answer once it settled
 * - `{ error }` with the rejection once the transport failed
 * @throws Whatever `webview.postMessage` throws synchronously; only a promise that settles or rejects is reported through the reader.
 * @example
 * const readDelivery = observeWebviewDelivery(panel.webview, { type: 'codebook-focus' })
 * readDelivery() // => undefined, then { accepted: true } once the webview took the message, { accepted: false } when it refused it, or { error } when the transport failed
 */
export function observeWebviewDelivery(
  webview: Pick<vscode.Webview, 'postMessage'>,
  message: unknown,
): () => { accepted: boolean } | { error: unknown } | undefined {
  let delivery: { accepted: boolean } | { error: unknown } | undefined
  // Only record the settlement: the caller's deadline bounds the wait, never this promise.
  Promise.resolve(webview.postMessage(message)).then(
    (accepted) => {
      delivery = { accepted }
    },
    (error: unknown) => {
      delivery = { error }
    },
  )
  return () => delivery
}
