import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type * as answerDeepWikiQuestionModule from '../utils/answerDeepWikiQuestion'
import * as maskSecretSourceValuesModule from '../utils/maskSecretSourceValues'

import { loadModule } from './utils/loadModule'
import { quotedSourcesOf } from './utils/quotedSourcesOf'
import { writeWikiSources } from './utils/writeWikiSources'

/**
 * Loads the answering of questions as an editor that has just started, and notes which files it searches for secrets.
 * @returns The function that answers, and the searched paths so far, which a test empties between two questions.
 */
async function startedEditor(): Promise<{
  answer: typeof answerDeepWikiQuestionModule.answerDeepWikiQuestionWithPrompt
  searchedPaths: string[]
}> {
  const searchedPaths: string[] = []
  const { answerDeepWikiQuestionWithPrompt: answer } = await loadModule<
    typeof answerDeepWikiQuestionModule
  >(join(__dirname, '..', 'utils', 'answerDeepWikiQuestion.js'), {
    './maskSecretSourceValues': {
      ...maskSecretSourceValuesModule,
      secretRangesOf: (lines: readonly string[], path: string) => {
        searchedPaths.push(path)
        return maskSecretSourceValuesModule.secretRangesOf(lines, path)
      },
    } satisfies typeof maskSecretSourceValuesModule,
  })
  return { answer, searchedPaths }
}

// Protects: the time until the model is asked on a large Wiki (8 s for each question on 14,000 files, 6 of them in this search). Fails when the next question searches a file again whose bytes are the same.
test('the next question of a Wiki searches only the files for secrets that were indexed anew, and hides what they hold now', async (context) => {
  // Arrange
  const { root, sources } = await writeWikiSources(context, {
    'src/door.ts': "const doorPassword = 'plum-tree-lane'\nopenDoor()\n",
    'src/gate.ts': "const gatePassword = 'river-stone-bridge'\nopenGate()\n",
  })
  const { answer, searchedPaths } = await startedEditor()
  const prompts: string[] = []
  const ask = (
    question: string,
    indexed: typeof sources,
  ): ReturnType<typeof answer> =>
    answer(
      async (prompt) => {
        prompts.push(quotedSourcesOf(prompt))
        return 'It opens.'
      },
      root,
      indexed,
      question,
      'vscode',
    )

  // Act: one file is written anew, so that its secret stands on another line, and the Wiki is updated.
  await ask('What does the door open?', sources)
  const searchedFirst = searchedPaths.splice(0)
  const gate = "openGate()\nconst gatePassword = 'cloud-over-harbor'\n"
  await writeFile(join(root, 'src/gate.ts'), gate)
  await ask('What does the gate open?', [
    sources[0]!,
    {
      path: 'src/gate.ts',
      sha256: createHash('sha256').update(gate).digest('hex'),
    },
  ])

  // Assert
  assert.deepEqual(searchedFirst, ['src/door.ts', 'src/gate.ts'])
  assert.deepEqual(searchedPaths, ['src/gate.ts'])
  assert.equal(prompts.length, 2)
  assert.match(prompts[1]!, /doorPassword = \[masked\]/)
  assert.match(prompts[1]!, /gatePassword = \[masked\]/)
  assert.doesNotMatch(prompts.join('\n'), /plum-tree|river-stone|cloud-over/)
})

// Protects: “never answer from a stale file”. Fails when a kept result lets a file count as the indexed one without a look at its bytes.
test('a file that changed since the Wiki was made is not quoted by the next question, although the one before read it', async (context) => {
  // Arrange
  const { root, sources } = await writeWikiSources(context, {
    'src/door.ts': 'openDoor()\n',
    'src/gate.ts': 'openGate()\n',
  })
  const { answer } = await startedEditor()
  const prompts: string[] = []
  const ask = (question: string): ReturnType<typeof answer> =>
    answer(
      async (prompt) => {
        prompts.push(quotedSourcesOf(prompt))
        return 'It opens.'
      },
      root,
      sources,
      question,
      'vscode',
    )

  // Act
  await ask('What does the gate open?')
  await writeFile(join(root, 'src/gate.ts'), 'closeGate()\n')
  const { notSeen } = await ask('And what does the gate open now?')

  // Assert
  assert.match(prompts[0]!, /openGate/)
  assert.doesNotMatch(prompts[1]!, /Gate/)
  assert.deepEqual([...notSeen.changedPaths], ['src/gate.ts'])
})
