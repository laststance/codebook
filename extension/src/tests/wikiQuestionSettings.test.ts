import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { answerDeepWikiQuestionWithPrompt } from '../utils/answerDeepWikiQuestion'
import { indexedWikiSourceKindOf } from '../utils/indexedWikiSourceKindOf'
import { maskSecretSourceValues } from '../utils/maskSecretSourceValues'

import { removeTestFolder } from './utils/removeTestFolder'

/** Writes files into a repository of the test and lists them as a Wiki's sources. @example await repositoryOf(context, { 'a.ts': 'export {}\n' }) */
async function repositoryOf(
  context: TestContext,
  files: Record<string, string>,
): Promise<{ root: string; sources: { path: string; sha256: string }[] }> {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-settings-'))
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return {
    root,
    sources: Object.entries(files).map(([path, content]) => ({
      path,
      sha256: createHash('sha256').update(content).digest('hex'),
    })),
  }
}

test('a question about the checks on the host is answered from the workflow file that the Wiki lists', async (context) => {
  // Arrange
  const { root, sources } = await repositoryOf(context, {
    'src/index.ts': 'export const start = 1\n',
    '.github/workflows/test.yml':
      'jobs:\n  build:\n    runs-on: ubuntu-latest\n  types:\n    needs: [build]\n',
  })
  const prompts: string[] = []

  // Act
  const { citations } = await answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      prompts.push(prompt)
      return 'The job `types` waits for `build` [[S1:5]].'
    },
    root,
    sources,
    'Which jobs wait for another job?',
    'vscode',
  )

  // Assert
  assert.equal(prompts.length, 1)
  assert.match(prompts[0]!, /5: {5}needs: \[build\]/)
  assert.equal(citations[0]?.path, '.github/workflows/test.yml')
  assert.equal(citations[0]?.line, 5)
})

test('workflows, settings and build files of a Wiki are sources of a question, and files that can hold a credential are not', () => {
  // Arrange
  const open = [
    '.github/workflows/publish.yaml',
    '.github/dependabot.yml',
    '.gitlab-ci.yml',
    '.circleci/config.yml',
    '.husky/pre-commit',
    '.eslintrc.json',
    '.eslintrc',
    '.release-it.json',
    '.prettierignore',
    'packages/app/.eslintrc.json',
    'docker-compose.yml',
    'pnpm-workspace.yaml',
    'Dockerfile',
    'api/Dockerfile.prod',
    'Makefile',
    'Jenkinsfile',
    'prisma/schema.prisma',
    'go.mod',
  ]
  const closed = [
    '.env',
    '.env.example',
    '.npmrc',
    '.yarnrc.yml',
    '.netrc',
    '.aws/config.yml',
    '.ssh/config',
    '.vscode/settings.json',
    '.github/.env',
    '.hidden/workflows/test.yml',
    'config/secrets.yml',
    '.github/secrets.yml',
    'pnpm-lock.yaml',
    'node_modules/pkg/action.yml',
    'dist/config.yml',
    '../outside.yml',
    'LICENSE.pdf',
  ]

  // Act
  const openKinds = open.map((path) => indexedWikiSourceKindOf(path))
  const closedKinds = closed.filter(
    (path) => indexedWikiSourceKindOf(path) !== 'excluded',
  )

  // Assert
  assert.deepEqual(
    open.filter((_, index) => openKinds[index] !== 'source'),
    [],
  )
  assert.deepEqual(closedKinds, [])
})

test('a secret that a YAML file writes on the lines below its name, or beside it, never reaches the model', () => {
  // Arrange
  const lines = [
    'services:',
    '  db:',
    '    image: postgres:17',
    '    password: |',
    '      hunter2',
    '      second line',
    '    ports:',
    '      - 5432',
    'env:',
    '  - name: DB_PASSWORD',
    '    value: hunter3',
    '  - name: LOG_LEVEL',
    '    value: debug',
    '  - value: hunter4',
    '    name: API_TOKEN',
    '    group: main',
    'tokens:',
    '- hunter5',
    '- hunter6',
    'region: eu',
  ]

  // Act
  const masked = maskSecretSourceValues(lines, 'deploy/app.yml')

  // Assert
  assert.deepEqual(masked, [
    'services:',
    '  db:',
    '    image: postgres:17',
    '    password[masked]',
    '      [masked]',
    '      [masked]',
    '    ports:',
    '      - 5432',
    'env:',
    '  - name: DB_PASSWORD',
    '    [masked]',
    '  - name: LOG_LEVEL',
    '    value: debug',
    '  [masked]',
    '    name: API_TOKEN',
    '    group: main',
    'tokens[masked]',
    '[masked]',
    '[masked]',
    'region: eu',
  ])
})

test('a YAML file of a megabyte that names a secret on every line is masked at once', () => {
  // Arrange
  const lines = Array.from({ length: 40_000 }, () => 'name: DB_PASSWORD one')

  // Act
  const startedAt = performance.now()
  const masked = maskSecretSourceValues(lines, 'big.yml')

  // Assert
  assert.equal(masked.length, 40_000)
  assert.ok(performance.now() - startedAt < 3_000)
})
