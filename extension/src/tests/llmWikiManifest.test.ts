import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { LLM_WIKI_ROW_ACTIONS } from '../constants'
import { WIKI_CHAT_HOSTS } from '../utils/createWikiChatChoice'

type Manifest = {
  contributes: {
    viewsContainers: { activitybar: Array<{ id: string; icon: string }> }
    views: { codebook: Array<{ id: string; name: string }> }
    viewsWelcome: Array<{ view: string; when: string; contents: string }>
    configuration: {
      properties: Record<
        string,
        { enum?: string[]; enumDescriptions?: string[]; description?: string }
      >
    }
    commands: Array<{
      command: string
      title: string
      shortTitle?: string
      icon?: string
    }>
    menus: Record<
      string,
      Array<{ command: string; when?: string; group?: string }>
    >
  }
}

const readManifest = async (): Promise<Manifest> =>
  JSON.parse(await readFile(resolve(__dirname, '../../package.json'), 'utf8'))

// Value: protects=AC 1, the empty state's welcome content by host; fails_when=a host's entry loses its none-state condition, the Generate LLM Wiki button on its own line, the host's runner sentence or the inline Change location settings link; no_claim=how the editor renders it (N55 step 1); seam=the packaged manifest
test('the LLM Wiki view’s welcome content shows only in the none state, per host, with a Generate button on its own line and a Change location link', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const entries = manifest.contributes.viewsWelcome.filter(
    (entry) => entry.view === 'codebook.llmWiki',
  )

  // Assert
  assert.deepEqual(
    entries.map((entry) => ({
      when: entry.when,
      lines: entry.contents.split('\n'),
    })),
    [
      {
        when: 'codebook.llmWiki.state == none && codebook.host == vscode',
        lines: [
          "Explore this project through source-linked chapters, diagrams and questions, written by your editor's AI.",
          '[Generate LLM Wiki](command:codebook.generateDeepWiki)',
          "It runs in a new Copilot Chat session, in the Claude Code extension or in the Codex extension, and uses that chat's plan. The chat asks you to approve its commands and may ask you to Continue; keep it open. [Choose the chat](command:workbench.action.openSettings?%5B%22%40id%3Acodebook.wikiChat%22%5D)",
          'The Wiki is written to .codebook/wiki unless the setting codebook.wikiOutputDirectory names another folder. [Change location](command:workbench.action.openSettings?%5B%22%40id%3Acodebook.wikiOutputDirectory%22%5D)',
        ],
      },
      {
        when: 'codebook.llmWiki.state == none && codebook.host == cursor',
        lines: [
          "Explore this project through source-linked chapters, diagrams and questions, written by your editor's AI.",
          '[Generate LLM Wiki](command:codebook.generateDeepWiki)',
          "It runs through Cursor's agent CLI (cursor-agent), uses your Cursor plan and can take several minutes. You can keep working.",
          'The Wiki is written to .codebook/wiki unless the setting codebook.wikiOutputDirectory names another folder. [Change location](command:workbench.action.openSettings?%5B%22%40id%3Acodebook.wikiOutputDirectory%22%5D)',
        ],
      },
      {
        when: 'codebook.llmWiki.state == none && codebook.host == antigravity',
        lines: [
          "Explore this project through source-linked chapters, diagrams and questions, written by your editor's AI.",
          '[Generate LLM Wiki](command:codebook.generateDeepWiki)',
          "It runs in a new conversation in Antigravity's Agent panel and uses your Antigravity plan. Keep the Agent panel open in case it asks for confirmation.",
          'The Wiki is written to .codebook/wiki unless the setting codebook.wikiOutputDirectory names another folder. [Change location](command:workbench.action.openSettings?%5B%22%40id%3Acodebook.wikiOutputDirectory%22%5D)',
        ],
      },
      {
        when: 'codebook.llmWiki.state == none && codebook.host == devin',
        lines: [
          "Explore this project through source-linked chapters, diagrams and questions, written by your editor's AI.",
          '[Generate LLM Wiki](command:codebook.generateDeepWiki)',
          'It prefills the request in a new Devin Local conversation and uses your Devin plan; press Enter in Devin Local to start it.',
          'The Wiki is written to .codebook/wiki unless the setting codebook.wikiOutputDirectory names another folder. [Change location](command:workbench.action.openSettings?%5B%22%40id%3Acodebook.wikiOutputDirectory%22%5D)',
        ],
      },
    ],
  )
})

// Value: protects=a learner in Antigravity gets a Generate LLM Wiki button that hands off to Antigravity's Agent panel and is never told to use Copilot Chat; fails_when=the Antigravity welcome row names Copilot, omits the Generate LLM Wiki button, or omits Antigravity's Agent panel; no_claim=that the Agent panel then writes the Wiki (native QA covers live generation); seam=the packaged manifest
test('the Antigravity welcome row of the LLM Wiki view offers Generate LLM Wiki and names the Agent panel, with no Copilot wording', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const row = manifest.contributes.viewsWelcome.find(
    (entry) =>
      entry.view === 'codebook.llmWiki' &&
      entry.when.includes('codebook.host == antigravity'),
  )

  // Assert
  assert.equal(row?.view, 'codebook.llmWiki')
  assert.doesNotMatch(row?.contents ?? '', /copilot/i)
  assert.match(
    row?.contents ?? '',
    /^\[Generate LLM Wiki\]\(command:codebook\.generateDeepWiki\)$/m,
  )
  assert.match(row?.contents ?? '', /Agent panel/)
})

// Value: protects=a learner in Devin Desktop gets a Generate LLM Wiki button that prefills Devin Local and is never told to use Copilot Chat; fails_when=the Devin welcome row names Copilot, omits the Generate LLM Wiki button, or omits Devin Local / pressing Enter; no_claim=that Devin Local then writes the Wiki (native QA covers live generation); seam=the packaged manifest
test('the Devin Desktop welcome row of the LLM Wiki view offers Generate LLM Wiki and names Devin Local with press Enter, with no Copilot wording', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const row = manifest.contributes.viewsWelcome.find(
    (entry) =>
      entry.view === 'codebook.llmWiki' &&
      entry.when.includes('codebook.host == devin'),
  )

  // Assert
  assert.equal(row?.view, 'codebook.llmWiki')
  assert.doesNotMatch(row?.contents ?? '', /copilot/i)
  assert.match(
    row?.contents ?? '',
    /^\[Generate LLM Wiki\]\(command:codebook\.generateDeepWiki\)$/m,
  )
  assert.match(row?.contents ?? '', /Devin Local/)
  assert.match(row?.contents ?? '', /press Enter/)
})

// Value: protects=task 5b and AC-ENTRY, two Activity Bar entries with one icon; fails_when=the Learning summary container uses the same icon file as the codebook container, or its file is missing; no_claim=how the icon looks (N55 step 1); seam=the packaged manifest
test('the two Activity Bar containers use different icon files', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const icons = Object.fromEntries(
    manifest.contributes.viewsContainers.activitybar.map((container) => [
      container.id,
      container.icon,
    ]),
  )
  const learningIcon = await readFile(
    resolve(__dirname, '../../src/assets/learning.svg'),
    'utf8',
  )

  // Assert
  assert.deepEqual(icons, {
    codebook: 'src/assets/book.svg',
    codebookLearning: 'src/assets/learning.svg',
  })
  assert.match(learningIcon, /viewBox="0 0 24 24"/)
  assert.match(learningIcon, /currentColor/)
})

// Value: protects=AC 2 (the view sits after Repository Wiki in the codebook container) and keyboard access; fails_when=the view is missing, comes before Repository Wiki, or a row action has no command, no inline entry or no context-menu entry; no_claim=the rows' when conditions at runtime (host tests); seam=the packaged manifest
test('the LLM Wiki view follows Repository Wiki and every row action is a contributed command with an inline and a context-menu entry', async () => {
  // Arrange
  const manifest = await readManifest()
  const commandIds = new Set(
    manifest.contributes.commands.map((command) => command.command),
  )
  const itemMenu = manifest.contributes.menus['view/item/context'] ?? []

  // Act
  const missing = Object.entries(LLM_WIKI_ROW_ACTIONS).flatMap(
    ([key, action]) => {
      const entries = itemMenu.filter(
        (entry) =>
          entry.command === action.command &&
          entry.when?.includes(`\\[${key}\\]`) === true,
      )
      return [
        commandIds.has(action.command) ? [] : [`${key}: no command`],
        entries.some((entry) => entry.group?.startsWith('inline@'))
          ? []
          : [`${key}: no inline entry`],
        entries.some((entry) => entry.group?.startsWith('llmWiki@'))
          ? []
          : [`${key}: no context-menu entry`],
      ].flat()
    },
  )

  // Assert
  assert.deepEqual(
    manifest.contributes.views.codebook.map((view) => view.id),
    [
      'codebook.learningLibrary',
      'codebook.repositoryWiki',
      'codebook.llmWiki',
      'codebook.learningOutline',
    ],
  )
  assert.deepEqual(missing, [])
  assert.deepEqual(
    manifest.contributes.menus['view/title']?.filter(
      (entry) => entry.command === 'codebook.refreshLlmWiki',
    ),
    [
      {
        command: 'codebook.refreshLlmWiki',
        when: 'view == codebook.llmWiki',
        group: 'navigation',
      },
    ],
  )
})

// Value: protects=the text of the setting on links for a learner whose config.toml of Codex is a link into a dotfiles folder; fails_when=it says that links at the settings of MCP servers are refused and leaves out the one file that Codebook follows and writes
test('the setting on links says that a linked config.toml of Codex is followed all the same', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const setting =
    manifest.contributes.configuration.properties[
      'codebook.skill.allowHomeDirectorySymlinks'
    ]

  // Assert
  assert.match(
    setting?.description ?? '',
    /independent MCP config symlink checks remain refused\. A config\.toml of Codex that is a link is an exception: Codebook follows and changes it, whether this is on or off\./,
  )
})

// Value: protects=the Command Palette of an editor that offers no tree view; fails_when=Refresh LLM Wiki, Copy LLM Wiki Recovery Request or Reveal LLM Wiki Folder is listed in the palette without the view that registers it (the view sets codebook.llmWiki.state), so choosing one says "command not found"; no_claim=that the editor hides them (host trial); seam=the packaged manifest
test('the palette lists the commands that exist only with the LLM Wiki view only while the view has set its state key', async () => {
  // Arrange
  const manifest = await readManifest()
  const palette = manifest.contributes.menus.commandPalette ?? []

  // Act
  const whenByCommand = Object.fromEntries(
    [
      'codebook.refreshLlmWiki',
      'codebook.copyWikiRecoveryRequest',
      'codebook.revealWikiFolder',
    ].map((command) => [
      command,
      palette.find((entry) => entry.command === command)?.when,
    ]),
  )

  // Assert
  assert.deepEqual(whenByCommand, {
    'codebook.refreshLlmWiki': 'codebook.llmWiki.state',
    'codebook.copyWikiRecoveryRequest': 'codebook.llmWiki.state',
    'codebook.revealWikiFolder': 'codebook.llmWiki.state',
  })
})

// Value: protects=task 25 (view copy and icons, O3); fails_when=Try again loses its restart icon, Stop watching keeps the stop icon that Cancel keeps for stopping the agent, or an inline action's title (Copy Recovery Request included) falls back to sentence case; no_claim=how the editor draws the icons (N56 step 5); seam=the packaged manifest
test('the LLM Wiki view’s inline actions carry the decided icons and Title Case titles', async () => {
  // Arrange
  const manifest = await readManifest()
  const commandsById = new Map(
    manifest.contributes.commands.map((command) => [command.command, command]),
  )

  // Act
  const shown = [
    'codebook.generateDeepWiki',
    'codebook.llmWiki.stopWatching',
    'codebook.llmWiki.cancelRun',
    'codebook.llmWiki.openChat',
    'codebook.llmWiki.copyRequest',
    'codebook.showWikiOutput',
    'codebook.llmWiki.changeLocation',
    'codebook.llmWiki.openFolder',
    'codebook.copyWikiRecoveryRequest',
  ].map((id) => {
    const command = commandsById.get(id)
    return [id, command?.shortTitle ?? command?.title, command?.icon]
  })

  // Assert
  assert.deepEqual(shown, [
    ['codebook.generateDeepWiki', 'Try Again', '$(debug-restart)'],
    ['codebook.llmWiki.stopWatching', 'Stop Watching', '$(eye-closed)'],
    ['codebook.llmWiki.cancelRun', 'Cancel', '$(debug-stop)'],
    ['codebook.llmWiki.openChat', 'Open Chat', '$(comment-discussion)'],
    ['codebook.llmWiki.copyRequest', 'Copy Request Again', '$(copy)'],
    ['codebook.showWikiOutput', 'Show Output', '$(output)'],
    ['codebook.llmWiki.changeLocation', 'Change Location', '$(edit)'],
    ['codebook.llmWiki.openFolder', 'Open Folder', '$(folder-opened)'],
    ['codebook.copyWikiRecoveryRequest', 'Copy Recovery Request', '$(copy)'],
  ])
  assert.deepEqual(
    [
      LLM_WIKI_ROW_ACTIONS['try-again'].title,
      LLM_WIKI_ROW_ACTIONS['stop-watching'].title,
      LLM_WIKI_ROW_ACTIONS['change-location'].title,
      LLM_WIKI_ROW_ACTIONS['copy-recovery'].title,
    ],
    ['Try Again', 'Stop Watching', 'Change Location', 'Copy Recovery Request'],
  )
})

// Value: protects=a learner who sets the chat by hand: the settings editor offers exactly the chats that Codebook understands, each with what happens there; fails_when=codex is missing from the list, a value that Codebook does not know is offered (the question then comes back at every request), or a description slips to another value
test('the setting codebook.wikiChat offers every chat that Codebook can send a Wiki request to', async () => {
  // Arrange
  const manifest = await readManifest()

  // Act
  const setting =
    manifest.contributes.configuration.properties['codebook.wikiChat']

  // Assert
  assert.deepEqual(setting?.enum, ['ask', 'copilot', 'claude-code', 'codex'])
  assert.deepEqual(['ask', ...Object.keys(WIKI_CHAT_HOSTS)], setting?.enum)
  assert.equal(setting?.enumDescriptions?.length, 4)
  assert.equal(
    setting?.enumDescriptions?.[3],
    'Copy the request to the clipboard and open Codex; you paste it into a new chat there and press Enter to start it.',
  )
})
