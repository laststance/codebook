import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  antigravityMcpConfigPath,
  writeAntigravityEntryRecord,
} from '../antigravityMcpEntry'
import { readAntigravityEntryToCopy } from '../utils/readAntigravityEntryToCopy'

import { removeTestFolder } from './utils/removeTestFolder'

/** The entry the record names: where the launcher stands and which folder holds the descriptors. */
const ENTRY_SPEC = {
  command: '/usr/local/bin/node',
  args: ['/storage/launcher.cjs', '/storage/agent', 'antigravity'],
}

/** The whole file the setup prepares for an empty config, as Copy Entry copies it. */
const WHOLE_FILE_TEXT = [
  '{',
  '  "mcpServers": {',
  '    "codebook": {',
  '      "command": "/usr/local/bin/node",',
  '      "args": [',
  '        "/storage/launcher.cjs",',
  '        "/storage/agent",',
  '        "antigravity"',
  '      ]',
  '    }',
  '  }',
  '}',
].join('\n')

/**
 * Makes the learner's home folder with the config it holds, and Codebook's storage with its record of the entry.
 * @param context - The test, which removes both folders afterwards.
 * @param options - `configText` what `mcp_config.json` holds (no file when left out); `hasRecord` whether Codebook's record of the entry stands (it does when left out).
 * @returns The two folders.
 * @example const { homeRoot, storageRoot } = await newLearnerFiles(context, { configText: '' })
 */
async function newLearnerFiles(
  context: { after: (callback: () => Promise<void>) => void },
  options: { configText?: string; hasRecord?: boolean } = {},
): Promise<{ homeRoot: string; storageRoot: string }> {
  const homeRoot = await mkdtemp(join(tmpdir(), 'codebook-entry-home-'))
  const storageRoot = await mkdtemp(join(tmpdir(), 'codebook-entry-storage-'))
  context.after(() => removeTestFolder(homeRoot))
  context.after(() => removeTestFolder(storageRoot))
  if (options.configText !== undefined) {
    const configPath = antigravityMcpConfigPath(homeRoot)
    await mkdir(dirname(configPath), { recursive: true })
    await writeFile(configPath, options.configText)
  }
  if (options.hasRecord !== false)
    await writeAntigravityEntryRecord(storageRoot, ENTRY_SPEC, 'waiting')
  return { homeRoot, storageRoot }
}

// Value: protects=Copy Entry for a file that still has the layout the notice named: the prepared text is copied as it is and no message says the file changed; fails_when=an unchanged file is announced as changed, or the text differs from the prepared one; no_claim=other layouts (their own tests below)
test('Copy Entry copies the prepared text and says nothing when the file is still empty', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '',
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: WHOLE_FILE_TEXT,
    hasUnsavedEdits: () => false,
  })
  // Assert
  assert.deepEqual(entry, { text: WHOLE_FILE_TEXT, notice: undefined })
})

// Value: protects=the learner whose config was empty at the notice and holds only other settings when Copy Entry is pressed: the `mcpServers` member is copied, not the whole file, and the message names it and where it goes; fails_when=the whole file is copied over the learner's settings; no_claim=the layout with servers (the window test)
test('Copy Entry copies the mcpServers member when the file gained other settings after the notice', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '{"theme":"dark"}',
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: WHOLE_FILE_TEXT,
    hasUnsavedEdits: () => false,
  })
  // Assert
  assert.deepEqual(entry, {
    text: [
      '"mcpServers": {',
      '  "codebook": {',
      '    "command": "/usr/local/bin/node",',
      '    "args": [',
      '      "/storage/launcher.cjs",',
      '      "/storage/agent",',
      '      "antigravity"',
      '    ]',
      '  }',
      '}',
    ].join('\n'),
    notice:
      '~/.gemini/config/mcp_config.json changed since this notice, so Copy Entry copied the "mcpServers" member: add it at the top level of the file, beside your other settings.',
    message:
      'To connect the Agent panel, add this member at the top level of ~/.gemini/config/mcp_config.json, beside your other settings: "mcpServers": {"codebook":{"command":"/usr/local/bin/node","args":["/storage/launcher.cjs","/storage/agent","antigravity"]}}. Copy Entry copies the member. Save the file, then choose Check Again.',
  })
})

// Value: protects=the learner whose config held servers at the notice (the notice named the member) and was emptied before Copy Entry: the whole file is copied and the notice comes back with words for the whole file; fails_when=the notice keeps words for the member while the whole file is on the clipboard; no_claim=the member layouts' words (the tests around this one)
test('Copy Entry words the notice for the whole file when the file was emptied after the notice', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '',
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: '"codebook": {}',
    hasUnsavedEdits: () => false,
  })
  // Assert
  assert.deepEqual(entry, {
    text: WHOLE_FILE_TEXT,
    notice:
      '~/.gemini/config/mcp_config.json changed since this notice, so Copy Entry copied the whole file: put it in ~/.gemini/config/mcp_config.json, which holds nothing now.',
    message:
      'To connect the Agent panel, put this in ~/.gemini/config/mcp_config.json, which holds nothing now: {"mcpServers":{"codebook":{"command":"/usr/local/bin/node","args":["/storage/launcher.cjs","/storage/agent","antigravity"]}}}. Copy Entry copies the whole file. Save the file, then choose Check Again.',
  })
})

// Value: protects=the learner who changed the config in the editor and did not save: Copy Entry copies nothing and says to save the file first and press it again, even when the saved file is not valid JSON (the edit may be the fix); fails_when=text for the saved file is copied, or the refusal for the saved file hides the advice to save; no_claim=how the editor's documents are found (the window test and the helper's tests)
test('Copy Entry copies nothing and says to save first when the config has unsaved edits', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '{not json',
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: WHOLE_FILE_TEXT,
    hasUnsavedEdits: () => true,
  })
  // Assert
  assert.deepEqual(entry, {
    text: undefined,
    notice:
      'Copy Entry copied nothing because ~/.gemini/config/mcp_config.json has unsaved edits in the editor; save the file first, then press Copy Entry again.',
  })
})

// Value: protects=the learner whose config became unusable after the notice: nothing is copied and the one sentence of the refusal says why and what to do; fails_when=a copy of the prepared text is made for a file Codebook cannot read, or the sentence is missing; no_claim=the refusal sentences of the other causes (the setup tests pin them)
test('Copy Entry copies nothing and gives the refusal sentence when the config is no longer valid JSON', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '{not json',
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: WHOLE_FILE_TEXT,
    hasUnsavedEdits: () => false,
  })
  // Assert
  assert.deepEqual(entry, {
    text: undefined,
    notice:
      'Codebook could not use ~/.gemini/config/mcp_config.json: it is not valid JSON. Codebook left it as it is; its skill and launcher are already placed. Fix the file, then run Codebook: Set Up AI Chat again.',
  })
})

// Value: protects=the learner who pasted the entry by hand while the notice stayed open: Copy Entry copies nothing (a second paste would write a second codebook key) and says to choose Check Again; fails_when=the member is copied for a file that holds a codebook server; no_claim=what Check Again says about the entry (the setup tests)
test('Copy Entry copies nothing when the file holds a codebook server now', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '{"mcpServers":{"codebook":{"command":"node"}}}',
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: WHOLE_FILE_TEXT,
    hasUnsavedEdits: () => false,
  })
  // Assert
  assert.deepEqual(entry, {
    text: undefined,
    notice:
      'Copy Entry copied nothing: ~/.gemini/config/mcp_config.json holds a codebook server now. Choose Check Again to look at it.',
  })
})

// Value: protects=the notice of a window whose record of the entry is gone (another window removed the setup meanwhile): Copy Entry copies nothing, because the file may hold servers added since and the text prepared for an empty file would erase them, and says that the setup was removed and to run Set Up AI Chat again; fails_when=Copy Entry copies the prepared text for a missing record; no_claim=what the removal of another window leaves behind (the setup tests)
test('Copy Entry copies nothing and says the setup was removed when Codebook no longer has its record of the entry', async (context) => {
  // Arrange
  const { homeRoot, storageRoot } = await newLearnerFiles(context, {
    configText: '',
    hasRecord: false,
  })
  // Act
  const entry = await readAntigravityEntryToCopy({
    storageRoot,
    homeRoot,
    preparedText: WHOLE_FILE_TEXT,
    hasUnsavedEdits: () => false,
  })
  // Assert
  assert.deepEqual(entry, {
    text: undefined,
    notice:
      "Copy Entry copied nothing because Codebook's Antigravity setup was removed since this notice; run Codebook: Set Up AI Chat again.",
  })
})
