import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Cdp } from '../runtimeSupport/cdp'
import { verifyNodeTestInspectorOwnership } from '../utils/verifyNodeTestInspectorOwnership'

import { removeTestFolder } from './utils/removeTestFolder'
import { standInForPs } from './utils/standInForPs'

/**
 * Builds an Inspector that answers the identity evaluation with this test process's id and a working folder, while the group check stays the real one; the ownership tests call it without launching a Node test.
 * @param workingFolder - The folder the Inspector's process answers it runs in: this test process's current folder unless a test names another.
 * @returns A connected {@link Cdp} over a socket of the test's own.
 * @example const inspector = inspectorOfThisProcess() // Runtime.evaluate answers { pid: process.pid, cwd: process.cwd() }
 */
function inspectorOfThisProcess(workingFolder = process.cwd()): Cdp {
  class Socket extends EventTarget {
    send(message: string): void {
      const request = JSON.parse(message)
      assert.equal(request.method, 'Runtime.evaluate')
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            id: request.id,
            result: {
              result: {
                type: 'object',
                value: { pid: process.pid, cwd: workingFolder },
              },
            },
          }),
        }),
      )
    }
    close(): void {
      this.dispatchEvent(new Event('close'))
    }
  }
  return new Cdp(new Socket(), () => undefined)
}

// Value: protects=the process group check that binds a Vitest worker Inspector to the owned test launch: it asks the system's ps at /bin/ps or /usr/bin/ps, never a ps the search path names; fails_when=the check starts the bare `ps`, so with an empty or relative PATH entry and the opened project as the editor's current folder a cloned repository's own ps answers the group and a foreign Inspector gains debugger control; why_new=RT2; seam=`ps` itself, a stand-in of the test that is the whole search path and answers a foreign group, and an Inspector of the test's own; no_claim=a system whose /bin/ps and /usr/bin/ps are both missing
test(
  'a ps in the search path cannot vouch for a foreign process group of a Node test Inspector',
  { skip: process.platform === 'win32' && 'the stand-in for ps needs /bin/sh' },
  async (context) => {
    // Arrange: the real group is read before the stand-in takes the search path; the stand-in answers the group one above it.
    const processGroup = Number(
      execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
        encoding: 'utf8',
      }).trim(),
    )
    const foreignGroup = processGroup + 1
    await standInForPs(context, `process.stdout.write('${foreignGroup}\\n')`)
    const inspector = inspectorOfThisProcess()
    // Act / Assert
    await assert.rejects(
      verifyNodeTestInspectorOwnership(
        inspector,
        process.cwd(),
        foreignGroup,
        new AbortController().signal,
        () => undefined,
      ),
      /different process group/,
    )
    inspector.close()
  },
)

// Value: protects=the Node test Inspector of the owned launch still passes the group check once ps is started by its absolute path; fails_when=the check names a path where no ps lies or reads the system's answer wrongly, so every owned Node test is refused debugger control; why_new=RT2; seam=an Inspector of the test's own; no_claim=macOS, where /bin/ps is not observed on this machine
test('a Node test Inspector of the owned process group passes the check of the system’s ps', async () => {
  // Arrange
  const processGroup = Number(
    execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
      encoding: 'utf8',
    }).trim(),
  )
  const inspector = inspectorOfThisProcess()
  // Act
  const identity = await verifyNodeTestInspectorOwnership(
    inspector,
    process.cwd(),
    processGroup,
    new AbortController().signal,
    () => undefined,
  )
  // Assert
  assert.equal(identity.pid, process.pid)
  assert.equal(identity.processGroup, processGroup)
  inspector.close()
})

// Value: protects=the folder refusal of an Inspector whose process is in the owned process group carries the real folder that process runs in, so a binding that has no entry pause to hold the process (a Bun test) can end at once naming that folder; fails_when=the refusal carries no folder (the binding can then only ask again until its budget passed), carries the folder as reported instead of by its real path, or no longer reads as the refusal of a different repository that the other bindings ask again on; why_new=p1 red team: the check's folder refusal carried nothing a binding could tell from a failed read; final-range crf#34: the reported folder is spelled with a trailing `/.`, so the real-path check holds where tmpdir() is already canonical; Issue 398 Task 13: the expected folder was read after the check had started, so under load a refusal that came first failed the test as an unhandled rejection; seam=none; no_claim=a real Bun test process (the Bun run's harness reads one through this check)
test('an Inspector of the owned process group that runs in another folder is refused with the real folder it runs in', async (context) => {
  // Arrange
  const processGroup = Number(
    execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
      encoding: 'utf8',
    }).trim(),
  )
  const otherFolder = await mkdtemp(
    join(tmpdir(), 'codebook-inspector-folder-'),
  )
  context.after(() => removeTestFolder(otherFolder))
  // Read before the check starts: an await between the check's promise and assert.rejects leaves a fast refusal without a handler, which node:test fails as an unhandled rejection.
  const otherFolderRealPath = await realpath(otherFolder)
  // Reported with a trailing `/.` (no join, which would drop it): a spelling that is never the real path, also where tmpdir() is canonical.
  const inspector = inspectorOfThisProcess(`${otherFolder}/.`)
  // Act / Assert
  await assert.rejects(
    verifyNodeTestInspectorOwnership(
      inspector,
      process.cwd(),
      processGroup,
      new AbortController().signal,
      () => undefined,
    ),
    {
      message: 'Node test Inspector belongs to a different repository.',
      workingFolder: otherFolderRealPath,
    },
  )
  inspector.close()
})

// Value: protects=only a process of the owned process group is refused by its folder: an Inspector of another group whose folder differs too is refused as another process group and carries no folder, so a binding never ends a run on what a process it does not own answers; fails_when=the folder is compared before the process group, so a foreign process's folder reads as the owned test having moved; why_new=p1 red team: the check compared the folder first; seam=none; no_claim=the group of a real Bun test process
test('an Inspector of another process group that runs in another folder too is refused as another process group', async (context) => {
  // Arrange
  const processGroup = Number(
    execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
      encoding: 'utf8',
    }).trim(),
  )
  const otherFolder = await mkdtemp(
    join(tmpdir(), 'codebook-inspector-folder-'),
  )
  context.after(() => removeTestFolder(otherFolder))
  const inspector = inspectorOfThisProcess(otherFolder)
  // Act
  const refusal: unknown = await verifyNodeTestInspectorOwnership(
    inspector,
    process.cwd(),
    processGroup + 1,
    new AbortController().signal,
    () => undefined,
  ).then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.ok(refusal instanceof Error)
  assert.equal(
    refusal.message,
    'Node test Inspector belongs to a different process group.',
  )
  assert.equal(Reflect.get(refusal, 'workingFolder'), undefined)
  inspector.close()
})
