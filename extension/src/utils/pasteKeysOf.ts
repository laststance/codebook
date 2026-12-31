/**
 * Names the keys that paste on the learner's computer, for a sentence that asks them to paste a request into Codex.
 * Called where the Codex hand-over is worded, once for each window.
 * @param platform - The system this window's extensions run on.
 * @param isRemote - Whether that is another system than the one the learner types on (a window on SSH, in a container or in WSL), whose keyboard no extension can ask for.
 * @returns `⌘V` on a Mac, `Ctrl+V` on another system, both in a remote window.
 * @example pasteKeysOf('darwin', false) // => '⌘V'
 */
export const pasteKeysOf = (
  platform: NodeJS.Platform,
  isRemote: boolean,
): string => {
  if (isRemote) return 'Ctrl+V, or ⌘V on a Mac'
  return platform === 'darwin' ? '⌘V' : 'Ctrl+V'
}
