import { basename } from 'node:path'

import { CAPTURED_SOURCE_NAME_PREFIX } from '../constants'
import type { OneBasedLine } from '../domainTypes'

import { formatEventSeconds } from './formatEventSeconds'
import { stripTerminalControls } from './stripTerminalControls'

/**
 * The fixed words of a test replay's recorded-source slot and its debugger thread, the String catalog of plan version 7 (DS5, DS14); words that hold a value are worded by {@link describeNodeRecordedSource}.
 * The placeholder is the slot's whole text before the first stop, at an output, at the result and at a stop whose source does not verify (4A). The slot is named after a JavaScript or TypeScript file, so its placeholder and loading text are line comments: as plain sentences the editor's language service reported them as problems of the learner's workspace (the source-slot spike in VS Code, 2026-10-22).
 */
export const NODE_RECORDED_SOURCE_TEXT = {
  placeholder:
    '// Recorded source · Not recorded at this moment\n// The test journal holds no source state for this moment.\n',
  /** The placeholder of a server replay's slot: the same as the test replay's, naming the server journal. */
  serverPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The server journal holds no source state for this moment.\n',
  /** The placeholder of a script replay's slot: the same, naming the script journal. */
  scriptPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The script journal holds no source state for this moment.\n',
  /** The placeholder of a Rust test replay's slot: the same, naming the Rust test journal; line comments are comments in a `.rs` file too. */
  rustTestPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The Rust test journal holds no source state for this moment.\n',
  /** The placeholder of a Rust binary replay's slot: the same, naming the Rust binary journal; line comments are comments in a `.rs` file too. */
  rustBinPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The Rust binary journal holds no source state for this moment.\n',
  /** The placeholder of a Swift test replay's slot: the same, naming the Swift test journal; line comments are comments in a `.swift` file too. */
  swiftTestPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The Swift test journal holds no source state for this moment.\n',
  /** The placeholder of a Bash script replay's slot: the same, naming the Bash script journal; line comments are comments in a `.swift` file too. */
  bashScriptPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The Bash script journal holds no source state for this moment.\n',
  /** The placeholder of a PHP test replay's slot: the same, naming the PHP test journal. */
  phpTestPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The PHP test journal holds no source state for this moment.\n',
  /** The placeholder of an Extension replay's slot: the same, naming the extension journal. */
  extensionPlaceholder:
    '// Recorded source · Not recorded at this moment\n// The extension journal holds no source state for this moment.\n',
  loading: '// Loading recorded source…\n',
  notRecordedThread: 'Not recorded at this moment',
} as const

/** What a test replay's recorded-source slot or its debugger says, keyed by surface and value. */
export type NodeRecordedSourceMessage =
  | {
      /** The end-of-line label at a verified stop's stopped line. */
      kind: 'label'
      path: string
      line: OneBasedLine
      /** The line the stop was declared on, only where the debugger put it on a later line of its statement. */
      declaredLine?: OneBasedLine
      elapsedMs: number
    }
  | {
      /** The replay debugger's thread at a verified stop. */
      kind: 'thread'
      stop: number
      path: string
      line: OneBasedLine
      /** For a server replay: the hit's number and whether the stop was hit more than once; the thread then names a server stop and its hit. */
      server?: { hit: number; repeated: boolean }
      /** For a script replay: the same, and the thread then names a script stop and its hit. */
      script?: { hit: number; repeated: boolean }
      /** For a Rust test replay: the same, and the thread then names a Rust test stop and its hit. */
      rustTest?: { hit: number; repeated: boolean }
      /** For a Rust binary replay: the same, and the thread then names a Rust binary stop and its hit. */
      rustBin?: { hit: number; repeated: boolean }
      /** For a Swift test replay: the same, and the thread then names a Swift test stop and its hit. */
      swiftTest?: { hit: number; repeated: boolean }
      /** For a Bash script replay: the same, and the thread then names a Bash script stop and its hit. */
      bashScript?: { hit: number; repeated: boolean }
      /** For a PHP test replay: the same, and the thread then names a PHP test stop and its hit. */
      phpTest?: { hit: number; repeated: boolean }
    }
  | {
      /** The Study row of a slot that cannot open. */
      kind: 'open-failed'
      stop?: number
      cause: string
    }
  | {
      /** The Study row of a slot that shows its moment but could not close the tab of the slot it replaced. */
      kind: 'close-failed'
      cause: string
    }
  | {
      /** The slot's tab title, named after the stop's source file. */
      kind: 'tab-title'
      path: string
    }

/**
 * Words the replay debugger's thread at a verified stop: the replay's own kind of stop, its number, the hit of a stop hit more than once, and where it stopped.
 * Called by {@link describeNodeRecordedSource} for the `thread` message.
 * @param message - The thread message; at most one of `rustTest`, `script` and `server` is set, none for a test replay.
 * @returns The thread's name.
 * @example describeRecordedThread({ kind: 'thread', stop: 1, path: 'src/lib.rs', line: 3, rustTest: { hit: 1, repeated: false } }) // => 'Recorded Rust test stop 1 · src/lib.rs:3'
 */
function describeRecordedThread(
  message: Extract<NodeRecordedSourceMessage, { kind: 'thread' }>,
): string {
  // At most one kind of replay is named; a test replay names none.
  const kinds: readonly [string, typeof message.server][] = [
    ['PHP test', message.phpTest],
    ['Bash script', message.bashScript],
    ['Swift test', message.swiftTest],
    ['Rust binary', message.rustBin],
    ['Rust test', message.rustTest],
    ['script', message.script],
    ['server', message.server],
  ]
  const [subject, hits] = kinds.find(([, hit]) => hit) ?? ['test', undefined]
  return `Recorded ${subject} stop ${message.stop}${hits?.repeated ? ` · hit ${hits.hit}` : ''} · ${stripTerminalControls(message.path)}:${message.line}`
}

/**
 * Words one recorded-source message of a test replay; {@link StudyWorkspace} calls it for the slot's label and tab, the replay debugger's thread, the slot's open failure and the failure to close an earlier slot tab.
 * A recorded path is shown without terminal and bidirectional controls ({@link stripTerminalControls}), so a control in a file name never reorders the label, the tab title or the thread name around it; the real path stays with the caller for the slot's URI hash and the source identity (F286).
 * @param message - The surface and its values; `stop` is 1-based.
 * @returns The catalog's sentence with the values filled in.
 * @example
 * describeNodeRecordedSource({ kind: 'label', path: 'src/jobs.ts', line: 12, elapsedMs: 1234 }) // => 'Recorded: src/jobs.ts:12 · 1.23 s'
 * describeNodeRecordedSource({ kind: 'label', path: 'src/row.tsx', line: 47, declaredLine: 46, elapsedMs: 1234 }) // => 'Recorded: src/row.tsx:47 · 1.23 s · declared 46'
 * describeNodeRecordedSource({ kind: 'thread', stop: 2, path: 'src/jobs.ts', line: 12 }) // => 'Recorded test stop 2 · src/jobs.ts:12'
 * describeNodeRecordedSource({ kind: 'tab-title', path: 'src/jobs.ts' }) // => 'Captured-jobs.ts'
 * describeNodeRecordedSource({ kind: 'close-failed', cause: 'The editor kept a tab' }) // => 'Codebook could not close an earlier recorded-source tab: The editor kept a tab.'
 */
export function describeNodeRecordedSource(
  message: NodeRecordedSourceMessage,
): string {
  switch (message.kind) {
    case 'label':
      return `Recorded: ${stripTerminalControls(message.path)}:${message.line} · ${formatEventSeconds(message.elapsedMs)} s${message.declaredLine === undefined ? '' : ` · declared ${message.declaredLine}`}`
    case 'thread':
      return describeRecordedThread(message)
    case 'open-failed':
      return message.stop === undefined
        ? `Codebook could not open the recorded source: ${message.cause}. Details: Output › Codebook.`
        : `Codebook could not open the recorded source of stop ${message.stop}: ${message.cause}. Details: Output › Codebook.`
    case 'close-failed':
      return `Codebook could not close an earlier recorded-source tab: ${message.cause.replace(/\.$/, '')}.`
    case 'tab-title':
      return `${CAPTURED_SOURCE_NAME_PREFIX}${basename(stripTerminalControls(message.path))}`
  }
}
