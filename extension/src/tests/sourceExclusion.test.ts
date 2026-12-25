import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceExclusion } from '../utils/sourceExclusion'

// Value: protects=scoped component extension policy so default callers (`readPagesServerBundle.ts:101`) continue rejecting `.svelte`/`.vue`/`.astro` while opt-in callers (`{ includeComponents: true }`) admit them; fails_when=component extensions are admitted by default or rejected when `includeComponents` is true; why_new=Cycle 0183 Part 2 (Codex plan review item 9); seam=none; no_claim=Next Pages server bundle sealing (tested separately in readPagesServerBundle.test.ts)
test('sourceExclusion rejects .svelte, .vue, and .astro by default and admits them only when includeComponents is true', () => {
  // Arrange
  const componentPaths = [
    'src/components/Counter.svelte',
    'src/components/Card.vue',
    'apps/content/src/pages/index.astro',
    'src/components/UPPER.SVELTE',
    'src/components/UPPER.VUE',
    'src/pages/UPPER.ASTRO',
  ]

  // Act
  const defaultResults = componentPaths.map((path) => sourceExclusion(path))
  const componentResults = componentPaths.map((path) =>
    sourceExclusion(path, { includeComponents: true }),
  )

  // Assert
  assert.deepEqual(
    defaultResults,
    componentPaths.map(() => 'unsupported-extension'),
  )
  assert.deepEqual(
    componentResults,
    componentPaths.map(() => undefined),
  )
})

// Value: protects=every invalid-path, hidden-path, generated/dependency, Cargo target, sensitive-name, and lockfile exclusion applying identically to `.svelte`, `.vue`, and `.astro` when `includeComponents` is enabled; fails_when=`includeComponents: true` bypasses any security or generated-file exclusion; why_new=Cycle 0183 Part 2 (Codex plan review item 9); seam=none; no_claim=filesystem symlink checks (covered by repositorySource.test.ts)
test('sourceExclusion with includeComponents still enforces hidden, generated, Cargo target, sensitive, lockfile, and invalid-path exclusions', () => {
  // Arrange
  const cases: readonly [string, string][] = [
    ['../outside/App.svelte', 'invalid-path'],
    ['/abs/Card.vue', 'invalid-path'],
    ['.svelte-kit/generated/root.svelte', 'hidden-path'],
    ['.nuxt/components/App.vue', 'hidden-path'],
    ['.astro/Layout.astro', 'hidden-path'],
    ['.env.svelte', 'hidden-path'],
    ['src/.hidden.svelte', 'hidden-path'],
    ['node_modules/pkg/Button.vue', 'generated-or-dependency'],
    ['dist/App.svelte', 'generated-or-dependency'],
    ['target/debug/deps/Generated.astro', 'generated-or-dependency'],
    ['config/secrets/Token.svelte', 'sensitive-name'],
    ['src/credentials.vue', 'sensitive-name'],
    ['src/private-key.astro', 'sensitive-name'],
    ['src/id_rsa.svelte', 'sensitive-name'],
    ['src/app-lock.astro', 'lockfile'],
    ['assets/logo.png', 'unsupported-extension'],
  ]

  // Act
  const actual = cases.map(([path]) =>
    sourceExclusion(path, { includeComponents: true }),
  )

  // Assert
  assert.deepEqual(
    actual,
    cases.map(([, expected]) => expected),
  )
})

// Protects: a live explanation of Swift code can cite its sources, `Lock.swift` included, while Swift files named for the secrets they hold stay closed.
test('Swift files are citable sources, except those named for secrets or lying in hidden and generated folders', () => {
  // Arrange
  const paths = [
    'hud/BorderGlow.swift',
    'hud/Lock.swift',
    'App/SecretsManager.swift',
    'App/AppSecrets.swift',
    'App/awsCredentials.swift',
    '.build/checkouts/Dep.swift',
    'node_modules/pkg/ios/View.swift',
    'src/lock.ts',
  ]

  // Act
  const exclusions = paths.map((path) => [path, sourceExclusion(path)])

  // Assert
  assert.deepEqual(exclusions, [
    ['hud/BorderGlow.swift', undefined],
    ['hud/Lock.swift', undefined],
    ['App/SecretsManager.swift', undefined],
    ['App/AppSecrets.swift', 'sensitive-name'],
    ['App/awsCredentials.swift', 'sensitive-name'],
    ['.build/checkouts/Dep.swift', 'hidden-path'],
    ['node_modules/pkg/ios/View.swift', 'generated-or-dependency'],
    ['src/lock.ts', 'lockfile'],
  ])
})

// Protects: a chat reads and cites Bash scripts, `gui-lock.sh` included, and never the shell files a repository keeps its tokens in.
test('Bash files are citable sources, except those that set an environment or are named for secrets', () => {
  // Arrange
  const paths = [
    'scripts/build.sh',
    'scripts/gui-lock.sh',
    'scripts/lock.bash',
    'scripts/load-secrets-manager.sh',
    'env.sh',
    'deploy/prod.env.sh',
    'deploy/env.prod.sh',
    'deploy/env.bash',
    'scripts/deploySecrets.sh',
    'scripts/awsCredentials.sh',
  ]

  // Act
  const exclusions = paths.map((path) => [
    path,
    sourceExclusion(path, { includeShell: true }),
  ])

  // Assert
  assert.deepEqual(exclusions, [
    ['scripts/build.sh', undefined],
    ['scripts/gui-lock.sh', undefined],
    ['scripts/lock.bash', undefined],
    ['scripts/load-secrets-manager.sh', 'sensitive-name'],
    ['env.sh', 'sensitive-name'],
    ['deploy/prod.env.sh', 'sensitive-name'],
    ['deploy/env.prod.sh', 'sensitive-name'],
    ['deploy/env.bash', 'sensitive-name'],
    ['scripts/deploySecrets.sh', 'sensitive-name'],
    ['scripts/awsCredentials.sh', 'sensitive-name'],
  ])
})
