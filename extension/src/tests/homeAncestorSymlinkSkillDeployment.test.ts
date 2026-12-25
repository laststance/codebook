import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  readAntigravityEntryRecord,
  writeAntigravityEntryRecord,
} from '../antigravityMcpEntry'
import {
  ensureAntigravityWikiSkill,
  refreshAntigravity,
  removeAntigravitySetup,
} from '../antigravitySetup'
import { refreshClaudeCode, removeClaudeCodeSetup } from '../claudeCodeSetup'
import {
  ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING,
  HOME_ANCESTOR_SYMLINK_MAX_HOPS,
} from '../constants'
import {
  deployAntigravitySkill,
  deployClaudeSkill,
  deployCursorSkill,
  deployDevinSkill,
  removeManagedAntigravitySkill,
  removeManagedCursorSkill,
  removeManagedDevinSkill,
  verifyManagedAntigravitySkill,
  verifyManagedClaudeSkill,
  verifyManagedCursorSkill,
  verifyManagedDevinSkill,
  type SkillDeploymentOptions,
} from '../cursorSkillDeployment'
import type * as ExtensionModule from '../extension'
import { readAllowHomeSkillDirectorySymlinks } from '../utils/allowHomeSkillDirectorySymlinksSetting'
import {
  isVerifiedHomeAncestorSymlink,
  resolveVerifiedHomeAncestorSymlink,
} from '../utils/isVerifiedHomeAncestorSymlink'

import { createFakeFileWatching } from './utils/fakeFileWatching'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** Creates an isolated temporary test root and registers automatic cleanup. */
async function createTempRoot(context: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codebook-home-symlink-'))
  context.after(() => removeTestFolder(root))
  return root
}

/** Creates a minimal installed extension folder containing a valid bundled `SKILL.md` and `references/`. */
async function createExtensionFixture(
  root: string,
  version: string,
): Promise<string> {
  const extDir = join(root, `ext-${version}`)
  const skillDir = join(extDir, 'skills', 'codebook')
  await mkdir(join(extDir, 'scripts'), { recursive: true })
  await mkdir(skillDir, { recursive: true })
  await writeFile(
    join(extDir, 'package.json'),
    JSON.stringify({ name: 'codebook', version }),
    'utf8',
  )
  await writeFile(
    join(skillDir, 'SKILL.md'),
    `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "${version}"\n---\n\nCodebook skill ${version} ({{CODEBOOK_PUBLISHER_PATH}})\n`,
    'utf8',
  )
  await writeSkillReferences(skillDir)
  await writeFile(join(skillDir, 'publish-wiki.mjs'), '// publish\n', 'utf8')
  return extDir
}

/** Writes an executable fake Node stub for Claude / Antigravity setup refresh tests. */
async function createFakeNode(root: string): Promise<string> {
  const fakeNode = join(root, 'node-stub')
  await writeFile(fakeNode, '#!/bin/sh\necho v24.0.0\n', { mode: 0o700 })
  return fakeNode
}

// Value: protects=machine-local opt-in setting reads strictly from globalValue and rejects workspace/folder overrides; fails_when=workspaceValue/workspaceFolderValue/defaultValue or non-boolean truthy values enable symlink traversal or wrong section key is inspected; why_new=Cycle 0184 Part 1 (#460); seam=pure setting helper
test('readAllowHomeSkillDirectorySymlinks honors only machine-local globalValue === true for the exact setting key and ignores workspace overrides', () => {
  // Arrange
  const seenSections: string[] = []
  const inspectForKey = (
    result:
      | {
          globalValue?: unknown
          workspaceValue?: unknown
          workspaceFolderValue?: unknown
          defaultValue?: unknown
        }
      | undefined,
  ) => ({
    inspect: (section: string) => {
      seenSections.push(section)
      return section === ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING
        ? result
        : undefined
    },
  })

  // Act & Assert
  assert.equal(readAllowHomeSkillDirectorySymlinks(undefined), false)
  assert.equal(readAllowHomeSkillDirectorySymlinks({}), false)
  assert.equal(
    readAllowHomeSkillDirectorySymlinks(inspectForKey(undefined)),
    false,
  )
  assert.equal(
    readAllowHomeSkillDirectorySymlinks(
      inspectForKey({
        globalValue: false,
        workspaceValue: true,
        workspaceFolderValue: true,
      }),
    ),
    false,
  )
  assert.equal(
    readAllowHomeSkillDirectorySymlinks(
      inspectForKey({
        globalValue: undefined,
        workspaceValue: true,
        defaultValue: true,
      }),
    ),
    false,
  )
  assert.equal(
    readAllowHomeSkillDirectorySymlinks(
      inspectForKey({
        globalValue: 'true',
      }),
    ),
    false,
  )
  assert.equal(
    readAllowHomeSkillDirectorySymlinks(
      inspectForKey({
        globalValue: true,
        workspaceValue: false,
      }),
    ),
    true,
  )
  assert.deepEqual(
    seenSections,
    Array(5).fill('skill.allowHomeDirectorySymlinks'),
  )
})

// Value: protects=package.json declares machine-local application-scoped ignoreSync boolean setting defaulting to false; fails_when=scope allows workspace/remote injection, ignoreSync is omitted, or default flips to true; why_new=Cycle 0184 Part 1 (#460); seam=extension manifest contract
test('extension/package.json declares codebook.skill.allowHomeDirectorySymlinks as application-scoped, ignoreSync, default false', async () => {
  // Arrange
  const manifestPath = resolve(__dirname, '../../package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    contributes?: {
      configuration?: {
        properties?: Record<
          string,
          {
            type?: string
            default?: unknown
            scope?: string
            ignoreSync?: boolean
            description?: string
          }
        >
      }
    }
  }

  // Act
  const setting =
    manifest.contributes?.configuration?.properties?.[
      `codebook.${ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING}`
    ]

  // Assert
  assert.ok(setting)
  assert.equal(setting.type, 'boolean')
  assert.equal(setting.default, false)
  assert.equal(setting.scope, 'application')
  assert.equal(setting.ignoreSync, true)
  assert.match(setting.description ?? '', /macOS and Linux/)
})

// Value: protects=POSIX component-by-component ancestor symlink verifier accepts safe user-owned in-$HOME symlinks (incl. Linux 0o777 link mode, symlinked homeRoot, relative ../ hops, the longest link chain the system follows, exact 40-hop limit) and blocks every bypass (subpath /tmp bounce, trailing-slash bypass, lexical .. cancellation, world-writable parent or homeRoot, 41-hop overflow, cycles, win32, wrong UID); fails_when=any exploit path returns true or valid dotfiles setup returns false; why_new=Cycle 0184 Part 1 (#460) + OCR 1/4 hardening; seam=real POSIX filesystem symlinks + lstat
test(
  'isVerifiedHomeAncestorSymlink enforces component-by-component POSIX containment, ownership, permissions, and exact hop limit',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const root = await createTempRoot(context)
    const homeRoot = join(root, 'home')
    const homeLink = join(root, 'home-link')
    const outsideDir = join(root, 'outside')
    const realConfig = join(homeRoot, 'dotfiles', '.config')
    const nestedReal = join(homeRoot, 'dotfiles', 'nested', 'real-config')
    const sharedFromWork = join(
      homeRoot,
      'dotfiles',
      'profiles',
      'shared-config',
    )
    const workProfile = join(homeRoot, 'dotfiles', 'profiles', 'work')
    const worldWritableDir = join(homeRoot, 'dotfiles', 'world-writable')
    const worldWritableParent = join(homeRoot, 'world-parent')
    const worldWritableHome = join(root, 'world-home')
    const fileTarget = join(homeRoot, 'dotfiles', 'regular-file')

    await mkdir(realConfig, { recursive: true, mode: 0o700 })
    await mkdir(nestedReal, { recursive: true, mode: 0o700 })
    await mkdir(sharedFromWork, { recursive: true, mode: 0o700 })
    await mkdir(workProfile, { recursive: true, mode: 0o700 })
    await mkdir(outsideDir, { recursive: true, mode: 0o700 })
    await mkdir(worldWritableDir, { recursive: true, mode: 0o700 })
    await mkdir(worldWritableParent, { recursive: true, mode: 0o700 })
    await mkdir(join(worldWritableHome, 'dotfiles', '.config'), {
      recursive: true,
      mode: 0o700,
    })
    await chmod(worldWritableDir, 0o777)
    await chmod(worldWritableParent, 0o777)
    await chmod(worldWritableHome, 0o777)
    await writeFile(fileTarget, 'not a dir\n', 'utf8')

    // Valid layouts: relative, absolute, multi-hop, symlinked homeRoot, valid ../ across symlink
    await symlink(homeRoot, homeLink)
    const relativeLink = join(homeRoot, '.config')
    const absoluteLink = join(homeRoot, '.cursor')
    const intermediateHop = join(homeRoot, 'dotfiles', 'hop-link')
    const multiHopLink = join(homeRoot, '.claude')
    const currentProfileLink = join(homeRoot, 'dotfiles', 'current')
    const relativeDotDotAcrossLink = join(homeRoot, '.dotdot-valid')
    const trailingSlashValidLink = join(homeRoot, '.trailing-valid')
    const homeLinkLogicalAbs = join(homeRoot, '.home-link-logical-abs')
    const homeLinkCanonicalAbs = join(homeRoot, '.home-link-canonical-abs')
    const dotSegmentValidLink = join(homeRoot, '.dot-segment-valid')
    await symlink('dotfiles/.config', relativeLink)
    await symlink(realConfig, absoluteLink)
    await symlink('nested/real-config', intermediateHop)
    await symlink('dotfiles/hop-link', multiHopLink)
    await symlink('profiles/work', currentProfileLink)
    await symlink('dotfiles/current/../shared-config', relativeDotDotAcrossLink)
    await symlink(`${homeRoot}/dotfiles/hop-link/`, trailingSlashValidLink)
    await symlink(join(homeLink, 'dotfiles', '.config'), homeLinkLogicalAbs)
    await symlink(await realpath(realConfig), homeLinkCanonicalAbs)
    await symlink('./dotfiles/./.config', dotSegmentValidLink)

    // Invalid layouts: outside, subpath bounce via outside, intermediate in-home bounce, trailing-slash bounce,
    // lexical .. bounce, transient .. above $HOME, world-writable intermediate dir, self-home, file, dangling, world-writable target/parent/home, cycle
    const outsideLink = join(homeRoot, '.outside')
    const outsideBounce = join(outsideDir, 'attacker-bounce')
    const bounceLink = join(homeRoot, '.bounce')
    const subpathBounceLink = join(homeRoot, '.subpath-bounce')
    const dotBounceLink = join(homeRoot, '.dot-bounce')
    const inHomeBounceLink = join(homeRoot, 'dotfiles', 'in-home-bounce')
    const viaInHomeBounceLink = join(homeRoot, '.via-in-home-bounce')
    const trailingSlashBounceLink = join(homeRoot, '.trailing-bounce')
    const lexicalBounceLink = join(homeRoot, '.lexical-bounce')
    const transientEscapeLink = join(homeRoot, '.transient-escape')
    const relativeEscapeLink = join(homeRoot, '.relative-escape')
    const worldWritableMid = join(homeRoot, 'dotfiles', 'ww-mid')
    const safeLeafUnderWorldMid = join(worldWritableMid, 'safe-leaf')
    const worldWritableMidLink = join(homeRoot, '.ww-intermediate')
    const selfHomeLink = join(homeRoot, '.self-home')
    const fileLink = join(homeRoot, '.file-link')
    const danglingLink = join(homeRoot, '.dangling')
    const worldWritableLink = join(homeRoot, '.world-writable')
    const underWorldParentAbs = join(worldWritableParent, 'devin-abs')
    const underWorldParentRel = join(worldWritableParent, 'devin-rel')
    const underWorldHomeLink = join(worldWritableHome, '.config')
    const folderOutsideHomeLink = join(outsideDir, 'external-link')
    const loopA = join(homeRoot, '.loop-a')
    const loopB = join(homeRoot, '.loop-b')

    await mkdir(safeLeafUnderWorldMid, { recursive: true, mode: 0o700 })
    await chmod(worldWritableMid, 0o777)
    await symlink(outsideDir, outsideLink)
    await symlink(join(homeRoot, 'dotfiles'), outsideBounce)
    await symlink(outsideBounce, bounceLink)
    await symlink(join(outsideBounce, '.config'), subpathBounceLink)
    await symlink(`${outsideBounce}/.`, dotBounceLink)
    await symlink(outsideBounce, inHomeBounceLink)
    await symlink('dotfiles/in-home-bounce/.config', viaInHomeBounceLink)
    await symlink(`${inHomeBounceLink}/`, trailingSlashBounceLink)
    await symlink(
      'dotfiles/in-home-bounce/../../dotfiles/.config',
      lexicalBounceLink,
    )
    await symlink('../home/dotfiles/.config', transientEscapeLink)
    await symlink('../outside', relativeEscapeLink)
    await symlink('dotfiles/ww-mid/safe-leaf', worldWritableMidLink)
    await symlink(homeRoot, selfHomeLink)
    await symlink(fileTarget, fileLink)
    await symlink(join(homeRoot, 'dotfiles', 'missing'), danglingLink)
    await symlink(worldWritableDir, worldWritableLink)
    await symlink(realConfig, underWorldParentAbs)
    await symlink('../dotfiles/.config', underWorldParentRel)
    await symlink('dotfiles/.config', underWorldHomeLink)
    await symlink(realConfig, folderOutsideHomeLink)
    await symlink('.loop-b', loopA)
    await symlink('.loop-a', loopB)

    // OS-traversable hop boundary: build a relative chain so each hop consumes 1 kernel symlink hop,
    // verifying acceptance up to min(OS SYMLOOP_MAX, HOME_ANCESTOR_SYMLINK_MAX_HOPS) and rejection on ELOOP / > 40 hops.
    const chainDir = join(homeRoot, 'dotfiles', 'chain')
    await mkdir(chainDir, { recursive: true, mode: 0o700 })
    let relativeTarget = '../.config'
    for (let hop = 1; hop <= HOME_ANCESTOR_SYMLINK_MAX_HOPS + 1; hop += 1) {
      const linkPath = join(chainDir, `hop-${hop}`)
      await symlink(relativeTarget, linkPath)
      relativeTarget = `hop-${hop}`
    }
    const maxValidHopLink = join(chainDir, 'hop-16')
    // The longest chain this system still follows: 32 links on macOS, 40 on Linux.
    let longestFollowedHops = 16
    let overflowHopLink = join(
      chainDir,
      `hop-${HOME_ANCESTOR_SYMLINK_MAX_HOPS + 1}`,
    )
    for (let hop = 17; hop <= HOME_ANCESTOR_SYMLINK_MAX_HOPS + 1; hop += 1) {
      const candidate = join(chainDir, `hop-${hop}`)
      const kernelResolved = await realpath(candidate).catch(() => undefined)
      if (kernelResolved === undefined) {
        overflowHopLink = candidate
        break
      }
      longestFollowedHops = hop
    }
    const fortyOneHopLink = join(
      chainDir,
      `hop-${HOME_ANCESTOR_SYMLINK_MAX_HOPS + 1}`,
    )

    const currentUid = (process.geteuid ?? process.getuid)?.()
    assert.notEqual(currentUid, undefined)

    // Act & Assert: valid symlinks pass, including explicit Linux 0o120777n symlink mode and symlinked homeRoot
    const relStats = await lstat(relativeLink, { bigint: true })
    assert.equal(
      await resolveVerifiedHomeAncestorSymlink(
        homeRoot,
        relativeLink,
        relStats,
      ),
      await realpath(realConfig),
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, relStats),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeRoot,
        dotSegmentValidLink,
        await lstat(dotSegmentValidLink, { bigint: true }),
      ),
      true,
    )
    const linuxLinkStats = {
      isSymbolicLink: () => true,
      uid: BigInt(currentUid!),
      mode: 0o120777n,
    }
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeRoot,
        relativeLink,
        linuxLinkStats,
      ),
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
        multiHopLink,
        await lstat(multiHopLink, { bigint: true }),
      ),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeRoot,
        relativeDotDotAcrossLink,
        await lstat(relativeDotDotAcrossLink, { bigint: true }),
      ),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeRoot,
        trailingSlashValidLink,
        await lstat(trailingSlashValidLink, { bigint: true }),
      ),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeLink,
        join(homeLink, '.config'),
        await lstat(join(homeLink, '.config'), { bigint: true }),
      ),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeLink,
        join(homeLink, '.home-link-logical-abs'),
        await lstat(join(homeLink, '.home-link-logical-abs'), { bigint: true }),
      ),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeLink,
        join(homeLink, '.home-link-canonical-abs'),
        await lstat(join(homeLink, '.home-link-canonical-abs'), {
          bigint: true,
        }),
      ),
      true,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        homeRoot,
        maxValidHopLink,
        await lstat(maxValidHopLink, { bigint: true }),
      ),
      true,
    )
    assert.ok(
      longestFollowedHops >= 30 && longestFollowedHops <= 40,
      `this system follows ${longestFollowedHops} links`,
    )
    const longestFollowedLink = join(chainDir, `hop-${longestFollowedHops}`)
    assert.equal(
      await resolveVerifiedHomeAncestorSymlink(
        homeRoot,
        longestFollowedLink,
        await lstat(longestFollowedLink, { bigint: true }),
      ),
      await realpath(realConfig),
    )

    // Act & Assert: every unsafe platform, UID, bypass, parent, loop, and hop-limit overflow fails closed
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
        getuid: () => currentUid! + 1,
      }),
      false,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(homeRoot, relativeLink, {
        isSymbolicLink: () => true,
        uid: BigInt(currentUid! + 1),
      }),
      false,
    )
    for (const badLink of [
      outsideLink,
      bounceLink,
      subpathBounceLink,
      dotBounceLink,
      viaInHomeBounceLink,
      trailingSlashBounceLink,
      lexicalBounceLink,
      transientEscapeLink,
      relativeEscapeLink,
      worldWritableMidLink,
      selfHomeLink,
      fileLink,
      danglingLink,
      worldWritableLink,
      underWorldParentAbs,
      underWorldParentRel,
      folderOutsideHomeLink,
      loopA,
      overflowHopLink,
      fortyOneHopLink,
    ]) {
      assert.equal(
        await isVerifiedHomeAncestorSymlink(
          homeRoot,
          badLink,
          await lstat(badLink, { bigint: true }),
        ),
        false,
        `expected rejection for ${badLink}`,
      )
    }
    // Stale/forged symlink stats against a real directory must fail closed (context.hops === hopsBeforeLeaf)
    assert.equal(
      await isVerifiedHomeAncestorSymlink(homeRoot, realConfig, {
        isSymbolicLink: () => true,
        uid: BigInt(currentUid!),
      }),
      false,
    )
    // Filesystem root `/` as $HOME under uid 0 must fail closed (never widen containment to `/`)
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        '/',
        '/.config',
        { isSymbolicLink: () => true, uid: 0n },
        { getuid: () => 0 },
      ),
      false,
    )
    assert.equal(
      await isVerifiedHomeAncestorSymlink(
        worldWritableHome,
        underWorldHomeLink,
        await lstat(underWorldHomeLink, { bigint: true }),
      ),
      false,
    )
  },
)

// Value: protects=Devin Desktop dotfiles ~/.config -> ~/dotfiles/.config lifecycle (Issue #460): default false stays refused byte-identically, opt-in true succeeds across deploy/verify/upgrade/remove, toggling back off refuses without deleting SKILL.md, and dotfiles symlink & sibling files remain intact; fails_when=default accepts symlink, opt-in fails, opt-off deletes SKILL.md, or removal touches sibling dotfiles; why_new=Cycle 0184 Part 1 (#460); seam=real cursorSkillDeployment Devin host APIs
test(
  'Devin Desktop skill setup, reconnect upgrade, and removal work through ~/.config -> ~/dotfiles/.config only when allowHomeDirectorySymlinks is true, preserving dotfiles and sibling files',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const root = await createTempRoot(context)
    const extV1 = await createExtensionFixture(root, '1.0.0')
    const extV2 = await createExtensionFixture(root, '1.0.1')
    const storageRoot = join(root, 'storage')
    const homeRoot = join(root, 'home')
    const dotfilesConfig = join(homeRoot, 'dotfiles', '.config')
    const devinDir = join(dotfilesConfig, 'devin')
    const siblingMcpConfig = join(devinDir, 'mcp_config.json')
    await mkdir(storageRoot, { recursive: true, mode: 0o700 })
    await mkdir(devinDir, { recursive: true, mode: 0o700 })
    await writeFile(siblingMcpConfig, '{"mcpServers":{}}\n', 'utf8')
    const configLink = join(homeRoot, '.config')
    await symlink('dotfiles/.config', configLink)

    // Act & Assert: default (false) refuses byte-identically and touches nothing
    await assert.rejects(
      () => deployDevinSkill(extV1, storageRoot, homeRoot),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a non-directory skill path: ${configLink}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(existsSync(join(devinDir, 'skills')), false)

    // Act & Assert: opt-in (true) deploys, verifies, upgrades, and removes cleanly
    const optIn: SkillDeploymentOptions = { allowHomeDirectorySymlinks: true }
    const installed = await deployDevinSkill(
      extV1,
      storageRoot,
      homeRoot,
      optIn,
    )
    assert.equal(installed.status, 'installed')
    assert.equal(
      installed.path,
      join(homeRoot, '.config', 'devin', 'skills', 'codebook', 'SKILL.md'),
    )
    assert.match(
      await readFile(join(devinDir, 'skills', 'codebook', 'SKILL.md'), 'utf8'),
      /Codebook skill 1\.0\.0/,
    )

    const upgraded = await verifyManagedDevinSkill(
      extV2,
      storageRoot,
      homeRoot,
      optIn,
    )
    assert.equal(upgraded.status, 'updated')
    assert.match(
      await readFile(join(devinDir, 'skills', 'codebook', 'SKILL.md'), 'utf8'),
      /Codebook skill 1\.0\.1/,
    )

    // Toggling opt-in back off immediately re-engages refusal with exact wording and leaves SKILL.md untouched
    await assert.rejects(
      () => verifyManagedDevinSkill(extV2, storageRoot, homeRoot),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a missing or redirected skill directory: ${configLink}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Set Up AI Chat again.`,
    )
    await assert.rejects(
      () => removeManagedDevinSkill(storageRoot, homeRoot),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a missing or redirected skill directory: ${configLink}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Remove Devin Desktop Setup again.`,
    )
    assert.equal(
      existsSync(join(devinDir, 'skills', 'codebook', 'SKILL.md')),
      true,
    )

    const removed = await removeManagedDevinSkill(storageRoot, homeRoot, optIn)
    assert.equal(removed.status, 'removed')
    assert.equal(existsSync(join(devinDir, 'skills', 'codebook')), false)
    assert.equal((await lstat(configLink)).isSymbolicLink(), true)
    assert.equal(
      await readFile(siblingMcpConfig, 'utf8'),
      '{"mcpServers":{}}\n',
    )
  },
)

// Value: protects=opt-in works for Cursor (incl. symlinked skills parent), Claude Code (incl. refresh & removeClaudeCodeSetup), and Antigravity while still refusing leaf codebook folder (deploy/verify/remove), leaf SKILL.md, VSIX references/* symlink inside home, and out-of-home symlinks; fails_when=opt-in leaks into leaf/VSIX/out-of-home paths or any host fails; why_new=Cycle 0184 Part 1 (#460) + OCR 4; seam=real deployment & Claude setup APIs
test(
  'opt-in allowHomeDirectorySymlinks works across Cursor, Claude Code, and Antigravity ancestors (including skills parent) while refusing leaf codebook folder, leaf SKILL.md, VSIX references symlink, and out-of-home symlinks',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const root = await createTempRoot(context)
    const extV1 = await createExtensionFixture(root, '1.0.0')
    const storageRoot = join(root, 'storage')
    const homeRoot = join(root, 'home')
    const outsideConfig = join(root, 'outside-config')
    const fakeNode = await createFakeNode(root)
    await mkdir(storageRoot, { recursive: true, mode: 0o700 })
    await mkdir(outsideConfig, { recursive: true, mode: 0o700 })
    await mkdir(join(homeRoot, '.cursor'), { recursive: true, mode: 0o700 })
    await mkdir(join(homeRoot, 'dotfiles', 'cursor-skills'), {
      recursive: true,
      mode: 0o700,
    })
    await mkdir(join(homeRoot, 'dotfiles', 'claude'), {
      recursive: true,
      mode: 0o700,
    })
    await mkdir(join(homeRoot, 'dotfiles', 'gemini', 'config'), {
      recursive: true,
      mode: 0o700,
    })
    await symlink(
      join(homeRoot, 'dotfiles', 'cursor-skills'),
      join(homeRoot, '.cursor', 'skills'),
    )
    await symlink('dotfiles/claude', join(homeRoot, '.claude'))
    await symlink('dotfiles/gemini', join(homeRoot, '.gemini'))
    await symlink(outsideConfig, join(homeRoot, '.config'))

    const optIn: SkillDeploymentOptions = { allowHomeDirectorySymlinks: true }

    // Act & Assert: Cursor (symlinked ~/.cursor/skills parent), Claude Code, and Antigravity succeed under opt-in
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
        resolveNode: async () => fakeNode,
        allowHomeDirectorySymlinks: true,
      }),
      'refreshed',
    )
    const claudeRemoved = await removeClaudeCodeSetup({
      extensionPath: extV1,
      storageRoot,
      homeRoot,
      claudeExtensionPath: undefined,
      resolveNode: async () => fakeNode,
      allowHomeDirectorySymlinks: true,
    })
    assert.equal(claudeRemoved.skill, 'removed')

    assert.equal(
      (await deployAntigravitySkill(extV1, storageRoot, homeRoot, optIn))
        .status,
      'installed',
    )
    assert.equal(
      (await verifyManagedAntigravitySkill(extV1, storageRoot, homeRoot, optIn))
        .status,
      'current',
    )
    assert.equal(
      (await removeManagedAntigravitySkill(storageRoot, homeRoot, optIn))
        .status,
      'removed',
    )

    // Act & Assert: out-of-$HOME symlink (~/.config -> outside-config) stays refused even with opt-in
    await assert.rejects(
      () => deployDevinSkill(extV1, storageRoot, homeRoot, optIn),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a non-directory skill path: ${join(homeRoot, '.config')}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Set Up AI Chat again.`,
    )

    // Act & Assert: leaf codebook folder symlink stays refused on deploy, verify, AND remove even with opt-in
    const leafTarget = join(homeRoot, 'dotfiles', 'my-skill')
    const cursorLeafPath = join(homeRoot, '.cursor', 'skills', 'codebook')
    await mkdir(leafTarget, { recursive: true, mode: 0o700 })
    await symlink(
      leafTarget,
      join(homeRoot, 'dotfiles', 'cursor-skills', 'codebook'),
    )
    await assert.rejects(
      () => deployCursorSkill(extV1, storageRoot, homeRoot, optIn),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a non-directory skill path: ${cursorLeafPath}. That path is a link, and Codebook leaves what it points to as it is. Remove the link or give it another name, then run Codebook: Set Up AI Chat again.`,
    )
    await assert.rejects(
      () => verifyManagedCursorSkill(extV1, storageRoot, homeRoot, optIn),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a missing or redirected skill directory: ${cursorLeafPath}. That path is a link, and Codebook leaves what it points to as it is. Remove the link or give it another name, then run Codebook: Set Up AI Chat again.`,
    )
    await assert.rejects(
      () => removeManagedCursorSkill(storageRoot, homeRoot, optIn),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a non-directory skill path: ${cursorLeafPath}. That path is a link, and Codebook leaves what it points to as it is. Remove the link or give it another name, then run Codebook: Remove Managed Cursor Skill again.`,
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
    await symlink(decoySkill, join(claudeCodebookDir, 'SKILL.md'))
    const canonicalClaudeSkillPath = join(
      await realpath(claudeCodebookDir),
      'SKILL.md',
    )
    await assert.rejects(
      () => deployClaudeSkill(extV1, storageRoot, homeRoot, optIn),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not read through a link: ${canonicalClaudeSkillPath}. Remove the link, then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(await readFile(decoySkill, 'utf8'), 'decoy\n')

    // Act & Assert: VSIX installation reference symlink inside $HOME stays refused even with opt-in
    const inHomeExt = await createExtensionFixture(homeRoot, '2.0.0')
    const realRef = join(homeRoot, 'dotfiles', 'decoy-ref.md')
    const linkedRef = join(
      inHomeExt,
      'skills',
      'codebook',
      'references',
      'deepwiki.md',
    )
    await writeFile(realRef, '# decoy\n', 'utf8')
    await rm(linkedRef)
    await symlink(realRef, linkedRef)
    await assert.rejects(
      () => deployAntigravitySkill(inHomeExt, storageRoot, homeRoot, optIn),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes('Codebook will not read through a link:') &&
        error.message.includes(linkedRef),
    )
  },
)

// Value: protects=Antigravity Wiki-only deploy/refresh, win32 fail-closed refresh, and partial removal (removes skill, preserves MCP entry record, appends "The skill was removed." only when removed and omits it on already-removed retry); fails_when=Antigravity ignores opt-in, win32 traverses symlink, MCP record is dropped, or retry misstates skill removal; why_new=Cycle 0184 Part 1 (#460) + OCR 3/4; seam=real antigravitySetup APIs
test(
  'ensureAntigravityWikiSkill and refreshAntigravity honor opt-in on POSIX (failing closed on win32), while removeAntigravitySetup removes the skill once, preserves MCP refusal and record, and omits the removed suffix on retry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const root = await createTempRoot(context)
    const extV1 = await createExtensionFixture(root, '1.0.0')
    const extV2 = await createExtensionFixture(root, '1.0.1')
    const storageRoot = join(root, 'storage')
    const homeRoot = join(root, 'home')
    const fakeNode = await createFakeNode(root)
    const realGeminiConfig = join(homeRoot, 'dotfiles', 'gemini-config')
    await mkdir(storageRoot, { recursive: true, mode: 0o700 })
    await mkdir(realGeminiConfig, { recursive: true, mode: 0o700 })
    await mkdir(join(homeRoot, '.gemini'), { recursive: true, mode: 0o700 })
    const linkedGeminiConfig = join(homeRoot, '.gemini', 'config')
    await symlink(realGeminiConfig, linkedGeminiConfig)

    // Act: Wiki-only skill prepare and upgrade refresh succeed under opt-in
    await ensureAntigravityWikiSkill({
      extensionPath: extV1,
      storageRoot,
      homeRoot,
      remoteName: undefined,
      isAborted: () => false,
      allowHomeDirectorySymlinks: true,
    })
    assert.equal(
      existsSync(join(realGeminiConfig, 'skills', 'codebook', 'SKILL.md')),
      true,
    )

    assert.equal(
      await refreshAntigravity({
        extensionPath: extV2,
        storageRoot,
        homeRoot,
        resolveNode: async () => fakeNode,
        allowHomeDirectorySymlinks: true,
      }),
      'refreshed',
    )
    assert.match(
      await readFile(
        join(realGeminiConfig, 'skills', 'codebook', 'SKILL.md'),
        'utf8',
      ),
      /Codebook skill 1\.0\.1/,
    )

    // Act & Assert: win32 branch of refreshAntigravity refuses symlinked ancestor even if allowHomeDirectorySymlinks is true
    await assert.rejects(
      () =>
        refreshAntigravity({
          extensionPath: extV2,
          storageRoot,
          homeRoot,
          platform: 'win32',
          resolveNode: async () => fakeNode,
          allowHomeDirectorySymlinks: true,
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          `Codebook will not follow a missing or redirected skill directory: ${linkedGeminiConfig}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Set Up AI Chat again.`,
    )

    // Arrange: simulate pre-existing Antigravity MCP entry record so removal also checks ~/.gemini/config/mcp_config.json
    const configPath = join(linkedGeminiConfig, 'mcp_config.json')
    await writeFile(configPath, '{"mcpServers":{}}\n', 'utf8')
    await writeAntigravityEntryRecord(
      storageRoot,
      {
        command: fakeNode,
        args: [
          join(storageRoot, 'antigravity-mcp', 'launcher.cjs'),
          join(storageRoot, 'agent'),
          'antigravity',
        ],
      },
      'handed-out',
    )

    const antigravityMcpRefusal =
      "Codebook will not follow a redirected folder on the way to ~/.gemini/config/mcp_config.json: ~/.gemini/config. Codebook changed nothing and kept its record of the entry. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Remove Antigravity Setup again."

    // Act & Assert: first removeAntigravitySetup removes skill, reports independent MCP config directory refusal with "The skill was removed.", and keeps the MCP entry record intact
    await assert.rejects(
      () =>
        removeAntigravitySetup({
          extensionPath: extV2,
          storageRoot,
          homeRoot,
          resolveNode: async () => fakeNode,
          allowHomeDirectorySymlinks: true,
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === `${antigravityMcpRefusal} The skill was removed.`,
    )
    assert.equal(
      existsSync(join(realGeminiConfig, 'skills', 'codebook')),
      false,
    )
    assert.notEqual(await readAntigravityEntryRecord(storageRoot), undefined)

    // Act & Assert: retry removeAntigravitySetup (skill already-removed) keeps the MCP refusal without repeating "The skill was removed."
    await assert.rejects(
      () =>
        removeAntigravitySetup({
          extensionPath: extV2,
          storageRoot,
          homeRoot,
          resolveNode: async () => fakeNode,
          allowHomeDirectorySymlinks: true,
        }),
      (error: unknown) =>
        error instanceof Error && error.message === antigravityMcpRefusal,
    )
    assert.notEqual(await readAntigravityEntryRecord(storageRoot), undefined)
  },
)

// Value: protects=ownership receipt destination binding across dotfiles profile switches (Codex [P1]) and real descendant directory permissions below an opted-in symlink (Codex [P2]); fails_when=switching ~/.config to another dotfiles profile writes into an unrelated codebook/ folder or marks the first profile removed, or a world-writable real descendant directory below an opted-in symlink is accepted; why_new=Cycle 0184 Part 1 Pass 1 review hardening; seam=real cursorSkillDeployment Devin host APIs
test(
  'receipts bind to the verified symlink destination (refusing profile switches) and real descendant directories below an opted-in symlink enforce ownership and non-world-writable permissions',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const root = await createTempRoot(context)
    const extV1 = await createExtensionFixture(root, '1.0.0')
    const storageRoot = join(root, 'storage')
    const homeRoot = join(root, 'home')
    const profileAConfig = join(homeRoot, 'dotfiles', 'profile-a', '.config')
    const profileADevinSkills = join(profileAConfig, 'devin', 'skills')
    const profileBConfig = join(homeRoot, 'dotfiles', 'profile-b', '.config')
    const profileBCodebook = join(profileBConfig, 'devin', 'skills', 'codebook')
    const profileCConfig = join(homeRoot, 'dotfiles', 'profile-c', '.config')
    await mkdir(storageRoot, { recursive: true, mode: 0o700 })
    await mkdir(profileADevinSkills, { recursive: true, mode: 0o700 })
    await mkdir(profileBCodebook, { recursive: true, mode: 0o700 })
    await mkdir(profileCConfig, { recursive: true, mode: 0o700 })
    await writeFile(join(profileBCodebook, 'notes.md'), 'user notes\n', 'utf8')
    const configLink = join(homeRoot, '.config')
    await symlink('dotfiles/profile-a/.config', configLink)
    const optIn: SkillDeploymentOptions = { allowHomeDirectorySymlinks: true }

    // Act & Assert (Codex [P2]): world-writable real descendant below accepted symlink refuses deploy
    await chmod(profileADevinSkills, 0o777)
    await assert.rejects(
      () => deployDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /world-writable or owned by another user/,
    )
    await chmod(profileADevinSkills, 0o700)

    // Act: install cleanly in Profile A
    const installed = await deployDevinSkill(
      extV1,
      storageRoot,
      homeRoot,
      optIn,
    )
    assert.equal(installed.status, 'installed')
    const receiptJson = JSON.parse(
      await readFile(join(storageRoot, 'devin-skill', 'receipt.json'), 'utf8'),
    ) as { resolvedTargetPath?: string; installed?: boolean }
    assert.equal(
      receiptJson.resolvedTargetPath,
      join(await realpath(profileADevinSkills), 'codebook', 'SKILL.md'),
    )

    // Act & Assert (Codex [P2]): world-writable real descendant or leaf codebook below accepted symlink refuses verify and remove without deleting SKILL.md
    await chmod(profileADevinSkills, 0o777)
    await assert.rejects(
      () => verifyManagedDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /world-writable or owned by another user/,
    )
    await assert.rejects(
      () => removeManagedDevinSkill(storageRoot, homeRoot, optIn),
      /world-writable or owned by another user/,
    )
    await chmod(profileADevinSkills, 0o700)
    await chmod(join(profileADevinSkills, 'codebook'), 0o777)
    await assert.rejects(
      () => verifyManagedDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /world-writable or owned by another user/,
    )
    await assert.rejects(
      () => removeManagedDevinSkill(storageRoot, homeRoot, optIn),
      /world-writable or owned by another user/,
    )
    await chmod(join(profileADevinSkills, 'codebook'), 0o700)

    // Act & Assert (Codex [P1]): switching ~/.config to Profile B (holding codebook/notes.md, no SKILL.md) refuses deploy, verify, AND remove while keeping both profiles untouched
    await rm(configLink)
    await symlink('dotfiles/profile-b/.config', configLink)
    await assert.rejects(
      () => deployDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /Devin Desktop skill destination changed:/,
    )
    await assert.rejects(
      () => verifyManagedDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /Devin Desktop skill destination changed:/,
    )
    await assert.rejects(
      () => removeManagedDevinSkill(storageRoot, homeRoot, optIn),
      /Devin Desktop skill destination changed:/,
    )
    assert.equal(
      await readFile(join(profileBCodebook, 'notes.md'), 'utf8'),
      'user notes\n',
    )
    assert.equal(existsSync(join(profileBCodebook, 'SKILL.md')), false)
    assert.equal(
      existsSync(join(profileADevinSkills, 'codebook', 'SKILL.md')),
      true,
    )

    // Act & Assert (Codex [P1]/[P2]): switching ~/.config to empty Profile C (missing devin/skills) refuses deploy (creating NO directories in Profile C) and refuses remove while keeping Profile A's receipt installed
    await rm(configLink)
    await symlink('dotfiles/profile-c/.config', configLink)
    await assert.rejects(
      () => deployDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /Devin Desktop skill destination changed:/,
    )
    assert.equal(existsSync(join(profileCConfig, 'devin')), false)
    await assert.rejects(
      () => removeManagedDevinSkill(storageRoot, homeRoot, optIn),
      /Devin Desktop skill destination changed:/,
    )
    const receiptAfterEmptyProfile = JSON.parse(
      await readFile(join(storageRoot, 'devin-skill', 'receipt.json'), 'utf8'),
    ) as { installed?: boolean }
    assert.equal(receiptAfterEmptyProfile.installed, true)

    // Switching back to Profile A restores normal verification and removal
    await rm(configLink)
    await symlink('dotfiles/profile-a/.config', configLink)
    assert.equal(
      (await verifyManagedDevinSkill(extV1, storageRoot, homeRoot, optIn))
        .status,
      'current',
    )
    assert.equal(
      (await removeManagedDevinSkill(storageRoot, homeRoot, optIn)).status,
      'removed',
    )

    // Act & Assert (Codex [P1]): after managed removal in Profile A, switching to Profile B still refuses the non-empty user codebook/ folder, while switching to empty Profile C installs cleanly
    await rm(configLink)
    await symlink('dotfiles/profile-b/.config', configLink)
    await assert.rejects(
      () => deployDevinSkill(extV1, storageRoot, homeRoot, optIn),
      /A codebook skill directory already exists in Devin Desktop:/,
    )
    assert.equal(
      await readFile(join(profileBCodebook, 'notes.md'), 'utf8'),
      'user notes\n',
    )
    await rm(configLink)
    await symlink('dotfiles/profile-c/.config', configLink)
    const installedInProfileC = await deployDevinSkill(
      extV1,
      storageRoot,
      homeRoot,
      optIn,
    )
    assert.equal(installedInProfileC.status, 'installed')
    assert.equal(
      existsSync(
        join(profileCConfig, 'devin', 'skills', 'codebook', 'SKILL.md'),
      ),
      true,
    )
    assert.equal(
      (await removeManagedDevinSkill(storageRoot, homeRoot, optIn)).status,
      'removed',
    )
  },
)

// Value: protects=extension.ts activate() wires codebook.skill.allowHomeDirectorySymlinks fresh per command from machine-local globalValue on local windows only (ignoring workspaceValue and remote windows) and unregisters a newly registered Cursor MCP server when refreshCursorMcpCatalog throws; fails_when=activate() honors workspaceValue or remote desktop consent, caches stale config, or leaves a dangling Cursor MCP registration; why_new=Cycle 0184 Part 1 (#460) + Pass 1 Codex/Adversarial hardening; seam=real extension.ts activate() with mocked vscode and spied cursorSkillDeployment
test('activate() passes fresh machine-local codebook.skill.allowHomeDirectorySymlinks on local windows only and rolls back Cursor MCP registration if catalog refresh fails', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-home-symlink-'))
  const storageRoot = join(root, 'storage')
  await mkdir(storageRoot, { recursive: true })
  const commands = new Map<string, () => Promise<void>>()
  const observedRemoveOptions: Array<SkillDeploymentOptions | undefined> = []
  let inspectedSetting:
    { globalValue?: unknown; workspaceValue?: unknown } | undefined = {
    globalValue: false,
    workspaceValue: true,
  }
  const editorEnv: {
    appName: string
    uriScheme: string
    remoteName: string | undefined
    machineId: string
  } = {
    appName: 'Cursor',
    uriScheme: 'cursor',
    remoteName: undefined,
    machineId: 'test-machine',
  }
  const registeredServers: string[] = []
  const unregisteredServers: string[] = []
  let catalogRefreshShouldFail = false
  const watching = createFakeFileWatching()
  const boundary = await loadModule<typeof ExtensionModule>(
    resolve(__dirname, '../extension.js'),
    {
      vscode: {
        commands: {
          registerCommand(name: string, action: () => Promise<void>) {
            commands.set(name, action)
            return { dispose(): void {} }
          },
          executeCommand: async () => undefined,
        },
        workspace: {
          workspaceFolders: [{ uri: { fsPath: root } }],
          getConfiguration: (section?: string) => ({
            get: () => undefined,
            inspect: (key: string) =>
              section === 'codebook' &&
              key === ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING
                ? inspectedSetting
                : undefined,
          }),
          onDidChangeWorkspaceFolders: () => ({ dispose(): void {} }),
          onDidChangeConfiguration: () => ({ dispose(): void {} }),
          createFileSystemWatcher: watching.createFileSystemWatcher,
        },
        window: {
          createOutputChannel: () => ({
            appendLine(): void {},
            show(): void {},
            dispose(): void {},
          }),
          createStatusBarItem: () => ({
            show(): void {},
            hide(): void {},
            dispose(): void {},
          }),
          registerTreeDataProvider: () => ({ dispose(): void {} }),
          registerWebviewViewProvider: () => ({ dispose(): void {} }),
          registerUriHandler: () => ({ dispose(): void {} }),
          showWarningMessage: async (
            _message: string,
            _options: unknown,
            confirmAction?: string,
          ) => confirmAction,
          showInformationMessage: async () => undefined,
          showErrorMessage: async () => undefined,
          onDidChangeActiveTextEditor: () => ({ dispose(): void {} }),
          onDidChangeVisibleTextEditors: () => ({ dispose(): void {} }),
        },
        debug: {
          onDidStartDebugSession: () => ({ dispose(): void {} }),
          onDidTerminateDebugSession: () => ({ dispose(): void {} }),
          onDidChangeActiveDebugSession: () => ({ dispose(): void {} }),
          registerDebugAdapterDescriptorFactory: () => ({ dispose(): void {} }),
          registerDebugAdapterTrackerFactory: () => ({ dispose(): void {} }),
        },
        cursor: {
          mcp: {
            registerServer: async (entry: { name: string }) => {
              registeredServers.push(entry.name)
            },
            unregisterServer: async (name: string) => {
              unregisteredServers.push(name)
            },
          },
        },
        env: editorEnv,
        StatusBarAlignment: { Left: 1, Right: 2 },
        ThemeIcon: class ThemeIcon {
          constructor(public readonly id: string) {}
        },
        TreeItem: class TreeItem {
          constructor(public readonly label: string) {}
        },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        EventEmitter: class EventEmitter<T> {
          readonly event = () => ({ dispose(): void {} })
          fire(_value?: T): void {}
          dispose(): void {}
        },
        Uri: {
          file: (fsPath: string) => ({ fsPath, scheme: 'file' }),
          parse: (value: string) => ({ fsPath: value, scheme: 'cursor' }),
        },
      },
      './cursorSkillDeployment': {
        deployCursorSkill: async () => ({ status: 'installed' }),
        verifyManagedCursorSkill: async () => ({ status: 'current' }),
        removeManagedCursorSkill: async (
          _storage: string,
          _home?: string,
          options?: SkillDeploymentOptions,
        ) => {
          observedRemoveOptions.push(options)
          return { status: 'not-installed', path: '/tmp/SKILL.md' }
        },
        deployDevinSkill: async () => ({ status: 'installed' }),
        verifyManagedDevinSkill: async () => ({ status: 'current' }),
        removeManagedDevinSkill: async () => ({
          status: 'not-installed',
          path: '/tmp/SKILL.md',
        }),
        hasInstalledDevinSkill: async () => false,
        deployClaudeSkill: async () => ({ status: 'installed' }),
        verifyManagedClaudeSkill: async () => ({ status: 'current' }),
        removeManagedClaudeSkill: async () => ({
          status: 'not-installed',
          path: '/tmp/SKILL.md',
        }),
        deployAntigravitySkill: async () => ({ status: 'installed' }),
        verifyManagedAntigravitySkill: async () => ({ status: 'current' }),
        removeManagedAntigravitySkill: async () => ({
          status: 'not-installed',
          path: '/tmp/SKILL.md',
        }),
        hasInstalledAntigravitySkill: async () => false,
      },
      './utils/refreshCursorMcpCatalog': {
        captureOwnedCursorMcpCatalogGeneration: async () => undefined,
        refreshCursorMcpCatalog: async () => {
          if (catalogRefreshShouldFail)
            throw new Error(
              'Codebook will not follow a link for Cursor MCP catalog: ~/.cursor',
            )
          return 'refresh-1'
        },
        removeOwnedCursorMcpCatalog: async () => ({ status: 'not-managed' }),
      },
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => process.execPath,
      },
      './service': {
        StudyService: class {
          instanceId = 'inst-cursor-rollback'
          async dispose(): Promise<void> {}
        },
      },
      './server': {
        startServer: async () => ({
          listening: true,
          descriptor: { instanceId: 'inst-cursor-rollback' },
          close: async () => undefined,
        }),
      },
      './utils/reapOrphanedNodeServers': {
        reapOrphanedNodeServers: async () => undefined,
      },
      './environment': {
        requireWorkspace: () => root,
        createEnvironment: async () => ({
          workspace: { root },
          dispose: async () => undefined,
        }),
      },
      './repositoryReader': {
        RepositoryReader: class {
          async storage(): Promise<undefined> {
            return undefined
          }
          async dispose(): Promise<void> {}
        },
      },
      './studyWorkspace': {
        StudyWorkspace: class {
          presentation = {}
          async attach(): Promise<void> {}
          async retire(): Promise<void> {}
          async dispose(): Promise<void> {}
        },
      },
    },
  )

  const extensionContext = {
    extensionPath: root,
    globalStorageUri: { fsPath: storageRoot },
    subscriptions: [] as Array<{ dispose(): void }>,
    globalState: {
      get: () => undefined,
      update: async () => undefined,
    },
    workspaceState: {
      get: () => undefined,
      update: async () => undefined,
    },
  }
  let activated = false
  context.after(async () => {
    try {
      if (activated) await boundary.deactivate()
    } finally {
      await removeTestFolder(root)
    }
  })
  boundary.activate(extensionContext)
  activated = true

  // Act: workspace override only -> false; local globalValue: true -> true; remote window with globalValue: true -> false
  const removeCursor = commands.get('codebook.removeManagedCursorSkill')
  assert.ok(removeCursor)
  await removeCursor()
  inspectedSetting = { globalValue: true, workspaceValue: false }
  await removeCursor()
  editorEnv.remoteName = 'ssh-remote'
  await removeCursor()

  // Act: local Cursor Set Up AI Chat when refreshCursorMcpCatalog rejects must unregister its newly registered MCP bridge
  editorEnv.remoteName = undefined
  catalogRefreshShouldFail = true
  const setupAiChat = commands.get('codebook.setupAiChat')
  assert.ok(setupAiChat)
  await assert.rejects(
    () => setupAiChat(),
    /Codebook will not follow a link for Cursor MCP catalog/,
  )

  // Assert
  assert.deepEqual(
    observedRemoveOptions.map((option) => option?.allowHomeDirectorySymlinks),
    [false, true, false],
  )
  assert.deepEqual(registeredServers, ['codebook-inst-cursor-rollback'])
  assert.deepEqual(unregisteredServers, ['codebook-inst-cursor-rollback'])
})
