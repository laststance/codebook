import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceExclusion } from '../utils/sourceExclusion'

/** Lists the paths that are no source, each with its reason. */
const excludedOf = (paths: readonly string[]): Array<[string, string]> =>
  paths.flatMap((path) => {
    const reason = sourceExclusion(path)
    return reason === undefined ? [] : [[path, reason]]
  })

// Protects: a learner asks about any text file of their repository; a folder's name, a language or a dot in front closes none.
test('a text file is source whatever its folder, its language or its name', () => {
  // Arrange
  const paths = [
    'src/build/plan.ts',
    'packages/build/index.js',
    'dist/index.js',
    'src/coverage/report.ts',
    'artifacts/model.py',
    'tools/vendor/list.go',
    'out/render.rs',
    'src/target/linux.rs',
    'target/debug/notes.rs',
    '.github/workflows/test.yml',
    '.storybook/main.ts',
    '.eslintrc.json',
    'db/schema.sql',
    'db/schema.prisma',
    'api/schema.graphql',
    'styles/theme.scss',
    'templates/page.twig',
    'views/page.blade.php',
    'app/Main.kt',
    'app/Door.svelte',
    'app/Door.vue',
    'pages/door.astro',
    'docs/logo.svg',
    'Makefile',
    'LICENSE',
    'scripts/check',
    'src/lock.ts',
    'src/file.lock.ts',
    'src/lock.rs',
    'app/Lock.swift',
    'src/Lock.php',
    'scripts/door-lock.sh',
    'locales/en/auth.json',
  ]

  // Act
  const excluded = excludedOf(paths)

  // Assert
  assert.deepEqual(excluded, [])
})

// Protects: a source list without the packages and version lists that tools wrote, in the repository of any package manager.
test('installed packages, lockfiles, files without text and paths outside the repository are no source', () => {
  // Arrange
  const paths = [
    '../outside/App.ts',
    '/abs/Card.vue',
    'src/../App.ts',
    'node_modules/pkg/index.js',
    'packages/web/node_modules/pkg/Button.vue',
    '.codebook/wiki/index.html',
    'pnpm-lock.yaml',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'apps/api/composer.lock',
    'Cargo.lock',
    'packages.lock.json',
    'infra/.terraform.lock.hcl',
    'gradle.lockfile',
    'go.sum',
    'docs/photo.PNG',
    'fonts/text.woff2',
    'bin/tool.exe',
  ]

  // Act
  const excluded = excludedOf(paths)

  // Assert
  assert.deepEqual(excluded, [
    ['../outside/App.ts', 'invalid-path'],
    ['/abs/Card.vue', 'invalid-path'],
    ['src/../App.ts', 'invalid-path'],
    ['node_modules/pkg/index.js', 'generated-or-dependency'],
    ['packages/web/node_modules/pkg/Button.vue', 'generated-or-dependency'],
    ['.codebook/wiki/index.html', 'generated-or-dependency'],
    ['pnpm-lock.yaml', 'lockfile'],
    ['package-lock.json', 'lockfile'],
    ['npm-shrinkwrap.json', 'lockfile'],
    ['yarn.lock', 'lockfile'],
    ['apps/api/composer.lock', 'lockfile'],
    ['Cargo.lock', 'lockfile'],
    ['packages.lock.json', 'lockfile'],
    ['infra/.terraform.lock.hcl', 'lockfile'],
    ['gradle.lockfile', 'lockfile'],
    ['go.sum', 'lockfile'],
    ['docs/photo.PNG', 'binary'],
    ['fonts/text.woff2', 'binary'],
    ['bin/tool.exe', 'binary'],
  ])
})

// Protects: a file that can hold a password or a key is copied into no article, now that every other text file can be.
test('a file whose name says that it can hold a secret or a login is no source, in every language and folder', () => {
  // Arrange
  const paths = [
    '.env',
    '.env.example',
    'deploy/prod.env',
    '.env.d/db',
    '.envs/production/database',
    '.envrc',
    '.dev.vars',
    '.npmrc',
    '.yarnrc.yml',
    '.netrc',
    '.aws/config',
    '.docker/config.json',
    '.ssh/config',
    '.github/secrets.yml',
    'certs/server.pem',
    'infra/prod.tfvars',
    'infra/terraform.tfstate',
    'src/id_rsa.svelte',
    'config/secrets.yml',
    'config/secrets/Token.svelte',
    'src/api-secrets.ts',
    'src/private-key.astro',
    'src/credentials.vue',
    'app/AppSecrets.swift',
    'app/awsCredentials.php',
    'config/appSecrets.json',
    'env.sh',
    'deploy/env.prod.sh',
    'scripts/deploySecrets.sh',
    'bootstrap/cache/config.php',
    'apps/api/bootstrap/cache/config.php',
  ]

  // Act
  const reasons = paths.map((path) => sourceExclusion(path))

  // Assert
  assert.deepEqual(
    paths.filter((_path, index) => reasons[index] !== 'sensitive-name'),
    [],
  )
})

// Protects: the code that handles secrets, which a learner asks about, beside the files that hold them.
test('code that only handles secrets, logins or environments is source', () => {
  // Arrange
  const paths = [
    'app/SecretsManager.swift',
    'app/PasswordBroker.php',
    'src/appSecrets.ts',
    'src/env.ts',
    'scripts/environment.sh',
    '.docker/app/Dockerfile',
    '.aws/task-definition.json',
    'config/cache.php',
  ]

  // Act
  const excluded = excludedOf(paths)

  // Assert
  assert.deepEqual(excluded, [])
})
