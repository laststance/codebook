import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { OPERATION_PRESS_REASONS } from '../constants'
import { ERROR_RECOVERY } from '../errors'
import {
  FIRST_VISIT_CONFIGURATION,
  OPERATIONS_ERROR_CODES,
  OPERATIONS_QUICK_START_CONFIGURATION,
  GUARDED_VISIT_CONFIGURATION,
  SEVERAL_PAGES_CONFIGURATION,
} from '../operationsHelp'
import {
  liveRepositoryConfigSchema,
  operationsRepositoryConfigSchema,
  retainedRepositoryConfigSchema,
} from '../repositoryConfigSchemas'
import { readResource } from '../resources'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** The parts of the repository-browser help these tests read. */
type OperationsHelp = {
  operationsQuickStart: {
    configuration: unknown
    decision: { need: string; use: string }[]
    callOrder: string[]
    receipt: { meaning: string }
    progress: Record<string, string>
    firstSuccess: string
  }
  operationsDeclare: Record<string, unknown>
  operationsPress: {
    anchor: string
    summary: string
    declaration: { example: unknown }
    refusals: { reasons: Record<string, { fix: string; path: string }> }
  }
  operationsSecrets: Record<string, unknown>
  operationsErrorCodes: {
    codes: Record<
      string,
      { anchor: string; audience: string; recovery: string }
    >
  }
}

/**
 * Reads `codebook://help/repository-browser` from a fresh service, as an agent reads it.
 * @param context - The test context, which closes the harness after the test.
 * @returns The parsed help object.
 * @example const help = await readHelp(context) // => { operationsQuickStart: {…}, … }
 */
async function readHelp(context: TestContext): Promise<OperationsHelp> {
  const harness = await createHarness()
  context.after(() => harness.close())
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
  )
  return JSON.parse('text' in resource ? resource.text : '{}')
}

/**
 * Reads a packaged file relative to the extension folder.
 * @param segments - Path segments below the extension folder.
 * @returns The file's text.
 * @example await readPackaged('README.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

// protects=an agent that copies the version 3 quick start is not refused for its shape; fails_when=the schema changes a field and the example keeps the old one, or the example loses a kind or its ask-learner operation; no_claim=that the placeholders name real sources
test('the version 3 quick start configuration parses with the public schema and declares all three kinds with one ask-learner secret', () => {
  // Arrange
  const configuration = JSON.parse(
    JSON.stringify(OPERATIONS_QUICK_START_CONFIGURATION),
  )
  // Act
  const parsed = operationsRepositoryConfigSchema.safeParse(configuration)
  const retained = retainedRepositoryConfigSchema.safeParse(configuration)
  // Assert
  assert.equal(parsed.success, true)
  assert.equal(retained.success, true)
  assert.deepEqual(
    configuration.operations.map(
      (operation: { kind: string }) => operation.kind,
    ),
    ['text', 'text', 'choose', 'click'],
  )
  assert.equal(
    configuration.operations.filter(
      (operation: { secret?: string }) => operation.secret === 'ask-learner',
    ).length,
    1,
  )
})

// protects=an agent reading the help learns the decision table, the tool order, that a receipt is acceptance only and where progress lives; fails_when=any of them leaves operationsQuickStart; no_claim=that the agent follows it
test('the version 3 quick start gives the decision table, the call order, the acceptance-only receipt and the progress fields', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const quickStart = help.operationsQuickStart
  const order = quickStart.callOrder.join('\n')
  // Assert
  assert.equal(quickStart.decision.length, 6)
  assert.ok(quickStart.decision[0]?.use.includes('version 1'))
  assert.ok(quickStart.decision[1]?.use.includes('version 3'))
  for (const tool of [
    'codebook_status',
    'codebook_start',
    'nextActions',
    'codebook_action repository-operation',
    'new key',
    'codebook_continue',
  ])
    assert.ok(order.includes(tool), tool)
  assert.ok(quickStart.receipt.meaning.startsWith('An acceptance receipt only'))
  assert.ok(quickStart.progress.where?.includes('operations[]'))
  assert.ok(quickStart.firstSuccess.includes('operations[0].state done'))
})

for (const { says, example } of [
  { says: 'a path over several pages', example: SEVERAL_PAGES_CONFIGURATION },
  { says: 'a visit of a guarded page', example: GUARDED_VISIT_CONFIGURATION },
  {
    says: 'the visit of the first page, which passes the proxy',
    example: FIRST_VISIT_CONFIGURATION,
  },
])
  // protects=a chat that copies the example is not refused for its shape; fails_when=the schema changes a field, or a page of the example breaks a rule of its own
  test(`the configuration of ${says} parses with the public schema`, () => {
    // Arrange
    const configuration = JSON.parse(JSON.stringify(example))
    // Act
    const parsed = operationsRepositoryConfigSchema.safeParse(configuration)
    // Assert
    assert.equal(parsed.success, true)
  })

// protects=the help names every operation rule an agent otherwise learns by failing: the 16 limit, afterOperation, native select only, the 500 ms and 10 s settle wait with the warm-in-before workaround, and navigation; fails_when=a rule leaves its section; no_claim=the wording
test('the Declare operations section names the limit, afterOperation, native selects, the settle bound and the navigation rule', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const text = JSON.stringify(help.operationsDeclare)
  // Assert
  assert.ok(text.includes('Up to 16 operations'))
  assert.ok(text.includes('afterOperation'))
  assert.ok(text.includes('native single <select>'))
  assert.ok(text.includes('custom select'))
  assert.ok(text.includes('500 ms'))
  assert.ok(text.includes('bounded at 10 s'))
  assert.ok(text.includes('warm it in the run-level before conditions'))
  assert.ok(text.includes('NAVIGATION_BEFORE_LAST_OPERATION'))
})

// protects=the help tells ask-learner, the refusal of chat text into a secret, the dots-and-dropped-frames honesty, the name-and-format limit with the local test account advice, and that a masked value can be harmless while the chat repeats no credential-like value; fails_when=any of them leaves the section; no_claim=the masking itself
test('the Secrets and masking section names ask-learner, the chat refusal, the frame gate honesty and the limit of name-based masking', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const text = JSON.stringify(help.operationsSecrets)
  // Assert
  assert.ok(text.includes('ask-learner'))
  assert.ok(text.includes('SECRET_INPUT_FROM_CHAT'))
  assert.ok(text.includes('OPERATIONS_NOT_CONFIRMED'))
  assert.ok(text.includes('relies on the browser drawing a password as dots'))
  assert.ok(text.includes('SECRET_BECAME_VISIBLE'))
  assert.ok(text.includes('masked by name and by format only'))
  assert.ok(text.includes('local test account'))
  assert.ok(text.includes('[pending]'))
  // A masked value can be harmless, and the chat repeats no credential-like value even when one appears unmasked.
  assert.ok(text.includes('a non-secret value of a secret shape'))
  assert.ok(text.includes('never repeat a credential-like value in the chat'))
})

// protects=the frames help tells a chat the same short-secret refusal as the ask-learner and prepared-text sentences; fails_when=the help says a secret shorter than 4 characters is sent and the run goes on with every later image dropped; no_claim=the refusals themselves (operationErrors.test.ts covers the box; armPreparedSecretGate is not exercised here)
test('the frames help says a secret shorter than 4 characters never reaches the frame check, refused by the ask-learner box or with SECRET_INPUT_VISIBLE', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const frames = String(help.operationsSecrets.frames)
  // Assert
  assert.ok(
    frames.endsWith(
      'A secret shorter than 4 characters cannot be told from ordinary page text, so none reaches this check: the ask-learner box refuses it and stays open, and a version 1 or 2 prepared one for an input of type password fails with SECRET_INPUT_VISIBLE before it is typed.',
    ),
  )
  assert.equal(frames.includes('the run itself goes on'), false)
})

// protects=the chat learns the new behaviour and its reason code; fails_when=the help still lists cross-origin frames as unchecked, or omits withheld or cross-origin-frame; no_claim=the behaviour itself
test('the frames help tells a chat that a frame from another origin withholds images without failing the run', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const frames = String(help.operationsSecrets.frames)
  // Assert
  assert.ok(frames.includes('cross-origin-frame'))
  assert.ok(frames.includes('withheld'))
  assert.ok(frames.includes('withheldImages'))
  assert.equal(
    frames.includes('closed shadow roots and cross-origin frames'),
    false,
  )
})

// protects=every code version 3 adds has an anchored row with the audience and recovery of the error itself; fails_when=a code lacks a row or an audience, or the help's recovery drifts from ERROR_RECOVERY; no_claim=the wording of a recovery
test('the Error codes table has one anchored row per version 3 code with the audience and recovery of the error', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const rows = help.operationsErrorCodes.codes
  // Assert
  assert.deepEqual(Object.keys(rows), [...OPERATIONS_ERROR_CODES])
  for (const code of OPERATIONS_ERROR_CODES) {
    assert.equal(
      rows[code]?.anchor,
      `codebook://help/repository-browser#${code}`,
    )
    assert.equal(rows[code]?.recovery, ERROR_RECOVERY[code])
    assert.ok(['chat', 'learner'].includes(rows[code]?.audience ?? ''), code)
  }
  assert.equal(rows.OPERATIONS_NOT_CONFIRMED?.audience, 'learner')
  assert.equal(rows.OPTION_NOT_AVAILABLE?.audience, 'chat')
})

// protects=DX-11: the packaged skill carries each pt1 safety rule, and (CodeRabbit 2 of pt2) its two answers to OPERATIONS_NOT_CONFIRMED name the details.question each is for; fails_when=a sentence leaves the skill, its version is not 1.0.66, or an answer to OPERATIONS_NOT_CONFIRMED applies to both questions; no_claim=how a chat follows the rules
test('the bundled skill declares flows as operations, keeps secrets with the learner, claims only shown progress and never repeats unasked', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // Act
  const paragraph =
    skill
      .split('\n\n')
      .find((part) =>
        part.startsWith('**Operations (configuration version 3).**'),
      ) ?? ''
  // Assert
  assert.ok(paragraph.includes('ordered v3 `operations`'))
  assert.ok(paragraph.includes('`afterOperation`'))
  assert.ok(paragraph.includes('always `secret: "ask-learner"`'))
  assert.ok(paragraph.includes('never type a secret yourself'))
  assert.ok(paragraph.includes('a receipt is acceptance only'))
  assert.ok(
    paragraph.includes('do not repeat the flow unless the learner asks'),
  )
  // Each answer to OPERATIONS_NOT_CONFIRMED is tied to its details.question, as the code's recovery is: a declined saved-session dialog is never retried from the chat.
  assert.ok(
    paragraph.includes(
      'When `OPERATIONS_NOT_CONFIRMED` has `details.question` `secret`, tell the learner and ask whether to try again',
    ),
  )
  assert.ok(
    paragraph.includes(
      'When `OPERATIONS_NOT_CONFIRMED` has `details.question` `saved-session-operations`, tell the learner so and to choose **Review again** in the editor, never ask for that confirmation in the chat or whether to try again',
    ),
  )
  assert.ok(paragraph.includes('warm a slow route in `before`'))
})

// Value: protects=the packaged README tells learners about operations, ask-learner, the version 1 and 2 masking change, Codebook's own words a typed value never masks in the journal and the saved study, the limit that remains for a value typed later, naming an explanation, a fact it quotes and a failed image's own error text (Cycle 0171, /gstack-ship fixing cycles 2 and 3) and isError for a failed run; fails_when=a sentence leaves the README; no_claim=the behavior itself
test('the README names operations, ask-learner, the masking behavior change and isError for a failed browser run', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const start = readme.indexOf('## Declare a web flow as operations')
  const section = readme.slice(start, readme.indexOf('\n## ', start + 1))
  // Assert
  assert.ok(start > -1)
  assert.ok(section.includes('`secret: "ask-learner"`'))
  assert.ok(section.includes('a behavior change in version 1 and 2'))
  assert.ok(
    section.includes(
      "Codebook's own words stay as they are when a value you type equals a word in them: in the run's journal a stop's capture phase name (`paused-server` when you type `paused`) and the reason code of an image that was never taken, so the replay keeps that stop's image request and reason",
    ),
  )
  assert.ok(
    section.includes(
      "and in the saved study Codebook's own sentences about a stop's image, so a value you type later in the run does not rewrite them. A value you type later in the run, or in another run of the same window, that also occurs in an earlier saved explanation's prose, a cited fact (its value, `type:` result, `{ type }` marker or inspection path), a learning summary or a failed image's own error text no longer stops later checkpoints of that run",
    ),
  )
  assert.ok(section.includes('`[pending]`'))
  assert.ok(section.includes('`isError: true`'))
  assert.ok(section.includes('`NAVIGATION_NOT_SETTLED`'))
})

// protects=DX-11/DES-4: the help says when a saved-session run asks, what a decline does, how Review again works, the confirmation values, the learner-only setting and why a fresh run shows no dialog; fails_when=a rule leaves the section; no_claim=the wording's quality
test('the help explains the saved-session confirmation, its decline, Review again, its values and the learner-only setting', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const section = JSON.stringify(
    help.operationsDeclare.savedSessionConfirmation,
  )
  // Assert
  assert.ok(section.includes('#saved-session-confirmation'))
  for (const phrase of [
    'OPERATIONS_NOT_CONFIRMED',
    'Review again',
    'awaiting-learner',
    'confirmationSetting',
    'codebook.confirmSavedSessionOperations',
    'workspace setting is ignored',
    "without the learner's account",
    'for at most 5 minutes',
  ])
    assert.ok(section.includes(phrase), phrase)
})

// protects=DES-7/DX-5: OPERATIONS_NOT_CONFIRMED names the learner, both questions, Review again and confirmed; fails_when=the chat is told to retry a declined dialog or to confirm in the chat; no_claim=none beyond protects
test('OPERATIONS_NOT_CONFIRMED names the learner, both questions, Review again and the confirmed value', () => {
  // Arrange
  const recovery = ERROR_RECOVERY.OPERATIONS_NOT_CONFIRMED
  // Act, Assert
  assert.ok(recovery.startsWith('Audience: learner.'))
  for (const phrase of [
    'Review again',
    'confirmation reads confirmed',
    'details.question secret',
    'saved-session-operations',
    'Never ask the learner to confirm in the chat',
  ])
    assert.ok(recovery.includes(phrase), phrase)
})

// protects=AC7/DX-11: the README and the skill name the saved-session confirmation and keep the setting with the learner; fails_when=a sentence leaves the packaged files; no_claim=how a chat follows them
test('the README and the skill name the saved-session confirmation and keep its setting with the learner', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // Act, Assert
  assert.ok(readme.includes('**A run with your saved session asks first.**'))
  assert.ok(readme.includes('`codebook.confirmSavedSessionOperations`'))
  assert.ok(skill.includes('never ask for that confirmation in the chat'))
  assert.ok(skill.includes('only when it reads `confirmed`'))
  assert.ok(
    skill.includes('Never change `codebook.confirmSavedSessionOperations`'),
  )
})

// protects=native C79-2: the chat learns that a browser stop's image can be unavailable while the run is still live (captures[].status failed with the unavailable sentence), so it does not tell the learner the run failed; fails_when=the frames help omits the unavailable stop image or its reason; no_claim=the behaviour itself (stopImageUnavailable tests)
test('the frames help tells a chat that a browser stop image the paused page could not draw leaves the run going', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const frames = String(help.operationsSecrets.frames)
  // Assert
  assert.ok(
    frames.includes(
      'its capture then reads captures[].status failed with the reason "The paused page drew no image of this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.", the observation has no imageUri, and the run has not failed',
    ),
  )
})

// protects=native C94-L3 and Cycle 0170 Task 11: the chat learns that a server stop's image can be unavailable while the stop keeps its source and values and the run goes on, that a page whose document committed and had drawn nothing yet makes the image absent and owed by no one, and that a stop before the document commits stays failed (Cycle 0170 /gstack-ship pass 1: the help named that stop, "the page's first bytes", as the absent case), and that in the entry load the read is bound to the document the entry's own navigation named, also when the browser reports its commit after the pause (pass 3); earlier wording: unavailable in Cursor while the stop keeps its source and values and the run goes on, so it does not tell the learner the run failed; fails_when=the frames help omits the server stop's unavailable image or its reason; no_claim=the behaviour itself (stopImageUnavailable tests)
test('the frames help tells a chat that a server stop whose page draws no image keeps its values and leaves the run going', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const frames = String(help.operationsSecrets.frames)
  // Assert
  assert.ok(
    frames.includes(
      'A server stop whose page draws no image within the same bound while the server is paused reads captures[].status failed with the reason "The page drew no image while the server was paused at this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial." and keeps its source and values the same way.',
    ),
  )
  // Cycle 0170 Task 11: a page that had drawn nothing yet makes the image absent, owed by no one.
  assert.ok(
    frames.includes(
      'when that document had drawn nothing yet (a server stop that pauses after the requested page\'s document committed and before the browser drew anything of it, such as a server that sent the headers or the head and then paused, in the entry load or after an operation that loads a page), the capture reads captures[].status absent with the reason "The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.", the observation carries pageDrawn: false, the stop owes no image',
    ),
  )
  // Cycle 0170 /gstack-ship passes 1 and 2: a stop before the document commits has no document to read, and the read answers only for the document when the server paused, so the help names that stop as failed and no longer as the absent case.
  assert.ok(
    frames.includes(
      "A stop that holds the page's response before its document commits has no document of the requested page to read when the server pauses, so its image stays failed, as it does when the page had drawn, the read fails or another document committed after the server paused.",
    ),
  )
  // Cycle 0170 /gstack-ship pass 3: in the entry load the pause is bound to the document the entry's own navigation named, also when the commit event reaches Codebook after the pause.
  assert.ok(
    frames.includes(
      "in an isolated world of the main frame's document when the server paused (in the entry load, the document the entry's own navigation named, also when the browser reports that document's commit only after the pause)",
    ),
  )
  assert.equal(frames.includes('first bytes'), false)
})

// protects=the help and the packaged README tell a chat and a learner that a recorded snapshot skips a function's members and prototype chains and what such an entry reads, so neither presents them as observed; fails_when=the sentence leaves the Secrets and masking help or the README's Codebook · Recorded learning paragraph, or names a different label than the capture saves; no_claim=the capture itself (captureReplayDebugSnapshotInternals.test.ts)
test('the help and the README say a recorded snapshot does not keep engine internals and what their entries read', async (context) => {
  // Arrange
  const help = await readHelp(context)
  const readme = await readPackaged('README.md')

  // Act
  const internals = String(help.operationsSecrets.internals)

  // Assert
  assert.ok(
    internals.includes(
      "but not a function's members or a prototype chain ([[Prototype]], __proto__, [[Scopes]], [[FunctionLocation]])",
    ),
  )
  assert.ok(internals.includes('reads "Engine internals are not recorded."'))
  assert.ok(
    internals.includes('Never present those members as observed values.'),
  )
  assert.ok(
    readme.includes(
      "debug session: the editor's own debugger shows the recorded source, scopes and call stack of the selected moment. A function's members and a prototype chain (`[[Prototype]]`, `__proto__`, `[[Scopes]]`, `[[FunctionLocation]]`) are not recorded in any run kind: such an entry keeps its preview, and its **Not recorded** row reads `Engine internals are not recorded.`",
    ),
  )
})

// Value: protects=the press example the help hands a chat is accepted by the live schema (needs the press member of the schema, so it passes only after lane A is integrated); fails_when=the schema changes the press shape and the help example keeps the old one; no_claim=that the placeholders name a real key or selector
test('the press help example is a valid operation of the live schema', async (context) => {
  // Arrange
  const help = await readHelp(context)
  const configuration = JSON.parse(
    JSON.stringify(OPERATIONS_QUICK_START_CONFIGURATION),
  )
  configuration.afterOperation = 1
  configuration.operations = [
    configuration.operations[0],
    help.operationsPress.declaration.example,
  ]
  // Act
  const parsed = liveRepositoryConfigSchema.safeParse(configuration)
  // Assert
  assert.equal(parsed.success, true)
  assert.equal(
    help.operationsPress.anchor,
    'codebook://help/repository-browser#press',
  )
})

// Value: protects=the quick start tells a chat that a key-only screen needs press; fails_when=the decision row leaves the quick start; no_claim=the wording
test('the quick-start decision table has a keyboard-shortcut row that points at the press section', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const row = help.operationsQuickStart.decision.find((entry) =>
    entry.need.includes('keyboard shortcut'),
  )
  // Assert
  assert.ok(row !== undefined)
  assert.ok(row.use.includes('codebook://help/repository-browser#press'))
  // pregate-literal: API_VERSION=1.39 the press row names the minimum API of press, which stays 1.39
  assert.ok(row.use.includes('API 1.39'))
})

// Value: protects=the refusals table, the recovery sentence and the closed reason list cannot drift apart; fails_when=a reason is added to OPERATION_PRESS_REASONS without a table row or without the INPUT_NOT_ACCEPTED recovery naming it (the recovery half passes only after lane B is integrated); no_claim=the wording of a fix (the engine tests pin the messages)
test('the press refusals table has one row per reason and INPUT_NOT_ACCEPTED recovery names every reason', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const tableReasons = Object.keys(help.operationsPress.refusals.reasons)
  const recovery = ERROR_RECOVERY.INPUT_NOT_ACCEPTED
  // Assert
  assert.deepEqual(tableReasons, [...OPERATION_PRESS_REASONS])
  for (const reason of OPERATION_PRESS_REASONS) {
    assert.ok(recovery.includes(reason), reason)
    assert.ok(help.operationsPress.refusals.reasons[reason]?.fix)
  }
  assert.ok(
    recovery.includes('codebook://help/repository-browser#press-refusals'),
  )
})

// Value: protects=the press help states the API gate, the older-Codebook outcome, format 21 and the unrelated idempotency key; fails_when=one of these sentences leaves the help; no_claim=the behavior itself
test('the press help gates on API 1.39 by whole number and names the older Codebook outcome and study format 21', async (context) => {
  // Arrange
  const help = await readHelp(context)
  // Act
  const section = JSON.stringify(help.operationsPress)
  // Assert
  assert.ok(section.includes('1.40 is later than 1.39'))
  assert.ok(section.includes('INVALID_CONFIGURATION naming operations[i].kind'))
  assert.ok(section.includes('study format 21'))
  assert.ok(section.includes('has nothing to do with the idempotency key'))
  assert.ok(section.includes('never fall back to version 2'))
  assert.ok(section.includes('at operations[i].selector with no reason'))
  assert.ok(section.includes('a keypress only for a printable key or Enter'))
  assert.ok(section.includes('drops the release'))
  assert.ok(section.includes('lands in the new document'))
  assert.ok(section.includes('uppercase letter or a shifted symbol together'))
  assert.ok(
    section.includes('or operations[i].selector when the press declares'),
  )
  assert.ok(section.includes('never guess a key'))
})

// Value: protects=the skill and README tell a chat and a learner about press, its API gate and the required after; fails_when=a sentence leaves them; no_claim=the behavior itself
test('the skill and README state the press API gate, reading the handler, after on a non-last press and format 21', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const readme = await readPackaged('README.md')
  // Act / Assert
  for (const phrase of [
    'declared as a `press` operation, only when `codebook_status` reports API 1.39 or later',
    '1.40 is later than 1.39',
    'never guess a key',
    'Declare `after` for every press that is not the last operation',
    'only when the learner asks',
    'never fall back to version 2 for a keyboard-only screen',
  ])
    assert.ok(skill.includes(phrase), phrase)
  for (const phrase of [
    '**Press a key (MCP API 1.39).**',
    'must declare its own `after` condition',
    'saved as format 21 (`.study.v21.json`)',
    'does not fall back to a version 2 configuration',
    'API 1.39 is additive:',
    'API 1.38 is additive:',
  ])
    assert.ok(readme.includes(phrase), phrase)
})

// protects=a chat that asks for the quick start chooses its kind of run from the table; fails_when=the answer outgrows its 8 KB and folds the table away, as a row for opening an address did
test('the decision table stands in the answer that a chat reads', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())

  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/operationsQuickStart',
  )

  // Assert
  assert.ok('text' in resource)
  assert.ok(Buffer.byteLength(resource.text) <= 8_192)
  assert.match(
    resource.text,
    /a page without having signed in, or loaded again/,
  )
})

// protects=the question who is let in is asked of a visitor without a sign-in; fails_when=the example starts with the learner's saved sign-in, which the proxy lets pass
test('the example of a guarded page runs without the saved sign-in', () => {
  // Act / Assert
  assert.equal(GUARDED_VISIT_CONFIGURATION.session, 'fresh')
})

for (const { section, says } of [
  { section: 'anotherSite', says: /lead over another site/ },
  { section: 'guardOfAPage', says: /A stop in the proxy takes participant/ },
])
  // protects=a chat that follows the skill's word on such a path reads the section with one call; fails_when=the address the skill names answers NOT_FOUND, as it did in the native trial of Cycle 0204 part 2
  test(`the section ${section} is read at the address that the skill names`, async (context) => {
    // Arrange
    const harness = await createHarness()
    context.after(() => harness.close())
    const skill = await readBundledSkillFile(
      'references/browser-and-server-runs.md',
    )

    // Act
    const isNamed = skill.includes(`\`operationsSeveralPages/${section}\``)
    const resource = await readResource(
      harness.service,
      `codebook://help/repository-browser/operationsSeveralPages/${section}`,
    )

    // Assert
    assert.ok(isNamed)
    assert.ok('text' in resource)
    assert.match(resource.text, says)
  })

// Protects from: a learner or a chat that looks for a mistake in the declared stop, when a busy computer kept back where the program stands.
test('the help and the README say how a run ends when nobody tells where an announced pause stands', async (context) => {
  // Arrange
  const readme = await readPackaged('README.md')
  const harness = await createHarness()
  context.after(() => harness.close())
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
  )
  const help = 'text' in resource ? resource.text : ''
  // Act / Assert
  for (const text of [readme, help])
    for (const says of [
      'pause that the debugger announces while the browser or the server does not say within 20 s where it stands',
      'the time until then is left out of the other limits, such as the 20 s for the entry page to load, and a run that such a limit ends after all names the seconds that were left out',
    ])
      assert.ok(text.includes(says))
})
