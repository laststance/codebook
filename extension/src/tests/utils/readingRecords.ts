import type { ExplainerRecord } from './explainerRecords'

/** The invented project the records below cite: a harbour that gives ships a berth. */
export const HARBOUR_SOURCES: Record<string, string[]> = {
  'src/code.ts': ['export const SHIP_CODE = /^[A-Z]{2}-\\d{3}(-X)?$/'],
  'src/dock.ts': [
    "import { ring } from './bell'",
    '',
    'export function dock(ship: Ship): Berth | null {',
    '  const berth = freeBerth(ship.length)',
    '  if (!berth) {',
    '    ring(ship)',
    '    return null',
    '  }',
    '',
    '  berth.ship = ship',
    '  log(ship)',
    '  return berth',
    '}',
    '',
    'function freeBerth(length: number) {',
    '  const long = berths.filter((berth) => berth.length >= length)',
    '  return long.find((berth) => !berth.ship)',
    '}',
    '',
    'export const leave = (berth: Berth) => {',
    '  berth.ship = undefined',
    '}',
  ],
  'src/ship.ts': [
    'export interface Ship {',
    '  name: string',
    '  length: number',
    '  cargo: Crate[]',
    '  flag?: Flag',
    '}',
    'type Crate = { weight: number; owner: Owner }',
    'interface Owner {',
    '  name: string',
    '  ships: Ship[]',
    '}',
  ],
  'src/list.ts': [
    "import type { Ship } from './ship'",
    "export type ShipRow = Omit<Ship, 'cargo'> & {",
    '  cargo: string',
    '}',
  ],
  'src/signals.ts': [
    'export const signals = {',
    "  enter: { flag: 'white', answer: (ship) => dock(ship) },",
    "  leave: { flag: 'blue', answer: (ship) => leave(ship.berth) },",
    "  help: { flag: 'red', answer: () => sendTug() },",
    '}',
  ],
}

const CODE_LINE = { path: 'src/code.ts', line: 1, has: 'SHIP_CODE' }

/** A Linked Highlighting that holds: two links, one of them with two pieces, a piece told apart by its place. */
export const CODE_LINKS = {
  id: 'code-links',
  kind: 'linked-highlighting',
  title: 'What a ship code looks like',
  point: 'Two letters and three digits.',
  text: 'A code has two capital letters and three digits, with a dash between them.',
  code: { path: 'src/code.ts', line: 1, endLine: 1 },
  links: [
    {
      words: 'three digits',
      pieces: [{ line: 1, has: '\\d{3}' }],
      inferred: 'the letter d stands for a digit',
    },
    {
      words: 'two capital letters',
      pieces: [{ line: 1, has: '[A-Z]{2}' }],
    },
    { words: 'a dash between', pieces: [{ line: 1, has: '-', nth: 2 }] },
  ],
}

/** Pseudocode that holds: three steps, one inside another, and one line that no step names. */
export const DOCK_STEPS = {
  id: 'dock-steps',
  kind: 'pseudocode',
  title: 'How a ship gets its berth',
  point: 'Without a free berth nothing is written down.',
  code: { path: 'src/dock.ts', line: 4, endLine: 13 },
  steps: [
    { line: 4, has: 'freeBerth(', text: 'Look for a free berth.' },
    { line: 5, has: 'if (!berth)', text: 'There is none:' },
    {
      line: 6,
      endLine: 7,
      has: 'ring(ship)',
      text: 'ring the bell and stop.',
      inferred: 'the harbour master hears it',
    },
    { line: 10, has: 'berth.ship = ship', text: 'Give the berth to the ship.' },
    { line: 12, has: 'return berth', text: 'Say which berth it is.' },
  ],
}

/** Details on Demand that hold: words out of the order of the text, one with an explanation, one with its lines alone. */
export const DOCK_DETAILS = {
  id: 'dock-details',
  kind: 'details-on-demand',
  title: 'What happens when a ship comes',
  point: 'It gets a berth, or the bell rings.',
  text: 'A ship gets the first free berth that is long enough. When there is none, the bell rings.',
  details: [
    {
      words: 'the bell rings',
      path: 'src/dock.ts',
      line: 5,
      endLine: 8,
      has: 'if (!berth) {',
      text: 'The ship stays outside.',
      inferred: 'the harbour master hears it',
    },
    {
      words: 'long enough',
      path: 'src/dock.ts',
      line: 16,
      has: 'berth.length >= length',
    },
  ],
}

/** A Variable Level of Detail that holds: three names, two of them with a sentence. */
export const DOCK_LEVELS = {
  id: 'dock-levels',
  kind: 'variable-level-of-detail',
  title: 'What the dock offers',
  point: 'Ships come and leave; the search is its own matter.',
  code: { path: 'src/dock.ts', line: 3, endLine: 22 },
  parts: [
    { line: 3, has: 'function dock', text: 'Lets a ship in.' },
    {
      line: 20,
      has: 'const leave',
      text: 'Lets it out again.',
      inferred: 'the next ship can take the berth',
    },
  ],
}

/** A Type Expansion that holds: a type through Omit and &, a type of another file, one that names itself, and one nobody can read. */
export const SHIP_TYPES = {
  id: 'ship-types',
  kind: 'type-expansion',
  title: 'What a row of the list holds',
  point: 'A ship whose cargo is a text.',
  declarations: [
    { path: 'src/list.ts', line: 2, has: 'type ShipRow' },
    { path: 'src/ship.ts', line: 1, has: 'interface Ship' },
  ],
  notes: [
    {
      type: 'ShipRow',
      field: 'cargo',
      text: 'The list shows only how much there is.',
      inferred: 'a crate has no name',
    },
  ],
}

/** A Faded Worked Example that holds: three places with two steps each. */
export const SIGNAL_EXAMPLES = {
  id: 'signal-examples',
  kind: 'faded-worked-example',
  title: 'Adding a signal',
  point: 'A signal is a flag and an answer.',
  steps: ['Choose the flag', 'Say what follows'],
  examples: [
    {
      title: 'Enter the harbour',
      lines: [
        {
          path: 'src/signals.ts',
          line: 2,
          has: "flag: 'white'",
          why: 'White asks to come in.',
        },
        {
          path: 'src/signals.ts',
          line: 2,
          has: 'dock(ship)',
          why: 'The ship needs a berth.',
        },
      ],
    },
    {
      title: 'Leave the harbour',
      lines: [
        {
          path: 'src/signals.ts',
          line: 3,
          has: "flag: 'blue'",
          why: 'Blue says good-bye.',
        },
        {
          path: 'src/signals.ts',
          line: 3,
          has: 'leave(ship.berth)',
          why: 'Its berth becomes free.',
          inferred: 'the next ship can take it',
        },
      ],
    },
    {
      title: 'Call for help',
      lines: [
        {
          path: 'src/signals.ts',
          line: 4,
          has: "flag: 'red'",
          why: 'Red is seen from far.',
        },
        {
          path: 'src/signals.ts',
          line: 4,
          has: 'sendTug()',
          why: 'The tug finds the ship by itself.',
        },
      ],
    },
  ],
}

/** A Railroad Diagram that holds: two rules, ways, a number of times, a part that may be missing. */
export const CODE_TRACKS = {
  id: 'code-tracks',
  kind: 'railroad-diagram',
  title: 'Which ship codes are taken',
  point: 'Two letters, a dash, three digits, and X for a ship on test.',
  rules: [
    {
      ...CODE_LINE,
      name: 'code',
      is: "[A-Z]{2} '-' number '-X'?",
      text: 'the whole code',
      inferred: 'X is for ships on test',
    },
    { ...CODE_LINE, name: 'number', is: '\\d{3}' },
  ],
  samples: [
    { text: 'AB-123', fits: true },
    { text: 'AB-12', fits: false },
    { text: 'AB-123-X', fits: true },
  ],
}

/** One record of each kind of the family Read, in the order of the family. */
export const READING_RECORDS: readonly ExplainerRecord[] = [
  CODE_LINKS,
  DOCK_STEPS,
  DOCK_DETAILS,
  DOCK_LEVELS,
  SHIP_TYPES,
  SIGNAL_EXAMPLES,
  CODE_TRACKS,
]

/** The invented project of the examples in `references/explainer-reading.md`, as its sentences describe it. */
export const READING_EXAMPLE_SOURCES: Record<string, string[]> = {
  'src/ticket.ts': [
    '/** A ticket as people write it into a message. */',
    'export type Ticket = { number: string }',
    '',
    "export const NO_TICKET = 'No ticket'",
    '',
    'export const TICKET_NUMBER = /^[A-Z]{2}-\\d{4,}$/',
  ],
  'src/seats.ts': [
    "import { bookings } from './store'",
    "import { sendTicket } from './mail'",
    '',
    'type Seat = { row: number; place: number }',
    '',
    'const same = (one: Seat, other: Seat) =>',
    '  one.row === other.row && one.place === other.place',
    '',
    '/** Books a seat for a visitor. */',
    'export async function bookSeat(seat: Seat, visitor: string) {',
    '  const taken = bookings.find((booking) => same(booking.seat, seat))',
    '  if (taken) {',
    '    throw new Error(`Taken by ${taken.visitor}`)',
    '  }',
    '',
    '  await bookings.insert({ seat, visitor })',
    '  await sendTicket(visitor, seat)',
    '  metrics.count("booked")',
    '}',
  ],
  'src/jobs.ts': [
    "import { loadPrices } from './prices'",
    "import { schedule } from './clock'",
    '',
    'export function startJobs() {',
    "  schedule('0 2 * * *', loadPrices)",
    '}',
  ],
  'src/prices.ts': [
    ...Array.from({ length: 9 }, () => ''),
    'export async function loadPrices() {',
    '  const rows = await supplier.list()',
    '',
    '  // A list with a gap is no list.',
    '  if (rows.some((row) => row.price === undefined)) {',
    '    return report(rows)',
    '  }',
    '  await replaceAll(rows)',
    '}',
    '',
    'const replaceAll = (rows: Row[]) =>',
    '  database.transaction(async (tables) => {',
    '    await tables.prices.clear()',
    '    await tables.prices.insert(rows)',
    '  })',
  ],
  'src/mail-queue.ts': [
    "import { deliver } from './smtp'",
    'const waiting: Mail[] = []',
    '',
    'export function addMail(mail: Mail) {',
    '  waiting.push(mail)',
    '  if (waiting.length === 1) {',
    '    void sendNext()',
    '  }',
    '}',
    '',
    'async function sendNext(): Promise<void> {',
    '  const mail = waiting[0]',
    '  if (!mail) return',
    '  try {',
    '    await deliver(mail)',
    '    waiting.shift()',
    '  } catch {',
    '    putBack(mail)',
    '  }',
    '  await sendNext()',
    '}',
    'function putBack(mail: Mail) {',
    '  waiting.shift()',
    '  later.push(mail)',
    '  mail.tries += 1',
    '}',
  ],
  'src/order-list.ts': [
    "import type { Order } from './order'",
    '',
    "export type OrderRow = Omit<Order, 'card' | 'total'> & {",
    '  total: string',
    '}',
  ],
  'src/order.ts': [
    'export interface Order {',
    '  id: string',
    '  card: Card',
    '  total: number',
    '}',
    'type Card = { digits: string }',
  ],
  'src/commands.ts': [
    'export const commands = [',
    '  // Everybody may ask for these.',
    '  {',
    "    word: 'time',",
    '    may: everyone,',
    '    answer: () => clock(),',
    '  },',
    '  {',
    "    word: 'close',",
    '    may: owners,',
    '    answer: ({ room }) => close(room),',
    '  },',
    ']',
  ],
  'src/duration.rs': [
    '/// Reads what stands behind `--every`: `1h30m`.',
    'pub fn seconds_of(text: &str) -> Result<u64, String> {',
    '    let mut rest = text;',
    '    let mut seconds = 0;',
    '    if rest.is_empty() {',
    '        return Err("write a time, such as 90s".into());',
    '    }',
    '    while !rest.is_empty() {',
    '        let (count, unit) = number_and_unit(&mut rest)?;',
    '        seconds += count * match unit {',
    "            'h' => 3600,",
    "            'm' => 60,",
    "            's' => 1,",
    '            _ => return Err(format!("unknown unit {unit}")),',
    '        };',
    '    }',
    '    Ok(seconds)',
    '}',
  ],
}
