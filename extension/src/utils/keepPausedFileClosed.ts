import type { DebugProtocol } from '@vscode/debugprotocol'

/**
 * Tells the editor to open nothing for a pause that Codebook continues by itself.
 *
 * Why it exists: the editor opens the file of every pause and gives it the keyboard. The learner saw files nobody asked for: the project's own loader (`node --import …`) before the first stop, and a script that Next built, at whose first line a Turbopack run holds the server.
 * The extension host hands an adapter's message to its trackers before it copies it for the editor (VS Code 1.151, Cursor, Devin Desktop and Antigravity alike), so the protocol's own `preserveFocusHint` can be set here. An editor that stops doing so opens the file again; nothing else depends on it.
 * Called while the tracker reads the `stopped` event, by {@link VscodeNodeServerDebugger} and {@link PageStops}: later the editor has its copy.
 * @param body - The body of the adapter's `stopped` event, changed in place.
 * @example keepPausedFileClosed(event.body) // the editor lists the pause in Call Stack and opens no file
 */
export function keepPausedFileClosed(
  body: DebugProtocol.StoppedEvent['body'],
): void {
  body.preserveFocusHint = true
}
