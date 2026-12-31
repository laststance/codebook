// Value: protects=every source file stays readable for the pre-gate's diff guard (1 MiB) and a part of the browser run writes no field of the run; fails_when=a file of src grows to 1 MiB, or a host of configuredBrowserRun/ gets a setter; why_new=viteSfcStops.test.ts guards configuredBrowserRun.ts alone; seam=none; no_claim=nothing about how a file is divided
import assert from 'node:assert/strict'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'

const SOURCE = resolve(__dirname, '../../src')
/** The pre-gate's diff guard cannot read a change of a file of this size or more. */
const LIMIT_BYTES = 1_048_576

/** Lists the shipped source files with their size. @example (await shippedFiles())[0] // => { path: 'activation.ts', bytes: 1200 } */
async function shippedFiles(): Promise<{ path: string; bytes: number }[]> {
  const entries = await readdir(SOURCE, {
    recursive: true,
    withFileTypes: true,
  })
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => !relative(SOURCE, path).startsWith('tests'))
      .map(async (path) => ({
        path: relative(SOURCE, path),
        bytes: (await stat(path)).size,
      })),
  )
}

test('no source file grows to 1 MiB, so the diff guard before a release can read every change', async () => {
  // Arrange
  const files = await shippedFiles()

  // Act
  const tooLarge = files.filter(({ bytes }) => bytes >= LIMIT_BYTES)

  // Assert
  assert.ok(files.length > 1_000, `${files.length} files were read`)
  assert.deepEqual(tooLarge, [])
})

test('a part of the browser run reads the run and never writes a field of it', async () => {
  // Arrange
  const folder = join(SOURCE, 'configuredBrowserRun')
  const hosts = (await readdir(folder)).filter((name) =>
    name.endsWith('Host.ts'),
  )

  // Act
  const setters = await Promise.all(
    hosts.map(async (name) =>
      (await readFile(join(folder, name), 'utf8')).match(/^ {4}set \w+\(/gm),
    ),
  )

  // Assert
  assert.deepEqual(hosts.sort(), [
    'laravelRunHost.ts',
    'pagePausesHost.ts',
    'pageResumesHost.ts',
    'pageStopsHost.ts',
    'pauseBindingHost.ts',
    'phpStopsHost.ts',
    'stopBindingHost.ts',
  ])
  assert.deepEqual(setters, [null, null, null, null, null, null, null])
})
