import type * as vscode from 'vscode'

/** The part of the editor's window API that tells the work window's focus. */
export type FocusTellingWindow = Pick<
  typeof vscode.window,
  'state' | 'onDidChangeWindowState'
>

/**
 * Says whether an editor tells its window's focus; plain-Node tests give an editor that does not.
 * @param window - The window API a run was given.
 * @returns `true` when both the focus and its changes can be read.
 * @example tellsWindowFocus({}) // => false
 */
export function tellsWindowFocus(
  window: Partial<FocusTellingWindow> | undefined,
): window is FocusTellingWindow {
  return Boolean(window?.state && window.onDidChangeWindowState)
}

/**
 * Waits until the work window has the focus; {@link ProcessOutputTerminalSlot} asks before it reserves a refused output column again.
 * @param window - The editor's window API.
 * @param signal - Ends the wait.
 * @returns `true` once the window has the focus, at once when it has it already; `false` when the wait was ended.
 * @example if (await untilWindowFocus(vscode.window, signal)) await reserve()
 */
export function untilWindowFocus(
  window: FocusTellingWindow,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  if (window.state.focused) return Promise.resolve(true)
  return new Promise((resolve) => {
    const finish = (isFocused: boolean): void => {
      subscription.dispose()
      signal.removeEventListener('abort', onAbort)
      resolve(isFocused)
    }
    const onAbort = (): void => finish(false)
    const subscription = window.onDidChangeWindowState(({ focused }) => {
      if (focused) finish(true)
    })
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
