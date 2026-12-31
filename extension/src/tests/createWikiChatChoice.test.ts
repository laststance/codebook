import assert from 'node:assert/strict'
import { test } from 'node:test'

import { claudeWikiChat } from '../utils/claudeWikiChat'
import { codexWikiChat } from '../utils/codexWikiChat'
import { createWikiChatChoice } from '../utils/createWikiChatChoice'

/** What stands in a VS Code window: each chat's extension and whether Codebook's skill was placed for it, and what the learner set. */
type Window = {
  platform?: NodeJS.Platform
  claude?: { isSkillInstalled: boolean; version?: string }
  codex?: { isSkillInstalled: boolean }
  hasModel?: boolean
  setting?: string
  /** The label that the learner picks when asked. */
  answer?: string
}

/** Makes the choice for a window and records each question with the chats it lists. */
function choiceIn(window: Window) {
  const questions: string[][] = []
  let modelListings = 0
  let setting: unknown = window.setting ?? 'ask'
  const editor = {
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    workspace: {
      getConfiguration: () => ({
        get: () => setting,
        inspect: () => ({}),
        update: async (_key: string, value: unknown): Promise<void> => {
          setting = value
        },
      }),
    },
    window: {
      showQuickPick: async (items: ReadonlyArray<{ label: string }>) => {
        questions.push(items.map(({ label }) => label))
        return items.find(({ label }) => label === window.answer)
      },
    },
    lm: {
      selectChatModels: async () => {
        modelListings += 1
        return window.hasModel ? [{ id: 'auto' }] : []
      },
    },
  } as unknown as Parameters<typeof createWikiChatChoice>[0]['editor']
  const platform = window.platform ?? 'darwin'
  const choice = createWikiChatChoice({
    editor,
    sideChats: [
      claudeWikiChat({
        platform,
        readVersion: () =>
          window.claude && (window.claude.version ?? '2.1.352'),
        isSkillInstalled: async () => window.claude?.isSkillInstalled ?? false,
      }),
      codexWikiChat({
        platform,
        isInstalled: () => window.codex !== undefined,
        isSkillInstalled: async () => window.codex?.isSkillInstalled ?? false,
      }),
    ],
  })
  return { choice, questions, modelListings: () => modelListings }
}

const READY = { isSkillInstalled: true }
const NOT_SET_UP = { isSkillInstalled: false }

// Value: protects=a learner's request reaching a chat that can take it, with a question only where several can: with one ready chat no question comes, and a chat that is only installed is offered nothing while a ready one stands; fails_when=Codex is taken for ready without Codebook's skill, a learner who has only a ChatGPT plan is sent to Copilot Chat, or a learner with one ready chat is asked
test('each window sends a Wiki request to its one ready chat, and asks between the ready ones where there are more', async () => {
  // Arrange
  const windows: Array<[string, Window, string[] | string]> = [
    ['no other chat', { hasModel: true }, 'copilot'],
    ['no other chat, no model', {}, 'copilot'],
    ['Codex set up, no model', { codex: READY }, 'codex'],
    ['Codex installed only, no model', { codex: NOT_SET_UP }, 'codex'],
    [
      'Codex installed only, a model',
      { codex: NOT_SET_UP, hasModel: true },
      'copilot',
    ],
    [
      'Codex set up, a model',
      { codex: READY, hasModel: true },
      ['Codex', 'Copilot Chat'],
    ],
    [
      'Claude Code set up, a model',
      { claude: READY, hasModel: true },
      ['Claude Code', 'Copilot Chat'],
    ],
    [
      'all three ready',
      { claude: READY, codex: READY, hasModel: true },
      ['Claude Code', 'Codex', 'Copilot Chat'],
    ],
    [
      'both others set up, no model',
      { claude: READY, codex: READY },
      ['Claude Code', 'Codex'],
    ],
    [
      'Claude Code set up, Codex installed only, no model',
      { claude: READY, codex: NOT_SET_UP },
      'claude-code',
    ],
    [
      'both others installed only, no model',
      { claude: NOT_SET_UP, codex: NOT_SET_UP },
      ['Claude Code', 'Codex'],
    ],
    [
      'Claude Code too old, Codex set up, no model',
      { claude: { ...READY, version: '2.1.329' }, codex: READY },
      'codex',
    ],
  ]
  // Act
  const outcomes = []
  for (const [name, window] of windows) {
    const { choice, questions } = choiceIn(window)
    const chat = await choice.choose()
    outcomes.push([name, questions[0] ?? chat])
  }
  // Assert
  assert.deepEqual(
    outcomes,
    windows.map(([name, , expected]) => [name, expected]),
  )
})

// Value: protects=the one question: the answer is kept, so the next request goes there without a question, and a chat that was chosen is named even when it is gone, so no request goes elsewhere by itself; fails_when=the value codex is not read back from the setting, or a missing Codex silently becomes Copilot Chat
test('an answer is kept, and a chosen Codex stays chosen after it was turned off, with the way back named', async () => {
  // Arrange
  const asked = choiceIn({ codex: READY, hasModel: true, answer: 'Codex' })
  const turnedOff = choiceIn({ setting: 'codex', hasModel: true })
  // Act
  const answers = [await asked.choice.choose(), await asked.choice.choose()]
  const chosen = await turnedOff.choice.choose()
  // Assert
  assert.deepEqual(answers, ['codex', 'codex'])
  assert.equal(asked.questions.length, 1)
  assert.equal(chosen, 'codex')
  assert.equal(
    turnedOff.choice.refusalOf('codex'),
    'Codebook sends LLM Wiki requests to Codex, but the Codex extension is not installed or is turned off in this window. Install it, or set codebook.wikiChat to copilot.',
  )
  assert.equal(asked.choice.refusalOf('codex'), undefined)
})

// Value: protects=a question of the Wiki page, whose learner looks at the browser: no question ever opens in the editor behind it, and the editor's models are not listed again; fails_when=the page waits for a choice nobody sees, or one of two ready chats is taken by chance
test('a question of the Wiki page goes to the one chat that can take it, and is undecided between two', async () => {
  // Arrange
  const onlyCodex = choiceIn({ codex: READY })
  const both = choiceIn({ claude: READY, codex: READY })
  const bothButChosen = choiceIn({
    claude: READY,
    codex: READY,
    setting: 'codex',
  })
  const none = choiceIn({})
  const windows = [onlyCodex, both, bothButChosen, none]
  // Act
  const chats = await Promise.all(
    windows.map(({ choice }) => choice.chooseWithoutModel()),
  )
  // Assert
  assert.deepEqual(chats, ['codex', 'undecided', 'codex', 'copilot'])
  assert.deepEqual(
    windows.map(({ questions, modelListings }) => [
      questions.length,
      modelListings(),
    ]),
    [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ],
  )
})

// Value: protects=a sentence that quotes a request quoting the call of the chat that it names; fails_when=a learner whose only chat is Codex reads /codebook, one with Claude Code and Codex and no model reads a request for "the editor chat", which Codex does not know, or reading a sentence opens a question
test('a sentence that quotes a request means the chosen chat, else the only ready one, else Copilot Chat with a model, else Codex, without a question', async () => {
  // Arrange
  const windows = [
    choiceIn({ codex: READY }),
    choiceIn({ codex: READY, hasModel: true }),
    choiceIn({ codex: READY, hasModel: true, setting: 'codex' }),
    choiceIn({ claude: READY, codex: READY, hasModel: true }),
    choiceIn({ claude: READY, codex: READY }),
    choiceIn({ claude: READY, codex: READY, setting: 'claude-code' }),
    choiceIn({ claude: READY }),
    choiceIn({}),
  ]
  // Act
  const chats = await Promise.all(
    windows.map(({ choice }) => choice.expected()),
  )
  // Assert
  assert.deepEqual(chats, [
    'codex',
    'copilot',
    'codex',
    'copilot',
    'codex',
    'claude-code',
    'claude-code',
    'copilot',
  ])
  assert.deepEqual(
    windows.map(({ questions }) => questions.length),
    [0, 0, 0, 0, 0, 0, 0, 0],
  )
})

// Value: protects=a learner on Windows, where Codebook places no skill for Claude Code or Codex: their question goes to Copilot Chat, and a chosen chat is refused with the way back; fails_when=the request is sent on to a skill step that can only fail after the confirmation
test('on Windows a question without a model goes to Copilot Chat, and Claude Code and Codex are refused with the setting to change', async () => {
  // Arrange
  const { choice } = choiceIn({
    platform: 'win32',
    claude: READY,
    codex: READY,
  })
  // Act
  const chat = await choice.chooseWithoutModel()
  const refusals = [
    choice.refusalOf('claude-code'),
    choice.refusalOf('codex'),
    choice.refusalOf('copilot'),
  ]
  // Assert
  assert.equal(chat, 'copilot')
  assert.deepEqual(refusals, [
    'Codebook uses the Claude Code extension on macOS and Linux only in this version. Set codebook.wikiChat to copilot.',
    'Codebook uses the Codex extension on macOS and Linux only in this version. Set codebook.wikiChat to copilot.',
    undefined,
  ])
})
