import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CHROME_EXTENSION_EVENT_TYPES,
  chromeExtensionEventDetail,
} from '../utils/chromeExtensionEventDetail'
import type { JournaledEvent } from '../utils/createBoundedEventJournal'
import { createChromeExtensionJournal } from '../utils/createChromeExtensionJournal'

// Value: protects=SR32: each whitelisted event publishes only its fields, masked and root-hidden; fails_when=an extra field, a path or a bearer token reaches the journal; no_claim=journal bounds (bounded journal tests)
test('publishes only the whitelisted fields of each chrome-extension event', () => {
  // Arrange
  const sanitize = (text: string): string =>
    text.replaceAll('/Users/ada', '<home>')
  const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
    [
      'chrome-extension.click',
      { clickIndex: 2, selector: '#go', cwd: '/x' },
      { clickIndex: 2, kind: 'click', selector: '#go' },
    ],
    [
      'chrome-extension.click',
      { clickIndex: 3, kind: 'reload', selector: null, cwd: '/x' },
      { clickIndex: 3, kind: 'reload', selector: null },
    ],
    [
      'chrome-extension.output',
      {
        context: 'service-worker',
        text: 'at /Users/ada/a.js Bearer abcdefgh12345',
        extra: 1,
      },
      { context: 'service-worker', text: 'at <home>/a.js Bearer [masked]' },
    ],
    [
      'chrome-extension.hit-outside',
      {
        stopIndex: 1,
        path: 'popup.js',
        line: 3,
        context: 'page',
        operation: 0,
        extra: 1,
      },
      {
        stopIndex: 1,
        path: 'popup.js',
        line: 3,
        context: 'page',
        operation: 0,
      },
    ],
    [
      'chrome-extension.repeat-hit',
      { stopIndex: 1, path: 'popup.js', line: 3 },
      { stopIndex: 1, path: 'popup.js', line: 3 },
    ],
    ['chrome-extension.surface-lost', { surface: 'page' }, { surface: 'page' }],
    [
      'chrome-extension.context-mismatch',
      { stopIndex: 2, context: 'service-worker' },
      { stopIndex: 2, context: 'service-worker' },
    ],
    [
      'chrome-extension.intervention',
      { kind: 'stop-all-workers', time: '2026-10-29T00:00:00.000Z' },
      { kind: 'stop-all-workers', time: '2026-10-29T00:00:00.000Z' },
    ],
    [
      'chrome-extension.phase',
      { name: 'waking', elapsedMs: 1200 },
      { name: 'waking', elapsedMs: 1200 },
    ],
    [
      'chrome-extension.dialog',
      { clickIndex: 1, type: 'confirm', answer: 'accept', message: 'Delete?' },
      { clickIndex: 1, type: 'confirm', answer: 'accept', message: 'Delete?' },
    ],
    [
      'chrome-extension.dialog',
      { type: 'alert', answer: 'dismiss', message: 'Hi' },
      { type: 'alert', answer: 'dismiss', message: 'Hi' },
    ],
    [
      'chrome-extension.debugger-error',
      { message: 'failed in /Users/ada/x' },
      { message: 'failed in <home>/x' },
    ],
    ['chrome-extension.output-dropped', { count: 7 }, { count: 7 }],
    [
      'chrome-extension.server-ended',
      { exitCode: 1, signal: null, output: 'not for the journal' },
      { exitCode: 1, signal: null },
    ],
  ]
  // Act
  const published = cases.map(([type, detail]) =>
    chromeExtensionEventDetail(type, detail, sanitize),
  )
  // Assert
  assert.deepEqual(
    published,
    cases.map(([, , expected]) => expected),
  )
})

// Value: protects=the journal names what was done: each kind of action by its own name, one that this version does not know as unknown, and none as a click that was none; fails_when=a drag or a press of the button reads as a click; no_claim=events of an older run, which name no kind for a click
test('a click event names the kind of its action and never makes a click of an unknown one', () => {
  // Arrange
  const kindOf = (detail: Record<string, unknown>): unknown => {
    const shown = chromeExtensionEventDetail('chrome-extension.click', {
      clickIndex: 1,
      ...detail,
    })
    return Reflect.get(shown, 'kind')
  }
  // Act
  const kinds = [
    kindOf({ kind: 'contextmenu' }),
    kindOf({ kind: 'drag' }),
    kindOf({ kind: 'toolbar' }),
    kindOf({ kind: 'swipe' }),
    kindOf({}),
  ]
  // Assert
  assert.deepEqual(kinds, [
    'contextmenu',
    'drag',
    'toolbar',
    'unknown',
    'click',
  ])
})

// Value: protects=SR32: an event type without a row reads omitted, and the exported type list names every row; fails_when=an unlisted type publishes its fields or the list drifts from the table; no_claim=the help text generated from the list
test('omits an unlisted event type and lists every whitelisted type', () => {
  // Act
  const unknown = chromeExtensionEventDetail('chrome-extension.surprise', {
    secret: 'x',
  })
  // Assert
  assert.deepEqual(unknown, { omitted: true })
  assert.deepEqual(CHROME_EXTENSION_EVENT_TYPES, [
    'chrome-extension.click',
    'chrome-extension.output',
    'chrome-extension.output-dropped',
    'chrome-extension.server-ended',
    'chrome-extension.hit-outside',
    'chrome-extension.stop-replaced',
    'chrome-extension.repeat-hit',
    'chrome-extension.surface-lost',
    'chrome-extension.context-mismatch',
    'chrome-extension.intervention',
    'chrome-extension.worker-start',
    'chrome-extension.phase',
    'chrome-extension.dialog',
    'chrome-extension.debugger-error',
    'chrome-extension.view-unavailable',
  ])
})

// Value: protects=SR32: the journal factory whitelists each event before it is kept and sequences them; fails_when=a raw field is kept or sequences skip; no_claim=truncation (bounded journal tests)
test('the chrome-extension journal keeps whitelisted events in sequence', () => {
  // Arrange
  const events: JournaledEvent[] = []
  const record = createChromeExtensionJournal(events, {
    sanitize: (text) => text,
  })
  // Act
  record('chrome-extension.click', { clickIndex: 1, selector: '#go', raw: 'x' })
  record('chrome-extension.unknown', { raw: 'x' })
  // Assert
  assert.deepEqual(events, [
    {
      sequence: 1,
      type: 'chrome-extension.click',
      detail: { clickIndex: 1, kind: 'click', selector: '#go' },
    },
    {
      sequence: 2,
      type: 'chrome-extension.unknown',
      detail: { omitted: true },
    },
  ])
})
