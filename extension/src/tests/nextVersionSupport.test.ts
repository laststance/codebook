import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { assertDevelopmentWorkspace } from '../utils/assertDevelopmentWorkspace'
import { nextLaunchArguments } from '../utils/nextLaunchArguments'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'

import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Creates a folder that holds an installed Next of the given version: its manifest and an empty executable.
 * @returns The app's folder.
 */
async function appWithNext(
  context: TestContext,
  version: string,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codebook-next-version-'))
  context.after(() => removeTestFolder(root))
  await mkdir(join(root, 'node_modules/next/dist/bin'), { recursive: true })
  await mkdir(join(root, 'app'))
  await writeFile(join(root, 'node_modules/next/dist/bin/next'), '')
  await writeFile(
    join(root, 'node_modules/next/package.json'),
    JSON.stringify({ name: 'next', version }),
  )
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      scripts: { dev: 'next dev' },
      dependencies: { next: version },
    }),
  )
  return root
}

test('a Next older than 13.5 is refused before a start and by codebook_status, with the same reason', async (context) => {
  // Arrange
  const root = await appWithNext(context, '13.4.19')
  const { signal } = new AbortController()
  // Act
  const readiness = await readRepositoryAdapterReadiness(
    root,
    process.execPath,
    signal,
  )
  const start = await assertDevelopmentWorkspace(root, signal).then(
    () => 'started',
    (error: unknown) => (error instanceof Error ? error.message : error),
  )
  // Assert
  assert.match(
    String(start),
    /^Next 13\.4\.19 is installed; Codebook runs Next 13\.5 or later\. Earlier versions lack the compiled server runtimes/,
  )
  assert.equal(readiness['next-dev-webpack'].ready, false)
  assert.deepEqual(readiness['next-dev-webpack'].missing, [start])
})

for (const version of ['13.5.1', '14.2.35', '15.5.31', '16.5.3'])
  test(`Next ${version} is ready in codebook_status and passes the check before a start`, async (context) => {
    // Arrange
    const root = await appWithNext(context, version)
    const { signal } = new AbortController()
    // Act
    const readiness = await readRepositoryAdapterReadiness(
      root,
      process.execPath,
      signal,
    )
    await assertDevelopmentWorkspace(root, signal)
    // Assert
    assert.equal(readiness['next-dev-webpack'].ready, true)
    assert.deepEqual(readiness['next-dev-webpack'].missing, [])
  })

test('only a Next that knows the --webpack option is started with it', () => {
  // Arrange
  const versions = [
    '13.5.1',
    '14.2.35',
    '15.5.31',
    '15.6.0-canary.40',
    '16.0.0',
    '17.1.0',
  ]
  // Act
  const told = versions.filter((version) =>
    nextLaunchArguments('/app/node_modules/next/dist/bin/next', 3000, {
      nextVersion: version,
    }).includes('--webpack'),
  )
  // Assert
  assert.deepEqual(told, ['15.6.0-canary.40', '16.0.0', '17.1.0'])
})

test('the lock of another next dev refuses the start in the build folder of the project, wherever its distDir puts it', async (context) => {
  // Arrange
  const root = await appWithNext(context, '16.5.3')
  const { signal } = new AbortController()
  await mkdir(join(root, 'out/web/dev'), { recursive: true })
  await writeFile(join(root, 'out/web/dev/lock'), '')
  const check = (buildFolder: string): Promise<string> =>
    assertDevelopmentWorkspace(
      root,
      signal,
      undefined,
      undefined,
      buildFolder,
    ).then(
      () => 'passed',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    )
  // Act
  const locked = await check('out/web/dev')
  const otherFolder = await check('.next/dev')
  await rm(join(root, 'out/web/dev/lock'))
  const released = await check('out/web/dev')
  // Assert
  assert.match(locked, /lock is missing or belongs to another process/)
  assert.equal(otherFolder, 'passed')
  assert.equal(released, 'passed')
})

// Value: protects=a learner whose own `next dev` was killed or closed with its terminal: Next leaves its lock and starts over it, and so does Codebook; fails_when=the file alone refuses the start, or a lock whose server runs or names none is taken for a dead one; no_claim=that Next takes the lock over (seen with Next 16.2)
test('a lock of a killed next dev refuses no start, and the lock of a running one does', async (context) => {
  // Arrange
  const root = await appWithNext(context, '16.5.3')
  await mkdir(join(root, '.next/dev'), { recursive: true })
  const lockPath = join(root, '.next/dev/lock')
  const check = (): Promise<string> =>
    assertDevelopmentWorkspace(root, new AbortController().signal).then(
      () => 'passed',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    )
  // Act: no system gives a process the first id.
  await writeFile(lockPath, '{"pid":4294967295,"port":3000}')
  const leftBehind = await check()
  await writeFile(lockPath, `{"pid":${process.pid},"port":3000}`)
  const running = await check()
  await writeFile(lockPath, '')
  const nameless = await check()
  // Assert
  assert.equal(leftBehind, 'passed')
  assert.match(running, /belongs to another process/)
  assert.match(nameless, /belongs to another process/)
})
