import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { describeRepositoryPackageManager } from '../utils/describeRepositoryPackageManager'
import { resolveRepositoryPackageManager } from '../utils/resolveRepositoryPackageManager'

const folders: string[] = []
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

/** A repository folder holding a package.json (with the given field text, if any) and empty lockfiles. */
function repository(
  packageManager: string | undefined,
  lockfiles: string[],
): string {
  const root = mkdtempSync(join(tmpdir(), 'codebook-package-manager-'))
  folders.push(root)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify(packageManager === undefined ? {} : { packageManager }),
  )
  for (const lockfile of lockfiles) writeFileSync(join(root, lockfile), '')
  return root
}

const INPUTS = {
  pathText: '/node/bin:relative:/usr/bin',
  platform: 'linux' as const,
  isProgramFile: (path: string) =>
    Promise.resolve(
      ['pnpm', 'npm', 'yarn', 'bun'].some(
        (name) => path === `/usr/bin/${name}`,
      ),
    ),
}

// protects=the packageManager field wins over a lockfile and its +hash suffix is cut from the version; fails_when=the lockfile decides or the hash stays in the version; no_claim=that the version on PATH matches
test('takes pnpm and its version from the packageManager field even beside an npm lockfile', async () => {
  // Arrange
  const root = repository('pnpm@11.23.0+sha512.abc', ['package-lock.json'])
  // Act
  const result = await resolveRepositoryPackageManager(root, INPUTS)
  // Assert
  assert.deepEqual(result, {
    ok: true,
    name: 'pnpm',
    version: '11.23.0',
    executable: '/usr/bin/pnpm',
    packsWithScripts: false,
  })
})

// protects=without the field the single lockfile decides and the version is null; fails_when=a version is invented; no_claim=none beyond protects
test('takes npm from package-lock.json when no field is declared', async () => {
  // Arrange
  const root = repository(undefined, ['package-lock.json'])
  // Act
  const result = await resolveRepositoryPackageManager(root, INPUTS)
  // Assert
  assert.deepEqual(result, {
    ok: true,
    name: 'npm',
    version: null,
    executable: '/usr/bin/npm',
    packsWithScripts: false,
  })
})

// Value: protects=a repository that uses Yarn or Bun gets that manager from the file it leaves at the root, and Yarn 2's own settings file says that its pack runs prepack; fails_when=either is refused, or Yarn 1's pack options go to Yarn 2; no_claim=what the managers do with the options
test('takes Yarn and Bun by the file each leaves at the root', async () => {
  // Arrange
  const yarnOne = repository(undefined, ['yarn.lock'])
  const yarnFour = repository(undefined, ['yarn.lock', '.yarnrc.yml'])
  const bun = repository(undefined, ['bun.lock', 'bun.lockb'])
  // Act
  const results = await Promise.all(
    [yarnOne, yarnFour, bun].map((root) =>
      resolveRepositoryPackageManager(root, INPUTS),
    ),
  )
  // Assert
  assert.deepEqual(results, [
    {
      ok: true,
      name: 'yarn',
      version: null,
      executable: '/usr/bin/yarn',
      packsWithScripts: false,
    },
    {
      ok: true,
      name: 'yarn',
      version: null,
      executable: '/usr/bin/yarn',
      packsWithScripts: true,
    },
    {
      ok: true,
      name: 'bun',
      version: null,
      executable: '/usr/bin/bun',
      packsWithScripts: false,
    },
  ])
})

// protects=a malformed field is unsupported although a lockfile lies beside it; fails_when=the manager is guessed; no_claim=none beyond protects
test('refuses a malformed packageManager field as unsupported', async () => {
  // Arrange
  const malformed = repository('pnpm', ['pnpm-lock.yaml'])
  // Act
  const result = await resolveRepositoryPackageManager(malformed, INPUTS)
  // Assert
  assert.deepEqual(result, {
    ok: false,
    reason: 'package-manager-unsupported',
    packageManager: 'pnpm',
  })
})

// Value: protects=a library that keeps no lockfile builds with npm, which comes with Node, the files of two managers decide nothing, and a relative PATH entry is never searched; fails_when=a repository without a lockfile is refused, a manager is guessed from two, or a program in the project folder is taken; no_claim=Windows names
test('takes npm without any lockfile, refuses the files of two managers and never searches a relative PATH entry', async () => {
  // Arrange
  const none = repository(undefined, [])
  const two = repository(undefined, ['pnpm-lock.yaml', 'yarn.lock'])
  const pnpm = repository('pnpm@11.0.0', [])
  mkdirSync(join(pnpm, 'relative'))
  // A runnable pnpm sits at the relative entry, which the current folder (the project) would resolve.
  writeFileSync(join(pnpm, 'relative', 'pnpm'), '')
  // Act
  const noneResult = await resolveRepositoryPackageManager(none, INPUTS)
  const twoResult = await resolveRepositoryPackageManager(two, INPUTS)
  const missing = await resolveRepositoryPackageManager(pnpm, {
    pathText: 'relative',
    platform: 'linux',
    isProgramFile: (path) => Promise.resolve(existsSync(join(pnpm, path))),
  })
  // Assert
  assert.deepEqual(noneResult, {
    ok: true,
    name: 'npm',
    version: null,
    executable: '/usr/bin/npm',
    packsWithScripts: false,
  })
  assert.deepEqual(twoResult, {
    ok: false,
    reason: 'package-manager-unknown',
    packageManager: 'pnpm-lock.yaml, yarn.lock',
  })
  assert.deepEqual(missing, {
    ok: false,
    reason: 'package-manager-missing',
    packageManager: 'pnpm',
  })
})

// protects=a packageManager field that is not text (an object whose toString is null) is unsupported and named by its type, never converted to text; fails_when=the resolver throws on it or quotes it; no_claim=other non-text values beyond protects
test('refuses a packageManager field that is an object as unsupported without throwing', async () => {
  // Arrange
  const root = mkdtempSync(join(tmpdir(), 'codebook-package-manager-'))
  folders.push(root)
  writeFileSync(
    join(root, 'package.json'),
    '{"packageManager":{"toString":null}}',
  )
  // Act
  const result = await resolveRepositoryPackageManager(root, INPUTS)
  // Assert
  assert.deepEqual(result, {
    ok: false,
    reason: 'package-manager-unsupported',
    packageManager: 'object',
  })
})

// protects=a hostile packageManager field is cut to 200 characters with control characters removed before it reaches codebook_status and error details; fails_when=the raw field text is quoted whole, or an escape or newline reaches a message; no_claim=that the field is otherwise valid
test('caps the quoted packageManager field at 200 characters and strips control characters', async () => {
  // Arrange
  const hostile = repository(`evil\u001b[31m\n${'x'.repeat(400)}`, [])
  // Act
  const resolved = await resolveRepositoryPackageManager(hostile, INPUTS)
  const described = await describeRepositoryPackageManager(hostile, undefined)
  // Assert
  const expected = `evil[31m${'x'.repeat(192)}`
  assert.deepEqual(resolved, {
    ok: false,
    reason: 'package-manager-unsupported',
    packageManager: expected,
  })
  assert.deepEqual(described, {
    found: false,
    reason: 'unsupported',
    packageManager: expected,
  })
})
