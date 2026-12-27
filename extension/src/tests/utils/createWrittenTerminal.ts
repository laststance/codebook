import type * as vscode from 'vscode'

import type {
  OutputTerminalEditor,
  PrepareOutputTerminalPlace,
} from '../../nodeTestOutputTerminal'

/** An event of the editor for one terminal. */
class TerminalEvent<Value> {
  private readonly listeners = new Set<(value: Value) => void>()

  event = (listener: (value: Value) => void): vscode.Disposable => {
    this.listeners.add(listener)
    return { dispose: () => void this.listeners.delete(listener) }
  }

  fire(value: Value): void {
    for (const listener of this.listeners) listener(value)
  }

  dispose(): void {
    this.listeners.clear()
  }
}

/**
 * Makes an editor whose terminals keep what is written into them, for a test that reads the words a run tells the learner.
 * @returns The editor, a place for its terminal, and `sentences`, the lines Codebook itself wrote.
 * @example const terminal = createWrittenTerminal(); terminal.sentences() // => ['Codebook sends request 1 of 2: GET /.']
 */
export function createWrittenTerminal() {
  const written: string[] = []
  const createTerminal = ({
    name,
    pty,
  }: vscode.ExtensionTerminalOptions): vscode.Terminal => {
    pty.onDidWrite((text) => written.push(text))
    queueMicrotask(() => pty.open(undefined))
    return {
      name,
      show: () => undefined,
      dispose: () => pty.close(),
    } as unknown as vscode.Terminal
  }
  const editor: OutputTerminalEditor = {
    EventEmitter: TerminalEvent,
    window: {
      createTerminal: createTerminal as typeof vscode.window.createTerminal,
    },
  }
  const preparePlace: PrepareOutputTerminalPlace = async () => ({
    viewColumn: 1,
    finalizeAfterOpen: async () => undefined,
    release: async () => undefined,
  })
  return {
    editor,
    preparePlace,
    sentences: (): string[] =>
      written
        .join('')
        .split('\r\n')
        .filter((line) => line.startsWith('Codebook')),
  }
}
