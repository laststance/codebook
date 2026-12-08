import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { z } from 'zod'

import { deployCursorSkill } from '../cursorSkillDeployment'

import {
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
 * @example await readSkillSizeLimits() // => { SKILL_ENTRY_MAX_BYTES: 16384, SKILL_REFERENCE_MAX_BYTES: 46080 }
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

// Value: protects=every /codebook chat loads a SKILL.md of at most 16,384 bytes, and Antigravity's agent, which reads 46,080 bytes of a file and stops, reads each reference whole; both limits are the package check's own; fails_when=SKILL.md grows past 16,384 bytes, a reference past 46,080 bytes, or the package check's limits move away from these; no_claim=that a chat reads a file whole (native checks), or the VSIX's files (package.test.mjs refuses an oversized one there)
test('SKILL.md fits 16,384 bytes and each reference fits one Antigravity read of 46,080 bytes, the limits the package check uses', async () => {
  // Arrange
  const limits = await readSkillSizeLimits()
  const referenceNames = await readdir(join(SKILL_FOLDER, 'references'))

  // Act
  const entryBytes = (await stat(join(SKILL_FOLDER, 'SKILL.md'))).size
  const referenceSizes = await Promise.all(
    referenceNames.map(async (name) => ({
      name,
      bytes: (await stat(join(SKILL_FOLDER, 'references', name))).size,
    })),
  )

  // Assert
  assert.deepEqual(limits, {
    SKILL_ENTRY_MAX_BYTES: 16_384,
    SKILL_REFERENCE_MAX_BYTES: 46_080,
  })
  assert.ok(entryBytes <= 16_384, `SKILL.md holds ${entryBytes} bytes`)
  for (const { name, bytes } of referenceSizes)
    assert.ok(bytes <= 46_080, `references/${name} holds ${bytes} bytes`)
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
    'test-extension-script-runs.md',
  ])
  assert.deepEqual(files, [
    'browser-and-server-runs.md',
    'deepwiki.md',
    'test-extension-script-runs.md',
  ])
})

// Value: protects=the chat reads the reference of the run kind its question needs before the run's first codebook_start: a web app or server question reads the browser and server runs, a test, extension or script question the test, extension and script runs; fails_when=the Run kinds table loses a row, gains one, or sends a row to another file; no_claim=that a chat picks the right row (native checks)
test('the run-kinds table of SKILL.md sends its first row to the browser and server runs and its other three rows to the test, extension and script runs', async () => {
  // Arrange
  const lines = (await readBundledSkillFile('SKILL.md')).split('\n')
  const runKinds = lines.findIndex((line) => line.startsWith('**Run kinds.**'))

  // Act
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
  assert.deepEqual(
    rows.map(([, profile, reference]) => [profile, reference]),
    [
      [
        '`repository-browser`, or `node-server` for a server with no screen',
        '`references/browser-and-server-runs.md`',
      ],
      ['`node-test`', '`references/test-extension-script-runs.md`'],
      ['`chrome-extension`', '`references/test-extension-script-runs.md`'],
      ['`node-script`', '`references/test-extension-script-runs.md`'],
    ],
  )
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
    "Read `references/deepwiki.md` in Codebook's skill folder, whole, before any Wiki step. Runtime/debug MCP, an application launch and a saved learning session are not prerequisites.",
  )
})

// Value: protects=a chat never meets an unfilled setup marker: the setup fills in only SKILL.md, so the references it does not copy must hold none; fails_when=a reference holds {{ (as the Wiki publisher sentence did before it moved); no_claim=the VSIX (package.test.mjs refuses such a reference there)
test('no reference of the bundled skill holds a setup marker', async () => {
  // Arrange
  const referenceFiles: BundledSkillFile[] = [
    'references/browser-and-server-runs.md',
    'references/test-extension-script-runs.md',
    'references/deepwiki.md',
  ]

  // Act
  const markers = await Promise.all(
    referenceFiles.map(async (file) => ({
      file,
      holdsMarker: (await readBundledSkillFile(file)).includes('{{'),
    })),
  )

  // Assert
  assert.deepEqual(markers, [
    { file: 'references/browser-and-server-runs.md', holdsMarker: false },
    { file: 'references/test-extension-script-runs.md', holdsMarker: false },
    { file: 'references/deepwiki.md', holdsMarker: false },
  ])
})

// Value: protects=a chat whose skill is a copy the setup wrote (Cursor, Devin Desktop, Claude Code, Antigravity) finds the references: the copy names, as the folder of this installation's publisher, the installed skill folder that holds all three; fails_when=the setup leaves the marker, writes a relative path, or a path whose folder lacks a reference; no_claim=that a chat follows the path (native checks); this checkout's extension folder stands in for an installed VSIX, which the package check holds to the same layout
test('a skill copy the setup writes names the installed skill folder that holds the three references', async (context) => {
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
  const writtenPath = /the folder that holds `([^`]+)`/.exec(copy)?.[1] ?? ''
  const referencesBeside = (
    await readdir(join(dirname(writtenPath), 'references'))
  ).sort()

  // Assert
  assert.equal(copy.includes('{{'), false)
  assert.equal(isAbsolute(writtenPath), true)
  assert.equal(writtenPath, join(SKILL_FOLDER, 'publish-wiki.mjs'))
  assert.deepEqual(referencesBeside, [
    'browser-and-server-runs.md',
    'deepwiki.md',
    'test-extension-script-runs.md',
  ])
})
