import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { FigureSource } from '../../wikiFigureSource'

/** The skill folder of this checkout; tests run from `dist/tests`, so the path climbs from `dist/tests/utils`. */
const SKILL_FOLDER = join(__dirname, '..', '..', '..', 'skills', 'codebook')

/** One Explainer Pattern as a chat writes it: plain data. */
export type ExplainerRecord = Record<string, unknown> & { id: string }

/** What `renderWikiExplainers` reads a cited file with. */
type ExplainerReader = {
  paths: readonly string[]
  sourceOf: (path: string) => FigureSource | undefined
  hrefOf: (path: string, line: number) => string
  earlierOf: (commit: string, path: string) => EarlierVersion
  earlierSources: readonly (readonly [string, FigureSource])[]
}
/** A file at an earlier commit, or the sentence that says why it cannot be shown, and whether a file stands at its path today. */
type EarlierVersion =
  | { source: FigureSource; commit: string; date: string; isGone: boolean }
  | { problem: string; isAboutCommit?: boolean }
  | {
      problem: string
      isMissing: true
      commit: string
      date: string
      isGone: boolean
    }

/** The part of `explainer-patterns.mjs` the tests call. */
type ExplainerModule = {
  renderWikiExplainers: (
    page: {
      contentHtml: string
      explainers?: unknown
      language?: string | undefined
    },
    read: ExplainerReader,
  ) => { contentHtml: string; citedPaths: string[] }
}

/**
 * Loads the bundled module that checks and draws Explainer Patterns, as the Wiki publisher does.
 * Called by the tests of the figures; the module is a skill script, so TypeScript does not know it.
 * @returns The module.
 * @example (await loadExplainerModule()).renderWikiExplainers({ contentHtml: '<p>Text</p>' }, reader).contentHtml // => '<p>Text</p>'
 */
export async function loadExplainerModule(): Promise<ExplainerModule> {
  return (await import(
    pathToFileURL(join(SKILL_FOLDER, 'explainer-patterns.mjs')).href
  )) as ExplainerModule
}

/** The invented project the records below cite: who may open a door, and how the door is asked. */
export const DOOR_SOURCES: Record<string, string[]> = {
  'src/door.ts': [
    'export function mayOpen(visitor) {',
    '  const isGuest = visitor.kind === "guest"',
    '  if (isGuest) return visitor.isInvited',
    '  return true',
    '}',
    '',
    'export async function openDoor(visitor) {',
    '  const answer = mayOpen(visitor)',
    '  if (!answer) return null',
    '  await motor.turn(90)',
    '  return visitor.name',
    '}',
  ],
  'src/bell.ts': [
    'import { openDoor } from "./door"',
    '',
    'export async function ring(visitor) {',
    '  const name = await openDoor(visitor)',
    '  greet(name)',
    '}',
  ],
}

/** A Decision Table that holds: two conditions, three rows. */
export const DOOR_TABLE = {
  id: 'may-open',
  kind: 'decision-table',
  title: 'Who may open the door',
  point: 'Only a guest without an invitation stays outside.',
  conditions: [
    {
      id: 'guest',
      label: 'The visitor is a guest',
      path: 'src/door.ts',
      line: 2,
      has: 'visitor.kind === "guest"',
    },
    {
      id: 'invited',
      label: 'The visitor is invited',
      path: 'src/door.ts',
      line: 3,
      has: 'visitor.isInvited',
    },
  ],
  rows: [
    {
      when: { guest: true, invited: true },
      result: 'The door opens.',
      path: 'src/door.ts',
      line: 3,
      has: 'return visitor.isInvited',
    },
    {
      when: { guest: true, invited: false },
      result: 'The door stays shut.',
      path: 'src/door.ts',
      line: 3,
      has: 'return visitor.isInvited',
      inferred: 'openDoor stops at a false answer',
    },
    {
      when: { guest: false, invited: 'any' },
      result: 'The door opens for a resident.',
      path: 'src/door.ts',
      line: 4,
      has: 'return true',
    },
  ],
}

/** A Code Step Tour that holds: three parts, four steps through two files and back. */
export const DOOR_TOUR = {
  id: 'ring-tour',
  kind: 'code-step-tour',
  title: 'From the bell to the open door',
  point: 'The motor turns only after mayOpen agreed.',
  parts: [
    {
      id: 'bell',
      label: 'ring',
      path: 'src/bell.ts',
      line: 3,
      has: 'function ring',
    },
    {
      id: 'door',
      label: 'openDoor',
      path: 'src/door.ts',
      line: 7,
      has: 'function openDoor',
    },
    {
      id: 'rule',
      label: 'mayOpen',
      path: 'src/door.ts',
      line: 1,
      has: 'function mayOpen',
    },
  ],
  steps: [
    {
      from: 'bell',
      to: 'door',
      label: 'asks for the door',
      path: 'src/bell.ts',
      line: 4,
      has: 'await openDoor(visitor)',
    },
    {
      from: 'door',
      to: 'rule',
      label: 'asks whether it may',
      path: 'src/door.ts',
      line: 8,
      has: 'mayOpen(visitor)',
    },
    {
      from: 'door',
      to: 'door',
      label: 'turns the motor',
      path: 'src/door.ts',
      line: 10,
      endLine: 10,
      has: 'motor.turn(90)',
      text: 'Ninety degrees are a whole opening.',
      inferred: 'the motor counts in degrees',
    },
    {
      from: 'door',
      to: 'bell',
      label: 'gives the name back',
      path: 'src/door.ts',
      line: 11,
      has: 'return visitor.name',
    },
  ],
}

/** Numbered Callouts that hold, written out of order: Codebook numbers them from top to bottom. */
export const DOOR_CALLOUTS = {
  id: 'open-lines',
  kind: 'numbered-callouts',
  title: 'What openDoor does',
  point: 'It asks, turns the motor and answers with the name.',
  code: { path: 'src/door.ts', line: 7, endLine: 12 },
  callouts: [
    { line: 10, has: 'motor.turn(90)', text: 'Opens the door.' },
    { line: 8, has: 'mayOpen(visitor)', text: 'Asks the rule first.' },
    {
      line: 9,
      has: 'return null',
      text: 'Nobody is greeted when the door stays shut.',
      inferred: 'ring greets the name it gets',
    },
  ],
}
