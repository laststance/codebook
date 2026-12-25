import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { OPERATIONS_ERROR_CODES, operationsHelp } from '../operationsHelp'
import { savedSessionHelp } from '../savedSessionHelp'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

const readPackaged = (...parts: string[]): Promise<string> =>
  readFile(resolve(__dirname, '../..', ...parts), 'utf8')

// protects=DES-7, DX-10, DX-11, task 2 (help describes what, where, how to remove); fails_when=a sentence or an error row is missing; no_claim=readability
test('the saved-session help says what is kept, where it lives, how to remove it and how long the chat waits, and its four codes are in the error table', () => {
  // Arrange / Act
  const { savedSession } = savedSessionHelp()
  // Assert
  assert.equal(
    savedSession.anchor,
    'codebook://help/repository-browser#set-up-a-saved-session',
  )
  assert.match(savedSession.where, /mode 0700/)
  assert.match(savedSession.remove, /not to the Trash/)
  assert.match(savedSession.waiting, /at most every 10 s for at most 5 minutes/)
  assert.match(savedSession.summary, /Never type, ask for or accept a password/)
  for (const code of [
    'SIGN_IN_REQUIRED',
    'SIGN_IN_IN_PROGRESS',
    'SIGN_IN_PROFILE_IN_USE',
    'SIGN_IN_PROFILE_UNUSABLE',
  ] as const)
    assert.ok(OPERATIONS_ERROR_CODES.includes(code), code)
})

// protects=OCR 57 (the help tells a chat only what holds): the setup bound it names is the one the setup enforces, and Chrome's cookie protection is not stated as keychain encryption on every system; fails_when=the help says Chrome encrypts the cookies with the system keychain (Linux without a Secret Service falls back to a fixed key), or the setup bound reads other than 10 minutes; no_claim=Chrome's cookie encryption itself, the README's own sentence
test('the saved-session help names the 10-minute setup bound and never claims keychain encryption of the cookies', () => {
  // Arrange
  const { savedSession } = savedSessionHelp()
  // Act
  const help = JSON.stringify(savedSession)
  // Assert
  assert.match(
    savedSession.setup,
    /closing the window or 10 minutes without Done keep what the browser saved/,
  )
  assert.match(
    savedSession.where,
    /Chrome protects its cookies there with the operating system's credential store where one is available\./,
  )
  assert.doesNotMatch(help, /keychain/i)
})

// protects=cross-check 12 (one anchored saved-session section): setup and the run rules live under one key and one anchor, link the confirmation section, and no second saved-session key or repeated sentence remains; fails_when=a separate run section returns, a run rule goes missing, or a sentence is repeated; no_claim=wording
test('the saved-session help is one section holding setup and run rules, linking the confirmation, with no repeated sentence', () => {
  // Arrange
  const help = { ...operationsHelp(), ...savedSessionHelp() }
  const section = help.savedSession
  // Act
  const sentences = Object.values(section)
    .filter((value): value is string => typeof value === 'string')
    .flatMap((text) => text.split(/(?<=\.)\s+/))
  // Assert
  assert.deepEqual(
    Object.keys(help).filter((key) => /savedsession/i.test(key)),
    ['savedSession'],
  )
  for (const key of [
    'setup',
    'signInPaths',
    'reasons',
    'entryLoad',
    'oneRun',
    'origin',
    'fresh',
    'lastOperation',
    'recording',
    'confirmation',
  ] as const)
    assert.equal(typeof section[key], 'string', key)
  assert.match(section.signInPaths, /1 to \d+ absolute paths/)
  assert.match(section.entryLoad, /Pages-router route behind sign-in/)
  assert.match(section.confirmation, /#saved-session-confirmation/)
  assert.match(section.oneRun, /details\.heldBy reads run .* or removal/)
  assert.equal(
    help.operationsDeclare.savedSessionConfirmation.anchor,
    'codebook://help/repository-browser#saved-session-confirmation',
  )
  assert.equal(new Set(sentences).size, sentences.length)
})

// Value: protects=DX-9 and DES-1 vocabulary, G1/G2; fails_when=the README or skill lacks the commands, the password rule or the status-field rule, or a packaged text (the README, any file of the skill or the manifest) says "signed in for runs"; no_claim=translations
test('the README and the bundled skill name both commands, forbid typing a password, tie the skill to codebook_status.savedSession, and never say signed in for runs', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const skillEntry = await readBundledSkillFile('SKILL.md')
  const manifest = await readPackaged('package.json')
  const wholeSkill = (
    await Promise.all(
      BUNDLED_SKILL_FILES.map((file) => readBundledSkillFile(file)),
    )
  ).join('\n')
  // Act / Assert
  for (const text of [
    'Set Up Saved Session',
    'Remove Saved Session',
    '0700',
    'not to the Trash',
    'Stop run and remove',
    'Saved session needed',
  ])
    assert.ok(readme.includes(text), text)
  assert.ok(skillEntry.includes('metadata:\n  version: "1.1.11"\n'))
  assert.ok(skill.includes('never type, ask for or accept a password'))
  assert.ok(
    skill.includes('only when `codebook_status` reports `savedSession`'),
  )
  for (const packaged of [readme, wholeSkill, manifest])
    assert.equal(/signed in for runs/i.test(packaged), false)
})

// protects=AC7, DX-11, G3 (the packaged help and the bundled skill give a chat everything it needs about a saved session); fails_when=either text loses the vocabulary, the waiting bound or the password rule; no_claim=how well a chat follows it
test('the packaged help and the bundled skill name the saved session, its command, its codes, Review again, the waiting bound and the password rule', async () => {
  // Arrange
  const help = JSON.stringify({ ...operationsHelp(), ...savedSessionHelp() })
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // Act / Assert
  for (const [name, text] of [
    ['help', help],
    ['skill', skill],
  ] as const) {
    for (const phrase of [
      'saved session',
      'Set Up Saved Session',
      'SIGN_IN_REQUIRED',
      'OPERATIONS_NOT_CONFIRMED',
      'Review again',
      'at most every 10 s for at most 5 minutes',
    ])
      assert.ok(text.includes(phrase), `${name} lacks ${phrase}`)
    assert.match(
      text,
      /never type, ask for or accept a password/i,
      `${name} lacks the password rule`,
    )
  }
})

// Value: protects=a question about the sign-in itself is answered by running the sign-in with a fresh session and the learner typing the password into the masked box, not refused as a password rule; fails_when=the skill, the help or the README loses the fresh-session sign-in run, the ask-learner secret or the rule that the chat never takes the password; no_claim=how well a chat follows it
test('the skill, the help and the README let the chat run the sign-in itself with a fresh session and the password typed into the masked box', async () => {
  // Arrange
  const { savedSession } = savedSessionHelp()
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const readme = await readPackaged('README.md')
  // Act / Assert
  for (const phrase of [
    'the sign-in is the flow to observe, not a wall',
    'session: "fresh"',
    'secret: "ask-learner"',
    "Codebook's masked box",
    'non-secret fields',
    'never ask for or accept the password in the chat',
  ])
    assert.ok(skill.includes(phrase), phrase)
  assert.match(
    savedSession.summary,
    /To show the sign-in itself, run it with session: "fresh"/,
  )
  assert.match(savedSession.summary, /secret: "ask-learner"/)
  assert.match(savedSession.summary, /never asks for or accepts the password/)
  assert.ok(
    readme.includes(
      'To show the sign-in itself, the chat can run it in a version 3 run with a fresh session (`session: "fresh"`) from the sign-in page: it types the account\'s non-secret fields, you type the password into Codebook\'s masked box',
    ),
  )
})
