import type { workspaceHarness } from '../studyWorkspaceHarness'

/**
 * Gives the harness Cursor 3.36.4's Agent part: no tab group is listed for it, the main editor's group stays the named one, and a command without an argument acts in the chat until a focus command reaches the main editor.
 * @param harness - The window whose editor commands are watched.
 * @returns The commands that acted beside the chat instead of in the main editor.
 * @example const actedInChat = holdKeyboardInUnlistedChat(harness) // => [] after a run that focused the main editor first
 */
export function holdKeyboardInUnlistedChat(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
): string[] {
  const actedInChat: string[] = []
  const execute = harness.editor.commands.executeCommand.bind(
    harness.editor.commands,
  )
  let chatPartActive = true
  harness.editor.commands.executeCommand = async (command, ...args) => {
    if (/^workbench\.action\.focus\w+EditorGroup$/.test(command))
      chatPartActive = false
    // What the probe measured: the new group stands beside the chat, or the chat's group gets the lock, and nothing is reported.
    if (
      chatPartActive &&
      /^workbench\.action\.(newGroup\w+|(un)?lockEditorGroup)$/.test(command)
    ) {
      actedInChat.push(command)
      return undefined
    }
    return execute(command, ...args)
  }
  return actedInChat
}
