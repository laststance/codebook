import assert from 'node:assert/strict'
import { test } from 'node:test'

import { figureDraftOf } from '../replayFigures/figureDraftOf'
import { maskStopInspections } from '../utils/maskStopInspections'

import { carriedAt } from './utils/drawnValues'
import { citableEventsOf, recordedStopEntry } from './utils/recordedStopEntry'

/** What the opened object below a masked one holds; it has no shape of a credential, so only its place says that it is one. */
const OPAQUE = "'opaque-runtime-7'"

// Value: protects=the learner's session id in a figure, when the run inspected it below an object the debugger masks; fails_when=an inspected child is judged by its own name and shape alone, though the saved debugger state masks what it stands in; why_new=0.2.196 hosted review; seam=none
test('a value inspected inside a place the debugger masks reads masked, however the place was found to be secret', () => {
  // Arrange: a named record, a list of header names and values, the environment, a class that is never opened, and a member two levels down.
  const stop = recordedStopEntry(3, {
    values: {
      'entry.value.id': OPAQUE,
      'headers.1.raw': OPAQUE,
      'headers[1].raw': OPAQUE,
      'process.env.DATABASE_HOST': OPAQUE,
      'request.socket.peer': OPAQUE,
      'entry.value.user.id': OPAQUE,
    },
    scopes: [
      [
        'Local: poll',
        {
          entry: {
            value: '{…}',
            members: {
              key: "'session'",
              value: {
                value: '{…}',
                members: {
                  id: OPAQUE,
                  user: { value: '{…}', members: { id: OPAQUE } },
                },
              },
            },
          },
          headers: {
            value: '(2) […]',
            type: 'Array',
            members: {
              0: "'Cookie'",
              1: { value: '{…}', members: { raw: OPAQUE } },
            },
          },
          process: {
            value: '{…}',
            members: {
              env: { value: '{…}', members: { DATABASE_HOST: OPAQUE } },
            },
          },
          request: {
            value: '{…}',
            members: {
              socket: {
                value: 'Socket {…}',
                type: 'Socket',
                members: { peer: OPAQUE },
              },
            },
          },
        },
      ],
    ],
  })

  // Act
  const shown = carriedAt(stop, [
    'entry.value.id',
    'headers.1.raw',
    'headers[1].raw',
    'process.env.DATABASE_HOST',
    'request.socket.peer',
    'entry.value.user.id',
  ])

  // Assert
  assert.deepEqual(shown, [
    '[masked]',
    '[masked]',
    '[masked]',
    '[masked]',
    '[masked]',
    '[masked]',
  ])
})

// Value: protects=the same value in a recording whose debugger state was already masked when it was saved, as every new one is; fails_when=only a member the mask removes at the read counts, and one the capture never wrote does not; why_new=0.2.196 hosted review; seam=none
test('a value inspected below a place that was saved masked, or by its class alone, reads masked', () => {
  // Arrange: `env` stands for an alias of process.env, of which the capture keeps the class; `config` is a getter with the object it gives.
  const stop = recordedStopEntry(3, {
    values: {
      'entry.value.id': OPAQUE,
      'env.DATABASE_HOST': OPAQUE,
      'this.config.value.id': OPAQUE,
    },
    scopes: [
      [
        'Local: poll',
        {
          entry: {
            value: '{…}',
            members: { key: "'session'", value: '[masked]' },
          },
          env: { value: 'Object', type: 'Object' },
          this: {
            value: 'Client',
            members: {
              config: {
                value: '(...)',
                members: {
                  config: {
                    value: '{…}',
                    members: { key: "'session'", value: '[masked]' },
                  },
                },
              },
            },
          },
        },
      ],
    ],
  })

  // Act
  const shown = carriedAt(stop, [
    'entry.value.id',
    'env.DATABASE_HOST',
    'this.config.value.id',
  ])

  // Assert
  assert.deepEqual(shown, ['[masked]', '[masked]', '[masked]'])
})

// Value: protects=the same value in a run whose command-line argument also masks letters inside the variables' names; fails_when=a name that reads `[masked]ntry` in the debugger state is taken for another variable than `entry`; why_new=0.2.196 hosted review; seam=none
test('a masked place is found behind a name that is masked itself', () => {
  // Arrange: the run was given the argument “e”, which the debugger state hides in every name; an inspection keeps its declared path.
  const stop = recordedStopEntry(3, {
    values: { 'entry.value.id': OPAQUE, 'order.total': '900' },
    scopes: [
      [
        'Local: poll',
        {
          '[masked]ntry': {
            value: '{…}',
            members: { 'k[masked]y': "'x'", 'valu[masked]': '[masked]' },
          },
          'ord[masked]r': { value: '{…}', members: { total: '900' } },
        },
      ],
    ],
  })

  // Act
  const shown = carriedAt(stop, ['entry.value.id', 'order.total'])

  // Assert
  assert.deepEqual(shown, ['[masked]', '900'])
})

// Value: protects=the learner from a figure of nothing but masks; fails_when=an inspected child reads masked because the debugger state does not hold it: a limit was reached, its scope was not recorded, or the variable is a text; why_new=0.2.196 hosted review; seam=none
test('an inspected child reads as recorded where the debugger shows it or never held it', () => {
  // Arrange
  const stop = recordedStopEntry(3, {
    values: {
      'card.origin.x': '900',
      'order.customer.name': "'ada'",
      'files.7': "'h.ts'",
      'limits.retries': '3',
      'title.length': '4',
      'handler.mock.calls.length': '2',
    },
    scopes: [
      [
        'Local: poll',
        {
          card: {
            value: '{…}',
            members: { origin: { value: '{…}', members: { x: '900' } } },
          },
          order: {
            value: '{…}',
            members: {
              customer: {
                value: '{…}',
                unavailable: 'Historical variable depth limit reached.',
              },
            },
          },
          files: {
            value: '(9) […]',
            type: 'Array',
            members: { 0: "'a.ts'", 1: "'b.ts'" },
            unavailable: 'Historical variable count limit reached.',
          },
          title: { value: "'feed'", type: 'string' },
          handler: {
            value: 'ƒ (...args)',
            type: 'Function',
            unavailable: 'Engine internals are not recorded.',
          },
        },
      ],
      [
        'Closure',
        {},
        "This scope was not captured; replay keeps only the stopped frame's local values.",
      ],
    ],
  })

  // Act
  const shown = carriedAt(stop, [
    'card.origin.x',
    'order.customer.name',
    'files.7',
    'limits.retries',
    'title.length',
    'handler.mock.calls.length',
  ])

  // Assert
  assert.deepEqual(shown, ['900', "'ada'", "'h.ts'", '3', '4', '2'])
})

// Value: protects=a secret that an inspection wrote out with the object around it; fails_when=the text of a whole object shows more than the debugger's own text of it, whose member or content is masked; why_new=0.2.196 hosted review; seam=none
test('an inspected object shows no more than the debugger shows of it', () => {
  // Arrange: the inspections wrote the members out; `list` masks its secret element itself.
  const stop = recordedStopEntry(3, {
    values: {
      entry: '{"kind":"session","held":{"id":"opaque-runtime-7"}}',
      env: '{DATABASE_HOST: "opaque-runtime-7"}',
      list: '([token]=[masked] [page]="2")',
    },
    scopes: [
      [
        'Local: poll',
        {
          entry: {
            value: '{…}',
            members: { kind: "'session'", held: '[masked]' },
          },
          env: { value: 'Object', type: 'Object' },
          list: {
            value: '(2)',
            type: 'array',
            members: { '[token]': '[masked]', '[page]': '"2"' },
          },
        },
      ],
    ],
  })

  // Act
  const shown = carriedAt(stop, ['entry', 'env', 'list'])

  // Assert
  assert.deepEqual(shown, [
    "{kind: 'session', held: [masked]}",
    'Object',
    '([token]=[masked] [page]="2")',
  ])
})

// Value: protects=the chat's page of a history, which proposes a figure of the values that changed; fails_when=a value below a masked place is told to have changed, which says something about a secret; why_new=0.2.196 hosted review; seam=none
test('a value below a masked place that differs from stop to stop is drafted as no change', () => {
  // Arrange
  const stopWith = (sequence: number, id: string) =>
    recordedStopEntry(sequence, {
      values: { 'entry.value.id': id },
      scopes: [
        [
          'Local: poll',
          {
            entry: {
              value: '{…}',
              members: { key: "'session'", value: '[masked]' },
            },
          },
        ],
      ],
    })
  const stops = [
    stopWith(3, "'opaque-runtime-7'"),
    stopWith(5, "'opaque-runtime-8'"),
  ]

  // Act
  const draft = figureDraftOf(
    stops.map(maskStopInspections),
    citableEventsOf(stops),
  )

  // Assert
  assert.deepEqual(draft, {})
})
