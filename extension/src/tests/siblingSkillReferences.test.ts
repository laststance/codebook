import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fileSystem from 'node:fs/promises'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import * as constants from '../constants'
import type * as CursorSkillModule from '../cursorSkillDeployment'
import {
  deployAntigravitySkill,
  deployClaudeSkill,
  deployCursorSkill,
  deployDevinSkill,
  removeManagedAntigravitySkill,
  removeManagedClaudeSkill,
  removeManagedCursorSkill,
  removeManagedDevinSkill,
  SKILL_REFERENCE_MAX_BYTES,
  verifiedManagedSkillWikiDocumentPaths,
  verifyManagedClaudeSkill,
  verifyManagedCursorSkill,
  type SkillDeploymentOptions,
} from '../cursorSkillDeployment'
import { dropSecondNameOfOneFile } from '../utils/dropSecondNameOfOneFile'
import { isWikiUpdateSign } from '../utils/isWikiUpdateSign'
import {
  cleanOwnedStageFile,
  removePartialPublication,
  unlinkOwnedViaQuarantine,
} from '../utils/skillReferenceHelpers'
import {
  parsePendingSkillV2,
  REFERENCES_RECEIPT_FILENAME,
  serializedRecordBytes,
  SKILL_ENTRY_RELATIVE_PATH,
  type PendingRemovalV2,
  type PendingSkillV2,
  type SkillReferencesReceipt,
} from '../utils/skillReferenceRecords'
import { thrownMessage } from '../utils/thrownMessage'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const PUBLISHER_MARKER = '{{CODEBOOK_PUBLISHER_PATH}}'
const INITIAL_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.1.5"\n---\n\nUse codebook_status first. Publish with node ${PUBLISHER_MARKER}.\n`
const NEXT_SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.1.6"\n---\n\nUse current state first. Publish with node ${PUBLISHER_MARKER}.\n`
const REFERENCE_FILES = [
  'references/browser-and-server-runs.md',
  'references/test-extension-script-runs.md',
  'references/deepwiki.md',
  'references/explainer-patterns.md',
  'references/explainer-models.md',
  'references/explainer-recorded.md',
] as const
const POSIX_ONLY = { skip: process.platform === 'win32' }

/** Returns the lowercase SHA-256 hex digest of a buffer or UTF-8 string. */
function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

/** Creates an isolated extension, storage, and home fixture for sibling-reference lifecycle tests. */
async function createFixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'codebook-sibling-refs-'))
  context.after(() => removeTestFolder(root))
  const extensionPath = join(root, 'extension')
  const storageRoot = join(root, 'storage')
  const homeRoot = join(root, 'home')
  const sourceDirectory = join(extensionPath, 'skills', 'codebook')
  const publisherPath = join(sourceDirectory, 'publish-wiki.mjs')
  await mkdir(sourceDirectory, { recursive: true })
  await mkdir(storageRoot, { recursive: true })
  await mkdir(homeRoot, { recursive: true })
  await writeFile(join(sourceDirectory, 'SKILL.md'), INITIAL_SKILL, 'utf8')
  await writeFile(publisherPath, '// wiki publisher\n', 'utf8')
  await writeSkillReferences(sourceDirectory)
  return {
    root,
    extensionPath,
    storageRoot,
    homeRoot,
    sourceDirectory,
    sourcePath: join(sourceDirectory, 'SKILL.md'),
    publisherPath,
    cursorSkillDir: join(homeRoot, '.cursor', 'skills', 'codebook'),
    cursorTargetPath: join(
      homeRoot,
      '.cursor',
      'skills',
      'codebook',
      'SKILL.md',
    ),
    cursorStorageDir: join(storageRoot, 'cursor-skill'),
    claudeSkillDir: join(homeRoot, '.claude', 'skills', 'codebook'),
    claudeTargetPath: join(
      homeRoot,
      '.claude',
      'skills',
      'codebook',
      'SKILL.md',
    ),
    initialCopy: INITIAL_SKILL.replaceAll(PUBLISHER_MARKER, publisherPath),
    nextCopy: NEXT_SKILL.replaceAll(PUBLISHER_MARKER, publisherPath),
  }
}

/** Loads compiled `cursorSkillDeployment.js` (and sibling transaction modules in the same context) with optional filesystem/constants mocks. */
async function loadSkillDeployment(overrides: {
  fs?: Partial<typeof fileSystem>
  constants?: Record<string, unknown>
}): Promise<typeof CursorSkillModule> {
  const mocks: Record<string, unknown> = {}
  const sameContext: Record<string, string> = {}
  if (overrides.fs)
    mocks['node:fs/promises'] = { ...fileSystem, ...overrides.fs }
  if (overrides.constants) {
    const mergedConstants = { ...constants, ...overrides.constants }
    mocks['./constants'] = mergedConstants
    mocks['../constants'] = mergedConstants
  }
  if (overrides.fs || overrides.constants) {
    const setupPath = resolve(__dirname, '../utils/skillReferenceSetup.js')
    const removalPath = resolve(__dirname, '../utils/skillReferenceRemoval.js')
    const helpersPath = resolve(__dirname, '../utils/skillReferenceHelpers.js')
    const atomicWritePath = resolve(__dirname, '../utils/atomicPrivateWrite.js')
    const atomicBytesPath = resolve(__dirname, '../utils/atomicPrivateBytes.js')
    const openNoFollowPath = resolve(
      __dirname,
      '../utils/openWithoutFollowing.js',
    )
    sameContext['./utils/skillReferenceSetup'] = setupPath
    sameContext['./utils/skillReferenceRemoval'] = removalPath
    sameContext['./utils/skillReferenceHelpers'] = helpersPath
    sameContext['./skillReferenceHelpers'] = helpersPath
    sameContext['./utils/atomicPrivateWrite'] = atomicWritePath
    sameContext['./atomicPrivateWrite'] = atomicWritePath
    sameContext['./atomicPrivateBytes'] = atomicBytesPath
    sameContext['./utils/openWithoutFollowing'] = openNoFollowPath
    sameContext['./openWithoutFollowing'] = openNoFollowPath
  }
  return loadModule<typeof CursorSkillModule>(
    resolve(__dirname, '../cursorSkillDeployment.js'),
    mocks,
    {},
    sameContext,
  )
}

/** Creates an fs mock that simulates an abrupt SIGKILL crash once any trigger fires, refusing every subsequent fs call in that process so no in-process rollback runs and the exact crash state remains on disk for recovery. */
function crashableFs(triggers: {
  onLink?: (existingPath: string, newPath: string) => boolean
  onRename?: (oldPath: string, newPath: string) => boolean
  onUnlink?: (target: string) => boolean
}): Partial<typeof fileSystem> {
  let dead = false
  const crashError = () => new Error('SIMULATED_SIGKILL')
  const guard = (): void => {
    if (dead) throw crashError()
  }
  const lstatMock: typeof fileSystem.lstat = ((
    target: Parameters<typeof fileSystem.lstat>[0],
    options?: Parameters<typeof fileSystem.lstat>[1],
  ) => {
    guard()
    return fileSystem.lstat(target, options)
  }) as typeof fileSystem.lstat
  const mkdirMock: typeof fileSystem.mkdir = ((
    target: Parameters<typeof fileSystem.mkdir>[0],
    options?: Parameters<typeof fileSystem.mkdir>[1],
  ) => {
    guard()
    return fileSystem.mkdir(target, options)
  }) as typeof fileSystem.mkdir
  return {
    async link(existingPath, newPath): Promise<void> {
      guard()
      if (triggers.onLink?.(String(existingPath), String(newPath))) {
        dead = true
        throw crashError()
      }
      return fileSystem.link(existingPath, newPath)
    },
    async rename(oldPath, newPath): Promise<void> {
      guard()
      if (triggers.onRename?.(String(oldPath), String(newPath))) {
        dead = true
        throw crashError()
      }
      return fileSystem.rename(oldPath, newPath)
    },
    async unlink(target): Promise<void> {
      guard()
      if (triggers.onUnlink?.(String(target))) {
        dead = true
        throw crashError()
      }
      return fileSystem.unlink(target)
    },
    lstat: lstatMock,
    async rmdir(target): Promise<void> {
      guard()
      return fileSystem.rmdir(target)
    },
    mkdir: mkdirMock,
    async open(target, flags, mode) {
      guard()
      return fileSystem.open(target, flags, mode)
    },
  }
}

/** Builds a POSIX path with an exact byte length using segments no longer than 254 bytes. */
function syntheticPathOfBytes(prefix: string, targetBytes: number): string {
  let result = prefix
  while (targetBytes - Buffer.byteLength(result) > 256)
    result = `${result}/${'d'.repeat(254)}`
  const remaining = targetBytes - Buffer.byteLength(result) - 1
  return `${result}/${'e'.repeat(remaining)}`
}

// Value: protects=all four managed user-skill hosts (Claude Code, Cursor, Devin Desktop, Antigravity) deploy byte-exact sibling references alongside SKILL.md with a separate references-receipt.json and clean up every managed file on removal while keeping unrelated user files; fails_when=any host misses sibling references, mutates reference bytes, or deletes an unrelated user file; why_new=Cycle 0189 (#476); seam=real filesystem across all 4 host entrypoints
test('all four managed user-skill hosts deploy byte-exact sibling references with matching transactionId receipts and preserve unrelated files on removal', async (context) => {
  // Arrange
  const paths = await createFixture(context)
  const hosts = [
    {
      name: 'claude',
      skillDir: join(paths.homeRoot, '.claude', 'skills', 'codebook'),
      storageDir: join(paths.storageRoot, 'claude-skill'),
      deploy: () =>
        deployClaudeSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        ),
      remove: () => removeManagedClaudeSkill(paths.storageRoot, paths.homeRoot),
    },
    {
      name: 'cursor',
      skillDir: join(paths.homeRoot, '.cursor', 'skills', 'codebook'),
      storageDir: join(paths.storageRoot, 'cursor-skill'),
      deploy: () =>
        deployCursorSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        ),
      remove: () => removeManagedCursorSkill(paths.storageRoot, paths.homeRoot),
    },
    {
      name: 'devin',
      skillDir: join(paths.homeRoot, '.config', 'devin', 'skills', 'codebook'),
      storageDir: join(paths.storageRoot, 'devin-skill'),
      deploy: () =>
        deployDevinSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        ),
      remove: () => removeManagedDevinSkill(paths.storageRoot, paths.homeRoot),
    },
    {
      name: 'antigravity',
      skillDir: join(paths.homeRoot, '.gemini', 'config', 'skills', 'codebook'),
      storageDir: join(paths.storageRoot, 'antigravity-skill'),
      deploy: () =>
        deployAntigravitySkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        ),
      remove: () =>
        removeManagedAntigravitySkill(paths.storageRoot, paths.homeRoot),
    },
  ] as const

  for (const host of hosts) {
    // Act: install
    const installed = await host.deploy()
    assert.equal(installed.status, 'installed', `${host.name} should install`)

    // Assert: SKILL.md and all 3 references match packaged bytes exactly and share transactionId
    assert.equal(
      await readFile(join(host.skillDir, 'SKILL.md'), 'utf8'),
      paths.initialCopy,
    )
    for (const rel of REFERENCE_FILES) {
      const packaged = await readFile(join(paths.sourceDirectory, rel))
      const deployed = await readFile(join(host.skillDir, rel))
      assert.deepEqual(
        deployed,
        packaged,
        `${host.name} ${rel} must be byte-identical to VSIX`,
      )
    }
    const receipt = JSON.parse(
      await readFile(join(host.storageDir, 'receipt.json'), 'utf8'),
    )
    const refsReceipt = JSON.parse(
      await readFile(
        join(host.storageDir, REFERENCES_RECEIPT_FILENAME),
        'utf8',
      ),
    )
    assert.equal(receipt.schemaVersion, 1)
    assert.equal(refsReceipt.schemaVersion, 1)
    assert.equal(refsReceipt.installed, true)
    assert.equal(refsReceipt.transactionId, receipt.transactionId)
    assert.deepEqual(
      refsReceipt.files.map((entry: { path: string }) => entry.path),
      [...REFERENCE_FILES],
    )

    // Act: place an unrelated user note inside references/, then remove managed skill
    const userNotePath = join(host.skillDir, 'references', 'user-note.md')
    await writeFile(userNotePath, 'keep my personal note\n', 'utf8')
    const removed = await host.remove()

    // Assert: managed files removed, unrelated user note preserved
    assert.equal(removed.status, 'removed', `${host.name} should remove`)
    await assert.rejects(lstat(join(host.skillDir, 'SKILL.md')), {
      code: 'ENOENT',
    })
    for (const rel of REFERENCE_FILES) {
      await assert.rejects(lstat(join(host.skillDir, rel)), { code: 'ENOENT' })
    }
    assert.equal(
      await readFile(userNotePath, 'utf8'),
      'keep my personal note\n',
    )
    await unlink(userNotePath)
  }
})

// Value: protects=0.2.187 legacy upgrades and sequential 0.2.187 downgrade/removal interoperability; fails_when=upgrading from a SKILL.md-only 0.2.187 receipt fails, or a sequential 0.2.187 removal rewriting receipt.json strips reference ownership and blocks 0.2.188 removal or re-setup; why_new=Cycle 0189 Codex [P1] #1 and #2; seam=real filesystem with 0.2.187-shape receipts and schemaVersion 1/2 journals
test('upgrades a 0.2.187 SKILL.md-only receipt and preserves reference ownership across a sequential 0.2.187 downgrade removal', async (context) => {
  // Arrange: simulate an existing 0.2.187 installation (SKILL.md only, no references/, no references-receipt.json)
  const paths = await createFixture(context)
  await mkdir(paths.cursorSkillDir, { recursive: true })
  await writeFile(paths.cursorTargetPath, paths.initialCopy, 'utf8')
  const legacyStat = await lstat(paths.cursorTargetPath, { bigint: true })
  await mkdir(paths.cursorStorageDir, { recursive: true })
  await writeFile(
    join(paths.cursorStorageDir, 'receipt.json'),
    JSON.stringify({
      schemaVersion: 1,
      targetPath: paths.cursorTargetPath,
      skillSha256: sha256(paths.initialCopy),
      skillVersion: '1.1.4',
      extensionVersion: '0.2.187',
      installed: true,
      device: legacyStat.dev.toString(),
      inode: legacyStat.ino.toString(),
      publisherPath: paths.publisherPath,
      referencePaths: [...REFERENCE_FILES],
      referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    }),
    'utf8',
  )

  // Act 1: 0.2.188 setup upgrades legacy SKILL.md-only install to include sibling references
  const upgraded = await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  assert.equal(upgraded.status, 'updated')
  for (const rel of REFERENCE_FILES) {
    assert.deepEqual(
      await readFile(join(paths.cursorSkillDir, rel)),
      await readFile(join(paths.sourceDirectory, rel)),
    )
  }

  // Act 2: simulate sequential 0.2.187 removal (unlinks SKILL.md, rewrites receipt.json with installed:false and drops transactionId, leaving references/*.md + references-receipt.json)
  await unlink(paths.cursorTargetPath)
  const currentReceipt = JSON.parse(
    await readFile(join(paths.cursorStorageDir, 'receipt.json'), 'utf8'),
  )
  const downgradedReceipt = { ...currentReceipt, installed: false }
  delete downgradedReceipt.transactionId
  await writeFile(
    join(paths.cursorStorageDir, 'receipt.json'),
    JSON.stringify(downgradedReceipt),
    'utf8',
  )

  // Assert 2a: 0.2.188 removal still owns the lingering references and removes all three + empty folders
  const cleanedUp = await removeManagedCursorSkill(
    paths.storageRoot,
    paths.homeRoot,
  )
  assert.equal(cleanedUp.status, 'removed')
  await assert.rejects(lstat(paths.cursorSkillDir), { code: 'ENOENT' })

  // Act 3: reinstall, simulate 0.2.187 removal again, then run 0.2.188 setup (restoration)
  assert.equal(
    (
      await deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      )
    ).status,
    'restored',
  )
  await unlink(paths.cursorTargetPath)
  const secondReceipt = JSON.parse(
    await readFile(join(paths.cursorStorageDir, 'receipt.json'), 'utf8'),
  )
  const secondDowngraded = { ...secondReceipt, installed: false }
  delete secondDowngraded.transactionId
  await writeFile(
    join(paths.cursorStorageDir, 'receipt.json'),
    JSON.stringify(secondDowngraded),
    'utf8',
  )
  const restored = await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )

  // Assert 3: 0.2.188 restores SKILL.md cleanly while keeping owned references
  assert.equal(restored.status, 'restored')
  assert.equal(
    await readFile(paths.cursorTargetPath, 'utf8'),
    paths.initialCopy,
  )
  for (const rel of REFERENCE_FILES) {
    assert.deepEqual(
      await readFile(join(paths.cursorSkillDir, rel)),
      await readFile(join(paths.sourceDirectory, rel)),
    )
  }
})

// Value: protects=crash recovery across every multi-file setup boundary (after directory creation, after partial displacement, after 1 of 3 references published, after all 3 references before SKILL.md, after all 4 files before receipt commit, and between references-receipt.json and receipt.json commit); fails_when=recovery deletes stages before rollback, leaves unowned nonempty codebook/references/, or fails to converge; why_new=Cycle 0189 Codex [P1] #2, #3, #4 and [P2] #5; seam=loadModule injecting deterministic interruptions at each transaction step
test('recovers cleanly from process crashes at every multi-file setup boundary and confirms schemaVersion 2 journal format', async (context) => {
  // Case A: fresh-install SIGKILL crash right after creating codebook/references/ (before any link)
  {
    const paths = await createFixture(context)
    const mod = await loadSkillDeployment({
      fs: crashableFs({
        onLink: () => true,
      }),
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    // Verify schemaVersion 2 journal exists on disk (0.2.187 strictly rejects schemaVersion !== 1)
    const pendingRaw = JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'pending.json'), 'utf8'),
    )
    assert.equal(pendingRaw.schemaVersion, 2)
    assert.equal(pendingRaw.createdSkillDir, true)
    assert.equal(pendingRaw.createdReferencesDir, true)

    // Recovery + fresh setup succeeds cleanly with zero leftover stages or pending.json
    const recovered = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(recovered.status, 'installed')
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
      code: 'ENOENT',
    })
  }

  // Case B: update SIGKILL crash after publishing 1 of 3 references (references publish before SKILL.md!)
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const originalDeepwiki = await readFile(
      join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
      'utf8',
    )
    await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      '# Updated DeepWiki guide\n',
      'utf8',
    )
    await writeFile(
      join(paths.sourceDirectory, 'references', 'browser-and-server-runs.md'),
      '# Updated browser runs\n',
      'utf8',
    )

    const publishedOrder: string[] = []
    let publishLinkCalls = 0
    const mod = await loadSkillDeployment({
      fs: crashableFs({
        onLink: (_existing, newPath) => {
          if (!newPath.startsWith(paths.cursorSkillDir)) return false
          publishedOrder.push(basename(newPath))
          publishLinkCalls += 1
          return publishLinkCalls === 2
        },
      }),
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    // First link inside codebook/ must be a reference file, never SKILL.md!
    assert.notEqual(publishedOrder[0], 'SKILL.md')
    assert.equal(
      JSON.parse(
        await readFile(join(paths.cursorStorageDir, 'pending.json'), 'utf8'),
      ).schemaVersion,
      2,
    )

    // Reconnect recovers the interrupted transaction back to prior state, then applies the update cleanly!
    const verified = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(verified.status, 'updated')
    assert.equal(await readFile(paths.cursorTargetPath, 'utf8'), paths.nextCopy)
    assert.equal(
      await readFile(
        join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
        'utf8',
      ),
      '# Updated DeepWiki guide\n',
    )
    assert.notEqual(originalDeepwiki, '# Updated DeepWiki guide\n')
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
      code: 'ENOENT',
    })
  }

  // Case C: update SIGKILL crash after all 3 references published, right before SKILL.md is published
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
    await writeFile(
      join(paths.sourceDirectory, 'references', 'browser-and-server-runs.md'),
      '# Updated browser v2\n',
      'utf8',
    )
    await writeFile(
      join(
        paths.sourceDirectory,
        'references',
        'test-extension-script-runs.md',
      ),
      '# Updated test v2\n',
      'utf8',
    )
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      '# Updated deepwiki v2\n',
      'utf8',
    )

    const mod = await loadSkillDeployment({
      fs: crashableFs({
        onLink: (_existing, newPath) => newPath === paths.cursorTargetPath,
      }),
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )

    // Roll back by reverting source files to initial and verifying recovery restored prior installation
    await writeFile(paths.sourcePath, INITIAL_SKILL, 'utf8')
    await writeSkillReferences(paths.sourceDirectory)
    const verified = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(verified.status, 'current')
    assert.equal(
      await readFile(paths.cursorTargetPath, 'utf8'),
      paths.initialCopy,
    )
    assert.deepEqual(
      await readFile(join(paths.cursorSkillDir, 'references', 'deepwiki.md')),
      await readFile(join(paths.sourceDirectory, 'references', 'deepwiki.md')),
    )
  }

  // Case D: crash right between writing references-receipt.json and receipt.json
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const oldReceipt = JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'receipt.json'), 'utf8'),
    )
    await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      '# Committed deepwiki\n',
      'utf8',
    )

    let failedReceiptRename = false
    const mod = await loadSkillDeployment({
      fs: {
        async rename(oldPath, newPath) {
          if (
            !failedReceiptRename &&
            basename(String(newPath)) === 'receipt.json'
          ) {
            failedReceiptRename = true
            throw Object.assign(
              new Error('crash between references-receipt and receipt'),
              { code: 'EIO' },
            )
          }
          return fileSystem.rename(oldPath, newPath)
        },
      },
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /crash between references-receipt and receipt/,
    )
    // Verify references-receipt.json already advanced while receipt.json still holds old transactionId
    const midRefs = JSON.parse(
      await readFile(
        join(paths.cursorStorageDir, REFERENCES_RECEIPT_FILENAME),
        'utf8',
      ),
    )
    const midSkill = JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'receipt.json'), 'utf8'),
    )
    assert.notEqual(midRefs.transactionId, oldReceipt.transactionId)
    assert.equal(midSkill.transactionId, oldReceipt.transactionId)

    // Recovery finishes receipt.json commit, retires displacements, and leaves installation current!
    const finished = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(finished.status, 'current')
    const finalSkill = JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'receipt.json'), 'utf8'),
    )
    assert.equal(finalSkill.transactionId, midRefs.transactionId)
    assert.equal(await readFile(paths.cursorTargetPath, 'utf8'), paths.nextCopy)
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
      code: 'ENOENT',
    })
  }
})

// Value: protects=durable commit boundary via transactionId when a learner edits SKILL.md or a reference after receipt commit but before pending.json cleanup; fails_when=recovery mistakes post-commit learner edits for an incomplete publication and rolls back or overwrites them; why_new=Cycle 0189 Codex [P1] #4; seam=real filesystem with simulated post-commit crash before pending.json unlink
test('preserves post-commit learner edits when recovery finishes cleanup of a committed transaction', async (context) => {
  // Arrange: install, then crash during post-commit cleanup right before unlinking pending.json
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
  await writeFile(
    join(paths.sourceDirectory, 'references', 'deepwiki.md'),
    '# New packaged deepwiki\n',
    'utf8',
  )

  const mod = await loadSkillDeployment({
    fs: {
      async unlink(target) {
        if (basename(String(target)) === 'pending.json')
          throw Object.assign(new Error('crash right before pending unlink'), {
            code: 'EIO',
          })
        return fileSystem.unlink(target)
      },
    },
  })
  await assert.rejects(
    mod.deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    ),
    /crash right before pending unlink/,
  )

  // Act: learner edits references/deepwiki.md after receipts committed while pending.json is still on disk
  const learnerEdit = '# Learner custom DeepWiki additions\n'
  const deployedDeepwikiPath = join(
    paths.cursorSkillDir,
    'references',
    'deepwiki.md',
  )
  await writeFile(deployedDeepwikiPath, learnerEdit, 'utf8')

  // Next setup runs recovery first -> finishes cleanup ONLY, then refuses to overwrite learner's edit!
  const refusal = await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  ).then(
    () => 'unexpected-success',
    (error: unknown) => thrownMessage(error),
  )

  // Assert: pending.json was cleaned up, no stages remain, and learner's edit is untouched!
  assert.match(refusal, /edited/i)
  assert.equal(await readFile(deployedDeepwikiPath, 'utf8'), learnerEdit)
  await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
    code: 'ENOENT',
  })
  const tempFiles = (
    await readdir(join(paths.homeRoot, '.cursor', 'skills'))
  ).filter((name) => name.startsWith('.codebook-'))
  assert.deepEqual(tempFiles, [])
})

// Value: protects=multi-file removal crash recovery before and after receipt commit; fails_when=a crash mid-removal leaves half-displaced files stranded or skips retiring displacements after receipt commit; why_new=Cycle 0189 Codex [P1] #2 and #4; seam=loadModule interrupting removal at displacement and post-commit cleanup
test('recovers interrupted multi-file removal before and after commit and writes schemaVersion 2 removal.json', async (context) => {
  // Case A: crash after displacing 2 of 4 files (before committing installed:false receipts)
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    let displacements = 0
    const mod = await loadSkillDeployment({
      fs: crashableFs({
        onRename: (_oldPath, newPath) => {
          if (!basename(newPath).startsWith('.codebook-displaced-'))
            return false
          displacements += 1
          return displacements === 3
        },
      }),
    })
    await assert.rejects(
      mod.removeManagedCursorSkill(paths.storageRoot, paths.homeRoot),
      /SIMULATED_SIGKILL/,
    )
    assert.equal(
      JSON.parse(
        await readFile(join(paths.cursorStorageDir, 'removal.json'), 'utf8'),
      ).schemaVersion,
      2,
    )

    // Reconnect recovers the interrupted uncommitted removal -> restores all 4 files intact!
    const verified = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(verified.status, 'current')
    assert.equal(
      await readFile(paths.cursorTargetPath, 'utf8'),
      paths.initialCopy,
    )
    for (const rel of REFERENCE_FILES) {
      assert.deepEqual(
        await readFile(join(paths.cursorSkillDir, rel)),
        await readFile(join(paths.sourceDirectory, rel)),
      )
    }
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'removal.json')), {
      code: 'ENOENT',
    })
  }

  // Case B: crash after committing removal receipts, before unlinking removal.json
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const mod = await loadSkillDeployment({
      fs: {
        async unlink(target) {
          if (basename(String(target)) === 'removal.json')
            throw Object.assign(
              new Error('crash right before removal.json unlink'),
              { code: 'EIO' },
            )
          return fileSystem.unlink(target)
        },
      },
    })
    await assert.rejects(
      mod.removeManagedCursorSkill(paths.storageRoot, paths.homeRoot),
      /crash right before removal\.json unlink/,
    )
    const retry = await removeManagedCursorSkill(
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(retry.status, 'removed')
    const secondRetry = await removeManagedCursorSkill(
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(secondRetry.status, 'already-removed')
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'removal.json')), {
      code: 'ENOENT',
    })
    await assert.rejects(lstat(paths.cursorSkillDir), { code: 'ENOENT' })
  }
})

// Value: protects=missing SKILL.md with all three references still present on disk; fails_when=removal takes the missing-SKILL shortcut and orphans all three references, or setup fails to restore SKILL.md while keeping owned references; why_new=Cycle 0189 Codex [P2] #2; seam=real filesystem
test('removes all three references when SKILL.md is already missing and restores SKILL.md while keeping intact references', async (context) => {
  // Arrange
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  await unlink(paths.cursorTargetPath)

  // Act 1: removal removes all 3 remaining references and empty directories
  const removed = await removeManagedCursorSkill(
    paths.storageRoot,
    paths.homeRoot,
  )

  // Assert 1
  assert.equal(removed.status, 'removed')
  await assert.rejects(lstat(paths.cursorSkillDir), { code: 'ENOENT' })
  assert.equal(
    JSON.parse(
      await readFile(
        join(paths.cursorStorageDir, REFERENCES_RECEIPT_FILENAME),
        'utf8',
      ),
    ).installed,
    false,
  )

  // Arrange 2: reinstall all 4 files, delete SKILL.md only
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const deepwikiInodeBefore = (
    await lstat(join(paths.cursorSkillDir, 'references', 'deepwiki.md'), {
      bigint: true,
    })
  ).ino
  await unlink(paths.cursorTargetPath)

  // Act 2: setup restores SKILL.md while keeping intact references
  const restored = await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )

  // Assert 2
  assert.equal(restored.status, 'restored')
  assert.equal(
    await readFile(paths.cursorTargetPath, 'utf8'),
    paths.initialCopy,
  )
  const deepwikiInodeAfter = (
    await lstat(join(paths.cursorSkillDir, 'references', 'deepwiki.md'), {
      bigint: true,
    })
  ).ino
  assert.equal(deepwikiInodeAfter, deepwikiInodeBefore)
})

// Value: protects=reference-only updates where SKILL.md bytes are unchanged and one reference changes; fails_when=setup or reconnect treats SKILL.md match as current and leaves a stale reference on disk; why_new=Cycle 0189 Codex required regression test; seam=real filesystem
test('updates only the changed sibling reference on both setup and reconnect when SKILL.md is unchanged', async (context) => {
  // Arrange
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const skillInodeBefore = (
    await lstat(paths.cursorTargetPath, { bigint: true })
  ).ino
  const updatedDeepwiki = '# Updated DeepWiki reference only\n'
  await writeFile(
    join(paths.sourceDirectory, 'references', 'deepwiki.md'),
    updatedDeepwiki,
    'utf8',
  )

  // Act 1: reconnect detects outdated reference and updates only deepwiki.md
  const reconnectResult = await verifyManagedCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )

  // Assert 1
  assert.equal(reconnectResult.status, 'updated')
  assert.equal(
    await readFile(
      join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
      'utf8',
    ),
    updatedDeepwiki,
  )
  assert.equal(
    (await lstat(paths.cursorTargetPath, { bigint: true })).ino,
    skillInodeBefore,
  )

  // Act 2: edit a second reference and run explicit setup
  const updatedBrowserRef = '# Updated browser reference only\n'
  await writeFile(
    join(paths.sourceDirectory, 'references', 'browser-and-server-runs.md'),
    updatedBrowserRef,
    'utf8',
  )
  const setupResult = await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )

  // Assert 2
  assert.equal(setupResult.status, 'updated')
  assert.equal(
    await readFile(
      join(paths.cursorSkillDir, 'references', 'browser-and-server-runs.md'),
      'utf8',
    ),
    updatedBrowserRef,
  )
  assert.equal(
    (await lstat(paths.cursorTargetPath, { bigint: true })).ino,
    skillInodeBefore,
  )
})

// Value: protects=a learner who installs this version over 0.2.194, whose managed skill has three references: the chat finds the three about figures beside the new SKILL.md that sends it there; fails_when=the reconnect of the new window or a setup leaves references/explainer-patterns.md, references/explainer-models.md or references/explainer-recorded.md out, its receipt does not own it, or the removal leaves it behind; why_new=Cycles 0198, 0199 and 0208 add the first references since Cycle 0189; seam=the three-reference state is made from an installation of this version by taking the later three out of the folder and of both receipts
test('an update from a skill with three references adds the three about figures on reconnect and on setup, owns them, and the removal takes them away', async (context) => {
  for (const update of [verifyManagedCursorSkill, deployCursorSkill]) {
    // Arrange
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const added = [
      'references/explainer-patterns.md',
      'references/explainer-models.md',
      'references/explainer-recorded.md',
    ]
    const receiptPath = join(paths.cursorStorageDir, 'receipt.json')
    const ownedPath = join(paths.cursorStorageDir, REFERENCES_RECEIPT_FILENAME)
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as {
      referencePaths: string[]
    }
    const owned = JSON.parse(
      await readFile(ownedPath, 'utf8'),
    ) as SkillReferencesReceipt
    for (const path of added) await unlink(join(paths.cursorSkillDir, path))
    await writeFile(
      receiptPath,
      JSON.stringify({
        ...receipt,
        referencePaths: receipt.referencePaths.filter(
          (path) => !added.includes(path),
        ),
      }),
    )
    await writeFile(
      ownedPath,
      JSON.stringify({
        ...owned,
        files: owned.files.filter(({ path }) => !added.includes(path)),
      }),
    )
    await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')

    // Act
    const updated = await update(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const references = await Promise.all(
      added.map((path) => readFile(join(paths.cursorSkillDir, path), 'utf8')),
    )
    const ownedAfter = JSON.parse(
      await readFile(ownedPath, 'utf8'),
    ) as SkillReferencesReceipt
    const removed = await removeManagedCursorSkill(
      paths.storageRoot,
      paths.homeRoot,
    )

    // Assert
    assert.equal(updated.status, 'updated', update.name)
    assert.deepEqual(references, [
      '# references/explainer-patterns.md\n',
      '# references/explainer-models.md\n',
      '# references/explainer-recorded.md\n',
    ])
    assert.deepEqual(
      ownedAfter.files.map(({ path }) => path),
      [...REFERENCE_FILES],
    )
    assert.equal(removed.status, 'removed')
    await assert.rejects(lstat(paths.cursorSkillDir), { code: 'ENOENT' })
  }
})

// Value: protects=repeated hard-link refusal (EPERM) during rollback of a multi-file update; fails_when=rollback aborts on the first failed link, deletes pending.json, loses displaced files, or leaves stray stage files; why_new=Cycle 0189 Codex [P2] #3; seam=loadModule refusing hard links on publication and rollback
test('preserves pending.json and every displaced file when hard-link restoration is repeatedly refused, then recovers cleanly once links work again', async (context) => {
  // Arrange: install initial skill, then prepare a multi-file update
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
  await writeFile(
    join(paths.sourceDirectory, 'references', 'deepwiki.md'),
    '# Updated deepwiki\n',
    'utf8',
  )
  const originalDeepwiki = await readFile(
    join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
    'utf8',
  )

  // Act: fail every link() targeting codebook/ with EPERM (allows pre-displacement backup link, then fails publication AND rollback link restoration)
  const refusingMod = await loadSkillDeployment({
    fs: {
      async link(existingPath, newPath) {
        if (String(newPath).startsWith(paths.cursorSkillDir))
          throw Object.assign(new Error('operation not permitted'), {
            code: 'EPERM',
          })
        return fileSystem.link(existingPath, newPath)
      },
    },
  })
  const firstError = await refusingMod
    .deployCursorSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot)
    .then(
      () => 'unexpected-success',
      (error: unknown) => thrownMessage(error),
    )

  // Assert: error preserves recovery instructions, pending.json stays, stages were cleaned, and retry succeeds
  assert.match(firstError, /pending\.json/)
  assert.match(firstError, /deepwiki\.md/)
  assert.match(firstError, /SKILL\.md/)
  assert.equal(
    JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'pending.json'), 'utf8'),
    ).schemaVersion,
    2,
  )
  // No leftover stage files (non-kept stages cleaned even when rollback had unresolved displacements)
  const skillsParentEntries = await readdir(
    join(paths.homeRoot, '.cursor', 'skills'),
  )
  assert.deepEqual(
    skillsParentEntries.filter((name) => name.startsWith('.codebook-stage-')),
    [],
  )

  // Once hard links work again, running setup recovers the preserved pending.json and completes the update cleanly!
  const recovered = await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  assert.equal(recovered.status, 'updated')
  assert.equal(await readFile(paths.cursorTargetPath, 'utf8'), paths.nextCopy)
  assert.notEqual(
    await readFile(
      join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
      'utf8',
    ),
    originalDeepwiki,
  )
  await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
    code: 'ENOENT',
  })
})

// Value: protects=reconnect refuses ordinary learner-deleted references while still recovering interrupted journals; fails_when=reconnect silently ignores a learner-deleted reference or fails to prompt setup; why_new=Cycle 0189 Codex [P2] #1; seam=real filesystem
test('reconnect refuses an ordinary learner-deleted sibling reference when no transaction journal is pending', async (context) => {
  // Arrange
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  await unlink(join(paths.cursorSkillDir, 'references', 'deepwiki.md'))

  // Act & Assert
  await assert.rejects(
    verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    ),
    /Set Up AI Chat/,
  )
})

// Value: protects=16,384-byte serialized record budget across 2,800-byte and 3,900-byte home directories (including storage inside $HOME, cross-volume retention, and opted-in symlinked resolvedTargetPath) plus deterministic UPDATE_RECORD_TOO_LARGE refusal and remove-then-setup recovery on every OS; fails_when=compact v2 records exceed 16,384 bytes or over-limit updates mutate live files or break remove-then-setup recovery; why_new=Cycle 0189 Codex [P1] #5; seam=pure byte-size check + loadModule with tightened CURSOR_SKILL_RECEIPT_LIMIT_BYTES
test('keeps serialized v2 records within 16,384 bytes for 2,800- and 3,900-byte homes and refuses over-limit updates cleanly with working remove-then-setup recovery', async (context) => {
  // Part 1: exact serialized byte budgets for 2,800-byte and 3,900-byte long homes (runs on macOS, Linux, and Windows!)
  const fakeSha = 'a'.repeat(64)
  const fakeId = { sha256: fakeSha, device: '16777233', inode: '9001002' }
  const home2800 = syntheticPathOfBytes('/home', 2_800)
  const home3900 = syntheticPathOfBytes('/home', 3_900)
  const scenarios = [
    {
      name: '2800-byte home with extension and storage inside $HOME',
      targetPath: `${home2800}/.cursor/skills/codebook/SKILL.md`,
      resolvedTargetPath: undefined,
      publisherPath: `${home2800}/.cursor/extensions/laststance.codebook-0.2.188/skills/codebook/publish-wiki.mjs`,
      sameVolume: false,
    },
    {
      name: '3900-byte home with storage inside $HOME and cross-volume retention',
      targetPath: `${home3900}/.cursor/skills/codebook/SKILL.md`,
      resolvedTargetPath: undefined,
      publisherPath:
        '/opt/cursor/extensions/laststance.codebook-0.2.188/skills/codebook/publish-wiki.mjs',
      sameVolume: false,
    },
    {
      name: '2800-byte symlinked dotfiles home with extension inside $HOME',
      targetPath: `${home2800}/.cursor/skills/codebook/SKILL.md`,
      resolvedTargetPath: `${home2800}/dotfiles/.cursor/skills/codebook/SKILL.md`,
      publisherPath: `${home2800}/.cursor/extensions/laststance.codebook-0.2.188/skills/codebook/publish-wiki.mjs`,
      sameVolume: false,
    },
  ] as const

  for (const scenario of scenarios) {
    const setupJournal: PendingSkillV2 = {
      schemaVersion: 2,
      transactionId: '11111111-2222-4333-8444-555555555555',
      targetPath: scenario.targetPath,
      ...(scenario.resolvedTargetPath
        ? { resolvedTargetPath: scenario.resolvedTargetPath }
        : {}),
      sameVolume: scenario.sameVolume,
      createdSkillDir: false,
      createdReferencesDir: false,
      skillVersion: '1.1.5',
      extensionVersion: '0.2.188',
      publisherPath: scenario.publisherPath,
      referencePaths: [...REFERENCE_FILES],
      referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
      previousSkill: {
        skillSha256: fakeSha,
        skillVersion: '1.1.4',
        extensionVersion: '0.2.187',
        installed: true,
        device: fakeId.device,
        inode: fakeId.inode,
        transactionId: '00000000-2222-4333-8444-555555555555',
        publisherPath: scenario.publisherPath,
        referencePaths: [...REFERENCE_FILES],
        referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
      },
      previousReferencesTransactionId: '00000000-2222-4333-8444-555555555555',
      operations: [
        ...REFERENCE_FILES.map((path, index) => ({
          kind: 'replace' as const,
          path,
          stagedName: `.codebook-stage-00000000-0000-4000-8000-00000000000${index}.tmp`,
          displacedName: `.codebook-displaced-00000000-0000-4000-8000-00000000000${index}.tmp`,
          retiredName: `.codebook-retired-00000000-0000-4000-8000-00000000000${index}.tmp`,
          previous: fakeId,
          next: fakeId,
        })),
        {
          kind: 'replace',
          path: SKILL_ENTRY_RELATIVE_PATH,
          stagedName:
            '.codebook-stage-00000000-0000-4000-8000-000000000009.tmp',
          displacedName:
            '.codebook-displaced-00000000-0000-4000-8000-000000000009.tmp',
          retiredName:
            '.codebook-retired-00000000-0000-4000-8000-000000000009.tmp',
          previous: fakeId,
          next: fakeId,
        },
      ],
    }
    const removalJournal: PendingRemovalV2 = {
      schemaVersion: 2,
      transactionId: '22222222-2222-4333-8444-555555555555',
      targetPath: scenario.targetPath,
      ...(scenario.resolvedTargetPath
        ? { resolvedTargetPath: scenario.resolvedTargetPath }
        : {}),
      sameVolume: scenario.sameVolume,
      owner: {
        skillSha256: fakeSha,
        skillVersion: '1.1.5',
        extensionVersion: '0.2.188',
        installed: true,
        device: fakeId.device,
        inode: fakeId.inode,
        transactionId: '11111111-2222-4333-8444-555555555555',
        publisherPath: scenario.publisherPath,
        referencePaths: [...REFERENCE_FILES],
        referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
      },
      referencesMaxBytes: SKILL_REFERENCE_MAX_BYTES,
      operations: [SKILL_ENTRY_RELATIVE_PATH, ...REFERENCE_FILES].map(
        (path, index) => ({
          path,
          displacedName: `.codebook-displaced-00000000-0000-4000-8000-00000000000${index}.tmp`,
          retiredName: `.codebook-retired-00000000-0000-4000-8000-00000000000${index}.tmp`,
          owner: fakeId,
        }),
      ),
    }
    const refsReceipt: SkillReferencesReceipt = {
      schemaVersion: 1,
      transactionId: '11111111-2222-4333-8444-555555555555',
      targetPath: scenario.targetPath,
      ...(scenario.resolvedTargetPath
        ? { resolvedTargetPath: scenario.resolvedTargetPath }
        : {}),
      installed: true,
      referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
      files: REFERENCE_FILES.map((path) => ({ path, ...fakeId })),
    }
    assert.ok(
      serializedRecordBytes(setupJournal) <=
        constants.CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
      `${scenario.name} setupJournal (${serializedRecordBytes(setupJournal)}B) exceeded 16,384B`,
    )
    assert.ok(
      serializedRecordBytes(removalJournal) <=
        constants.CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
      `${scenario.name} removalJournal (${serializedRecordBytes(removalJournal)}B) exceeded 16,384B`,
    )
    assert.ok(
      serializedRecordBytes(refsReceipt) <=
        constants.CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
      `${scenario.name} refsReceipt (${serializedRecordBytes(refsReceipt)}B) exceeded 16,384B`,
    )
  }

  // Part 2: deterministic UPDATE_RECORD_TOO_LARGE refusal + remove -> setup recovery on ALL platforms (independent of tmpdir() length)
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
  await writeFile(
    join(paths.sourceDirectory, 'references', 'browser-and-server-runs.md'),
    '# Updated browser\n',
    'utf8',
  )
  await writeFile(
    join(paths.sourceDirectory, 'references', 'test-extension-script-runs.md'),
    '# Updated tests\n',
    'utf8',
  )
  await writeFile(
    join(paths.sourceDirectory, 'references', 'deepwiki.md'),
    '# Updated deepwiki\n',
    'utf8',
  )
  // Compute exact serialized byte sizes of this platform's PendingRemovalV2 and 4-replace PendingSkillV2 (including Windows JSON backslash escaping) so the midpoint cap is deterministic on macOS, Linux, and Windows.
  const probeOwner = {
    skillSha256: fakeSha,
    skillVersion: '1.1.5',
    extensionVersion: '0.2.188',
    installed: true,
    device: '16777233',
    inode: '900100200300400501',
    transactionId: '00000000-2222-4333-8444-555555555555',
    publisherPath: paths.publisherPath,
    referencePaths: [...REFERENCE_FILES],
    referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
  }
  const removalProbe: PendingRemovalV2 = {
    schemaVersion: 2,
    transactionId: '22222222-2222-4333-8444-555555555555',
    targetPath: paths.cursorTargetPath,
    sameVolume: true,
    owner: probeOwner,
    referencesMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    operations: [SKILL_ENTRY_RELATIVE_PATH, ...REFERENCE_FILES].map(
      (path, index) => ({
        path,
        displacedName: `.codebook-displaced-00000000-0000-4000-8000-00000000000${index}.tmp`,
        retiredName: `retired-00000000-0000-4000-8000-00000000000${index}.ref.md`,
        owner: fakeId,
      }),
    ),
  }
  const updateProbe: PendingSkillV2 = {
    schemaVersion: 2,
    transactionId: '11111111-2222-4333-8444-555555555555',
    targetPath: paths.cursorTargetPath,
    sameVolume: true,
    createdSkillDir: false,
    createdReferencesDir: false,
    skillVersion: '1.1.6',
    extensionVersion: '0.2.188',
    publisherPath: paths.publisherPath,
    referencePaths: [...REFERENCE_FILES],
    referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    previousSkill: probeOwner,
    previousReferencesTransactionId: '00000000-2222-4333-8444-555555555555',
    previousReferenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    operations: [SKILL_ENTRY_RELATIVE_PATH, ...REFERENCE_FILES].map(
      (path, index) => ({
        kind: 'replace' as const,
        path,
        stagedName: `.codebook-stage-00000000-0000-4000-8000-00000000000${index}.tmp`,
        displacedName: `.codebook-displaced-00000000-0000-4000-8000-00000000000${index}.tmp`,
        retiredName: `retired-00000000-0000-4000-8000-00000000000${index}.ref.md`,
        previous: fakeId,
        next: fakeId,
      }),
    ),
  }
  const tightenedLimit = Math.floor(
    (serializedRecordBytes(removalProbe) + serializedRecordBytes(updateProbe)) /
      2,
  )
  const tightenedMod = await loadSkillDeployment({
    constants: { CURSOR_SKILL_RECEIPT_LIMIT_BYTES: tightenedLimit },
  })
  const updateError = await tightenedMod
    .deployCursorSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot)
    .then(
      () => 'unexpected-success',
      (error: unknown) => thrownMessage(error),
    )
  assert.match(updateError, /Remove Managed Cursor Skill/)
  assert.match(updateError, /No skill file was changed/)
  assert.equal(
    await readFile(paths.cursorTargetPath, 'utf8'),
    paths.initialCopy,
  )
  await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
    code: 'ENOENT',
  })

  // Follow the error's exact recovery instruction under the same tightened cap: Remove -> Set Up!
  assert.equal(
    (
      await tightenedMod.removeManagedCursorSkill(
        paths.storageRoot,
        paths.homeRoot,
      )
    ).status,
    'removed',
  )
  assert.equal(
    (
      await tightenedMod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      )
    ).status,
    'restored',
  )
  assert.equal(await readFile(paths.cursorTargetPath, 'utf8'), paths.nextCopy)
  assert.equal(
    await readFile(
      join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
      'utf8',
    ),
    '# Updated deepwiki\n',
  )
})

// Value: protects=opted-in allowHomeDirectorySymlinks full lifecycle with sibling references (deploy, reconnect, reference-only update, remove, restore, and leaf references/ symlink refusal); fails_when=symlinked ancestor prevents sibling reference deployment/removal or a symlinked references/ leaf directory is followed; why_new=Cycle 0189 Codex required regression test; seam=real POSIX symlinks inside temp home
test(
  'supports full sibling-reference lifecycle through opted-in home ancestor symlinks while refusing a symlinked references/ leaf directory',
  POSIX_ONLY,
  async (context) => {
    // Arrange: ~/.claude -> ~/dotfiles/.claude inside homeRoot
    const paths = await createFixture(context)
    const dotfilesClaude = join(paths.homeRoot, 'dotfiles', '.claude')
    await mkdir(dotfilesClaude, { recursive: true })
    await symlink(dotfilesClaude, join(paths.homeRoot, '.claude'))
    const optIn: SkillDeploymentOptions = { allowHomeDirectorySymlinks: true }

    // Act 1: install with opt-in
    const installed = await deployClaudeSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
      optIn,
    )
    assert.equal(installed.status, 'installed')
    for (const rel of REFERENCE_FILES) {
      assert.deepEqual(
        await readFile(join(dotfilesClaude, 'skills', 'codebook', rel)),
        await readFile(join(paths.sourceDirectory, rel)),
      )
    }

    // Act 2: reconnect + reference-only update
    assert.equal(
      (
        await verifyManagedClaudeSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
          optIn,
        )
      ).status,
      'current',
    )
    const updatedDeepwiki = '# Updated under dotfiles symlink\n'
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      updatedDeepwiki,
      'utf8',
    )
    assert.equal(
      (
        await verifyManagedClaudeSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
          optIn,
        )
      ).status,
      'updated',
    )
    assert.equal(
      await readFile(
        join(dotfilesClaude, 'skills', 'codebook', 'references', 'deepwiki.md'),
        'utf8',
      ),
      updatedDeepwiki,
    )

    // Act 3: remove and restore cleanly
    assert.equal(
      (await removeManagedClaudeSkill(paths.storageRoot, paths.homeRoot, optIn))
        .status,
      'removed',
    )
    await assert.rejects(lstat(join(dotfilesClaude, 'skills', 'codebook')), {
      code: 'ENOENT',
    })
    assert.equal(
      (
        await deployClaudeSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
          optIn,
        )
      ).status,
      'restored',
    )

    // Act 4: replace leaf references/ directory with a symlink -> setup refuses!
    const realRefsDir = join(dotfilesClaude, 'skills', 'codebook', 'references')
    const decoyDir = join(paths.homeRoot, 'decoy-refs')
    await mkdir(decoyDir, { recursive: true })
    // not cleanup: removes the real references/ directory so a symlink takes its place in Act 4
    await rm(realRefsDir, { recursive: true, force: true })
    await symlink(decoyDir, realRefsDir)
    await assert.rejects(
      deployClaudeSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
        optIn,
      ),
      /non-directory skill path|That path is a link/,
    )
  },
)

// Value: protects=VS Code Wiki update detection when Copilot Chat opens the deployed Claude Code references/deepwiki.md as its first observed document while keeping publisher matching bound to the installed extension and rejecting edited or unrelated files; fails_when=isWikiUpdateSign returns false for verified deployed ~/.claude/skills/codebook/references/deepwiki.md or returns true for edited/unrelated user files; why_new=Cycle 0189 Codex [P2] #6; seam=verifiedManagedSkillWikiDocumentPaths + isWikiUpdateSign
test('recognizes verified managed Claude Code SKILL.md and references/deepwiki.md as VS Code Wiki update signs and drops edited copies', async (context) => {
  // Arrange
  const paths = await createFixture(context)
  await deployClaudeSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const managedDocs = await verifiedManagedSkillWikiDocumentPaths(
    'claude',
    paths.storageRoot,
    paths.homeRoot,
  )
  const places = {
    outputDirectory: join(paths.root, 'repo', '.codebook', 'wiki'),
    skillDirectory: paths.sourceDirectory,
    managedSkillDocumentPaths: managedDocs,
  }
  const deployedDeepwiki = join(
    paths.claudeSkillDir,
    'references',
    'deepwiki.md',
  )

  // Act & Assert: verified deployed SKILL.md and references/deepwiki.md count as Wiki update signs
  assert.deepEqual(managedDocs, [paths.claudeTargetPath, deployedDeepwiki])
  assert.equal(
    isWikiUpdateSign({ kind: 'document', path: deployedDeepwiki }, places),
    true,
  )
  assert.equal(
    isWikiUpdateSign(
      { kind: 'document', path: paths.claudeTargetPath },
      places,
    ),
    true,
  )
  // Publisher command matching stays bound to the installed extension's publisher
  assert.equal(
    isWikiUpdateSign(
      { kind: 'command', commandLine: `node "${paths.publisherPath}"` },
      places,
    ),
    true,
  )
  assert.equal(
    isWikiUpdateSign(
      {
        kind: 'command',
        commandLine: `node "${join(paths.claudeSkillDir, 'publish-wiki.mjs')}"`,
      },
      places,
    ),
    false,
  )
  // Unrelated user file stays rejected
  assert.equal(
    isWikiUpdateSign(
      { kind: 'document', path: join(paths.homeRoot, 'notes', 'deepwiki.md') },
      places,
    ),
    false,
  )

  // After a learner edits references/deepwiki.md, verifiedManagedSkillWikiDocumentPaths drops it
  await writeFile(deployedDeepwiki, '# learner edited deepwiki\n', 'utf8')
  const afterEditDocs = await verifiedManagedSkillWikiDocumentPaths(
    'claude',
    paths.storageRoot,
    paths.homeRoot,
  )
  assert.deepEqual(afterEditDocs, [paths.claudeTargetPath])
})

// Value: protects=orphan reference stage cleanup and bounded deployed-reference reads; fails_when=orphan reference stages are never cleaned, unknown stage files are deleted, or an oversized deployed reference causes an unbounded read instead of an edited refusal; why_new=Cycle 0189 Codex [P2] #5 and [P3] #1; seam=real filesystem
test('cleans orphan reference stages with positive ownership evidence, preserves unknown stages, and handles oversized deployed references cleanly', async (context) => {
  // Arrange
  const paths = await createFixture(context)
  await deployCursorSkill(
    paths.extensionPath,
    paths.storageRoot,
    paths.homeRoot,
  )
  const skillsParent = join(paths.homeRoot, '.cursor', 'skills')
  const orphanOwnedStage = join(
    skillsParent,
    '.codebook-stage-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.tmp',
  )
  const foreignStage = join(
    skillsParent,
    '.codebook-stage-ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee.tmp',
  )
  await writeFile(
    orphanOwnedStage,
    await readFile(join(paths.sourceDirectory, 'references', 'deepwiki.md')),
  )
  await writeFile(foreignStage, 'unrelated user temp bytes\n', 'utf8')

  // Act 1: setup reconciles orphan owned reference stage while preserving foreign stage
  assert.equal(
    (
      await deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      )
    ).status,
    'current',
  )

  // Assert 1
  await assert.rejects(lstat(orphanOwnedStage), { code: 'ENOENT' })
  assert.equal(
    await readFile(foreignStage, 'utf8'),
    'unrelated user temp bytes\n',
  )

  // Act 2: grow deployed reference past SKILL_REFERENCE_MAX_BYTES -> bounded read refuses as edited
  await writeFile(
    join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
    Buffer.alloc(SKILL_REFERENCE_MAX_BYTES + 128, 0x61),
  )
  await assert.rejects(
    deployCursorSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot),
    /edited/i,
  )
  await assert.rejects(
    removeManagedCursorSkill(paths.storageRoot, paths.homeRoot),
    /edited/i,
  )
})

// Value: protects=OCR critical/major fixes: removePartialPublication never unlinks a concurrent replacement on not-one-file, recovery refuses symlinked codebook/references, stale retired receipts rewrite cleanly, 0.2.187 removal preserves a user file named references, newer references survive reconnect when SKILL.md bytes match, verifiedManagedSkillWikiDocumentPaths refuses symlinked codebook/ and deleted receipt.json, and parsePendingSkillV2 rejects invalid remove-SKILL.md / duplicate names / nested reference paths; fails_when=any of these hardening invariants regresses; why_new=Cycle 0189 OCR Round 1 fixes; seam=direct helper + real filesystem
test('enforces OCR hardening across partial-publication race, recovery symlink checks, stale retired receipts, 0.2.187 user references file, newer references reconnect, Wiki sign validation, and strict v2 journal parsing', async (context) => {
  // 1. removePartialPublication must NOT unlink livePath when dropSecondNameOfOneFile returns 'not-one-file'
  {
    const paths = await createFixture(context)
    const livePath = join(paths.root, 'live.md')
    const stagedPath = join(paths.root, 'stage.tmp')
    const publishedBytes = Buffer.from('# published\n', 'utf8')
    await writeFile(livePath, publishedBytes)
    await writeFile(stagedPath, publishedBytes)
    const liveStat = await lstat(livePath, { bigint: true })
    let unlinkCalled = false
    const outcome = await removePartialPublication(
      livePath,
      stagedPath,
      {
        sha256: sha256(publishedBytes),
        device: liveStat.dev.toString(),
        inode: liveStat.ino.toString(),
      },
      SKILL_REFERENCE_MAX_BYTES,
      {
        fs: {
          ...fileSystem,
          async unlink(target): Promise<void> {
            unlinkCalled = true
            return fileSystem.unlink(target)
          },
        },
        dropSecondNameOfOneFile: async () => 'not-one-file',
        inspectedPath: (p) => lstat(p, { bigint: true }).catch(() => undefined),
        lookAtFile: async () => ({
          kind: 'read',
          bytes: publishedBytes,
          status: liveStat,
        }),
        sha256,
      },
    )
    assert.equal(outcome, 'preserved-edit')
    assert.equal(unlinkCalled, false)
    assert.equal(await readFile(livePath, 'utf8'), '# published\n')
  }

  // 2. Stale references-receipt.json naming an already-absent retired reference is rewritten by setup instead of trapping reconnect
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const refsReceiptPath = join(
      paths.cursorStorageDir,
      REFERENCES_RECEIPT_FILENAME,
    )
    const refsReceipt = JSON.parse(await readFile(refsReceiptPath, 'utf8'))
    refsReceipt.files.push({
      path: 'references/retired-guide.md',
      sha256: 'b'.repeat(64),
      device: refsReceipt.files[0].device,
      inode: '999991',
    })
    await writeFile(refsReceiptPath, JSON.stringify(refsReceipt), 'utf8')
    // Setup must rewrite references-receipt.json instead of returning 'current'
    const healed = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.notEqual(healed.status, 'current')
    const verified = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(verified.status, 'current')
  }

  // 3. 0.2.187 SKILL.md-only removal preserves an unowned learner file named `references` inside codebook/ without ENOTDIR
  {
    const paths = await createFixture(context)
    await mkdir(paths.cursorSkillDir, { recursive: true })
    await writeFile(paths.cursorTargetPath, paths.initialCopy, 'utf8')
    const userReferencesFile = join(paths.cursorSkillDir, 'references')
    await writeFile(
      userReferencesFile,
      'my own file named references\n',
      'utf8',
    )
    const legacyStat = await lstat(paths.cursorTargetPath, { bigint: true })
    await mkdir(paths.cursorStorageDir, { recursive: true })
    await writeFile(
      join(paths.cursorStorageDir, 'receipt.json'),
      JSON.stringify({
        schemaVersion: 1,
        targetPath: paths.cursorTargetPath,
        skillSha256: sha256(paths.initialCopy),
        skillVersion: '1.1.4',
        extensionVersion: '0.2.187',
        installed: true,
        device: legacyStat.dev.toString(),
        inode: legacyStat.ino.toString(),
      }),
      'utf8',
    )
    const removed = await removeManagedCursorSkill(
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(removed.status, 'removed')
    assert.equal(
      await readFile(userReferencesFile, 'utf8'),
      'my own file named references\n',
    )
  }

  // 4. Reconnect preserves a newer extension version's updated references when SKILL.md bytes match
  {
    const paths = await createFixture(context)
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      '# Newer 9.9.9 DeepWiki\n',
      'utf8',
    )
    const newerMod = await loadSkillDeployment({
      constants: { EXTENSION_VERSION: '9.9.9' },
    })
    assert.equal(
      (
        await newerMod.deployCursorSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        )
      ).status,
      'installed',
    )
    // Now the older running extension has identical SKILL.md bytes but older deepwiki.md -> reconnect must keep newer references!
    const olderDeepwiki = '# Older bundled DeepWiki\n'
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      olderDeepwiki,
      'utf8',
    )
    const reconnected = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(reconnected.status, 'current')
    assert.equal(
      await readFile(
        join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
        'utf8',
      ),
      '# Newer 9.9.9 DeepWiki\n',
    )
  }

  // 5. verifiedManagedSkillWikiDocumentPaths returns [] if receipt.json is deleted or codebook/ is replaced by a symlink
  {
    const paths = await createFixture(context)
    await deployClaudeSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    if (process.platform !== 'win32') {
      const relocated = join(paths.homeRoot, 'relocated-codebook')
      await fileSystem.rename(paths.claudeSkillDir, relocated)
      await symlink(relocated, paths.claudeSkillDir)
      assert.deepEqual(
        await verifiedManagedSkillWikiDocumentPaths(
          'claude',
          paths.storageRoot,
          paths.homeRoot,
        ),
        [],
      )
      await unlink(paths.claudeSkillDir)
      await fileSystem.rename(relocated, paths.claudeSkillDir)
    }
    await unlink(join(paths.storageRoot, 'claude-skill', 'receipt.json'))
    assert.deepEqual(
      await verifiedManagedSkillWikiDocumentPaths(
        'claude',
        paths.storageRoot,
        paths.homeRoot,
      ),
      [],
    )
  }

  // 6. parsePendingSkillV2 rejects remove-SKILL.md, duplicate basenames, and nested references/sub/file.md
  {
    const ctx = {
      subject: 'pending',
      recordPath: '/tmp/pending.json',
      targetPath: '/home/.cursor/skills/codebook/SKILL.md',
      commandToRunAgain: 'Codebook: Set Up AI Chat',
      makeInvalidError: (subject: string) => new Error(`INVALID:${subject}`),
    }
    const id = { sha256: 'a'.repeat(64), device: '1', inode: '2' }
    const base = {
      schemaVersion: 2,
      transactionId: '11111111-2222-4333-8444-555555555555',
      targetPath: ctx.targetPath,
      sameVolume: true,
      createdSkillDir: false,
      createdReferencesDir: false,
      skillVersion: '1.1.5',
      extensionVersion: '0.2.188',
      referenceMaxBytes: SKILL_REFERENCE_MAX_BYTES,
    }
    assert.throws(
      () =>
        parsePendingSkillV2(
          {
            ...base,
            operations: [
              {
                kind: 'remove',
                path: 'SKILL.md',
                displacedName:
                  '.codebook-displaced-00000000-0000-4000-8000-000000000001.tmp',
                retiredName:
                  'retired-00000000-0000-4000-8000-000000000001.SKILL.md',
                previous: id,
              },
            ],
          },
          ctx,
        ),
      /INVALID:pending/,
    )
    assert.throws(
      () =>
        parsePendingSkillV2(
          {
            ...base,
            operations: [
              {
                kind: 'add',
                path: 'SKILL.md',
                stagedName:
                  '.codebook-stage-00000000-0000-4000-8000-000000000001.tmp',
                next: id,
              },
              {
                kind: 'add',
                path: 'references/deepwiki.md',
                stagedName:
                  '.codebook-stage-00000000-0000-4000-8000-000000000001.tmp',
                next: id,
              },
            ],
          },
          ctx,
        ),
      /INVALID:pending/,
    )
    assert.throws(
      () =>
        parsePendingSkillV2(
          {
            ...base,
            operations: [
              {
                kind: 'add',
                path: 'SKILL.md',
                stagedName:
                  '.codebook-stage-00000000-0000-4000-8000-000000000001.tmp',
                next: id,
              },
              {
                kind: 'add',
                path: 'references/sub/deepwiki.md',
                stagedName:
                  '.codebook-stage-00000000-0000-4000-8000-000000000002.tmp',
                next: id,
              },
            ],
          },
          ctx,
        ),
      /INVALID:pending/,
    )
  }

  // 7. Recovery refuses a symlinked codebook/references directory before touching files inside it (POSIX)
  if (process.platform !== 'win32') {
    const paths = await createFixture(context)
    const mod = await loadSkillDeployment({
      fs: crashableFs({ onLink: () => true }),
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    const refsDir = join(paths.cursorSkillDir, 'references')
    const decoyDir = join(paths.homeRoot, 'decoy-recovery-refs')
    await mkdir(decoyDir, { recursive: true })
    // not cleanup: removes references/ after the crash so recovery encounters a symlinked directory
    await rm(refsDir, { recursive: true, force: true })
    await symlink(decoyDir, refsDir)
    await assert.rejects(
      deployCursorSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot),
      /non-directory skill path|That path is a link/,
    )
  }
})

// Value: protects=Pass 1 review fixes: cross-profile unowned setup never deletes the owning profile's active reference stage, displaceRemovalTargets rolls back SKILL.md on rename failure, deleted receipt.json + pre-commit crash with stale references-receipt.json recovers cleanly, newer multi-file install refuses reconnect when references-receipt.json is deleted, reconnect refusal names the exact changed reference path, and previousReferenceMaxBytes allows replacing an unchanged 48,000B reference; fails_when=any of these invariants regresses; why_new=Cycle 0189 /gstack-ship Pass 1 fixes; seam=real filesystem + loadModule
test('enforces ship Pass 1 hardening across cross-profile stages, removal rename rollback, deleted-receipt crash recovery, newer missing references-receipt, reconnect reference path naming, and prior reference size limit', async (context) => {
  // 1. Unowned second profile running setup mid-update must NOT delete the owning profile's active reference stage
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const secondStorage = join(paths.root, 'second-storage')
    await mkdir(secondStorage, { recursive: true })
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      '# Updated deepwiki for cross-profile test\n',
      'utf8',
    )
    let intercepted = false
    const deepwikiLivePath = join(
      paths.cursorSkillDir,
      'references',
      'deepwiki.md',
    )
    const mod = await loadSkillDeployment({
      fs: {
        async link(existingPath, newPath): Promise<void> {
          if (!intercepted && String(newPath) === deepwikiLivePath) {
            intercepted = true
            await assert.rejects(
              deployCursorSkill(
                paths.extensionPath,
                secondStorage,
                paths.homeRoot,
              ),
              /already exists/,
            )
            // First profile's active stage MUST still exist!
            assert.ok(await lstat(existingPath))
          }
          return fileSystem.link(existingPath, newPath)
        },
      },
    })
    assert.equal(
      (
        await mod.deployCursorSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        )
      ).status,
      'updated',
    )
  }

  // 2. displaceRemovalTargets rolls back already-displaced SKILL.md when renaming a subsequent reference fails
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    let failRefRename = true
    const mod = await loadSkillDeployment({
      fs: {
        async rename(oldPath, newPath): Promise<void> {
          if (failRefRename && String(oldPath).includes('references')) {
            failRefRename = false
            throw Object.assign(new Error('permission denied on references'), {
              code: 'EACCES',
            })
          }
          return fileSystem.rename(oldPath, newPath)
        },
      },
    })
    await assert.rejects(
      mod.removeManagedCursorSkill(paths.storageRoot, paths.homeRoot),
      /permission denied on references|could not be opened/i,
    )
    // SKILL.md MUST have been restored in-process and removal.json cleaned up!
    assert.equal(
      await readFile(paths.cursorTargetPath, 'utf8'),
      paths.initialCopy,
    )
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'removal.json')), {
      code: 'ENOENT',
    })
  }

  // 3. Deleted receipt.json + pre-commit crash with stale references-receipt.json recovers cleanly instead of deadlocking
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    await unlink(join(paths.cursorStorageDir, 'receipt.json'))
    // not cleanup: removes the deployed skill folder in Arrange to simulate a deleted installation
    await rm(paths.cursorSkillDir, { recursive: true, force: true })
    const mod = await loadSkillDeployment({
      fs: crashableFs({
        onLink: (_existing, newPath) => basename(newPath) === 'deepwiki.md',
      }),
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    // Recovery MUST roll back cleanly (ignoring stale pre-reset references-receipt.json) and complete install!
    const installed = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(installed.status, 'installed')
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
      code: 'ENOENT',
    })
  }

  // 4. Newer multi-file install (with transactionId) refuses reconnect when references-receipt.json is deleted, and reconnect refusal names the exact changed reference path
  {
    const paths = await createFixture(context)
    const newerMod = await loadSkillDeployment({
      constants: { EXTENSION_VERSION: '9.9.9' },
    })
    await newerMod.deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    // Deleting only references/deepwiki.md must name deepwiki.md (not SKILL.md) in the reconnect refusal!
    const deepwikiPath = join(paths.cursorSkillDir, 'references', 'deepwiki.md')
    await unlink(deepwikiPath)
    const missingRefError = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    ).then(
      () => 'unexpected-success',
      (error: unknown) => thrownMessage(error),
    )
    assert.match(missingRefError, /references[\\/]deepwiki\.md/)

    // Deleting references-receipt.json on a newer multi-file install must ALSO refuse reconnect (never return 'current')!
    await unlink(join(paths.cursorStorageDir, REFERENCES_RECEIPT_FILENAME))
    await assert.rejects(
      verifyManagedCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /references/,
    )
  }

  // 5. previousReferenceMaxBytes allows replacing an unchanged 48,000-byte reference previously recorded with a 50,000-byte limit
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const deployedDeepwiki = join(
      paths.cursorSkillDir,
      'references',
      'deepwiki.md',
    )
    const largePrior = Buffer.alloc(48_000, 0x78)
    await writeFile(deployedDeepwiki, largePrior)
    const largeStat = await lstat(deployedDeepwiki, { bigint: true })
    const refsReceiptPath = join(
      paths.cursorStorageDir,
      REFERENCES_RECEIPT_FILENAME,
    )
    const refsReceipt = JSON.parse(await readFile(refsReceiptPath, 'utf8'))
    refsReceipt.referenceMaxBytes = 50_000
    refsReceipt.files = refsReceipt.files.map(
      (entry: {
        path: string
        sha256: string
        device: string
        inode: string
      }) =>
        entry.path === 'references/deepwiki.md'
          ? {
              ...entry,
              sha256: sha256(largePrior),
              device: largeStat.dev.toString(),
              inode: largeStat.ino.toString(),
            }
          : entry,
    )
    await writeFile(refsReceiptPath, JSON.stringify(refsReceipt), 'utf8')
    // Running setup must cleanly replace the 48,000B reference with the incoming 46,080B-capped reference (not misclassify it as edited!)
    const updated = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(updated.status, 'updated')
    assert.deepEqual(
      await readFile(deployedDeepwiki),
      await readFile(join(paths.sourceDirectory, 'references', 'deepwiki.md')),
    )
  }

  // 6. Rollback finishes restoring readable sibling references even when one displaced file fails with a non-unopened read error (EIO)
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const origDeepwiki = await readFile(
      join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
      'utf8',
    )
    await writeFile(paths.sourcePath, NEXT_SKILL, 'utf8')
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      '# New deepwiki for EIO test\n',
      'utf8',
    )
    // Crash right before publishing SKILL.md so both SKILL.md and deepwiki.md are displaced
    const crashMod = await loadSkillDeployment({
      fs: crashableFs({
        onLink: (_existing, newPath) => newPath === paths.cursorTargetPath,
      }),
    })
    await assert.rejects(
      crashMod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    // Now simulate EIO when reading the displaced SKILL.md during recovery -> deepwiki.md MUST still be restored while pending.json stays!
    const displacedSkillName = (await readdir(paths.cursorSkillDir)).find(
      (name) => name.startsWith('.codebook-displaced-'),
    )
    assert.ok(displacedSkillName)
    const displacedSkillPath = join(paths.cursorSkillDir, displacedSkillName)
    const eioMod = await loadSkillDeployment({
      fs: {
        async open(target, flags, mode) {
          if (String(target) === displacedSkillPath)
            throw Object.assign(new Error('simulated EIO on displaced SKILL'), {
              code: 'EIO',
            })
          return fileSystem.open(target, flags, mode)
        },
      },
    })
    await assert.rejects(
      eioMod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /simulated EIO on displaced SKILL/,
    )
    // Readable sibling reference MUST already be restored, and pending.json MUST remain!
    assert.equal(
      await readFile(
        join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
        'utf8',
      ),
      origDeepwiki,
    )
    assert.ok(await lstat(join(paths.cursorStorageDir, 'pending.json')))
  }
})

// Value: protects=four recovery and forward-compatibility paths flagged by measured CRAP: (1) uncommitted crash recovery after all live targets match op.next checks displaced prior files via areDisplacedPriorTargetsIntact (committing when intact, rolling back when tampered), (2) pre-mutation directory failure cleans strictly verified own stages and created dirs via cleanupPreMutationSetup while keeping altered stages, (3) reconnect accepts a newer installation's >1 MiB reference within its recorded referenceMaxBytes via checkOversizedNewerReference and rejects growth past the limit, and (4) rollback of a partially published file whose stage disappeared externally verifies exact inode+SHA-256 via unlinkPartialWithoutStage and preserves learner edits; fails_when=any of these four boundary behaviors regresses; why_new=Cycle 0189 measured-health coverage of boundary recovery and interop paths; seam=real filesystem + loadModule
test('covers pre-commit displaced verification, pre-mutation setup cleanup, oversized newer references, and stage-missing partial-publication rollback', async (context) => {
  // 1a. Crash right before commitSetupReceipts (all live files already published, displaced prior file intact) -> recovery commits cleanly!
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const updatedDeepwiki = '# Updated deepwiki before commit crash\n'
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      updatedDeepwiki,
      'utf8',
    )
    const crashBeforeCommit = await loadSkillDeployment({
      fs: crashableFs({
        onRename: (_oldPath, newPath) =>
          basename(newPath) === 'references-receipt.json',
      }),
    })
    await assert.rejects(
      crashBeforeCommit.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    assert.ok(await lstat(join(paths.cursorStorageDir, 'pending.json')))
    const recovered = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(recovered.status, 'current')
    assert.equal(
      await readFile(
        join(paths.cursorSkillDir, 'references', 'deepwiki.md'),
        'utf8',
      ),
      updatedDeepwiki,
    )
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
      code: 'ENOENT',
    })
  }

  // 1b. Same pre-commit crash, but displaced prior file is altered externally -> areDisplacedPriorTargetsIntact returns false and recovery refuses blind commit
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const updatedDeepwiki = '# Updated deepwiki with tampered displaced file\n'
    await writeFile(
      join(paths.sourceDirectory, 'references', 'deepwiki.md'),
      updatedDeepwiki,
      'utf8',
    )
    const crashBeforeCommit = await loadSkillDeployment({
      fs: crashableFs({
        onRename: (_oldPath, newPath) =>
          basename(newPath) === 'references-receipt.json',
      }),
    })
    await assert.rejects(
      crashBeforeCommit.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    const refsDir = join(paths.cursorSkillDir, 'references')
    const displacedRefName = (await readdir(refsDir)).find((name) =>
      name.startsWith('.codebook-displaced-'),
    )
    assert.ok(displacedRefName)
    await writeFile(
      join(refsDir, displacedRefName),
      '# Tampered displaced copy\n',
      'utf8',
    )
    // Recovery detects tampered displacement, refuses blind commit, restores the preserved file instead of overwriting it, and setup refuses with edited-after-setup
    await assert.rejects(
      deployCursorSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot),
      /edited after setup/,
    )
    assert.equal(
      await readFile(join(refsDir, 'deepwiki.md'), 'utf8'),
      '# Tampered displaced copy\n',
    )
  }

  // 2a. Pre-mutation mkdir failure on references/ -> cleanupPreMutationSetup removes verified own stages, empty codebook dir, and pending.json
  {
    const paths = await createFixture(context)
    const refsDir = join(paths.cursorSkillDir, 'references')
    let failRefsMkdir = true
    const mkdirMock: typeof fileSystem.mkdir = (async (
      target: Parameters<typeof fileSystem.mkdir>[0],
      options?: Parameters<typeof fileSystem.mkdir>[1],
    ) => {
      if (failRefsMkdir && String(target) === refsDir) {
        failRefsMkdir = false
        throw Object.assign(new Error('permission denied on references'), {
          code: 'EACCES',
        })
      }
      return fileSystem.mkdir(target, options)
    }) as typeof fileSystem.mkdir
    const mod = await loadSkillDeployment({
      fs: { mkdir: mkdirMock },
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /permission denied on references/,
    )
    await assert.rejects(lstat(join(paths.cursorStorageDir, 'pending.json')), {
      code: 'ENOENT',
    })
    await assert.rejects(lstat(paths.cursorSkillDir), { code: 'ENOENT' })
    // Retrying without the fault succeeds cleanly
    assert.equal(
      (
        await deployCursorSkill(
          paths.extensionPath,
          paths.storageRoot,
          paths.homeRoot,
        )
      ).status,
      'installed',
    )
  }

  // 2b. Pre-mutation mkdir failure when a stage file was altered externally -> cleanupPreMutationSetup preserves the altered stage and retains pending.json
  {
    const paths = await createFixture(context)
    const refsDir = join(paths.cursorSkillDir, 'references')
    let alteredStagePath: string | undefined
    const mkdirMock: typeof fileSystem.mkdir = (async (
      target: Parameters<typeof fileSystem.mkdir>[0],
      options?: Parameters<typeof fileSystem.mkdir>[1],
    ) => {
      if (String(target) === refsDir) {
        const pendingRecord = JSON.parse(
          await fileSystem.readFile(
            join(paths.cursorStorageDir, 'pending.json'),
            'utf8',
          ),
        ) as { operations: Array<{ stagedName?: string }> }
        const stageName = pendingRecord.operations.find(
          (op) => typeof op.stagedName === 'string',
        )?.stagedName
        if (stageName) {
          alteredStagePath = join(dirname(paths.cursorSkillDir), stageName)
          await fileSystem.writeFile(
            alteredStagePath,
            '# Externally altered stage\n',
            'utf8',
          )
        }
        throw Object.assign(new Error('mkdir blocked after stage alter'), {
          code: 'EACCES',
        })
      }
      return fileSystem.mkdir(target, options)
    }) as typeof fileSystem.mkdir
    const mod = await loadSkillDeployment({
      fs: { mkdir: mkdirMock },
    })
    await assert.rejects(
      mod.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /mkdir blocked after stage alter/,
    )
    assert.ok(alteredStagePath)
    assert.equal(
      await readFile(alteredStagePath, 'utf8'),
      '# Externally altered stage\n',
    )
    assert.ok(await lstat(join(paths.cursorStorageDir, 'pending.json')))
  }

  // 3. Reconnect with a newer installation's >1 MiB deployed reference within its recorded referenceMaxBytes -> checkOversizedNewerReference accepts it, then rejects growth past the recorded limit
  {
    const paths = await createFixture(context)
    await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    const deepwikiLivePath = join(
      paths.cursorSkillDir,
      'references',
      'deepwiki.md',
    )
    // Exceed SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES (1 MiB) while staying inside recorded referenceMaxBytes (1_200_000)
    // Put the newer installation's publisher and references in its own extension folder so the current extension's packaged bundle stays within 46,080 bytes.
    const newerSkillDir = join(
      paths.root,
      'newer-extension',
      'skills',
      'codebook',
    )
    await mkdir(join(newerSkillDir, 'references'), { recursive: true })
    const newerPublisherPath = join(newerSkillDir, 'publish-wiki.mjs')
    await writeFile(newerPublisherPath, '// newer publisher\n', 'utf8')
    const oversizedBytes = Buffer.alloc(1_060_000, 'a')
    await writeFile(
      join(newerSkillDir, 'references', 'browser-and-server-runs.md'),
      '# newer browser\n',
      'utf8',
    )
    await writeFile(
      join(newerSkillDir, 'references', 'test-extension-script-runs.md'),
      '# newer tests\n',
      'utf8',
    )
    await writeFile(
      join(newerSkillDir, 'references', 'deepwiki.md'),
      oversizedBytes,
    )
    await writeFile(
      join(newerSkillDir, 'references', 'explainer-patterns.md'),
      '# newer patterns\n',
      'utf8',
    )
    await writeFile(
      join(newerSkillDir, 'references', 'explainer-models.md'),
      '# newer small models\n',
      'utf8',
    )
    await writeFile(
      join(newerSkillDir, 'references', 'explainer-recorded.md'),
      '# newer figures of a replay\n',
      'utf8',
    )
    await writeFile(deepwikiLivePath, oversizedBytes)
    const oversizedStat = await lstat(deepwikiLivePath, { bigint: true })
    const receiptPath = join(paths.cursorStorageDir, 'receipt.json')
    const refsReceiptPath = join(
      paths.cursorStorageDir,
      'references-receipt.json',
    )
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as Record<
      string,
      unknown
    >
    const refsReceipt = JSON.parse(await readFile(refsReceiptPath, 'utf8')) as {
      files: Array<{
        path: string
        sha256: string
        device: string
        inode: string
      }>
      referenceMaxBytes: number
    }
    receipt.extensionVersion = '99.0.0'
    receipt.publisherPath = newerPublisherPath
    receipt.referenceMaxBytes = 1_200_000
    refsReceipt.referenceMaxBytes = 1_200_000
    const deepwikiEntry = refsReceipt.files.find(
      (file) => file.path === 'references/deepwiki.md',
    )
    assert.ok(deepwikiEntry)
    deepwikiEntry.inode = oversizedStat.ino.toString()
    deepwikiEntry.device = oversizedStat.dev.toString()
    deepwikiEntry.sha256 = createHash('sha256')
      .update(oversizedBytes)
      .digest('hex')
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`)
    await writeFile(
      refsReceiptPath,
      `${JSON.stringify(refsReceipt, null, 2)}\n`,
    )
    const withinLimit = await verifyManagedCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(withinLimit.status, 'current')

    // Grow past recorded referenceMaxBytes (1_200_000) -> checkOversizedNewerReference returns 'changed' and reconnect refuses naming the affected reference
    await writeFile(deepwikiLivePath, Buffer.alloc(1_250_000, 'b'))
    await assert.rejects(
      verifyManagedCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /missing or was changed:.*references[\\/]deepwiki\.md/,
    )
  }

  // 4a. Rollback of partially published file whose stage disappeared externally -> unlinkPartialWithoutStage re-verifies exact inode+SHA-256 and unlinks cleanly
  {
    const paths = await createFixture(context)
    const crashAfterFirstRef = await loadSkillDeployment({
      fs: crashableFs({
        onLink: (_existing, newPath) => basename(newPath) === 'deepwiki.md',
      }),
    })
    await assert.rejects(
      crashAfterFirstRef.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    // Remove the stage files externally before recovery runs so removePartialPublication takes unlinkPartialWithoutStage
    const pending4a = JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'pending.json'), 'utf8'),
    ) as { operations: Array<{ stagedName?: string }> }
    const stageNames = pending4a.operations
      .map((op) => op.stagedName)
      .filter((name): name is string => typeof name === 'string')
    assert.ok(stageNames.length > 0)
    for (const stageName of stageNames)
      await unlink(join(dirname(paths.cursorSkillDir), stageName))
    const installed = await deployCursorSkill(
      paths.extensionPath,
      paths.storageRoot,
      paths.homeRoot,
    )
    assert.equal(installed.status, 'installed')
  }

  // 4b. Same missing-stage partial rollback, but learner edited the partially published reference -> unlinkPartialWithoutStage preserves the edit instead of deleting it
  {
    const paths = await createFixture(context)
    const crashAfterFirstRef = await loadSkillDeployment({
      fs: crashableFs({
        onLink: (_existing, newPath) => basename(newPath) === 'deepwiki.md',
      }),
    })
    await assert.rejects(
      crashAfterFirstRef.deployCursorSkill(
        paths.extensionPath,
        paths.storageRoot,
        paths.homeRoot,
      ),
      /SIMULATED_SIGKILL/,
    )
    const refsDir = join(paths.cursorSkillDir, 'references')
    const publishedRef = (await readdir(refsDir)).find((name) =>
      name.endsWith('.md'),
    )
    assert.ok(publishedRef)
    const publishedRefPath = join(refsDir, publishedRef)
    const learnerEdit = '# Learner custom notes on partial ref\n'
    await writeFile(publishedRefPath, learnerEdit, 'utf8')
    const pending4b = JSON.parse(
      await readFile(join(paths.cursorStorageDir, 'pending.json'), 'utf8'),
    ) as { operations: Array<{ stagedName?: string }> }
    const stageNames = pending4b.operations
      .map((op) => op.stagedName)
      .filter((name): name is string => typeof name === 'string')
    assert.ok(stageNames.length > 0)
    for (const stageName of stageNames)
      await unlink(join(dirname(paths.cursorSkillDir), stageName))
    await assert.rejects(
      deployCursorSkill(paths.extensionPath, paths.storageRoot, paths.homeRoot),
      /already exists|preserved|edited/i,
    )
    assert.equal(await readFile(publishedRefPath, 'utf8'), learnerEdit)
  }
})

// Value: protects=quarantine-first atomic replacement protection across unlinkPartialWithoutStage (removePartialPublication), cleanOwnedStageFile, and cleanupPreMutationSetup so a concurrent atomic save at livePath or stagedPath is never unlinked after ownership verification; fails_when=a concurrent replacement between initial verification and rename is deleted instead of restored/preserved at a quarantine path; why_new=Cycle 0189 CodeRabbit PR #482 Major TOCTOU fix; seam=direct helper + real filesystem + loadModule
test('isolates owned files via sibling quarantine before unlinking so concurrent atomic replacements are restored or preserved across partial rollback, stage cleanup, and pre-mutation cleanup', async (context) => {
  const realRuntime = (
    overrides?: Partial<Parameters<typeof unlinkOwnedViaQuarantine>[3]>,
  ): Parameters<typeof unlinkOwnedViaQuarantine>[3] => ({
    fs: fileSystem,
    dropSecondNameOfOneFile,
    inspectedPath: (p: string) =>
      lstat(p, { bigint: true }).catch(() => undefined),
    lookAtFile: async (p: string, maxBytes?: number) => {
      try {
        const status = await lstat(p, { bigint: true })
        if (status.isSymbolicLink()) return { kind: 'link' }
        if (!status.isFile()) return { kind: 'not-regular' }
        if (maxBytes !== undefined && status.size > BigInt(maxBytes))
          return { kind: 'too-large', leastBytes: status.size }
        const bytes = await readFile(p)
        return { kind: 'read', bytes, status }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return { kind: 'missing' }
        throw error
      }
    },
    sha256,
    ...overrides,
  })

  // 1. removePartialPublication without stage: concurrent atomic save right before rename is restored cleanly to livePath (never deleted)
  {
    const paths = await createFixture(context)
    const livePath = join(paths.root, 'live.md')
    const missingStagePath = join(paths.root, 'missing-stage.tmp')
    const ownedBytes = Buffer.from('# codebook published\n', 'utf8')
    const learnerReplacement = '# learner atomic save\n'
    await writeFile(livePath, ownedBytes)
    const ownedStat = await lstat(livePath, { bigint: true })
    let simulatedRace = false
    const outcome = await removePartialPublication(
      livePath,
      missingStagePath,
      {
        sha256: sha256(ownedBytes),
        device: ownedStat.dev.toString(),
        inode: ownedStat.ino.toString(),
      },
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        fs: {
          ...fileSystem,
          async rename(oldPath, newPath): Promise<void> {
            if (!simulatedRace && String(oldPath) === livePath) {
              simulatedRace = true
              const editorTmp = join(paths.root, 'editor-atomic.tmp')
              await writeFile(editorTmp, learnerReplacement, 'utf8')
              await fileSystem.rename(editorTmp, livePath)
            }
            return fileSystem.rename(oldPath, newPath)
          },
        },
      }),
    )
    assert.equal(outcome, 'preserved-edit')
    assert.equal(await readFile(livePath, 'utf8'), learnerReplacement)
    const entries = await readdir(paths.root)
    assert.equal(
      entries.some((name) => name.startsWith('.codebook-quarantine-')),
      false,
    )
  }

  // 2. Double replacement race (EEXIST on restore link): preserves first edit in quarantinePath and second edit at livePath
  {
    const paths = await createFixture(context)
    const livePath = join(paths.root, 'live-double.md')
    const missingStagePath = join(paths.root, 'missing-stage.tmp')
    const ownedBytes = Buffer.from('# codebook published\n', 'utf8')
    const firstEdit = '# learner first edit\n'
    const secondEdit = '# learner second edit\n'
    await writeFile(livePath, ownedBytes)
    const ownedStat = await lstat(livePath, { bigint: true })
    let raceStage = 0
    const outcome = await removePartialPublication(
      livePath,
      missingStagePath,
      {
        sha256: sha256(ownedBytes),
        device: ownedStat.dev.toString(),
        inode: ownedStat.ino.toString(),
      },
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        fs: {
          ...fileSystem,
          async rename(oldPath, newPath): Promise<void> {
            if (raceStage === 0 && String(oldPath) === livePath) {
              raceStage = 1
              const editorTmp = join(paths.root, 'editor-first.tmp')
              await writeFile(editorTmp, firstEdit, 'utf8')
              await fileSystem.rename(editorTmp, livePath)
            }
            await fileSystem.rename(oldPath, newPath)
            if (raceStage === 1 && String(oldPath) === livePath) {
              raceStage = 2
              await writeFile(livePath, secondEdit, 'utf8')
            }
          },
        },
      }),
    )
    assert.equal(typeof outcome, 'object')
    assert.ok(typeof outcome === 'object' && outcome.kind === 'quarantined')
    assert.equal(await readFile(livePath, 'utf8'), secondEdit)
    assert.equal(await readFile(outcome.quarantinePath, 'utf8'), firstEdit)
  }

  // 3. cleanOwnedStageFile throws naming quarantinePath when a replaced stage cannot be linked back
  {
    const paths = await createFixture(context)
    const livePath = join(paths.root, 'live-clean.md')
    const stagedPath = join(paths.root, '.codebook-stage-clean.tmp')
    const ownedBytes = Buffer.from('# codebook stage\n', 'utf8')
    const firstStageEdit = '# unexpected replacement 1\n'
    const secondStageEdit = '# unexpected replacement 2\n'
    await writeFile(livePath, '# distinct live\n', 'utf8')
    await writeFile(stagedPath, ownedBytes)
    const stageStat = await lstat(stagedPath, { bigint: true })
    let injected = false
    await assert.rejects(
      cleanOwnedStageFile(
        livePath,
        stagedPath,
        {
          sha256: sha256(ownedBytes),
          device: stageStat.dev.toString(),
          inode: stageStat.ino.toString(),
        },
        SKILL_REFERENCE_MAX_BYTES,
        {
          hostLabel: 'Cursor',
          ...realRuntime({
            fs: {
              ...fileSystem,
              async rename(oldPath, newPath): Promise<void> {
                if (!injected && String(oldPath) === stagedPath) {
                  injected = true
                  const tmp = join(paths.root, 'stage-swap.tmp')
                  await writeFile(tmp, firstStageEdit, 'utf8')
                  await fileSystem.rename(tmp, stagedPath)
                  await fileSystem.rename(oldPath, newPath)
                  await writeFile(stagedPath, secondStageEdit, 'utf8')
                  return
                }
                return fileSystem.rename(oldPath, newPath)
              },
            },
          }),
        },
      ),
      /changed during cleanup and was preserved at .*\.codebook-quarantine-/,
    )
    assert.equal(await readFile(stagedPath, 'utf8'), secondStageEdit)
  }

  // 4. unlinkOwnedViaQuarantine covers ENOENT, EACCES (unopened), post-quarantine EACCES restore, and non-dropped quarantine retention
  {
    const paths = await createFixture(context)
    const targetPath = join(paths.root, 'boundary.md')
    const ownedBytes = Buffer.from('# boundary\n', 'utf8')
    await writeFile(targetPath, ownedBytes)
    const ownedStat = await lstat(targetPath, { bigint: true })
    const ownerId = {
      sha256: sha256(ownedBytes),
      device: ownedStat.dev.toString(),
      inode: ownedStat.ino.toString(),
    }
    const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' })
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })

    // 4a. Initial EACCES -> unopened without moving target
    const unopenedInit = await unlinkOwnedViaQuarantine(
      targetPath,
      ownerId,
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        lookAtFile: async () => {
          throw eacces
        },
      }),
    )
    assert.deepEqual(unopenedInit, { kind: 'unopened' })

    // 4b. Rename ENOENT -> absent; rename EACCES -> unopened
    const absentRename = await unlinkOwnedViaQuarantine(
      targetPath,
      ownerId,
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        fs: {
          ...fileSystem,
          rename: async () => {
            throw enoent
          },
        },
      }),
    )
    assert.deepEqual(absentRename, { kind: 'absent' })
    const unopenedRename = await unlinkOwnedViaQuarantine(
      targetPath,
      ownerId,
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        fs: {
          ...fileSystem,
          rename: async () => {
            throw eacces
          },
        },
      }),
    )
    assert.deepEqual(unopenedRename, { kind: 'unopened' })

    // 4c. Post-quarantine EACCES restores targetPath and returns unopened
    let lookCount = 0
    const baseLook = realRuntime().lookAtFile
    const restoredUnopened = await unlinkOwnedViaQuarantine(
      targetPath,
      ownerId,
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        lookAtFile: async (p, max) => {
          lookCount += 1
          if (lookCount === 2) throw eacces
          return baseLook(p, max)
        },
      }),
    )
    assert.deepEqual(restoredUnopened, { kind: 'unopened' })
    assert.equal(await readFile(targetPath, 'utf8'), '# boundary\n')

    // 4d. Restore dropSecondNameOfOneFile returning 'not-one-file' preserves quarantinePath
    const keptNotOne = await unlinkOwnedViaQuarantine(
      targetPath,
      ownerId,
      SKILL_REFERENCE_MAX_BYTES,
      realRuntime({
        dropSecondNameOfOneFile: async () => 'not-one-file',
        fs: {
          ...fileSystem,
          async rename(oldPath, newPath): Promise<void> {
            const tmp = join(paths.root, 'swap-not-one.tmp')
            await writeFile(tmp, '# replaced before rename\n', 'utf8')
            await fileSystem.rename(tmp, String(oldPath))
            return fileSystem.rename(oldPath, newPath)
          },
        },
      }),
    )
    assert.equal(keptNotOne.kind, 'quarantined')
    assert.equal(
      await readFile(keptNotOne.quarantinePath, 'utf8'),
      '# replaced before rename\n',
    )
  }
})
