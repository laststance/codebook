import type { ExplainerRecord } from './explainerRecords'

/** The invented project the records below cite: how a house arms its alarm, and how the alarm rings. */
export const ALARM_SOURCES: Record<string, string[]> = {
  'src/alarm.ts': [
    'export async function armAlarm(house) {',
    '  const doors = await house.doors()',
    '  const windows = await house.windows()',
    '  const open = [...doors, ...windows].filter(isOpen)',
    '  if (open.length > 0) return open',
    '  await siren.test()',
    '  house.isArmed = true',
    '  return []',
    '}',
    '',
    'export function ring(times) {',
    '  for (let call = 0; call < 3; call += 1) {',
    '    if (phone.answers(call)) return call',
    '    siren.sound(call)',
    '  }',
    '  return -1',
    '}',
  ],
  'src/siren.ts': [
    'export const siren = {',
    '  sound: (level) => horn.play(level),',
    '}',
  ],
}

/** A Quiz that holds: a piece of code, the right answer on one of its lines, and two mistakes. */
export const RING_QUIZ = {
  id: 'ring-count',
  kind: 'quiz',
  title: 'When nobody picks up',
  point: 'The count begins with 0 and stops before 3.',
  question: 'How often does the siren sound when nobody answers the phone?',
  code: { path: 'src/alarm.ts', line: 11, endLine: 17 },
  right: {
    text: '3 times',
    path: 'src/alarm.ts',
    line: 12,
    has: 'call < 3',
    inferred: 'phone.answers never says yes',
  },
  wrong: [
    { text: '10 times', why: 'Nothing here counts to ten.' },
    {
      text: '2 times',
      why: 'It would with a count that begins with 1.',
      inferred: 'many counts do',
    },
  ],
}

/** A Parsons Problem that holds, written out of order, with two lines that may change places. */
export const ARM_PROBLEM = {
  id: 'arm-order',
  kind: 'parsons-problem',
  title: 'Arming the alarm',
  point: 'The house is armed only after everything that can stop it.',
  task: 'armAlarm answers what is still open, or arms the house. Put its lines in order.',
  code: { path: 'src/alarm.ts', line: 1, endLine: 9 },
  pieces: [
    {
      line: 5,
      has: 'if (open.length > 0)',
      why: 'It reads the list of open things.',
    },
    {
      id: 'doors',
      line: 2,
      has: 'await house.doors()',
      why: 'It needs only the house.',
    },
    {
      id: 'windows',
      line: 3,
      has: 'await house.windows()',
      why: 'It needs the house and nothing else.',
    },
    {
      line: 4,
      endLine: 4,
      has: '.filter(isOpen)',
      why: 'It joins doors and windows, so both are there.',
      inferred: 'the spread needs two lists',
    },
    { line: 7, has: 'house.isArmed = true', why: 'Nothing may be open now.' },
  ],
  anyOrder: [
    {
      pieces: ['windows', 'doors'],
      inferred: 'the house only answers what is open',
    },
  ],
}

/** A Scene Player that holds: three things, four scenes, one that only changes what a thing holds and one inside a thing. */
export const RING_SCENES = {
  id: 'ring-scenes',
  kind: 'scene-player',
  title: 'How the alarm calls',
  point: 'The siren gets louder until somebody answers.',
  things: [
    {
      id: 'ring',
      label: 'ring',
      path: 'src/alarm.ts',
      line: 11,
      has: 'function ring',
    },
    {
      id: 'phone',
      label: 'phone',
      path: 'src/alarm.ts',
      line: 13,
      has: 'phone.answers(call)',
    },
    {
      id: 'siren',
      label: 'siren',
      path: 'src/siren.ts',
      line: 1,
      has: 'const siren',
    },
  ],
  scenes: [
    {
      text: 'The count begins.',
      path: 'src/alarm.ts',
      line: 12,
      has: 'let call = 0',
      holds: { ring: 'call 0', siren: 'silent' },
    },
    {
      text: 'The phone is asked first.',
      path: 'src/alarm.ts',
      line: 13,
      has: 'phone.answers(call)',
      arrows: [{ from: 'ring', to: 'phone', label: 'answers(0)?' }],
    },
    {
      text: 'Nobody answers, so the siren sounds.',
      path: 'src/alarm.ts',
      line: 14,
      has: 'siren.sound(call)',
      arrows: [
        { from: 'ring', to: 'siren', label: 'sound(0)' },
        { from: 'siren', to: 'siren', label: 'plays the horn' },
      ],
      holds: { siren: 'level 0' },
      inferred: 'the horn takes a level',
    },
    {
      text: 'The next try is louder.',
      path: 'src/alarm.ts',
      line: 12,
      has: 'call += 1',
      holds: { ring: 'call 1' },
    },
  ],
}

/** A Scrollytelling that holds: three parts of one short piece of code. */
export const ARM_STORY = {
  id: 'arm-story',
  kind: 'scrollytelling',
  title: 'What arming means',
  point: 'An open window stops everything before the siren is tried.',
  parts: [
    {
      heading: 'The house is asked first',
      text: 'Doors and windows are asked one after the other.',
      path: 'src/alarm.ts',
      line: 2,
      endLine: 3,
      has: 'await house.doors()',
    },
    {
      heading: 'One open thing is enough',
      text: 'The caller gets the list and nothing was changed.',
      path: 'src/alarm.ts',
      line: 5,
      has: 'return open',
    },
    {
      heading: 'The siren is tried',
      text: 'It can fail, so the house is not armed yet.',
      path: 'src/alarm.ts',
      line: 6,
      has: 'await siren.test()',
      inferred: 'a broken siren throws',
    },
  ],
}

/** One record of each kind of the family. */
export const PRACTISE_RECORDS: readonly ExplainerRecord[] = [
  RING_QUIZ,
  ARM_PROBLEM,
  RING_SCENES,
  ARM_STORY,
]
