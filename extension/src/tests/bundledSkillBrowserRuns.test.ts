import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ERROR_RECOVERY } from '../errors'
import { readResource } from '../resources'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** Reads the paragraph of the browser reference that begins with the title given. */
async function browserParagraph(title: string): Promise<string> {
  const reference = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const paragraph = reference
    .split('\n')
    .find((line) => line.startsWith(`**${title}**`))
  assert.ok(paragraph, `the browser reference has no paragraph ${title}`)
  return paragraph
}

/** Lists the texts that a paragraph lacks. */
const missingFrom = (paragraph: string, texts: readonly string[]) =>
  texts.filter((text) => !paragraph.includes(text))

// protects=a question asked with /codebook is answered from what ran under Codebook: in Devin Desktop the chat started the server itself and used curl; fails_when=the rule leaves SKILL.md, or stands below the run kinds, where a chat has chosen its way already; no_claim=that a chat model follows it (native checks)
test('SKILL.md says near its top that a live question is answered from a Codebook run and not from a server or a request the chat starts', async () => {
  // Arrange
  const skill = await readBundledSkillFile('SKILL.md')
  // Act
  const rule = skill
    .split('\n')
    .find((line) => line.startsWith('**Answer from a Codebook run.**'))
  // Assert
  assert.equal(
    rule,
    '**Answer from a Codebook run.** A live question asked through this skill is answered from what a Codebook run observed. Do not start the app, a server, a test or a script yourself in a terminal, and do not send requests with your own commands (`curl`), also when that looks quicker. When Codebook cannot run it, say so first, with the reason and the next setup step, and label what you then explain from source as not observed.',
  )
  assert.ok(skill.indexOf(rule) < 2_000)
})

// protects=what a browser run saves and claims: these rules left SKILL.md for the reference that a chat reads once the run has started; fails_when=one of them is lost there; no_claim=that a chat model follows them (native checks)
test('the browser reference holds the rules for pauses, failed checks and stops, the Study pane and saving', async () => {
  // Act
  const missing = [
    ...missingFrom(await browserParagraph('Pauses of a browser run.'), [
      'read its `inspectionUri` and source, then save the grounded explanation with `codebook_explain`',
      'wait for its committed receipt before you continue',
      "copy the currently paused participant's continuation arguments and send no other click",
      'claim values from a committed pause with verified executed source',
      'prove no causal link between browser and server',
      '`imageUri`',
    ]),
    ...missingFrom(await browserParagraph('Checks and stops that fail.'), [
      "inspect the control's markup",
      'check the route, then another executable line',
      'take its exact listed column',
      'When a library owns the click callback',
      'after a JSX property fails to bind',
      'is refused as a possible side effect',
      'tell the learner what `unmetDeclarations` names and continue; never start again for it',
      'send that operation again with a new key and `correctedSelector`',
      'Version 1 keeps all browser stops within one citation',
      'Claim a value only from a real bound pause',
    ]),
    ...missingFrom(await browserParagraph('Study pane and preparation.'), [
      '`codebook_open_book` opens the separate repository reader',
      'never repeat an application action for it',
      '`preparationRemainingMs`',
      'A foreign lock that remains',
    ]),
    ...missingFrom(await browserParagraph('Saving a browser run.'), [
      'Include `learningSummary` in `codebook_explain`',
      '`observed`, `source-derived` or `unknown`',
      '`terminalReference`',
      'only when `studyOutcome` is `demonstrated`',
      'only when `recordedStudyOutcome` is `demonstrated`',
      '`finalOutcome` alone',
      '`learningUri`',
      "copy `studyId` from the run's resource and `observationId`",
    ]),
  ]
  // Assert
  assert.deepEqual(missing, [])
})

// protects=what a chat needs before its first browser start, which the reference tells too late: the start arranges the panes, the selectors are real and the stop can bind; fails_when=a page loses one of them, or the refusal of a layout no longer says how to go on; no_claim=the layout check itself
test('every browser start page and the refusal of a layout hold what a chat needs before the start', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const pages = [
    'nextQuickStart',
    'viteQuickStart',
    'reactScriptsQuickStart',
    'expoWebQuickStart',
    'staticPageQuickStart',
  ]
  // Act
  const missing: string[] = []
  for (const page of pages) {
    const resource = await readResource(
      harness.service,
      `codebook://help/repository-browser/${page}`,
    )
    assert.ok('text' in resource)
    const { rules } = JSON.parse(resource.text)
    missing.push(
      ...missingFrom(rules.join('\n'), [
        'codebook_start arranges the panes of its run by itself: call neither codebook_presentation nor codebook_open_book for it.',
        ':has-text() and other Playwright pseudos fail',
        "never from a library's defaults",
        'Put a stop on a statement that the action reaches',
        'A getter, a call or a Map size is no such value',
      ]).map((text) => `${page}: ${text}`),
    )
  }
  // Assert
  assert.deepEqual(missing, [])
  assert.deepEqual(
    missingFrom(ERROR_RECOVERY.PRESENTATION_UNAVAILABLE, [
      'nothing was started and no input was sent',
      'choose Restore Study workspace layout in the Study pane or to run Codebook: Open Study Workspace, name no other command',
      'Never call codebook_open_book to make a pane or to repair the Study',
      'keep them and report the layout the learner has to arrange',
    ]),
    [],
  )
})
