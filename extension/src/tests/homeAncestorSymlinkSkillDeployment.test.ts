import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { writeAntigravityEntryRecord } from '../antigravityMcpEntry'
import {
  ensureAntigravityWikiSkill,
  refreshAntigravity,
  removeAntigravitySetup,
} from '../antigravitySetup'
import { refreshClaudeCode } from '../claudeCodeSetup'
import {
  deployAntigravitySkill,
  deployClaudeSkill,
  deployCursorSkill,
  deployDevinSkill,
  removeManagedAntigravitySkill,
  removeManagedClaudeSkill,
  removeManagedCursorSkill,
  removeManagedDevinSkill,
  verifyManagedAntigravitySkill,
  verifyManagedClaudeSkill,
  verifyManagedCursorSkill,
  verifyManagedDevinSkill,
} from '../cursorSkillDeployment'
import { readAllowHomeSkillDirectorySymlinks } from '../utils/allowHomeSkillDirectorySymlinksSetting'
import { isVerifiedHomeAncestorSymlink } from '../utils/isVerifiedHomeAncestorSymlink'

const LINK_NOT_ALLOWED =
  'symlink creation is not permitted in this test environment'

/** Creates a minimal valid extension directory containing the bundled skill and reference files required by `packageSkill`. */
async function createExtensionFixture(
  root: string,
  versionLabel = '1.0.0',
): Promise<string> {
  const extensionPath = join(root, `ext-${versionLabel}`)
  const skillDir = join(extensionPath, 'skills', 'codebook')
  const referencesDir = join(skillDir, 'references')
  await mkdir(referencesDir, { recursive: true })
  await writeFile(
    join(skillDir, 'SKILL.md'),
    `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "${versionLabel}"\n---\n\nUse codebook_status first. Publish with node {{CODEBOOK_PUBLISHER_PATH}} (${versionLabel}).\n`,
    'utf8',
  )
  await writeFile(
    join(skillDir, 'publish-wiki.mjs'),
    'export const publisher = true\n',
    'utf8',
  )
  for (const name of [
    'browser-and-server-runs.md',
    'test-extension-script-runs.md',
    'deepwiki.md',
  ]) {
    await writeFile(
      join(referencesDir, name),
      `# ${name} (${versionLabel})\n`,
      'utf8',
    )
  }
  return extensionPath
}

/** Creates a symlink and returns `false` on environments that disallow symlink creation. */
async function trySymlink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath)
    return true
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['EPERM', 'EACCES'].includes(String(error.code))
    )
      return false
    throw error
  }
}

/** Creates an isolated temp root cleaned up automatically when the test finishes. */
async function createTempRoot(context: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codebook-home-symlink-'))
  context.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

test('readAllowHomeSkillDirectorySymlinks honors only machine-local globalValue === true and ignores workspace overrides', () => {
  // Arrange
  const unset = { inspect: () => undefined }
  const workspaceOnly = {
    inspect: () => ({
      globalValue: undefined,
      workspaceValue: true,
      workspaceFolderValue: true,
    }),
  }
  const globalFalse = {
    inspect: () => ({ globalValue: false, workspaceValue: true }),
  }
  const globalTrue = {
    inspect: () => ({ globalValue: true, workspaceValue: false }),
  }

  // Act & Assert
  assert.equal(readAllowHomeSkillDirectorySymlinks(undefined), false)
  assert.equal(readAllowHomeSkillDirectorySymlinks({}), false)
  assert.equal(readAllowHomeSkillDirectorySymlinks(unset), false)
  assert.equal(readAllowHomeSkillDirectorySymlinks(workspaceOnly), false)
  assert.equal(readAllowHomeSkillDirectorySymlinks(globalFalse), false)
  assert.equal(readAllowHomeSkillDirectorySymlinks(globalTrue), true)
})

test('extension/package.json declares codebook.skill.allowHomeDirectorySymlinks as application-scoped, ignoreSync, default false', async () => {
  // Arrange
  const packageJsonPath = join(__dirname, '..', '..', 'package.json')
  const manifest = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
    contributes: {
      configuration: {
        properties: Record<
          string,
          {
            type?: string
            default?: unknown
            scope?: string
            ignoreSync?: boolean
          }
        >
      }
    }
  }

  // Act
  const setting =
    manifest.contributes.configuration.properties[
      'codebook.skill.allowHomeDirectorySymlinks'
    ]

  // Assert
  assert.ok(setting)
  assert.equal(setting.type, 'boolean')
  assert.equal(setting.default, false)
  assert.equal(setting.scope, 'application')
  assert.equal(setting.ignoreSync, true)
})

test('isVerifiedHomeAncestorSymlink accepts POSIX user-owned symlinks strictly inside home (relative, absolute, multi-hop, 0o777 link mode) and rejects unsafe targets', async (context) => {
  if (process.platform === 'win32') return context.skip('POSIX-only test')
  // Arrange
  const root = await createTempRoot(context)
  const homeRoot = join(root, 'home')
  const outsideRoot = join(root, 'outside')
  const dotfilesConfig = join(homeRoot, 'dotfiles', '.config')
  const nestedTarget = join(homeRoot, 'dotfiles', 'nested', 'real-config')
  const worldWritableDir = join(homeRoot, 'public-dir')
  const insideWorldWritable = join(worldWritableDir, 'config')
  const regularFile = join(homeRoot, 'dotfiles', 'file.txt')
  await mkdir(dotfilesConfig, { recursive: true, mode: 0o700 })
  await mkdir(nestedTarget, { recursive: true, mode: 0o700 })
  await mkdir(insideWorldWritable, { recursive: true, mode: 0o700 })
  await mkdir(outsideRoot, { recursive: true, mode: 0o700 })
  await chmod(worldWritableDir, 0o777)
  await writeFile(regularFile, 'not a dir\n', 'utf8')

  const relativeLink = join(homeRoot, '.config')
  const absoluteLink = join(homeRoot, '.abs-config')
  const hop2 = join(homeRoot, 'dotfiles', 'hop-link')
  const hop1 = join(homeRoot, '.chained-config')
  const outsideLink = join(homeRoot, '.outside-config')
  const selfHomeLink = join(homeRoot, '.self-home')
  const fileLink = join(homeRoot, '.file-link')
  const danglingLink = join(homeRoot, '.dangling-link')
  const worldWritableLink = join(homeRoot, '.world-writable')
  const bounceOutside = join(outsideRoot, 'bounce')
  const bounceLink = join(homeRoot, '.bounce-link')

  const created = await Promise.all([
    trySymlink('dotfiles/.config', relativeLink),
    trySymlink(dotfilesConfig, absoluteLink),
    trySymlink('nested/real-config', hop2),
    trySymlink('dotfiles/hop-link', hop1),
    trySymlink(outsideRoot, outsideLink),
    trySymlink(homeRoot, selfHomeLink),
    trySymlink(regularFile, fileLink),
    trySymlink(join(homeRoot, 'missing-target'), danglingLink),
    trySymlink(insideWorldWritable, worldWritableLink),
    trySymlink(dotfilesConfig, bounceOutside),
    trySymlink(bounceOutside, bounceLink),
  ])
  if (created.includes(false)) return context.skip(LINK_NOT_ALLOWED)

  const currentUid = (process.geteuid ?? process.getuid)?.()
  assert.ok(currentUid !== undefined)

  // Act & Assert: valid links pass (including BigInt uid comparison and synthetic 0o777 Linux symlink mode)
  const relStats = await lstat(relativeLink, { bigint: true })
  assert.equal(
    await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, relStats),
    true,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, {
      isSymbolicLink: () => true,
      uid: BigInt(currentUid),
    }),
    true,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      absoluteLink,
      await lstat(absoluteLink, { bigint: true }),
    ),
    true,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      hop1,
      await lstat(hop1, { bigint: true }),
    ),
    true,
  )

  // Act & Assert: unsafe conditions all return false
  assert.equal(
    await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, relStats, {
      platform: 'win32',
    }),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, relStats, {
      getuid: undefined,
    }),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, relStats, {
      getuid: () => currentUid + 1,
    }),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      outsideLink,
      await lstat(outsideLink, { bigint: true }),
    ),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      selfHomeLink,
      await lstat(selfHomeLink, { bigint: true }),
    ),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      fileLink,
      await lstat(fileLink, { bigint: true }),
    ),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      danglingLink,
      await lstat(danglingLink, { bigint: true }),
    ),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      worldWritableLink,
      await lstat(worldWritableLink, { bigint: true }),
    ),
    false,
  )
  assert.equal(
    await isVerifiedHomeAncestorSymlink(
      homeRoot,
      bounceLink,
      await lstat(bounceLink, { bigint: true }),
    ),
    false,
  )
})

test('Devin Desktop skill setup, reconnect upgrade, and removal work through ~/.config -> ~/dotfiles/.config only when allowHomeDirectorySymlinks is true, preserving dotfiles and sibling files', async (context) => {
  if (process.platform === 'win32') return context.skip('POSIX-only test')
  // Arrange
  const root = await createTempRoot(context)
  const extV1 = await createExtensionFixture(root, '1.0.0')
  const extV2 = await createExtensionFixture(root, '1.0.1')
  const storageRoot = join(root, 'storage')
  const homeRoot = join(root, 'home')
  const dotfilesConfig = join(homeRoot, 'dotfiles', '.config')
  const devinDir = join(dotfilesConfig, 'devin')
  const mcpConfigPath = join(devinDir, 'mcp_config.json')
  await mkdir(storageRoot, { recursive: true, mode: 0o700 })
  await mkdir(devinDir, { recursive: true, mode: 0o700 })
  await writeFile(mcpConfigPath, '{"mcpServers":{}}\n', 'utf8')
  const configLink = join(homeRoot, '.config')
  if (!(await trySymlink('dotfiles/.config', configLink)))
    return context.skip(LINK_NOT_ALLOWED)

  // Act & Assert: default (false) keeps exact Cycle 0046 fail-closed refusal
  await assert.rejects(
    () => deployDevinSkill(extV1, storageRoot, homeRoot),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        `Codebook will not follow a non-directory skill path: ${configLink}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Set Up AI Chat again.`,
  )
  assert.equal(existsSync(join(devinDir, 'skills')), false)

  // Act: opt-in deploy, reconnect verify, upgrade, and removal
  const optIn = { allowHomeDirectorySymlinks: true }
  const installed = await deployDevinSkill(extV1, storageRoot, homeRoot, optIn)
  const verified = await verifyManagedDevinSkill(
    extV1,
    storageRoot,
    homeRoot,
    optIn,
  )
  const upgraded = await verifyManagedDevinSkill(
    extV2,
    storageRoot,
    homeRoot,
    optIn,
  )
  // Toggling opt-in back off fails closed on verify and remove without deleting files.
  await assert.rejects(
    () => verifyManagedDevinSkill(extV2, storageRoot, homeRoot),
    /Codebook will not follow a missing or redirected skill directory/,
  )
  await assert.rejects(
    () => removeManagedDevinSkill(storageRoot, homeRoot),
    /Codebook will not follow a missing or redirected skill directory/,
  )
  const removed = await removeManagedDevinSkill(storageRoot, homeRoot, optIn)

  // Assert
  assert.equal(installed.status, 'installed')
  assert.equal(verified.status, 'current')
  assert.equal(upgraded.status, 'updated')
  assert.equal(removed.status, 'removed')
  // Symlinked parent ~/.config, dotfiles dir, and sibling mcp_config.json remain untouched.
  assert.equal((await lstat(configLink)).isSymbolicLink(), true)
  assert.equal(await readFile(mcpConfigPath, 'utf8'), '{"mcpServers":{}}\n')
  assert.equal(existsSync(join(devinDir, 'skills', 'codebook')), false)
})

test('opt-in allowHomeDirectorySymlinks works for Cursor, Claude Code, and Antigravity ancestors while still refusing leaf codebook folder, leaf SKILL.md, and out-of-home symlinks', async (context) => {
  if (process.platform === 'win32') return context.skip('POSIX-only test')
  // Arrange
  const root = await createTempRoot(context)
  const extV1 = await createExtensionFixture(root, '1.0.0')
  const storageRoot = join(root, 'storage')
  const homeRoot = join(root, 'home')
  const outsideConfig = join(root, 'outside-config')
  await mkdir(storageRoot, { recursive: true, mode: 0o700 })
  await mkdir(join(homeRoot, 'dotfiles', 'cursor'), {
    recursive: true,
    mode: 0o700,
  })
  await mkdir(join(homeRoot, 'dotfiles', 'claude'), {
    recursive: true,
    mode: 0o700,
  })
  await mkdir(join(homeRoot, 'dotfiles', 'gemini-config'), {
    recursive: true,
    mode: 0o700,
  })
  await mkdir(join(homeRoot, '.gemini'), { recursive: true, mode: 0o700 })
  await mkdir(outsideConfig, { recursive: true, mode: 0o700 })

  const linksOk = await Promise.all([
    trySymlink('dotfiles/cursor', join(homeRoot, '.cursor')),
    trySymlink('dotfiles/claude', join(homeRoot, '.claude')),
    trySymlink(
      join(homeRoot, 'dotfiles', 'gemini-config'),
      join(homeRoot, '.gemini', 'config'),
    ),
    trySymlink(outsideConfig, join(homeRoot, '.config')),
  ])
  if (linksOk.includes(false)) return context.skip(LINK_NOT_ALLOWED)

  const optIn = { allowHomeDirectorySymlinks: true }

  // Act & Assert: Cursor, Claude, Antigravity deploy, verify, and remove cleanly through verified in-home ancestors
  assert.equal(
    (await deployCursorSkill(extV1, storageRoot, homeRoot, optIn)).status,
    'installed',
  )
  assert.equal(
    (await verifyManagedCursorSkill(extV1, storageRoot, homeRoot, optIn))
      .status,
    'current',
  )
  assert.equal(
    (await removeManagedCursorSkill(storageRoot, homeRoot, optIn)).status,
    'removed',
  )

  assert.equal(
    (await deployClaudeSkill(extV1, storageRoot, homeRoot, optIn)).status,
    'installed',
  )
  assert.equal(
    (await verifyManagedClaudeSkill(extV1, storageRoot, homeRoot, optIn))
      .status,
    'current',
  )
  assert.equal(
    await refreshClaudeCode({
      extensionPath: extV1,
      storageRoot,
      homeRoot,
      claudeExtensionPath: undefined,
      resolveNode: async () => process.execPath,
      allowHomeDirectorySymlinks: true,
    }),
    'refreshed',
  )
  assert.equal(
    (await removeManagedClaudeSkill(storageRoot, homeRoot, optIn)).status,
    'removed',
  )

  assert.equal(
    (await deployAntigravitySkill(extV1, storageRoot, homeRoot, optIn)).status,
    'installed',
  )
  assert.equal(
    (await verifyManagedAntigravitySkill(extV1, storageRoot, homeRoot, optIn))
      .status,
    'current',
  )
  assert.equal(
    (await removeManagedAntigravitySkill(storageRoot, homeRoot, optIn)).status,
    'removed',
  )

  // Act & Assert: out-of-$HOME symlink (~/.config -> outside-config) stays refused even with opt-in
  await assert.rejects(
    () => deployDevinSkill(extV1, storageRoot, homeRoot, optIn),
    /Codebook will not follow a non-directory skill path/,
  )

  // Act & Assert: leaf codebook folder symlink stays refused even with opt-in
  const leafTarget = join(homeRoot, 'dotfiles', 'my-skill')
  await mkdir(leafTarget, { recursive: true, mode: 0o700 })
  await trySymlink(
    leafTarget,
    join(homeRoot, 'dotfiles', 'cursor', 'skills', 'codebook'),
  )
  await assert.rejects(
    () => deployCursorSkill(extV1, storageRoot, homeRoot, optIn),
    /Codebook will not follow a non-directory skill path/,
  )

  // Act & Assert: leaf SKILL.md symlink stays refused even with opt-in
  const claudeCodebookDir = join(
    homeRoot,
    'dotfiles',
    'claude',
    'skills',
    'codebook',
  )
  const decoySkill = join(homeRoot, 'dotfiles', 'decoy-skill.md')
  await mkdir(claudeCodebookDir, { recursive: true, mode: 0o700 })
  await writeFile(decoySkill, 'decoy\n', 'utf8')
  await trySymlink(decoySkill, join(claudeCodebookDir, 'SKILL.md'))
  await assert.rejects(
    () => deployClaudeSkill(extV1, storageRoot, homeRoot, optIn),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        `Codebook will not read through a link: ${join(homeRoot, '.claude', 'skills', 'codebook', 'SKILL.md')}. Remove the link, then run Codebook: Set Up AI Chat again.`,
  )
  assert.equal(await readFile(decoySkill, 'utf8'), 'decoy\n')
})

test('ensureAntigravityWikiSkill and refreshAntigravity succeed through symlinked ~/.gemini/config when opted in, while removeAntigravitySetup removes the skill and preserves independent MCP config symlink refusal', async (context) => {
  if (process.platform === 'win32') return context.skip('POSIX-only test')
  // Arrange
  const root = await createTempRoot(context)
  const extV1 = await createExtensionFixture(root, '1.0.0')
  const extV2 = await createExtensionFixture(root, '1.0.1')
  const storageRoot = join(root, 'storage')
  const homeRoot = join(root, 'home')
  const realGeminiConfig = join(homeRoot, 'dotfiles', 'gemini-config')
  await mkdir(storageRoot, { recursive: true, mode: 0o700 })
  await mkdir(realGeminiConfig, { recursive: true, mode: 0o700 })
  await mkdir(join(homeRoot, '.gemini'), { recursive: true, mode: 0o700 })
  const linkedGeminiConfig = join(homeRoot, '.gemini', 'config')
  if (!(await trySymlink(realGeminiConfig, linkedGeminiConfig)))
    return context.skip(LINK_NOT_ALLOWED)

  // Act: Wiki-only skill prepare and upgrade refresh succeed under opt-in
  await ensureAntigravityWikiSkill({
    extensionPath: extV1,
    storageRoot,
    homeRoot,
    isAborted: () => false,
    allowHomeDirectorySymlinks: true,
  })
  const refreshed = await refreshAntigravity({
    extensionPath: extV2,
    storageRoot,
    homeRoot,
    resolveNode: async () => process.execPath,
    allowHomeDirectorySymlinks: true,
  })
  assert.equal(refreshed, 'refreshed')
  const upgradedBody = await readFile(
    join(realGeminiConfig, 'skills', 'codebook', 'SKILL.md'),
    'utf8',
  )
  assert.match(upgradedBody, /1\.0\.1/)

  // Arrange partial removal: write an MCP entry record alongside the installed skill.
  await writeAntigravityEntryRecord(
    storageRoot,
    { command: process.execPath, args: ['/tmp/launcher.cjs', '/tmp/agent'] },
    'waiting',
  )

  // Act & Assert: removeAntigravitySetup removes the skill cleanly while preserving MCP config's independent symlink refusal and truthful recovery wording.
  await assert.rejects(
    () =>
      removeAntigravitySetup({
        extensionPath: extV2,
        storageRoot,
        homeRoot,
        resolveNode: async () => process.execPath,
        allowHomeDirectorySymlinks: true,
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Codebook will not follow a redirected folder on the way to ~/.gemini/config/mcp_config.json: ~/.gemini/config. Codebook changed nothing and kept its record of the entry. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Remove Antigravity Setup again. The skill was removed.",
  )
  assert.equal(existsSync(join(realGeminiConfig, 'skills', 'codebook')), false)
  assert.equal((await lstat(linkedGeminiConfig)).isSymbolicLink(), true)
})
