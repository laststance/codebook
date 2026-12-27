import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { ReplayDebugAdapter } from '../replayDebugAdapter'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { namesHeldBy } from '../replayFigures/recordedFact'
import { recordedStopsOf } from '../replayFigures/recordedStops'
import { isReplayValueStandIn } from '../utils/isReplayValueStandIn'
import { maskInspections } from '../utils/maskInspections'
import {
  maskedStateOf,
  maskSavedDebugSnapshot,
} from '../utils/maskSavedDebugSnapshot'

import { columnOver } from './utils/drawnValues'
import { phpStopCapture } from './utils/fakePhpTestRuntime'
import {
  citableEventsOf,
  debuggerStateOf,
  stopsAtMarks,
} from './utils/recordedStopEntry'

/** The call stack the editor is given for a recorded stop: each frame's name with its source's hint and origin. */
function shownStackOf(snapshot: ReplayDebugSnapshot) {
  const messages: (DebugProtocol.Response | DebugProtocol.Event)[] = []
  const adapter = new ReplayDebugAdapter(
    (message) => messages.push(message),
    () => undefined,
    () => undefined,
  )
  adapter.select(snapshot, 'Recorded PHP test stop 1 · src/Cart.php:12')
  adapter.handleMessage({
    seq: 1,
    type: 'request',
    command: 'stackTrace',
    arguments: { threadId: 1 },
  })
  const response = messages.find((message) => 'request_seq' in message)
  assert.ok(response && 'body' in response)
  return (response.body.stackFrames as DebugProtocol.StackFrame[]).map(
    ({ name, source }) => [name, source?.presentationHint, source?.origin],
  )
}

/** The stop of the fixture with another file behind its second caller. */
function stackWithCaller(path: string): ReplayDebugSnapshot {
  const { snapshot } = phpStopCapture(0)
  return {
    ...snapshot,
    frames: snapshot.frames.map((frame, index) =>
      index === 2 ? { ...frame, recordedLocation: { name: 'a', path } } : frame,
    ),
  }
}

// Value: protects=the learner tells the project's own calls from the framework's at once: the editor folds a row of frames that share an origin and are deemphasized; fails_when=the test's own frame is dimmed among them, or the frames below vendor/ name no origin; no_claim=how the editor draws the fold
test('the call stack of a PHP test replay leaves the calls of the project plain and folds those below vendor/ and outside the project', () => {
  // Act
  const stack = shownStackOf(phpStopCapture(0).snapshot)
  const ofSymfony = shownStackOf(
    stackWithCaller('.phpunit/phpunit-13.5-0/vendor/autoload.php'),
  )

  // Assert
  assert.deepEqual(stack, [
    ['App\\Cart->add', undefined, undefined],
    ['CartTest->testTotal', undefined, 'Executed text not recorded'],
    ['PHPUnit\\Framework\\TestCase->runTest', 'deemphasize', 'below vendor/'],
    ['{main}', 'deemphasize', 'outside the project'],
  ])
  assert.deepEqual(ofSymfony[2], [
    'PHPUnit\\Framework\\TestCase->runTest',
    'deemphasize',
    'below .phpunit/',
  ])
})

// Value: protects=the call stacks of the other languages, which stay as they were; fails_when=a caller of a Rust or Node stop loses its hint because its path has no vendor folder; no_claim=the frames of a live run
test('a caller in the replay of another language stays deemphasized, whatever its path', () => {
  // Arrange
  const { snapshot } = phpStopCapture(0)
  const [top, caller] = snapshot.frames
  const rust: ReplayDebugSnapshot = {
    ...snapshot,
    frames: [
      { ...top!, source: { ...top!.source!, name: 'src/cart.rs' } },
      { ...caller!, recordedLocation: { name: 'lib.rs', path: 'src/lib.rs' } },
    ],
  }

  // Act
  const stack = shownStackOf(rust)

  // Assert
  assert.deepEqual(stack[1], [
    'CartTest->testTotal',
    'deemphasize',
    'Executed text not recorded',
  ])
})

// Value: protects=a figure of a PHP replay marks a value that really changed, also a private property written as the program writes it; fails_when=`$this->total` finds no recorded property, a member the article asked for counts as two values because it stands under its own path as well, or a local is taken for another one because it stands under another part of the Variables view; no_claim=how the debugger names a member
test('in a PHP replay a figure follows a property and a local by the names of the program, and marks their change', () => {
  // Arrange
  const lines = [
    '<?php',
    'class Cart',
    '{',
    '    public function add(array $items): void',
    '    {',
    '        foreach ($items as $item) {',
    '            /*inside*/ $this->total += $item;',
    '        }',
    '        /*after*/ $this->count++;',
    '    }',
    '}',
  ]
  const path = 'src/Cart.php'
  const functionName = 'Cart->add'
  const cart = (total: string) => ({
    value: 'Cart',
    type: 'Cart',
    members: { 'total:private': total },
  })
  const stops = stopsAtMarks(lines, [
    {
      at: 'inside',
      path,
      functionName,
      scopes: [['Locals', { $this: cart('0'), $item: '480' }]],
    },
    {
      at: 'after',
      path,
      functionName,
      scopes: [
        ['Locals', { $this: cart('480') }],
        ['Declared values', { $item: '620', '$this->total': '480' }],
      ],
    },
  ])

  // Act
  const property = columnOver('$this->total', stops)
  const local = columnOver('$item', stops)

  // Assert
  assert.deepEqual(property, ['0', '480*'])
  assert.deepEqual(local, ['480', '620*'])
})

// Value: protects=a figure never draws Codebook's own word as a value of the program; fails_when=the text for a computed property or a long text counts as recorded; no_claim=which texts the reader of a live stop writes
test('what stands in a PHP replay for a value that was not read is no value, and a value that reads alike is one', () => {
  // Act
  const standIns = [
    { value: '[computed by a property hook, not run]', type: 'property hook' },
    { value: '[not shown: 5,000 bytes]', type: 'string' },
    { name: 'not listed', value: 'Codebook reads at most 2,000', type: 'text' },
  ].map(isReplayValueStandIn)
  const values = [
    { value: "'[not shown: 5,000 bytes]'", type: 'string' },
    { value: 'uninitialized', type: 'uninitialized' },
    { value: 'array(2)', type: 'array' },
  ].map(isReplayValueStandIn)

  // Assert
  assert.deepEqual(standIns, [true, true, true])
  assert.deepEqual(values, [false, false, false])
})

// Value: protects=the second net under the live mask: a saved property is judged by its own name, whatever visibility stands behind it; fails_when=`password:private` or the value beside `['name']` shows in a replay, or an object with a hidden member no longer reads as its class; no_claim=what the live run masks first
test('a saved PHP stop hides a private property with a secret name and the value a key beside it calls secret, and still names its classes', () => {
  // Arrange
  const privateInParent = 'App\\Base:private'
  const snapshot = debuggerStateOf('App\\Login->check', [
    [
      'Locals',
      {
        $this: {
          value: 'App\\Login',
          type: 'App\\Login',
          members: {
            'password:private': "'opaque-7'",
            [`cookie:${privateInParent}`]: "'k-8'",
            'attempts:protected': '3',
          },
        },
        $record: {
          value: 'array(2)',
          type: 'array',
          members: { "['name']": "'session'", "['value']": "'opaque-9'" },
        },
      },
    ],
  ])

  // Act
  const { variables } = maskSavedDebugSnapshot(snapshot)

  // Assert
  assert.deepEqual(
    variables.map(({ name, value }) => [name, value]),
    [
      ['$this', 'App\\Login'],
      ['$record', 'array(2)'],
      ['password:private', '[masked]'],
      [`cookie:${privateInParent}`, '[masked]'],
      ['attempts:protected', '3'],
      ["['name']", "'session'"],
      ["['value']", '[masked]'],
    ],
  )
})

// Value: protects=what a PHP program calls by a name that is special in JavaScript: a property `previewData`, a class `Headers`, a property `env`; fails_when=the replay drops their members, which the live view showed, and says nothing, a secret among them shows, or a JavaScript stop starts to show the same; no_claim=which other names have a meaning in Node or Next
test('the replay of a PHP stop keeps the members of a `previewData`, a `Headers` object and an `env`, which only JavaScript withholds', () => {
  // Arrange
  const state = debuggerStateOf('show', [
    [
      'Locals',
      {
        $page: {
          value: 'App\\Page',
          type: 'App\\Page',
          members: {
            previewData: {
              value: 'array(1)',
              type: 'array',
              members: { "['title']": "'tea'" },
            },
            'env:private': {
              value: 'App\\Env',
              type: 'App\\Env',
              members: { APP_ENV: "'testing'", DB_PASSWORD: "'opaque-7'" },
            },
          },
        },
        $headers: {
          value: 'Headers',
          type: 'Headers',
          members: { 'items:private': '3', 'token:private': "'opaque-8'" },
        },
      },
    ],
  ])
  const [frame] = state.frames
  const stoppedIn = (name: string): ReplayDebugSnapshot => ({
    ...state,
    frames: [
      { ...frame!, source: { text: '', hash: 'a'.repeat(64), line: 1, name } },
    ],
  })
  const shownOf = (snapshot: ReplayDebugSnapshot) =>
    maskSavedDebugSnapshot(snapshot).variables.map(({ name, value }) => [
      name,
      value,
    ])

  // Act
  const php = shownOf(stoppedIn('src/Page.php'))
  const javaScript = shownOf(stoppedIn('src/page.js'))

  // Assert
  assert.deepEqual(php, [
    ['$page', 'App\\Page'],
    ['$headers', 'Headers'],
    ['previewData', 'array(1)'],
    ['env:private', 'App\\Env'],
    ["['title']", "'tea'"],
    ['APP_ENV', "'testing'"],
    ['DB_PASSWORD', '[masked]'],
    ['items:private', '3'],
    ['token:private', '[masked]'],
  ])
  assert.deepEqual(
    javaScript.filter(
      ([name]) => name === 'previewData' || name === '$headers',
    ),
    [
      ['$headers', 'Headers'],
      ['previewData', 'array'],
    ],
  )
  assert.equal(
    javaScript.some(
      ([name]) => name === "['title']" || name === 'items:private',
    ),
    false,
  )
})

// Value: protects=a replay hides what the live view hides by a name that PHP and its frameworks alone give a secret; fails_when=the saved stop is judged by the names of every language only, or a JavaScript stop hides the public `appKey` of a push service; no_claim=what the live run masks first (judgePhpMembers.test.ts)
test('the replay of a PHP stop hides the key of a Laravel application, a repeated password and an HTTP login, which PHP alone names so', () => {
  // Arrange
  const state = debuggerStateOf('check', [
    [
      'Locals',
      {
        $appKey: "'opaque-1'",
        $request: {
          value: 'array(3)',
          type: 'array',
          members: {
            "['password_confirmation']": "'opaque-2'",
            "['PHP_AUTH_PW']": "'opaque-3'",
            "['PHP_AUTH_USER']": "'ada'",
          },
        },
        appKey: "'public-4'",
      },
    ],
  ])
  const [frame] = state.frames
  const shownIn = (name: string) =>
    maskSavedDebugSnapshot({
      ...state,
      frames: [
        {
          ...frame!,
          source: { text: '', hash: 'a'.repeat(64), line: 1, name },
        },
      ],
    }).variables.map((variable) => [variable.name, variable.value])

  // Act
  const php = shownIn('src/Login.php')
  const javaScript = shownIn('src/login.js')

  // Assert
  assert.deepEqual(php, [
    ['$appKey', '[masked]'],
    ['$request', 'array(3)'],
    ['appKey', '[masked]'],
    ["['password_confirmation']", '[masked]'],
    ["['PHP_AUTH_PW']", '[masked]'],
    ["['PHP_AUTH_USER']", "'ada'"],
  ])
  assert.deepEqual(
    javaScript.find(([name]) => name === 'appKey'),
    ['appKey', "'public-4'"],
  )
})

// Value: protects=the index and the size of an array in a replay: they read as they did live; fails_when=a rule for texts hides the digits of a secret inside of a longer number, or a secret that is the whole number is recorded; no_claim=other languages, whose rules see numbers as texts
test('the mask of a run changes no longer number of a PHP stop, as a value, an index or a size', () => {
  // Arrange
  const state = debuggerStateOf('check', [
    [
      'Locals',
      {
        $orders: {
          value: 'array(123456789)',
          type: 'array',
          members: {
            '[123456789]': '-123456789',
            '[12345678]': '1.23456789E+25',
          },
        },
        $pin: '12345678',
        $text: "'pin 12345678'",
      },
    ],
  ])
  const [frame] = state.frames
  const source = { text: '', hash: 'a'.repeat(64), line: 1, name: 'src/A.php' }

  // Act
  const { variables } = maskSavedDebugSnapshot(
    { ...state, frames: [{ ...frame!, source }] },
    (text) => text.replaceAll('12345678', '[masked]'),
  )

  // Assert
  assert.deepEqual(
    variables.map(({ name, value }) => [name, value]),
    [
      ['$orders', 'array(123456789)'],
      ['$pin', '[masked]'],
      ['$text', "'pin [masked]'"],
      ['[123456789]', '-123456789'],
      ['[[masked]]', '1.23456789E+25'],
    ],
  )
})

// Value: protects=a chat that corrects a figure of a PHP replay from one refusal; fails_when=a misspelled property is answered with everything the frame holds in place of what stands in its object, or a dot in a key is taken for a step; no_claim=a path that names no recorded variable at all
test('a figure that names a PHP property the object does not have is told what the object holds', () => {
  // Arrange
  const entries = stopsAtMarks(
    ['<?php', '/*at*/ $total = 1;'],
    [
      {
        at: 'at',
        path: 'src/Cart.php',
        functionName: 'Cart->add',
        scopes: [
          [
            'Locals',
            {
              $this: {
                value: 'Cart',
                type: 'Cart',
                members: {
                  'total:private': '480',
                  'lines:protected': {
                    value: 'array(2)',
                    type: 'array',
                    members: { "['tea']": '1', "['a.b']": '2' },
                  },
                },
              },
              $i: '1',
            },
          ],
        ],
      },
    ],
  )
  const [stop] = recordedStopsOf(entries, citableEventsOf(entries))

  // Act
  const answers = [
    '$this->totl',
    '$this->totl->cents',
    '$this->lines->tea',
    "$this->lines['a.c']",
    '$that->total',
  ].map((path) => namesHeldBy(stop!, path))

  // Assert
  assert.deepEqual(answers, [
    '“$this” holds total:private, lines:protected.',
    '“$this” holds total:private, lines:protected.',
    "“lines:protected” holds ['tea'], ['a.b'].",
    "“lines:protected” holds ['tea'], ['a.b'].",
    `Stop ${stop!.sequence} holds $this, $i.`,
  ])
})

// Value: protects=a fact the article asked for stays readable below an object of which the replay keeps no members, and a hidden property hides its fact as well; fails_when=`$cart->owner->name` reads `[masked]` because the recording ends above it, or `$login->password` shows what the variables hide; no_claim=which members a stop records
test('a fact below a PHP object whose members were not recorded keeps its value, and one of a hidden property does not', () => {
  // Arrange
  const state = maskedStateOf(
    debuggerStateOf('checkout', [
      [
        'Locals',
        {
          $cart: {
            value: 'Cart',
            type: 'Cart',
            members: {
              'owner:private': {
                value: 'Owner',
                type: 'Owner',
                unavailable: 'Its members were not recorded.',
              },
            },
          },
          $login: {
            value: 'Login',
            type: 'Login',
            members: { 'password:private': "'opaque-7'" },
          },
        },
      ],
    ]),
  )

  // Act
  const facts = maskInspections(
    [
      { path: '$cart->owner->name', display: "'Mio'" },
      { path: '$login->password', display: "'opaque-7'" },
    ].map((fact) => ({ ...fact, mode: 'value' as const, type: 'string' })),
    state,
  )

  // Assert
  assert.deepEqual(
    facts.map(({ path, display }) => [path, display]),
    [
      ['$cart->owner->name', "'Mio'"],
      ['$login->password', '[masked]'],
    ],
  )
})
