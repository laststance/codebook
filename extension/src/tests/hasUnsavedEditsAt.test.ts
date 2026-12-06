import assert from 'node:assert/strict'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { hasUnsavedEditsAt } from '../utils/hasUnsavedEditsAt'

import { removeTestFolder } from './utils/removeTestFolder'

/** Where the learner's MCP config lives in these tests. */
const CONFIG_PATH = '/work/learner/.gemini/config/mcp_config.json'

/**
 * Makes one open document as the editor reports it.
 * @param document - `scheme` and `fsPath` of its URI, whether it `isDirty` and what it `text` holds.
 * @returns The document.
 * @example openDocument({ scheme: 'file', fsPath: CONFIG_PATH, isDirty: true, text: '{}' })
 */
function openDocument(document: {
  scheme: string
  fsPath: string
  isDirty: boolean
  text: string
}) {
  return {
    isDirty: document.isDirty,
    uri: { scheme: document.scheme, fsPath: document.fsPath },
    getText: () => document.text,
  }
}

// Value: protects=Copy Entry's refusal for a config the learner edited in the editor and did not save; fails_when=a dirty `file:` document of the config is not found; no_claim=what the editor does with the document
test('a dirty editor document of the config counts as unsaved edits', () => {
  // Arrange
  const documents = [
    openDocument({
      scheme: 'file',
      fsPath: CONFIG_PATH,
      isDirty: true,
      text: '{"mcpServers":{}}',
    }),
  ]
  // Act
  const hasUnsavedEdits = hasUnsavedEditsAt(documents, CONFIG_PATH)
  // Assert
  assert.equal(hasUnsavedEdits, true)
})

// Value: protects=Copy Entry after the learner saved the config: a clean document is no reason to refuse; fails_when=a document that is not dirty counts as unsaved edits; no_claim=the saved file's content
test('a saved editor document of the config is no unsaved edit', () => {
  // Arrange
  const documents = [
    openDocument({
      scheme: 'file',
      fsPath: CONFIG_PATH,
      isDirty: false,
      text: '{}',
    }),
  ]
  // Act
  const hasUnsavedEdits = hasUnsavedEditsAt(documents, CONFIG_PATH)
  // Assert
  assert.equal(hasUnsavedEdits, false)
})

// Value: protects=Copy Entry while the learner has unsaved edits in some other file: the config's copy is not refused for them; fails_when=any dirty document counts, whatever its path; no_claim=the other file's content
test('a dirty editor document of another file is no unsaved edit of the config', () => {
  // Arrange
  const documents = [
    openDocument({
      scheme: 'file',
      fsPath: '/work/learner/notes.md',
      isDirty: true,
      text: 'notes',
    }),
  ]
  // Act
  const hasUnsavedEdits = hasUnsavedEditsAt(documents, CONFIG_PATH)
  // Assert
  assert.equal(hasUnsavedEdits, false)
})

// Value: protects=Copy Entry for a config that does not exist yet, whose untitled document Open MCP Config made: it holds text the learner typed or pasted and did not save, so it counts; fails_when=an untitled document with text is not found; no_claim=what the editor reports for the dirty flag of an untitled document
test('an untitled editor document of the config that holds text counts as unsaved edits', () => {
  // Arrange
  const documents = [
    openDocument({
      scheme: 'untitled',
      fsPath: CONFIG_PATH,
      isDirty: true,
      text: '{"mcpServers":{}}',
    }),
  ]
  // Act
  const hasUnsavedEdits = hasUnsavedEditsAt(documents, CONFIG_PATH)
  // Assert
  assert.equal(hasUnsavedEdits, true)
})

// Value: protects=the missing-file route: the untitled document Open MCP Config made is empty, so Copy Entry can still copy the whole file into it; fails_when=an empty untitled document counts as unsaved edits; no_claim=what the editor reports for the dirty flag of an untitled document
test('an empty untitled editor document of the config is no unsaved edit', () => {
  // Arrange
  const documents = [
    openDocument({
      scheme: 'untitled',
      fsPath: CONFIG_PATH,
      isDirty: true,
      text: '',
    }),
  ]
  // Act
  const hasUnsavedEdits = hasUnsavedEditsAt(documents, CONFIG_PATH)
  // Assert
  assert.equal(hasUnsavedEdits, false)
})

/**
 * Makes a learner's MCP config that is a link to a file kept elsewhere (a dotfiles folder), as Antigravity reads it through the link, in a temporary folder removed when the test ends.
 * @param context - The test, which removes the folder afterwards.
 * @returns `configPath` the link the setup names, `linkedFile` the file it leads to.
 * @example const { configPath, linkedFile } = await linkedConfig(context)
 */
async function linkedConfig(context: {
  after: (callback: () => Promise<void>) => void
}): Promise<{ configPath: string; linkedFile: string }> {
  const home = await mkdtemp(join(tmpdir(), 'codebook-linked-config-'))
  context.after(() => removeTestFolder(home))
  const linkedFile = join(home, 'dotfiles', 'mcp_config.json')
  const configPath = join(home, '.gemini', 'config', 'mcp_config.json')
  await mkdir(join(home, 'dotfiles'))
  await mkdir(join(home, '.gemini', 'config'), { recursive: true })
  await writeFile(linkedFile, '')
  await symlink(linkedFile, configPath)
  return { configPath, linkedFile }
}

// Value: protects=Copy Entry's refusal for a config that is a link the learner edits through the file it leads to: that dirty document holds the config's text, so it counts; fails_when=only a document at the link's own path counts, so Copy Entry hands out text for the saved file beside the learner's unsaved servers; no_claim=Windows (a link there needs a right the test runner may lack)
test(
  'a dirty editor document of the file a linked config leads to counts as unsaved edits',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const { configPath, linkedFile } = await linkedConfig(context)
    const documents = [
      openDocument({
        scheme: 'file',
        fsPath: linkedFile,
        isDirty: true,
        text: '{"mcpServers":{"other":{"command":"other-server"}}}',
      }),
    ]
    // Act
    const hasUnsavedEdits = hasUnsavedEditsAt(documents, configPath)
    // Assert
    assert.equal(hasUnsavedEdits, true)
  },
)

// Value: protects=Copy Entry beside a saved document of the file a linked config leads to: a clean document of the same file is no reason to refuse; fails_when=a matched real path counts without the document being dirty; why_new=pairs the test above, so a check that counts every document of the linked file is caught; no_claim=Windows
test(
  'a saved editor document of the file a linked config leads to is no unsaved edit',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const { configPath, linkedFile } = await linkedConfig(context)
    const documents = [
      openDocument({
        scheme: 'file',
        fsPath: linkedFile,
        isDirty: false,
        text: '',
      }),
    ]
    // Act
    const hasUnsavedEdits = hasUnsavedEditsAt(documents, configPath)
    // Assert
    assert.equal(hasUnsavedEdits, false)
  },
)

// Value: protects=Copy Entry beside a dirty document of another scheme (a diff or settings view bound to the same path): only the file itself and its untitled stand-in count; fails_when=any scheme of the same path counts; no_claim=which schemes the editor makes
test('a dirty document of another scheme at the config path is no unsaved edit', () => {
  // Arrange
  const documents = [
    openDocument({
      scheme: 'git',
      fsPath: CONFIG_PATH,
      isDirty: true,
      text: '{"mcpServers":{}}',
    }),
  ]
  // Act
  const hasUnsavedEdits = hasUnsavedEditsAt(documents, CONFIG_PATH)
  // Assert
  assert.equal(hasUnsavedEdits, false)
})
