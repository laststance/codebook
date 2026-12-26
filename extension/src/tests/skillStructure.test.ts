import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { z } from 'zod'

import { deployCursorSkill } from '../cursorSkillDeployment'

import {
  BUNDLED_SKILL_FILES,
  type BundledSkillFile,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'
import { removeTestFolder } from './utils/removeTestFolder'

/** The extension root of this checkout, laid out as an installed VSIX; tests run from `dist/tests`. */
const EXTENSION_ROOT = join(__dirname, '..', '..')
/** The bundled skill's folder, whose `references` folder holds the files `SKILL.md` routes to. */
const SKILL_FOLDER = join(EXTENSION_ROOT, 'skills', 'codebook')

/**
 * Reads the skill's two size limits from the module the package check takes them from, so this test and the package check never hold different limits.
 * @returns The most bytes of `SKILL.md` and of one reference file.
 * @example await readSkillSizeLimits() // => { SKILL_ENTRY_MAX_BYTES: 9000, SKILL_REFERENCE_MAX_BYTES: 46080 }
 */
async function readSkillSizeLimits() {
  const packageConstants: unknown = await import(
    pathToFileURL(
      join(EXTENSION_ROOT, 'scripts', 'utils', 'packageConstants.mjs'),
    ).href
  )
  return z
    .object({
      SKILL_ENTRY_MAX_BYTES: z.number(),
      SKILL_REFERENCE_MAX_BYTES: z.number(),
    })
    .parse(packageConstants)
}

// Value: protects=every /codebook chat has the whole SKILL.md in its conversation (Devin Desktop 3.18.2 gives a skill of 10,000 characters inline and only names the file of one of 12,000, which its model then left unread and answered without Codebook), also once the setup filled in the publisher's path, and Antigravity's agent, which reads 46,080 bytes of a file and stops, reads each reference whole; both limits are the package check's own; fails_when=SKILL.md grows past 9,000 bytes, or past 9,000 characters with a path of 200 filled in, a reference past 46,080 bytes, or the package check's limits move away from these; no_claim=that a chat reads a file whole (native checks), or the VSIX's files (package.test.mjs refuses an oversized one there)
test('SKILL.md fits 9,000 characters with its publisher path, which Devin Desktop still puts into the conversation, and each reference fits one Antigravity read of 46,080 bytes', async () => {
  // Arrange
  const limits = await readSkillSizeLimits()
  const referenceNames = await readdir(join(SKILL_FOLDER, 'references'))

  // Act
  const entryBytes = (await stat(join(SKILL_FOLDER, 'SKILL.md'))).size
  const installedEntry = (await readBundledSkillFile('SKILL.md')).replace(
    '{{CODEBOOK_PUBLISHER_PATH}}',
    `/${'x'.repeat(199)}`,
  )
  const referenceSizes = await Promise.all(
    referenceNames.map(async (name) => ({
      name,
      bytes: (await stat(join(SKILL_FOLDER, 'references', name))).size,
    })),
  )

  // Assert
  assert.deepEqual(limits, {
    SKILL_ENTRY_MAX_BYTES: 9_000,
    SKILL_REFERENCE_MAX_BYTES: 46_080,
  })
  assert.ok(entryBytes <= 9_000, `SKILL.md holds ${entryBytes} bytes`)
  assert.ok(
    installedEntry.length <= 9_000,
    `an installed SKILL.md holds ${installedEntry.length} characters`,
  )
  for (const { name, bytes } of referenceSizes)
    assert.ok(bytes <= 46_080, `references/${name} holds ${bytes} bytes`)
})

// Protects from: a chat whose reading tool cuts a line after 2,000 characters and so misses rules of a run: Devin Local folded a line of 6,725 characters to read it again (2026-12-26).
test('no line of the skill is longer than 1,000 characters, so every chat reads each paragraph whole', async () => {
  // Act
  const longLines = await Promise.all(
    BUNDLED_SKILL_FILES.map(async (file) => {
      const text = await readFile(join(SKILL_FOLDER, file), 'utf8')
      return text
        .split('\n')
        .flatMap((line, index) =>
          line.length > 1_000 ? [`${file}:${index + 1}`] : [],
        )
    }),
  )

  // Assert
  assert.deepEqual(longLines.flat(), [])
})

// Value: protects=a chat that follows SKILL.md finds every reference it is sent to, and no reference sits where no chat is sent; fails_when=SKILL.md names a references/<name>.md that the folder lacks, or the folder holds a file SKILL.md never names; no_claim=which request each name routes (the run-kinds and DeepWiki tests below)
test('the references SKILL.md names are exactly the files of its references folder', async () => {
  // Arrange
  const skill = await readBundledSkillFile('SKILL.md')

  // Act
  const named = [
    ...new Set(
      [...skill.matchAll(/\breferences\/([\w.-]+\.md)\b/g)].map(
        (match) => match[1],
      ),
    ),
  ].sort()
  const files = (await readdir(join(SKILL_FOLDER, 'references'))).sort()

  // Assert
  assert.deepEqual(named, [
    'browser-and-server-runs.md',
    'deepwiki.md',
    'explainer-models.md',
    'explainer-patterns.md',
    'explainer-recorded.md',
    'test-extension-script-runs.md',
  ])
  assert.deepEqual(files, [
    'browser-and-server-runs.md',
    'deepwiki.md',
    'explainer-models.md',
    'explainer-patterns.md',
    'explainer-recorded.md',
    'test-extension-script-runs.md',
  ])
})

// Value: protects=every docs test that checks an absence in all files of the skill reads every file a chat can be sent to; fails_when=a file is added to or removed from references/ and BUNDLED_SKILL_FILES in readBundledSkillFile.ts does not follow, so those absence checks skip a file or read a missing one; no_claim=which docs tests read the list
test('the docs tests’ list of skill files is SKILL.md plus every file of the references folder', async () => {
  // Arrange
  const referenceNames = await readdir(join(SKILL_FOLDER, 'references'))

  // Act
  const skillFiles = [
    'SKILL.md',
    ...referenceNames.map((name) => `references/${name}`),
  ].sort()

  // Assert
  assert.deepEqual([...BUNDLED_SKILL_FILES].sort(), skillFiles)
  assert.deepEqual(skillFiles, [
    'SKILL.md',
    'references/browser-and-server-runs.md',
    'references/deepwiki.md',
    'references/explainer-models.md',
    'references/explainer-patterns.md',
    'references/explainer-recorded.md',
    'references/test-extension-script-runs.md',
  ])
})

// Value: protects=a chat reads one start page before a run's first codebook_start, not the whole help or a reference: a new run takes its profile from the question and codebook_status and its start page from helpUri; a run already in progress takes the profile its run resource holds, and a saved study that of the run it saved; the chat reads the reference of that kind once the run has started, before inspecting, continuing, saving or replaying it and before answering without a run; a stop needs no reference, so a stop the learner asks for, or of a branch whose reference cannot be read, reaches codebook_stop; a web app or server question reads the browser and server runs; an Example app of a library run on the checked-out library reads both references (its pack-route rules sit in the script runs); a test, extension or script question reads the test, extension and script runs; a question that spans two kinds reads both; fails_when=the Run kinds paragraph loses the start page, what the learner hears first, the address of a section or of an error, the run resource's profile, the saved study's profile, a read trigger, the stop-needs-no-reference sentence or the spans-two-kinds sentence, or changes any other word, or the table loses or gains a row, swaps a question cell, or sends a row to another profile or file; no_claim=that a chat picks the right row, reads at those steps or stops a run (native checks)
test('the run kinds of SKILL.md send each of nine kinds of question to its profile and reference, take the profile of a run already in progress from its run resource and of a saved study from the run it saved, read its start page before the start and that reference before every later step except a stop', async () => {
  // Arrange
  const lines = (await readBundledSkillFile('SKILL.md')).split('\n')
  const runKinds = lines.findIndex((line) => line.startsWith('**Run kinds.**'))

  // Act
  const paragraph = lines[runKinds]
  const afterParagraph = lines.slice(runKinds + 1)
  const tableStart = afterParagraph.findIndex((line) => line.startsWith('|'))
  const tableEnd = afterParagraph.findIndex(
    (line, index) => index > tableStart && !line.startsWith('|'),
  )
  const rows = afterParagraph.slice(tableStart + 2, tableEnd).map((row) =>
    row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  )

  // Assert
  assert.ok(runKinds >= 0, 'SKILL.md has a Run kinds paragraph')
  assert.equal(
    paragraph,
    "**Run kinds.** For a new run, choose the profile from the question and `codebook_status`, then read its start page, the `helpUri` there (for `repository-browser` that of the ready adapter): a complete configuration, the rules and the calls to the first stop. Before `codebook_start`, tell the learner what its `tellTheLearnerFirst` holds; read only sections it lists for points left open. A section's address: `codebook://help/repository-browser/nextReverseProxy`; an error's recovery: `codebook://help/errors/<code>`. Read the reference of the run's kind once the run has started, before you inspect, continue, save or replay it, or answer without a run. For a run in progress, take the `profile` from its run resource; for a saved study, from the run it saved. When a question spans two kinds, read both. Stopping needs no reference: call `codebook_stop` when the learner asks, or when you give up a run whose reference cannot be read.",
  )
  assert.deepEqual(rows, [
    [
      "The repository's own web app (a page, a screen, signing in, a form, a button) or what its server does for it, or a Node HTTP server or API route asked on its own",
      '`repository-browser`, or `node-server` for a server with no screen',
      '`references/browser-and-server-runs.md`',
    ],
    [
      'An Example app in a library repository, run on the checked-out library (an Example of a bundler with `library.packageRoot`)',
      '`repository-browser`',
      '`references/browser-and-server-runs.md` and `references/test-extension-script-runs.md`',
    ],
    [
      'A JavaScript or TypeScript test, or library behavior such a test exercises',
      '`node-test`',
      '`references/test-extension-script-runs.md`',
    ],
    [
      "The repository's own Chrome extension",
      '`chrome-extension`',
      '`references/test-extension-script-runs.md`',
    ],
    [
      "What a repository's own Node or Bun script does when it runs",
      '`node-script`',
      '`references/test-extension-script-runs.md`',
    ],
    [
      'A Rust test of a Cargo workspace, or what Rust code does when a test calls it',
      '`rust-test`',
      '`references/test-extension-script-runs.md`',
    ],
    [
      'A Rust binary of a Cargo workspace (`cargo run`), or what a Cargo CLI does with arguments',
      '`rust-bin`',
      '`references/test-extension-script-runs.md`',
    ],
    [
      'A Swift test that a script builds with `swiftc`',
      '`swift-test`',
      '`references/test-extension-script-runs.md`',
    ],
    [
      'What a Bash script of the repository does',
      '`bash-script`',
      '`references/test-extension-script-runs.md`',
    ],
  ])
})

// Value: protects=a chat that opens a reference is sent to SKILL.md first and told that SKILL.md's rules for this kind of request hold there too, so the live-run rules of SKILL.md do not bind a Wiki request; fails_when=a reference's opening loses its title or the read-after sentence, or again says every rule of SKILL.md holds there; no_claim=that a chat reads SKILL.md first (native checks)
test('each reference of the bundled skill opens by sending the chat to SKILL.md first, whose rules for that kind of request hold there too', async () => {
  // Arrange
  const referenceFiles: BundledSkillFile[] = [
    'references/browser-and-server-runs.md',
    'references/test-extension-script-runs.md',
    'references/deepwiki.md',
    'references/explainer-patterns.md',
    'references/explainer-models.md',
    'references/explainer-recorded.md',
  ]

  // Act
  const openings = await Promise.all(
    referenceFiles.map(async (file) => ({
      file,
      opening: (await readBundledSkillFile(file)).split('\n').slice(0, 3),
    })),
  )

  // Assert
  assert.deepEqual(openings, [
    {
      file: 'references/browser-and-server-runs.md',
      opening: [
        '# Codebook: browser and server runs',
        '',
        "Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.",
      ],
    },
    {
      file: 'references/test-extension-script-runs.md',
      opening: [
        '# Codebook: test, extension and script runs',
        '',
        "Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.",
      ],
    },
    {
      file: 'references/deepwiki.md',
      opening: [
        '# Codebook: DeepWiki generation and update',
        '',
        "Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.",
      ],
    },
    {
      file: 'references/explainer-patterns.md',
      opening: [
        '# Codebook: Explainer Patterns',
        '',
        "Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.",
      ],
    },
    {
      file: 'references/explainer-models.md',
      opening: [
        '# Codebook: small models',
        '',
        "Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.",
      ],
    },
    {
      file: 'references/explainer-recorded.md',
      opening: [
        '# Codebook: figures of a saved replay',
        '',
        "Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.",
      ],
    },
  ])
})

// Value: protects=a Wiki request reaches the DeepWiki reference both from the routing bullet and from the DeepWiki heading, and reads it whole before any Wiki step; fails_when=either place stops naming references/deepwiki.md or loses its read-it-whole sentence; no_claim=that a chat reads it (native check N3)
test('the DeepWiki routing bullet and the DeepWiki pointer of SKILL.md both send the chat to read references/deepwiki.md whole', async () => {
  // Arrange
  const lines = (await readBundledSkillFile('SKILL.md')).split('\n')

  // Act
  const routingBullet =
    lines.find((line) =>
      line.startsWith(
        '- **DeepWiki generation, update, reading or repository questions:**',
      ),
    ) ?? ''
  const heading = lines.indexOf('## DeepWiki generation and update')
  const pointer =
    lines.slice(heading + 1).find((line) => line.trim() !== '') ?? ''

  // Assert
  assert.ok(
    routingBullet.includes(
      "read `references/deepwiki.md` in Codebook's skill folder, whole, then follow it.",
    ),
  )
  assert.equal(
    pointer,
    "Read `references/deepwiki.md` in Codebook's skill folder, whole, before any Wiki step. Before you write or refresh a page, read `references/explainer-patterns.md` whole too: figures the reader operates (a small model: `references/explainer-models.md`). Runtime/debug MCP, an application launch and a saved learning session are not prerequisites.",
  )
})

// Value: protects=every chat finds the references beside the SKILL.md it loaded (both in the installed extension and in every copy Codebook: Set Up AI Chat deploys) and finds the installed Wiki publisher from {{CODEBOOK_PUBLISHER_PATH}} (or publish-wiki.mjs beside SKILL.md while still in placeholder form); the learner hears before the first read outside the workspace that the editor may ask to allow it; a reference that cannot be read stops that branch: when the editor refused the read the chat asks the learner to allow reading that folder and reads it again, otherwise it sends the learner to Set Up AI Chat, which names a missing file and how to restore it; fails_when=the paragraph loses the sibling-references wording, the publisher-path rule, the outside-workspace sentence, the allow-and-read-again step or the Set Up AI Chat step, or changes any other word; no_claim=that a chat reads the files or that an editor asks (native checks)
test('the skill-folder paragraph of SKILL.md places references beside SKILL.md, resolves the Wiki publisher from the placeholder or beside SKILL.md, warns before the first read outside the workspace, and when a reference cannot be read asks the learner to allow a refused read or else to run Set Up AI Chat', async () => {
  // Arrange
  const lines = (await readBundledSkillFile('SKILL.md')).split('\n')

  // Act
  const paragraph =
    lines.find((line) => line.startsWith("**Codebook's skill folder.**")) ?? ''

  // Assert
  assert.equal(
    paragraph,
    "**Codebook's skill folder.** This file holds the routing and the rules shared across requests. The detail of each kind of request is in the `references` folder beside this `SKILL.md` (both in the installed extension and in every copy **Codebook: Set Up AI Chat** writes). For DeepWiki publishing, the installed Wiki publisher is `{{CODEBOOK_PUBLISHER_PATH}}` when that is an absolute path, or `publish-wiki.mjs` beside this `SKILL.md` while it still reads as a placeholder in double braces. This skill folder is outside the workspace: before your first read there, tell the learner that you read Codebook's guidance from it and that the editor may ask them to allow the read. Read the reference a step needs whole, with your normal file tool, before that step, and again when its text is no longer in the conversation. If a reference cannot be read, name the file and stop that branch; do not guess its rules. When the editor refused the read, ask the learner to allow reading that folder, then read it again; otherwise ask them to run **Codebook: Set Up AI Chat** again, which names a missing file and how to restore it.",
  )
})

// Value: protects=a Wiki chat finds the installed extension publisher from SKILL.md's substituted path (or beside the extension's references folder when loaded directly from the VSIX), never from a copied user-skill directory; fails_when=references/deepwiki.md loses the sentence directing the chat to SKILL.md's publisher path; no_claim=that the chat runs that publisher (publishWiki.test.mjs and native check N3)
test('the DeepWiki reference places the Wiki publisher at the absolute path named in SKILL.md or beside the extension references folder', async () => {
  // Arrange / Act
  const deepwiki = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    deepwiki.includes(
      "Before writing Wiki content, locate the installed extension's `skills/codebook/publish-wiki.mjs`, not a copied user-skill directory: use the absolute publisher path named in `SKILL.md` (or `publish-wiki.mjs` in the folder above this file's `references` folder when `SKILL.md` was loaded directly from the installed extension).",
    ),
  )
})

// Value: protects=a chat never meets an unfilled setup marker: the setup fills in only SKILL.md, so the references it does not copy must hold none; fails_when=a reference holds a setup placeholder such as {{CODEBOOK_PUBLISHER_PATH}} (as the Wiki publisher sentence did before it moved); a JSX style object in double braces is no placeholder, as in the package check; no_claim=the VSIX (package.test.mjs refuses such a reference there)
test('no reference of the bundled skill holds a setup marker', async () => {
  // Arrange
  const referenceFiles: BundledSkillFile[] = [
    'references/browser-and-server-runs.md',
    'references/test-extension-script-runs.md',
    'references/deepwiki.md',
    'references/explainer-patterns.md',
    'references/explainer-models.md',
    'references/explainer-recorded.md',
  ]

  // Act
  const markers = await Promise.all(
    referenceFiles.map(async (file) => ({
      file,
      holdsMarker: /\{\{[A-Z][A-Z0-9_]*\}\}/.test(
        await readBundledSkillFile(file),
      ),
    })),
  )

  // Assert
  assert.deepEqual(markers, [
    { file: 'references/browser-and-server-runs.md', holdsMarker: false },
    { file: 'references/test-extension-script-runs.md', holdsMarker: false },
    { file: 'references/deepwiki.md', holdsMarker: false },
    { file: 'references/explainer-patterns.md', holdsMarker: false },
    { file: 'references/explainer-models.md', holdsMarker: false },
    { file: 'references/explainer-recorded.md', holdsMarker: false },
  ])
})

// Value: protects=a chat whose skill is a copy the setup wrote (Cursor, Devin Desktop, Claude Code, Antigravity) finds both the installed Wiki publisher path in SKILL.md and exact byte-for-byte sibling references/ beside the deployed SKILL.md; fails_when=the setup leaves the marker, writes a relative publisher path, omits a sibling reference, or alters reference bytes; no_claim=that a chat follows the path (native checks); this checkout's extension folder stands in for an installed VSIX, which the package check holds to the same layout
test('a skill copy the setup writes names the installed Wiki publisher and deploys byte-exact sibling references beside SKILL.md', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-skill-structure-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home')
  await mkdir(storageRoot)
  await mkdir(homeRoot)

  // Act
  const result = await deployCursorSkill(EXTENSION_ROOT, storageRoot, homeRoot)
  const copy = await readFile(result.path, 'utf8')
  const writtenPath =
    /installed Wiki publisher is `([^`]+)`/.exec(copy)?.[1] ?? ''
  const siblingReferencesDir = join(dirname(result.path), 'references')
  const deployedReferences = (await readdir(siblingReferencesDir)).sort()
  const byteComparisons = await Promise.all(
    deployedReferences.map(async (name) => {
      const deployed = await readFile(join(siblingReferencesDir, name))
      const packaged = await readFile(join(SKILL_FOLDER, 'references', name))
      return { name, matchesPackaged: deployed.equals(packaged) }
    }),
  )

  // Assert
  assert.equal(copy.includes('{{'), false)
  assert.equal(isAbsolute(writtenPath), true)
  assert.equal(writtenPath, join(SKILL_FOLDER, 'publish-wiki.mjs'))
  assert.deepEqual(deployedReferences, [
    'browser-and-server-runs.md',
    'deepwiki.md',
    'explainer-models.md',
    'explainer-patterns.md',
    'explainer-recorded.md',
    'test-extension-script-runs.md',
  ])
  assert.deepEqual(byteComparisons, [
    { name: 'browser-and-server-runs.md', matchesPackaged: true },
    { name: 'deepwiki.md', matchesPackaged: true },
    { name: 'explainer-models.md', matchesPackaged: true },
    { name: 'explainer-patterns.md', matchesPackaged: true },
    { name: 'explainer-recorded.md', matchesPackaged: true },
    { name: 'test-extension-script-runs.md', matchesPackaged: true },
  ])
})
