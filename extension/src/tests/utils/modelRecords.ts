import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The skill folder of this checkout; tests run from `dist/tests`, so the path climbs from `dist/tests/utils`. */
const SKILL_FOLDER = join(__dirname, '..', '..', '..', 'skills', 'codebook')

/** The part of `explainer-models.mjs` the tests call. */
type ModelModule = { modelScript: () => string; MODEL_STYLES: string }

/**
 * Loads the bundled module of the small models, as the Wiki publisher does.
 * Called by the tests of the small models; the module is a skill script, so TypeScript does not know it.
 * @returns The module.
 * @example (await loadModelModule()).modelScript()
 */
export async function loadModelModule(): Promise<ModelModule> {
  return (await import(
    pathToFileURL(join(SKILL_FOLDER, 'explainer-models.mjs')).href
  )) as ModelModule
}

/** The invented project the models below cite: a doorbell that waits for quiet, the price of a visit, and a hall with room for four. */
export const MODEL_SOURCES: Record<string, string[]> = {
  'src/bell.ts': [
    'const QUIET_MS = 200',
    'export function onPress(name) {',
    '  clearTimeout(timer)',
    '  timer = setTimeout(() => ring(name), QUIET_MS)',
    '}',
  ],
  'src/price.ts': [
    'export function priceOf(visitors, fee) {',
    '  return visitors >= 10 ? visitors * fee * 0.5 : visitors * fee',
    '}',
  ],
  'src/hall.ts': [
    'const ROOM = 4',
    'export function enter(visitor) {',
    '  if (inside.length >= ROOM) return sendAway(visitor)',
    '  inside.push(visitor)',
    '}',
  ],
}

const QUIET_SOURCE = { path: 'src/bell.ts', line: 4, has: 'QUIET_MS' }
const PRICE_SOURCE = { path: 'src/price.ts', line: 2, has: 'visitors >= 10' }

/** A Live Figure that holds: one slider, a table over a list, a timeline with marks and spans. */
export const BELL_MODEL = {
  id: 'bell-wait',
  kind: 'live-figure',
  title: 'How often the bell rings',
  point: 'A pause as long as the wait lets the bell ring.',
  sources: [QUIET_SOURCE],
  simplifies: 'Four presses at fixed moments.',
  inputs: [
    {
      type: 'number',
      id: 'wait',
      label: 'Wait',
      min: 0,
      max: 500,
      step: 50,
      start: 200,
      unit: 'ms',
    },
  ],
  lists: { times: [0, 100, 400, 450] },
  tables: {
    presses: {
      from: 'times',
      columns: {
        rings: 'it + wait',
        isHeard: 'row == last or next.it >= rings',
      },
    },
  },
  values: { count: 'count(presses.isHeard)' },
  show: [
    {
      type: 'timeline',
      from: 0,
      to: 1000,
      unit: 'ms',
      lanes: [
        { label: 'Pressed', marks: { rows: 'presses', at: 'it' } },
        {
          label: 'Rings',
          marks: {
            rows: 'presses',
            at: 'rings',
            when: 'isHeard',
            text: 'ring {row + 1}',
            tone: 'hot',
          },
        },
        {
          label: 'Waits',
          spans: {
            rows: 'presses',
            from: 'it',
            to: 'rings',
            text: '{wait} ms',
          },
        },
      ],
    },
  ],
  say: 'The bell rings {count} times.',
  expect: [
    { with: { wait: 200 }, is: 'count == 2' },
    { with: { wait: 0 }, is: 'count == 4' },
  ],
}

/** A Reactive Document that holds: two inputs in its sentence, a table of written rows, bars and a sentence with two endings. */
export const PRICE_MODEL = {
  id: 'group-price',
  kind: 'reactive-document',
  title: 'What a group pays',
  point: 'From ten visitors on, everybody pays half.',
  sources: [PRICE_SOURCE],
  simplifies: 'Leaves out children.',
  inputs: [
    {
      type: 'number',
      id: 'visitors',
      label: 'Visitors',
      min: 1,
      max: 20,
      step: 1,
      start: 9,
    },
    {
      type: 'number',
      id: 'fee',
      label: 'Fee',
      min: 0.5,
      max: 10,
      step: 0.5,
      start: 2,
      unit: '€',
    },
  ],
  tables: {
    prices: {
      rows: [
        { name: 'alone', paid: '=visitors * fee' },
        {
          name: 'as a group',
          paid: '=visitors >= 10 ? visitors * fee * 0.5 : visitors * fee',
        },
      ],
    },
  },
  values: { total: 'prices[1].paid', saved: 'prices[0].paid - total' },
  show: [
    { type: 'prose', text: '{visitors} visitors pay {fee} € each.' },
    {
      type: 'bars',
      rows: 'prices',
      label: 'Paid {name}',
      size: 'paid',
      text: '{paid} €',
    },
  ],
  say: [
    { when: 'saved > 0', text: 'They save {saved} €.', tone: 'good' },
    { text: 'They pay {total} €.' },
  ],
  expect: [
    { with: { visitors: 9, fee: 2 }, is: 'total == 18' },
    { with: { visitors: 10, fee: 2 }, is: 'total == 10 and saved == 10' },
  ],
}

/** A Simulation that holds: a clock, one more input, and rows that each go on from the row before. */
export const HALL_MODEL = {
  id: 'hall-fills',
  kind: 'simulation',
  title: 'When the hall is full',
  point: 'One visitor too many a minute fills any hall.',
  sources: [{ path: 'src/hall.ts', line: 3, has: 'inside.length >= ROOM' }],
  simplifies: 'One visitor leaves each minute.',
  inputs: [
    {
      type: 'clock',
      id: 'minute',
      label: 'Time',
      min: 0,
      max: 10,
      step: 1,
      start: 0,
      unit: 'min',
    },
    {
      type: 'number',
      id: 'come',
      label: 'Visitors a minute',
      min: 1,
      max: 3,
      step: 1,
      start: 2,
    },
  ],
  lists: { room: 4 },
  tables: {
    minutes: {
      from: 'range(0, minute)',
      columns: {
        stayed: 'row == 0 ? 0 : max(0, prev.inside - 1)',
        away: 'max(0, stayed + come - room)',
        inside: 'stayed + come - away',
      },
    },
  },
  values: {
    inside: 'minutes[len(minutes) - 1].inside',
    away: 'sum(minutes.away)',
  },
  show: [
    {
      type: 'bars',
      rows: '[inside]',
      label: 'Inside',
      size: 'it',
      to: 'room',
      text: '{it} of {room}',
      tone: "inside == room ? 'bad' : 'hot'",
    },
  ],
  say: 'After {minute} minutes {inside} are inside and {away} were sent away.',
  expect: [
    { with: { minute: 0, come: 2 }, is: 'inside == 2 and away == 0' },
    { with: { minute: 4, come: 2 }, is: 'inside == 4 and away == 2' },
  ],
}

/** The rule of the bell for one wait of each case. */
const BELL_CASE = {
  sources: [QUIET_SOURCE],
  simplifies: 'Five presses with the same pause.',
  inputs: [
    {
      type: 'number',
      id: 'pause',
      label: 'Pause',
      min: 50,
      max: 300,
      step: 50,
      start: 150,
      unit: 'ms',
    },
  ],
  values: { count: 'pause >= wait ? 5 : 1' },
  say: 'The pause is {pause} ms.',
}

/** Small Multiples that hold: three cases of one number, whose axis would differ from case to case. */
export const WAITS_MODEL = {
  ...BELL_CASE,
  id: 'waits',
  kind: 'small-multiples',
  title: 'Which wait lets the bell ring',
  point: 'A wait above the pause lets it ring once.',
  cases: {
    id: 'wait',
    values: [100, 200, 300].map((is) => ({
      is,
      label: '{wait} ms: {count}',
    })),
  },
  show: [
    {
      type: 'timeline',
      from: 0,
      to: 'wait * 2',
      unit: 'ms',
      lanes: [
        { label: 'Wait', spans: { rows: '[wait]', from: '0', to: 'wait' } },
      ],
    },
  ],
  expect: [
    { with: { wait: 100, pause: 150 }, is: 'count == 5' },
    { with: { wait: 200, pause: 150 }, is: 'count == 1' },
  ],
}

/** A Side-by-side Mechanism that holds: two rules told apart by a text. */
export const RULES_MODEL = {
  ...BELL_CASE,
  id: 'rules',
  kind: 'side-by-side-mechanism',
  title: 'Wait for quiet, or ring at once',
  point: 'Only the wait keeps the bell quiet.',
  simplifies: 'Ringing at once is not in the source and stands for comparison.',
  cases: {
    id: 'rule',
    values: [
      { is: 'quiet', label: 'Waits: {count}' },
      { is: 'once', label: 'Rings at once: {count}' },
    ],
  },
  values: { count: "rule == 'quiet' and pause < 200 ? 1 : 5" },
  show: [
    {
      type: 'bars',
      rows: '[count]',
      label: 'Rings',
      size: 'it',
      text: '{it}',
    },
  ],
  expect: [
    { with: { rule: 'quiet', pause: 150 }, is: 'count == 1' },
    { with: { rule: 'once', pause: 150 }, is: 'count == 5' },
  ],
}

/** One record of each small model. */
export const MODEL_RECORDS = [
  BELL_MODEL,
  PRICE_MODEL,
  HALL_MODEL,
  WAITS_MODEL,
  RULES_MODEL,
]
