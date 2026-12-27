/** Which replay a refusal sentence names: a test, server, script, Rust test, Rust binary, Swift test, Bash script, PHP test or Extension replay. */
export type ReplayKind =
  | 'test'
  | 'server'
  | 'script'
  | 'rust-test'
  | 'rust-bin'
  | 'swift-test'
  | 'bash-script'
  | 'php-test'
  | 'extension'

/**
 * Every refusal sentence the Study workspace and the history playback controller give for a Node replay, in every replay's form. Every form is written out so no sentence is made by swapping words in another.
 * Read through {@link replayRefusal}.
 */
export const REPLAY_REFUSALS = {
  changedDuringPlayback: {
    test: 'The selected test replay changed during playback.',
    server: 'The selected server replay changed during playback.',
    script: 'The selected script replay changed during playback.',
    'rust-test': 'The selected Rust test replay changed during playback.',
    'rust-bin': 'The selected Rust binary replay changed during playback.',
    'swift-test': 'The selected Swift test replay changed during playback.',
    'bash-script': 'The selected Bash script replay changed during playback.',
    'php-test': 'The selected PHP test replay changed during playback.',
    extension: 'The selected Extension replay changed during playback.',
  },
  selectBeforePaging: {
    test: 'Select the matching test replay before paging.',
    server: 'Select the matching server replay before paging.',
    script: 'Select the matching script replay before paging.',
    'rust-test': 'Select the matching Rust test replay before paging.',
    'rust-bin': 'Select the matching Rust binary replay before paging.',
    'swift-test': 'Select the matching Swift test replay before paging.',
    'bash-script': 'Select the matching Bash script replay before paging.',
    'php-test': 'Select the matching PHP test replay before paging.',
    extension: 'Select the matching Extension replay before paging.',
  },
  closeBrowserBeforeNavigating: {
    test: 'Close browser replay before navigating a test replay.',
    server: 'Close browser replay before navigating a server replay.',
    script: 'Close browser replay before navigating a script replay.',
    'rust-test': 'Close browser replay before navigating a Rust test replay.',
    'rust-bin': 'Close browser replay before navigating a Rust binary replay.',
    'swift-test': 'Close browser replay before navigating a Swift test replay.',
    'bash-script':
      'Close browser replay before navigating a Bash script replay.',
    'php-test': 'Close browser replay before navigating a PHP test replay.',
    extension: 'Close browser replay before navigating an Extension replay.',
  },
  selectSavedBeforeNavigating: {
    test: 'Select the matching saved test replay before navigating its timeline.',
    server:
      'Select the matching saved server replay before navigating its timeline.',
    script:
      'Select the matching saved script replay before navigating its timeline.',
    'rust-test':
      'Select the matching saved Rust test replay before navigating its timeline.',
    'rust-bin':
      'Select the matching saved Rust binary replay before navigating its timeline.',
    'swift-test':
      'Select the matching saved Swift test replay before navigating its timeline.',
    'bash-script':
      'Select the matching saved Bash script replay before navigating its timeline.',
    'php-test':
      'Select the matching saved PHP test replay before navigating its timeline.',
    extension:
      'Select the matching saved Extension replay before navigating its timeline.',
  },
  selectBeforeUnderstanding: {
    test: 'Select the matching test replay before saving an understanding choice.',
    server:
      'Select the matching server replay before saving an understanding choice.',
    script:
      'Select the matching script replay before saving an understanding choice.',
    'rust-test':
      'Select the matching Rust test replay before saving an understanding choice.',
    'rust-bin':
      'Select the matching Rust binary replay before saving an understanding choice.',
    'swift-test':
      'Select the matching Swift test replay before saving an understanding choice.',
    'bash-script':
      'Select the matching Bash script replay before saving an understanding choice.',
    'php-test':
      'Select the matching PHP test replay before saving an understanding choice.',
    extension:
      'Select the matching Extension replay before saving an understanding choice.',
  },
  selectBeforeLearningMaterial: {
    test: 'Select the matching test replay before saving its learning material.',
    server:
      'Select the matching server replay before saving its learning material.',
    script:
      'Select the matching script replay before saving its learning material.',
    'rust-test':
      'Select the matching Rust test replay before saving its learning material.',
    'rust-bin':
      'Select the matching Rust binary replay before saving its learning material.',
    'swift-test':
      'Select the matching Swift test replay before saving its learning material.',
    'bash-script':
      'Select the matching Bash script replay before saving its learning material.',
    'php-test':
      'Select the matching PHP test replay before saving its learning material.',
    extension:
      'Select the matching Extension replay before saving its learning material.',
  },
  pageUnavailable: {
    test: 'The requested page of this test replay is unavailable.',
    server: 'The requested page of this server replay is unavailable.',
    script: 'The requested page of this script replay is unavailable.',
    'rust-test': 'The requested page of this Rust test replay is unavailable.',
    'rust-bin': 'The requested page of this Rust binary replay is unavailable.',
    'swift-test':
      'The requested page of this Swift test replay is unavailable.',
    'bash-script':
      'The requested page of this Bash script replay is unavailable.',
    'php-test': 'The requested page of this PHP test replay is unavailable.',
    extension: 'The requested page of this Extension replay is unavailable.',
  },
  closeBrowserBeforeInspecting: {
    test: 'Close browser replay before inspecting a stop of a test replay.',
    server: 'Close browser replay before inspecting a stop of a server replay.',
    script: 'Close browser replay before inspecting a stop of a script replay.',
    'rust-test':
      'Close browser replay before inspecting a stop of a Rust test replay.',
    'rust-bin':
      'Close browser replay before inspecting a stop of a Rust binary replay.',
    'swift-test':
      'Close browser replay before inspecting a stop of a Swift test replay.',
    'bash-script':
      'Close browser replay before inspecting a stop of a Bash script replay.',
    'php-test':
      'Close browser replay before inspecting a stop of a PHP test replay.',
    extension:
      'Close browser replay before inspecting a stop of an Extension replay.',
  },
  selectSavedBeforeInspecting: {
    test: 'Select the matching saved test replay before inspecting its debugger state.',
    server:
      'Select the matching saved server replay before inspecting its debugger state.',
    script:
      'Select the matching saved script replay before inspecting its debugger state.',
    'rust-test':
      'Select the matching saved Rust test replay before inspecting its debugger state.',
    'rust-bin':
      'Select the matching saved Rust binary replay before inspecting its debugger state.',
    'swift-test':
      'Select the matching saved Swift test replay before inspecting its debugger state.',
    'bash-script':
      'Select the matching saved Bash script replay before inspecting its debugger state.',
    'php-test':
      'Select the matching saved PHP test replay before inspecting its debugger state.',
    extension:
      'Select the matching saved Extension replay before inspecting its debugger state.',
  },
  eventNotAStop: {
    test: 'The requested event of this test replay is not a debugger stop.',
    server: 'The requested event of this server replay is not a debugger stop.',
    script: 'The requested event of this script replay is not a debugger stop.',
    'rust-test':
      'The requested event of this Rust test replay is not a debugger stop.',
    'rust-bin':
      'The requested event of this Rust binary replay is not a debugger stop.',
    'swift-test':
      'The requested event of this Swift test replay is not a debugger stop.',
    'bash-script':
      'The requested event of this Bash script replay is not a debugger stop.',
    'php-test':
      'The requested event of this PHP test replay is not a debugger stop.',
    extension:
      'The requested event of this Extension replay is not a debugger stop.',
  },
  closeBrowserBeforeControlling: {
    test: 'Close browser replay before controlling a test replay.',
    server: 'Close browser replay before controlling a server replay.',
    script: 'Close browser replay before controlling a script replay.',
    'rust-test': 'Close browser replay before controlling a Rust test replay.',
    'rust-bin': 'Close browser replay before controlling a Rust binary replay.',
    'swift-test':
      'Close browser replay before controlling a Swift test replay.',
    'bash-script':
      'Close browser replay before controlling a Bash script replay.',
    'php-test': 'Close browser replay before controlling a PHP test replay.',
    extension: 'Close browser replay before controlling an Extension replay.',
  },
  selectSavedBeforeControlling: {
    test: 'Select the matching saved test replay before controlling its timeline.',
    server:
      'Select the matching saved server replay before controlling its timeline.',
    script:
      'Select the matching saved script replay before controlling its timeline.',
    'rust-test':
      'Select the matching saved Rust test replay before controlling its timeline.',
    'rust-bin':
      'Select the matching saved Rust binary replay before controlling its timeline.',
    'swift-test':
      'Select the matching saved Swift test replay before controlling its timeline.',
    'bash-script':
      'Select the matching saved Bash script replay before controlling its timeline.',
    'php-test':
      'Select the matching saved PHP test replay before controlling its timeline.',
    extension:
      'Select the matching saved Extension replay before controlling its timeline.',
  },
  positionOnlyForSeek: {
    test: 'Only a seek in a test replay accepts a position.',
    server: 'Only a seek in a server replay accepts a position.',
    script: 'Only a seek in a script replay accepts a position.',
    'rust-test': 'Only a seek in a Rust test replay accepts a position.',
    'rust-bin': 'Only a seek in a Rust binary replay accepts a position.',
    'swift-test': 'Only a seek in a Swift test replay accepts a position.',
    'bash-script': 'Only a seek in a Bash script replay accepts a position.',
    'php-test': 'Only a seek in a PHP test replay accepts a position.',
    extension: 'Only a seek in an Extension replay accepts a position.',
  },
  seekNeedsTime: {
    test: 'A seek in a test replay needs a recorded time.',
    server: 'A seek in a server replay needs a recorded time.',
    script: 'A seek in a script replay needs a recorded time.',
    'rust-test': 'A seek in a Rust test replay needs a recorded time.',
    'rust-bin': 'A seek in a Rust binary replay needs a recorded time.',
    'swift-test': 'A seek in a Swift test replay needs a recorded time.',
    'bash-script': 'A seek in a Bash script replay needs a recorded time.',
    'php-test': 'A seek in a PHP test replay needs a recorded time.',
    extension: 'A seek in an Extension replay needs a recorded time.',
  },
  seekOutsideRange: {
    test: 'Seek lies outside the verified range of this test replay.',
    server: 'Seek lies outside the verified range of this server replay.',
    script: 'Seek lies outside the verified range of this script replay.',
    'rust-test':
      'Seek lies outside the verified range of this Rust test replay.',
    'rust-bin':
      'Seek lies outside the verified range of this Rust binary replay.',
    'swift-test':
      'Seek lies outside the verified range of this Swift test replay.',
    'bash-script':
      'Seek lies outside the verified range of this Bash script replay.',
    'php-test': 'Seek lies outside the verified range of this PHP test replay.',
    extension: 'Seek lies outside the verified range of this Extension replay.',
  },
} as const

/** The key of one catalogued refusal sentence. */
export type ReplayRefusalKey = keyof typeof REPLAY_REFUSALS

/**
 * Gives one refusal sentence in the words of the replay that is shown, so a server replay is never called a test replay in a sentence that reaches the transport's status line.
 * Called by the Study workspace and by {@link NodeHistoryPlaybackController} when they refuse a replay control.
 * @param key - Which refusal.
 * @param kind - The replay that is shown.
 * @returns The catalogued sentence of that form.
 * @example replayRefusal('selectBeforePaging', 'server') // => 'Select the matching server replay before paging.'
 */
export function replayRefusal(key: ReplayRefusalKey, kind: ReplayKind): string {
  return REPLAY_REFUSALS[key][kind]
}

/** What a sentence calls each replay. */
const REPLAY_NAMES: Record<ReplayKind, string> = {
  test: 'test replay',
  server: 'server replay',
  script: 'script replay',
  'rust-test': 'Rust test replay',
  'rust-bin': 'Rust binary replay',
  'swift-test': 'Swift test replay',
  'bash-script': 'Bash script replay',
  'php-test': 'PHP test replay',
  extension: 'Extension replay',
}

/**
 * Words the refusal of a step that has no target in the shown replay, in that replay's words.
 * @param kind - The replay that is shown.
 * @param direction - `previous` or `next`.
 * @param unit - `event` or `stop`; `event` when the message names none.
 * @returns The sentence.
 * @example replayNoStep('server', 'next', 'stop') // => 'There is no next stop in this server replay.'
 */
export function replayNoStep(
  kind: ReplayKind,
  direction: string,
  unit: string | undefined,
): string {
  return `There is no ${direction} ${unit ?? 'event'} in this ${REPLAY_NAMES[kind]}.`
}
