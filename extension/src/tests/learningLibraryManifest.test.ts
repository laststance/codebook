import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

type MenuEntry = { command: string; when?: string; group?: string }
type Manifest = {
  contributes: {
    views: {
      codebook: {
        id: string
        name: string
        visibility?: string
        initialSize?: number
      }[]
    }
    viewsWelcome: { view: string; when: string; contents: string }[]
    commands: { command: string; title: string; icon?: string }[]
    keybindings: { command: string }[]
    menus: Record<string, MenuEntry[]>
  }
}

const readManifest = async (): Promise<Manifest> =>
  JSON.parse(await readFile(resolve(__dirname, '../../package.json'), 'utf8'))

// Protects: the learner opening Codebook's side bar and finding the saved replays below the Wikis, or squeezed by the list of every article a chat ever wrote for a run (seen natively).
test('the Learning Library is the first view behind Codebook’s icon and has the room: the article list and the outline start folded', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const views = manifest.contributes.views.codebook

  // Assert
  assert.deepEqual(views, [
    {
      id: 'codebook.learningLibrary',
      name: 'Learning Library',
      initialSize: 4,
    },
    {
      id: 'codebook.repositoryWiki',
      name: 'Repository Wiki',
      visibility: 'collapsed',
    },
    { id: 'codebook.llmWiki', name: 'LLM Wiki', initialSize: 1 },
    {
      id: 'codebook.learningOutline',
      name: 'Learning outline',
      visibility: 'collapsed',
    },
  ])
})

// Protects: an empty library that explains nothing, a Devin Local learner told a command that does not exist there, and a Cursor or Antigravity learner sent to Codex, which Codebook sets up in VS Code only.
test('an empty library names the chat command of its editor and Save learning replay', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const contents = Object.fromEntries(
    manifest.contributes.viewsWelcome
      .filter(({ view }) => view === 'codebook.learningLibrary')
      .map(({ when, contents }) => [when, contents]),
  )

  // Assert
  const inVsCode =
      contents[
        'codebook.learningLibrary.state == empty && codebook.host == vscode'
      ],
    elsewhere =
      contents[
        'codebook.learningLibrary.state == empty && codebook.host != vscode && codebook.host != devin'
      ],
    inDevin =
      contents[
        'codebook.learningLibrary.state == empty && codebook.host == devin'
      ]
  assert.match(inVsCode ?? '', /with \/codebook \(\$codebook in Codex\)\./)
  assert.match(inVsCode ?? '', /press Save learning replay in the status bar/)
  assert.match(elsewhere ?? '', /with \/codebook\./)
  assert.doesNotMatch(elsewhere ?? '', /Codex/)
  assert.match(elsewhere ?? '', /press Save learning replay in the status bar/)
  assert.match(inDevin ?? '', /with \/devin:codebook\./)
  assert.match(inDevin ?? '', /press Save learning replay in the status bar/)
  assert.match(
    contents['codebook.learningLibrary.state == no-folder'] ?? '',
    /^\[Open Folder\]\(command:vscode\.openFolder\)$/m,
  )
})

// Protects: a row action only the pointer can reach, or one offered on a row it cannot act on.
test('each row action stands inline and in the context menu, on the rows that offer it', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const entries = (
    manifest.contributes.menus['view/item/context'] ?? []
  ).filter(({ when }) => when?.startsWith('view == codebook.learningLibrary '))

  // Assert
  assert.deepEqual(
    entries.map(({ command, when, group }) => [
      command,
      when?.split(' && ')[1],
      group,
    ]),
    [
      [
        'codebook.learningLibrary.openReplay',
        'viewItem =~ /\\[open\\]/',
        'inline@0',
      ],
      [
        'codebook.learningLibrary.openReplay',
        'viewItem =~ /\\[open\\]/',
        'learningLibrary@0',
      ],
      [
        'codebook.learningLibrary.repairStudy',
        'viewItem =~ /\\[repair\\]/',
        'inline@1',
      ],
      [
        'codebook.learningLibrary.repairStudy',
        'viewItem =~ /\\[repair\\]/',
        'learningLibrary@1',
      ],
      [
        'codebook.learningLibrary.deleteStudy',
        'viewItem =~ /\\[delete\\]/',
        'inline@2',
      ],
      [
        'codebook.learningLibrary.deleteStudy',
        'viewItem =~ /\\[delete\\]/',
        'learningLibrary@2',
      ],
    ],
  )
  // An inline action without an icon shows as nothing.
  const icons = Object.fromEntries(
    manifest.contributes.commands.map(({ command, icon }) => [command, icon]),
  )
  assert.deepEqual(
    [...new Set(entries.map(({ command }) => icons[command]))],
    ['$(play)', '$(tools)', '$(trash)'],
  )
})

// Protects: the two commands missing from the Command Palette, the row commands standing there without a row, and a default key nobody asked for.
test('the palette opens the library and a saved replay, and no command of the library has a default key', async () => {
  // Arrange
  const manifest = await readManifest()
  const titles = Object.fromEntries(
    manifest.contributes.commands.map(({ command, title }) => [command, title]),
  )
  const hidden = (manifest.contributes.menus.commandPalette ?? [])
    .filter(({ when }) => when === 'false')
    .map(({ command }) => command)

  // Act
  const inPalette = [
    'codebook.openLearningLibrary',
    'codebook.openSavedReplay',
    'codebook.refreshLearningLibrary',
    'codebook.learningLibrary.openReplay',
    'codebook.learningLibrary.repairStudy',
    'codebook.learningLibrary.deleteStudy',
  ].filter((command) => !hidden.includes(command))

  // Assert
  assert.deepEqual(
    inPalette.map((command) => titles[command]),
    [
      'Codebook: Open Learning Library',
      'Codebook: Open Saved Replay…',
      'Codebook: Refresh Learning Library',
    ],
  )
  assert.deepEqual(
    manifest.contributes.keybindings.map(({ command }) => command),
    ['codebook.showKeyboardShortcuts', 'codebook.closeKeyboardShortcuts'],
  )
})

// Protects: a learner who cannot learn from the README where the saved replays are, what a click does and how to delete from there.
test('the README tells where the Learning Library is, what a row does and which commands reach it', async () => {
  // Arrange
  const readme = await readFile(resolve(__dirname, '../../README.md'), 'utf8')

  // Act
  const start = readme.indexOf('### Learning Library: find a saved replay')
  const section = readme.slice(start, readme.indexOf('\n#', start + 1))

  // Assert
  assert.notEqual(start, -1)
  for (const words of [
    'the first view behind Codebook’s icon in the Activity Bar',
    'opens the replay at its saved position',
    '**Delete Saved Study…**',
    '**Codebook: Open Learning Library**',
    '**Codebook: Open Saved Replay…**',
    '**Codebook: Show Learning Summary**',
    'cannot be opened',
  ])
    assert.ok(section.includes(words), `the section says: ${words}`)
})
