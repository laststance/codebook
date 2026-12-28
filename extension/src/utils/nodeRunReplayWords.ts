import type { ServerReplayModel } from './buildServerReplayModel'
import { BASH_SCRIPT_REPLAY_TEXT } from './describeBashScriptReplay'
import { NODE_RECORDED_SOURCE_TEXT } from './describeNodeRecordedSource'
import { NODE_SCRIPT_REPLAY_TEXT } from './describeNodeScriptReplay'
import { NODE_SERVER_REPLAY_TEXT } from './describeNodeServerReplay'
import { PHP_TEST_REPLAY_TEXT } from './describePhpTestReplay'
import { RUST_BIN_REPLAY_TEXT } from './describeRustBinReplay'
import { RUST_TEST_REPLAY_TEXT } from './describeRustTestReplay'
import { SWIFT_TEST_REPLAY_TEXT } from './describeSwiftTestReplay'
import type { ReplayKind } from './replayRefusals'

/** The profiles a server-shaped replay model presents: a server, script, Rust test, Rust binary, Swift test, Bash script or PHP test run. */
type NodeRunProfile = ServerReplayModel['header']['profile']

/** What differs between the replays a server-shaped model presents, beside the profile itself. */
type NodeRunReplayTraits = {
  /** The replay's fixed words. */
  text:
    | typeof NODE_SERVER_REPLAY_TEXT
    | typeof NODE_SCRIPT_REPLAY_TEXT
    | typeof RUST_TEST_REPLAY_TEXT
    | typeof RUST_BIN_REPLAY_TEXT
    | typeof SWIFT_TEST_REPLAY_TEXT
    | typeof BASH_SCRIPT_REPLAY_TEXT
    | typeof PHP_TEST_REPLAY_TEXT
  /** What the Application pane calls the run's output: `Recorded <subject> output`. */
  subject:
    | 'server'
    | 'script'
    | 'Rust test'
    | 'Rust binary'
    | 'Swift test'
    | 'Bash script'
    | 'PHP test'
  /** Which form of a refusal sentence names the replay. */
  kind: Extract<
    ReplayKind,
    | 'server'
    | 'script'
    | 'rust-test'
    | 'rust-bin'
    | 'swift-test'
    | 'bash-script'
    | 'php-test'
  >
  /** The recorded-source slot's text at a moment that has no recorded stop. */
  placeholder: string
  /** The language of the recorded source when the editor finds none itself; set where the executed files often have no extension, and so nothing the editor could tell their language by. */
  sourceLanguage?: 'shellscript'
  /** The field of the debugger thread's message that names a stop of this replay and its hit. */
  thread:
    | 'server'
    | 'script'
    | 'rustTest'
    | 'rustBin'
    | 'swiftTest'
    | 'bashScript'
    | 'phpTest'
  /** The end region of a replay closed by an end, before its `end` and at the last event of a history that ended with none; a server replay has a response region instead. */
  end?: { notYet: string; notRecorded: string }
  /** Whether a standard-error line reading like a Node inspector notice is the debugger's own and folds into the muted count ({@link indexNodeTestOutput}); a Rust run runs under no Node inspector, so such a line is its own output. */
  foldsNodeInspectorLines: boolean
}

/** The traits of each replay a server-shaped model presents, the one table every switch by its profile reads, so no lookup grows a branch per profile. */
const NODE_RUN_REPLAY_TRAITS: Record<NodeRunProfile, NodeRunReplayTraits> = {
  'node-server': {
    text: NODE_SERVER_REPLAY_TEXT,
    subject: 'server',
    kind: 'server',
    placeholder: NODE_RECORDED_SOURCE_TEXT.serverPlaceholder,
    thread: 'server',
    foldsNodeInspectorLines: true,
  },
  'node-script': {
    text: NODE_SCRIPT_REPLAY_TEXT,
    subject: 'script',
    kind: 'script',
    placeholder: NODE_RECORDED_SOURCE_TEXT.scriptPlaceholder,
    thread: 'script',
    end: {
      notYet: NODE_SCRIPT_REPLAY_TEXT.noEndYet,
      notRecorded:
        'No end was recorded: the history ended before the script ended.',
    },
    foldsNodeInspectorLines: true,
  },
  'rust-test': {
    text: RUST_TEST_REPLAY_TEXT,
    subject: 'Rust test',
    kind: 'rust-test',
    placeholder: NODE_RECORDED_SOURCE_TEXT.rustTestPlaceholder,
    thread: 'rustTest',
    end: {
      notYet: RUST_TEST_REPLAY_TEXT.noEndYet,
      notRecorded:
        'No end was recorded: the history ended before the test ended.',
    },
    foldsNodeInspectorLines: false,
  },
  'rust-bin': {
    text: RUST_BIN_REPLAY_TEXT,
    subject: 'Rust binary',
    kind: 'rust-bin',
    placeholder: NODE_RECORDED_SOURCE_TEXT.rustBinPlaceholder,
    thread: 'rustBin',
    end: {
      notYet: RUST_BIN_REPLAY_TEXT.noEndYet,
      notRecorded:
        'No end was recorded: the history ended before the binary exited.',
    },
    foldsNodeInspectorLines: false,
  },
  'swift-test': {
    text: SWIFT_TEST_REPLAY_TEXT,
    subject: 'Swift test',
    kind: 'swift-test',
    placeholder: NODE_RECORDED_SOURCE_TEXT.swiftTestPlaceholder,
    thread: 'swiftTest',
    end: {
      notYet: SWIFT_TEST_REPLAY_TEXT.noEndYet,
      notRecorded:
        'No end was recorded: the history ended before the test program ended.',
    },
    foldsNodeInspectorLines: false,
  },
  'bash-script': {
    text: BASH_SCRIPT_REPLAY_TEXT,
    subject: 'Bash script',
    kind: 'bash-script',
    placeholder: NODE_RECORDED_SOURCE_TEXT.bashScriptPlaceholder,
    sourceLanguage: 'shellscript',
    thread: 'bashScript',
    end: {
      notYet: BASH_SCRIPT_REPLAY_TEXT.noEndYet,
      notRecorded:
        'No end was recorded: the history ended before the script ended.',
    },
    foldsNodeInspectorLines: false,
  },
  'php-test': {
    text: PHP_TEST_REPLAY_TEXT,
    subject: 'PHP test',
    kind: 'php-test',
    placeholder: NODE_RECORDED_SOURCE_TEXT.phpTestPlaceholder,
    thread: 'phpTest',
    end: {
      notYet: PHP_TEST_REPLAY_TEXT.noEndYet,
      notRecorded:
        'No end was recorded: the history ended before the test ended.',
    },
    foldsNodeInspectorLines: false,
  },
}

/**
 * Names which node run a replay model presents, from its header: the one switch every server-shaped projection reads so a script or Rust test replay is worded with its own catalog and a server replay never changes.
 * Called by {@link projectServerApplication}, {@link projectServerSection}, {@link projectServerReplayViews} and the Study workspace.
 * @param model - The replay model, or anything that carries its header.
 * @returns `node-server`, `node-script` or `rust-test`.
 * @example nodeRunProfileOf(model) // => 'node-server'
 */
export function nodeRunProfileOf(
  model: Pick<ServerReplayModel, 'header'>,
): NodeRunProfile {
  return model.header.profile
}

/**
 * Gives what differs between the replays a model may present: its words, what its output is called, its refusal form, its slot placeholder, the language of its recorded source and its debugger thread's field.
 * Called by {@link projectServerApplication} and by the Study workspace's lookups (`replayKind`, `recordedSourcePlaceholder`, `recordedSourceLanguage`, `serverStopThread`).
 * @param model - The replay model, or anything that carries its header.
 * @returns The replay's traits.
 * @example nodeRunReplayTraits(rustModel).kind // => 'rust-test'
 */
export function nodeRunReplayTraits(
  model: Pick<ServerReplayModel, 'header'>,
): NodeRunReplayTraits {
  return NODE_RUN_REPLAY_TRAITS[nodeRunProfileOf(model)]
}

/**
 * Gives the fixed words of the replay a model presents.
 * @param model - The replay model, or anything that carries its header.
 * @returns The script catalog for a script replay, the Rust test catalog for a Rust test replay, the server catalog otherwise.
 * @example nodeRunReplayWords(model).heading // => 'Server replay'
 */
export function nodeRunReplayWords(
  model: Pick<ServerReplayModel, 'header'>,
): NodeRunReplayTraits['text'] {
  return nodeRunReplayTraits(model).text
}
