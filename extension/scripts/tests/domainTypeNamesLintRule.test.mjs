import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'

import configuration from '../../eslint.config.mjs'

const extensionRoot = fileURLToPath(new URL('../../', import.meta.url))

/**
 * Lints one text as a product file with the repository's rule on the names of plain values alone.
 * @param code - The TypeScript text.
 * @param filePath - Where the text would stand, from the extension folder; the rule's own `files` and `ignores` decide whether it applies.
 * @returns The lines of the text that are reported, each as it is written.
 * @example await reportedLines('type Saved = { studyId: string }') // => ['type Saved = { studyId: string }']
 */
async function reportedLines(code, filePath = 'src/sample.ts') {
  const parser = configuration.find((block) => block.languageOptions?.parser)
    .languageOptions.parser
  const ruleBlock = configuration.find(
    (block) => block.rules?.['no-restricted-syntax'],
  )
  const eslint = new ESLint({
    cwd: extensionRoot,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ['**/*.ts'], languageOptions: { parser } },
      ruleBlock,
    ],
  })
  const [result] = await eslint.lintText(code, { filePath })
  assert.deepEqual(
    result.messages.filter((message) => message.fatal),
    [],
  )
  const lines = code.split('\n')
  return result.messages.map(({ line }) => lines[line - 1].trim())
}

// Value: protects=the next person who writes a function that takes a study's id: `pnpm lint` tells them to name the concept; fails_when=a bare string or number of one of the names passes as a parameter, a variable or a field; no_claim=whether the type they then choose is the right one, and forms the product does not use, such as a named member of a tuple
test('a named id or stop that is written as a plain string or number is reported wherever its annotation stands', async () => {
  // Arrange
  const code = `
    function open(studyId: string): void {}
    function close(runId?: string | undefined): void {}
    type Saved = { readonly expectedStudyId: string }
    class Hold { private sessionId: string | undefined }
    type OnStep = (stepId: string) => void
    type Pause = { stopIndex: number }
    type Quoted = { 'studyId': string }
    abstract class Run { abstract readonly runId: string }
  `

  // Act
  const reported = await reportedLines(code)

  // Assert
  assert.deepEqual(reported, [
    'function open(studyId: string): void {}',
    'function close(runId?: string | undefined): void {}',
    'type Saved = { readonly expectedStudyId: string }',
    'class Hold { private sessionId: string | undefined }',
    'type OnStep = (stepId: string) => void',
    'type Pause = { stopIndex: number }',
    "type Quoted = { 'studyId': string }",
    'abstract class Run { abstract readonly runId: string }',
  ])
})

// Value: protects=code that names its concept already, the browser protocol's frame number, and the tests, which write plain ids; fails_when=the rule reports one of them, so somebody would have to switch it off; no_claim=collections and results, which the rule does not see
test('a typed id or stop, a frame number called sessionId, a line, a name that only holds one of the names, and a test are not reported', async () => {
  // Arrange
  const code = `
    function open(studyId: StudyId, studyIds: string[], id: string): void {}
    type Acknowledged = { sessionId: number }
    type Shown = { stopIndex: StopIndex; line: number }
  `

  // Act
  const inProduct = await reportedLines(code)
  const inTest = await reportedLines(
    'function open(studyId: string): void {}',
    'src/tests/sample.test.ts',
  )

  // Assert
  assert.deepEqual(inProduct, [])
  assert.deepEqual(inTest, [])
})
