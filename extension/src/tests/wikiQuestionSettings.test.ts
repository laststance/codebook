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

test('every text file a Wiki indexes is a source of a question, and files that can hold a credential are not', () => {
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
    '.vscode/settings.json',
    '.devcontainer/setup.sh',
    'dist/config.yml',
    'db/schema.sql',
    'LICENSE',
  ]
  const closed = [
    '.env',
    '.env.example',
    '.npmrc',
    '.yarnrc.yml',
    '.netrc',
    '.aws/config',
    '.ssh/config',
    '.github/.env',
    'config/secrets.yml',
    '.github/secrets.yml',
    'pnpm-lock.yaml',
    'node_modules/pkg/action.yml',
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
    '    password: |',
    '      [masked]',
    '      [masked]',
    '    ports:',
    '      - 5432',
    'env:',
    '  - name: DB_PASSWORD',
    '    value: [masked]',
    '  - name: LOG_LEVEL',
    '    value: debug',
    '  - value: [masked]',
    '    name: API_TOKEN',
    // Nobody can tell that a key of the project's own holds something else.
    '    group: [masked]',
    'tokens:',
    '- [masked]',
    '- [masked]',
    'region: eu',
  ])
})

// protects=a value that YAML's own structure gives to a secret's name is hidden however it is written; fails_when=a quoted key, a comment between, braces, an anchor, an option of a list or a settings file inside a block lets one out; no_claim=a secret under a name that says nothing
for (const [how, lines, kept] of [
  [
    'a key in quotes',
    [
      '- name: DB_PASSWORD',
      '  "value": orchard',
      "- 'name': DB_PASSWORD",
      "  'value': orchard",
    ],
    '- name: DB_PASSWORD',
  ],
  [
    'a comment that stands further left',
    [
      'db:',
      '    password:',
      '# for the shop',
      '        orchard',
      '    host: local',
    ],
    '    host: local',
  ],
  [
    'braces over several lines',
    [
      'env: {',
      '  name: DB_PASSWORD,',
      '  value:',
      '    orchard',
      '}',
      'region: eu',
    ],
    'region: eu',
  ],
  [
    'a text in quotes that goes on at the left edge',
    ['password: "first', 'orchard"', 'region: eu'],
    'region: eu',
  ],
  [
    'an anchor that stands before the name',
    ['shared: &first', '  orchard', 'region: eu', 'password: *first'],
    'region: eu',
  ],
  [
    'an anchor inside the value',
    [
      'shared: &first',
      '  orchard',
      'region: eu',
      'password:',
      '  main: *first',
    ],
    'region: eu',
  ],
  [
    'an option of a command',
    ['command:', '  - run', '  - --password', '  - orchard', '  - --verbose'],
    '  - --verbose',
  ],
  [
    'a key of the project',
    ['- name: DB_PASSWORD', '  plain: orchard', '  description: of the shop'],
    '  description: of the shop',
  ],
  ['an explicit key', ['? password', ': orchard', 'region: eu'], 'region: eu'],
  [
    'a settings file inside a block',
    [
      'data:',
      '  app.yml: |',
      '    region: eu',
      '    password:',
      '      orchard',
    ],
    '    region: eu',
  ],
  [
    'the second document of a file',
    ['region: eu', '---', 'password:', '  orchard'],
    'region: eu',
  ],
] as const)
  test(`a secret in YAML never reaches the model when it is written with ${how}`, () => {
    // Act
    const masked = maskSecretSourceValues(lines, 'deploy/app.yaml')

    // Assert
    assert.doesNotMatch(masked.join('\n'), /orchard/)
    assert.equal(masked.length, lines.length)
    assert.ok(masked.includes(kept), masked.join('\n'))
  })

// protects=a template of a settings file can be read, but for its secrets; fails_when=a template that no parser reads shows what stands below the name of a secret, or hides a line that names none; no_claim=a secret whose name does not say that it is one
test('of a YAML template that no parser reads only what stands below the name of a secret is hidden', () => {
  // Arrange
  const lines = [
    '# The shop.',
    'metadata:',
    '  name: {{ .Values.name }}-db',
    '{{- if .Values.password }}',
    '  password:',
    '    orchard',
    '{{- end }}',
  ]

  // Act
  const masked = maskSecretSourceValues(lines, 'templates/db.yaml')

  // Assert
  assert.deepEqual(masked, [
    '# The shop.',
    'metadata:',
    '  name: {{ .Values.name }}-db',
    '{{- if .Values.password }}',
    '  password:',
    '    [masked]',
    '{{- end }}',
  ])
})

// protects=what a text that no parser reads writes below a key; fails_when=a comment, a key or a text in quotes that is a part of a secret's value goes to the model as it stands; no_claim=a secret on a command's own line, which the rule for commands hides
for (const [how, lines, kept] of [
  [
    'a template with a block that begins with a number sign',
    [
      '{{- if .Values.db }}',
      'db:',
      '  password: |-',
      '    #orchard',
      '    key: orchard',
      '  host: local',
      '{{- end }}',
    ],
    '  host: local',
  ],
  [
    'a template with a line of its own inside the block',
    [
      'db:',
      '  password: |-',
      '{{- if .Values.db }}',
      '    #orchard',
      '{{- end }}',
      '  host: local',
    ],
    '  host: local',
  ],
  [
    'a template with a text in quotes that goes on at the left edge',
    [
      '{{ .Values.head }}',
      'password: "first',
      'orchard: second"',
      'host: local',
    ],
    'host: local',
  ],
  [
    'a template with items at the column of their key',
    [
      '{{ .Values.head }}',
      'tokens:',
      '- orchard',
      '# orchards are further down',
      'host: local',
    ],
    'host: local',
  ],
  [
    'a script that writes a settings file',
    [
      'steps:',
      '  - run: |',
      '      cat > app.yml <<EOF',
      '      db:',
      '        password: |-',
      '          orchard',
      '      EOF',
      '      node release.mjs',
    ],
    '      node release.mjs',
  ],
] as const)
  test(`a secret in a text that is no YAML never reaches the model from ${how}`, () => {
    // Act
    const masked = maskSecretSourceValues(lines, 'templates/db.yaml')

    // Assert
    assert.doesNotMatch(masked.join('\n').replace('orchards', ''), /orchard/)
    assert.equal(masked.length, lines.length)
    assert.ok(masked.includes(kept), masked.join('\n'))
  })

// protects=a workflow stays readable; fails_when=a script inside a step is hidden because no parser reads it as YAML, or a step because its text mentions a token; no_claim=what the script's own lines hide
test('a workflow whose steps name a token stays as it stands, the script that only asks for the token among it', () => {
  // Arrange
  const lines = [
    'jobs:',
    '  release:',
    '    steps:',
    '      - name: Check the token',
    '        run: |',
    '          if [ -z "$TOKEN" ]; then exit 1; fi',
    '          node release.mjs: [',
    '        env:',
    '          NODE_ENV: production',
  ]

  // Act
  const masked = maskSecretSourceValues(lines, '.github/workflows/release.yml')

  // Assert
  assert.deepEqual(masked, lines)
})

test('a YAML file of a megabyte that names a secret on every line is masked at once', () => {
  // Arrange
  const lines = Array.from({ length: 40_000 }, () => 'name: DB_PASSWORD one')

  // Act
  const before = process.cpuUsage()
  const masked = maskSecretSourceValues(lines, 'big.yml')

  // Assert
  assert.equal(masked.length, 40_000)
  const { user, system } = process.cpuUsage(before)
  const usedMs = Math.round((user + system) / 1_000)
  // gstack-timing-ok: the process's own time, not the clock. The time grows with the lines: 0.4 s here on a Mac, 0.65 s with coverage and about 3 s with coverage on a slow runner of GitHub's, which a bound of 3 s refused twice (2026-12-31); one that grows with their square takes minutes
  assert.ok(usedMs < 15_000, `the masking took ${usedMs} ms`)
})
