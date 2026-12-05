/**
 * Reads the five Cursor 3.33.23 takes of a live run's entry beside the Agent chat part (nextjs-dashboard, Codebook 0.2.156, recorded in the macOS Space on 2026-12-05; Cycle 0162, Issue 409 Tasks 1 and 4, defects N6 and N10).
 *
 * Every take starts at the mark `live-entry` (the learner sends a `/codebook` request; the agent starts a live run) and reaches `application-stands` (the run paused at its first stop with its Application pane standing), except the study take, whose run was refused before a stop.
 * - `remembered-replay` (three takes): the reader had last shown a saved replay's Recording. Cursor names the Application's group active; the replay's captured source and then the run's captured file open in that group before a group beside it exists.
 * - `reader-showed-study`, `reader-showed-wiki`: the reader had last shown a selected study or a Repository Wiki article; the Application stands alone in its group throughout the entry. The study take goes on (mark `open-replay-after-failed-run`) to a Repository Wiki item click beside the finished run, whose citation opens in the Application's group (N10).
 *
 * These tests read the takes; they do not drive the Study. The window tests of `studyWorkspaceReplayCursorLiveEntry.test.ts` drive the order on the fake editor.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  hostTraceWindow,
  parseHostTrace,
  type HostTraceWindow,
  type ParsedHostTrace,
} from './utils/hostTraceReplay'

/**
 * Parses one committed take, read from the source tree because the compiled test runs from `dist`.
 * @param name - The fixture's file name.
 * @returns The parsed take.
 * @example takeTrace('cursor-live-entry-reader-showed-wiki-chat-open-cursor-3.33.23.jsonl').marks.length // => 5
 */
function takeTrace(name: string): ParsedHostTrace {
  return parseHostTrace(
    readFileSync(
      join(
        __dirname,
        '..',
        '..',
        'src',
        'tests',
        'fixtures',
        'host-traces',
        name,
      ),
      'utf8',
    ),
  )
}

/**
 * Lists, in order and without repeats, what the Application pane's group held in each recorded state of a window, starting with the state the window starts from and ending with the state at the window's end mark (the take's last state for a window that runs to the take's end).
 * @param window - A window of {@link hostTraceWindow}.
 * @returns One `tab | tab` line per change of the group's tabs.
 * @example applicationGroupStates(window) // => ['codebook · Application', 'codebook · Application | Captured-source.mts', …]
 */
function applicationGroupStates(window: HostTraceWindow): string[] {
  const states: string[] = []
  const snapshots = [
    window.start.snapshot,
    ...window.trace.segments.flatMap((segment) =>
      segment.events.map((event) => event.snapshot),
    ),
    // The end mark's own state: a change no listener event carried would show only here.
    window.trace.finalSnapshot,
  ]
  for (const snapshot of snapshots) {
    const group = snapshot?.groups.find((candidate) =>
      candidate.tabs.some(
        (tab) =>
          tab.label.startsWith('codebook · Application') ||
          tab.label === 'codebook · Recorded application',
      ),
    )
    if (!group) continue
    const text = group.tabs.map((tab) => tab.label).join(' | ')
    // A state that only renames another group, or moves the keyboard, adds no line.
    if (states.at(-1) !== text) states.push(text)
  }
  return states
}

/** The three takes whose reader had last shown a saved replay, with what the Application's group held from the live entry to the stop. */
const REMEMBERED_REPLAY_TAKES = [
  {
    name: 'cursor-live-entry-remembered-replay-chat-open-cursor-3.33.23.jsonl',
    chat: 'open',
    states: [
      'codebook · Application',
      'codebook · Application | Captured-source.mts',
      'codebook · Recorded application | Captured-source.mts',
      'codebook · Recorded application | Captured-source.mts | Captured-page.tsx',
      'codebook · Recorded application | Captured-page.tsx',
      'codebook · Application | Captured-page.tsx',
      'codebook · Application',
      'codebook · Application ca680ad8',
    ],
  },
  {
    name: 'cursor-live-entry-remembered-replay-chat-closed-cursor-3.33.23.jsonl',
    chat: 'open during the entry (closed later, at the stop)',
    states: [
      'codebook · Application',
      'codebook · Application | Captured-source.mts',
      'codebook · Recorded application | Captured-source.mts',
      'codebook · Recorded application | Captured-source.mts | Captured-page.tsx',
      'codebook · Recorded application | Captured-page.tsx',
      'codebook · Application | Captured-page.tsx',
      'codebook · Application',
      'codebook · Application 19db8b5f',
    ],
  },
  {
    name: 'cursor-live-entry-remembered-replay-application-alone-chat-open-cursor-3.33.23.jsonl',
    chat: 'open (a third take, which later closes the source group)',
    states: [
      'codebook · Application',
      'codebook · Application | Captured-source.mts',
      'codebook · Recorded application | Captured-source.mts',
      'codebook · Recorded application | Captured-source.mts | Captured-layout.tsx',
      'codebook · Recorded application | Captured-layout.tsx',
      'codebook · Application | Captured-layout.tsx',
      'codebook · Application',
      'codebook · Application 58359636',
    ],
  },
]

for (const take of REMEMBERED_REPLAY_TAKES) {
  // Value: protects=the native order the N6 window tests rest on: in Cursor 3.33.23, a live entry while the reader still held the replay it showed last put that replay's captured source, and then the run's captured file, into the Application's group, and the pane showed the Recorded application meanwhile; fails_when=the committed take changes or the reading of it no longer finds that cover; no_claim=which Codebook step showed each file (the take records the editor's events only); later Cursor versions
  test(`Cursor 3.33.23’s take of a live entry after the reader showed a saved replay puts the replay’s source and then the run’s captured file in the Application’s group, the Agent chat ${take.chat}`, () => {
    // Arrange
    const trace = takeTrace(take.name)

    // Act
    const window = hostTraceWindow(trace, 'live-entry', 'application-stands')

    // Assert
    assert.deepEqual(
      {
        host: `${trace.header.host} ${trace.header.hostVersion}`,
        states: applicationGroupStates(window),
      },
      { host: 'Cursor 3.33.23', states: take.states },
    )
  })
}

/** The two takes whose reader had last shown something other than a replay, with what the Application's group held from the live entry to the next mark. */
const CONTRAST_TAKES = [
  {
    name: 'cursor-live-entry-reader-showed-study-chat-open-cursor-3.33.23.jsonl',
    shown: 'a selected study',
    nextMark: 'open-replay-after-failed-run',
    states: ['codebook · Application', 'codebook · Application 67052e4a'],
  },
  {
    name: 'cursor-live-entry-reader-showed-wiki-chat-open-cursor-3.33.23.jsonl',
    shown: 'a Repository Wiki article',
    nextMark: 'application-stands',
    states: ['codebook · Application', 'codebook · Application b705e9f2'],
  },
]

for (const take of CONTRAST_TAKES) {
  // Value: protects=the contrast of N6 in the native takes: a live entry while the reader had last shown no replay keeps the Application alone in its group; fails_when=the committed take changes or the reading of it finds another tab in the Application's group, at an event or in the state the end mark recorded; no_claim=what the Study showed beside it; later Cursor versions
  test(`Cursor 3.33.23’s take of a live entry after the reader showed ${take.shown} keeps the Application alone in its group`, () => {
    // Arrange
    const trace = takeTrace(take.name)

    // Act
    const window = hostTraceWindow(trace, 'live-entry', take.nextMark)

    // Assert
    assert.deepEqual(applicationGroupStates(window), take.states)
  })
}

// Value: protects=the native observation of N10: in Cursor 3.33.23 beside a finished run's Application, a Repository Wiki item click opened the article's citation in the Application's group (column 1) while the Wiki's own group was the active one; fails_when=the committed take changes or the reading of it no longer finds the citation in the Application's group; no_claim=the Wiki reader's code path (RepositoryReader opens every citation at column 1); VS Code (no take)
test('Cursor 3.33.23’s take of a Repository Wiki item click beside a finished run puts the citation in the Application’s group', () => {
  // Arrange
  const trace = takeTrace(
    'cursor-live-entry-reader-showed-study-chat-open-cursor-3.33.23.jsonl',
  )

  // Act
  const window = hostTraceWindow(
    trace,
    'open-replay-after-failed-run',
    undefined,
  )

  // Assert
  assert.deepEqual(
    {
      states: applicationGroupStates(window),
      activeColumnAtEnd: window.trace.finalSnapshot?.groups.find(
        (group) => group.isActive,
      )?.viewColumn,
    },
    {
      states: [
        'codebook · Application 67052e4a',
        'codebook · Application 67052e4a | text',
      ],
      activeColumnAtEnd: 2,
    },
  )
})
