import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import type { RepositorySelection } from '../learnerSchemas'
import { RepositoryBookStore } from '../repositoryBook'
import { RepositorySourceService } from '../repositorySource'

import {
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'

const git = promisify(execFile)

/** The refusal of a Repository Wiki navigation whose native focus receipt saw a change it did not make itself. */
const NAVIGATION_FOCUS_REFUSAL =
  'Error: Native focus changed during repository navigation; the newer learner focus was preserved.'

/**
 * Publishes a one-article Repository Wiki that cites two tracked sources of the harness's workspace (module.ts, then order.ts), into the Study workspace's learning storage that a reader of `createRepositoryWikiReader` reads, as an agent's Wiki update leaves it.
 * @param harness - The workspace harness whose directory becomes a Git repository with `src/module.ts` and `src/order.ts`.
 * @returns The selection of the article's first citation (module.ts), and the book store to dispose once the test ended.
 * @example const { selection, books } = await publishTwoCitationWiki(harness)
 */
async function publishTwoCitationWiki(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
): Promise<{ selection: RepositorySelection; books: RepositoryBookStore }> {
  const directory = await realpath(harness.directory),
    library = await harness.reader.learningStorage()
  await git('git', ['init', '--quiet', directory])
  await mkdir(join(directory, 'src'), { recursive: true })
  await writeFile(
    join(directory, 'src/module.ts'),
    'export const price = 24;\n',
  )
  await writeFile(join(directory, 'src/order.ts'), 'export const total = 48;\n')
  await git('git', ['add', '--', 'src'], { cwd: directory })
  const sources = new RepositorySourceService(directory),
    books = new RepositoryBookStore(sources, library)
  const module = await sources.read('src/module.ts'),
    order = await sources.read('src/order.ts')
  await books.publish({
    bookId: 'architecture',
    key: 'first',
    expectedRevision: 0,
    document: {
      title: 'Architecture',
      summary: 'Source-derived architecture.',
      nodes: [
        {
          id: 'module',
          title: 'Module',
          sections: [
            { title: 'Price', text: 'The module exports price 24.' },
            { title: 'Order', text: 'Order exports total 48.' },
          ],
          anchors: [module, order].map((value) => ({
            path: value.path,
            hash: value.hash,
            startLine: 1,
            endLine: 1,
          })),
          observations: [],
        },
      ],
      edges: [],
    },
  })
  return {
    selection: {
      bookId: 'architecture',
      revision: 1,
      nodeId: 'module',
      anchorIndex: 0,
    },
    books,
  }
}

/**
 * Opens the workspace harness as Cursor beside its Agent chat part: two main groups and the chat part, with Cursor's stale group name after the first group's focus command (the harness's `leavePaneFocusUnreportedBesideChat`).
 * @returns The harness and its chat part.
 * @example const { harness, chat } = await cursorBesideChatPart()
 */
async function cursorBesideChatPart() {
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 490 }, { size: 490 }],
  })
  const chat = harness.addSeparateEditorPart()
  harness.leavePaneFocusUnreportedBesideChat()
  return { harness, chat }
}

// Value: protects=the learner's Open Repository Wiki run while Cursor's Agent chat tab has the keyboard and no Wiki is open, end to end through the real RepositoryReader and the real Study workspace's layout: the measurement borrows the first group under the chat's stale group name, the cited source takes the keyboard in front of the first group while Cursor still names the chat's group (a tab that opened there is no group activation for Cursor's tab model, C58 c58-cu-567), and the Wiki then gets the keyboard; fails_when=either half of row 660 is gone: the borrow's receipt refuses Cursor's stale name of the measured group, or the citation's receipt refuses it for the citation's own group, and the open ends with "Native focus changed during repository navigation; the newer learner focus was preserved."; why_new=Cycle 0046 row 674 (until then row 660 was tested through the reader's own harness and the Study workspace's alone); seam=workspaceHarness's Cursor model of the chat part (addSeparateEditorPart, leavePaneFocusUnreportedBesideChat, chat.focusTab), createRepositoryWikiReader, the native commands and textDocumentShows
test("the learner's cold Open Repository Wiki beside Cursor's chat part opens the Wiki after its citation took the keyboard in the first group under the chat's group name, and gives the Wiki the keyboard", async () => {
  // Arrange: Cursor's chat tab has the keyboard; login-form.tsx is in front of the first group and no Wiki of this reader is open.
  const { harness, chat } = await cursorBesideChatPart()
  harness.focusMutableDraft('login-form.tsx', 1)
  chat.focusTab()
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    // Act
    const refusal = await wiki.open(selection).then(
      () => undefined,
      (error: unknown) => String(error),
    )

    // Assert: the open answered with its article; the measurement borrowed the first group once, the citation was shown once with the keyboard in front of it, and the Wiki has the keyboard.
    assert.deepEqual(
      {
        refusal,
        article: wiki.inspect().view.selection,
        borrows: harness.commands.filter(
          (command) => command === 'workbench.action.focusFirstEditorGroup',
        ).length,
        shows: harness.textDocumentShows(),
        firstGroupFront: harness.groups[0]!.activeTab?.label,
        keyboard: harness.focusedPanel(),
        chatHasKeyboard: chat.focused(),
      },
      {
        refusal: undefined,
        article: selection,
        borrows: 1,
        shows: [{ name: 'module.ts', viewColumn: 1, preserveFocus: false }],
        firstGroupFront: 'module.ts',
        keyboard: 'codebook.repositoryWiki',
        chatHasKeyboard: false,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=Cursor's chat tab keyboard at an agent's cold Wiki open (codebook_open_book) beside Cursor's chat part, end to end through the real RepositoryReader and the real Study workspace's layout: the measurement borrows the first group under the chat's stale group name, the Wiki is shown with its citation and without the keyboard, and the arrangement's keyboard return gives the chat its keyboard back with Cursor's Focus Agent; fails_when=the borrow's receipt refuses Cursor's stale name of the measured group (row 660 gone), so the agent's open is refused; why_new=Cycle 0046 row 674; seam=workspaceHarness's Cursor model of the chat part, createRepositoryWikiReader's openFromAgent, the native commands
test("an agent's cold Wiki open beside Cursor's chat part shows the Wiki with its citation and gives the chat tab its keyboard back", async () => {
  // Arrange: as above.
  const { harness, chat } = await cursorBesideChatPart()
  const learnerFile = harness.focusMutableDraft('login-form.tsx', 1)
  chat.focusTab()
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    // Act
    const answer = await wiki
      .openFromAgent({ ...selection, instanceId: harness.service.instanceId })
      .then(
        (receipt) => ({
          citedFile: receipt.sourceUri.split('?')[0]?.split('/').at(-1),
          refusal: undefined,
        }),
        (error: unknown) => ({ citedFile: undefined, refusal: String(error) }),
      )

    // Assert: the agent got its receipt for the citation; the chat has its keyboard again through Focus Agent, and no text editor keeps it.
    assert.deepEqual(
      {
        ...answer,
        focusCommands: harness.commands.filter((command) =>
          /^workbench\.action\.focus\w+EditorGroup$|^composer\.focusComposer$/.test(
            command,
          ),
        ),
        chatHasKeyboard: chat.focused(),
        focusedFile: harness.focusedSource()?.document.uri.toString(),
      },
      {
        citedFile: 'module.ts',
        refusal: undefined,
        focusCommands: [
          'workbench.action.focusFirstEditorGroup',
          'composer.focusComposer',
        ],
        chatHasKeyboard: true,
        focusedFile: undefined,
      },
    )
    assert.equal(learnerFile.document.getText(), 'Original learner draft.\n')
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=an agent's cold Wiki open beside Cursor's chat part after Focus Agent from the learner's file in the first group (row 690's state, read again on C61: c61-702-probe step 2 left no active text editor, the first group named and layout reads answering the chat part's grid; row 702): nothing proves the main editor the active part, so the layout read borrows the first group, and the open answers and gives the chat its keyboard back with Focus Agent (row 620's path, as C60's c60-cu-2c saw natively); fails_when=the open borrows nothing and measures the chat part's grid as the main editor's, or leaves the keyboard in the first group's file; why_new=Cycle 0046 rows 690 and 702 (the C61 probe replaced c59's reading of Focus Agent, which had the file still reported and no borrow); seam=workspaceHarness's Cursor model (cursorBesideChatPart), Focus Agent (composer.focusComposer), createRepositoryWikiReader's openFromAgent and the native commands
test("an agent's cold Wiki open beside Cursor's chat part, after Focus Agent from the first group's file, borrows the first group and gives the chat its keyboard back", async () => {
  // Arrange: the learner's login-form.tsx in front of the first group had the keyboard; Focus Agent gave the chat input the keyboard, and Cursor goes on naming the first group with no active text editor.
  const { harness, chat } = await cursorBesideChatPart()
  harness.focusMutableDraft('login-form.tsx', 1)
  await harness.editor.commands.executeCommand('composer.focusComposer')
  const commandsBefore = harness.commands.length
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({ ...selection, instanceId: harness.service.instanceId })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the open answered; the borrow of the first group and Focus Agent ran, and the chat input has the keyboard.
    assert.deepEqual(
      {
        refusal,
        focusCommands: harness.commands
          .slice(commandsBefore)
          .filter((command) =>
            /^workbench\.action\.focus\w+EditorGroup$|^composer\.focusComposer$/.test(
              command,
            ),
          ),
        chatHasKeyboard: chat.focused(),
      },
      {
        refusal: undefined,
        focusCommands: [
          'workbench.action.focusFirstEditorGroup',
          'composer.focusComposer',
        ],
        chatHasKeyboard: true,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=a citation the learner follows with Open Repository Wiki in the open Wiki after Cursor's chat tab took the keyboard again, end to end: the second citation takes the keyboard in front of the first group under the chat's stale group name, replaces the copy of the citation before, and the Wiki gets the keyboard; fails_when=the citation's receipt refuses Cursor's stale name for the citation's own group (row 660's isStaleGroupNameOfCitation gone), so the citation is refused with "Native focus changed during repository navigation; the newer learner focus was preserved."; why_new=Cycle 0046 row 674; seam=workspaceHarness's Cursor model of the chat part, createRepositoryWikiReader's open, the native commands, textDocumentShows and the first group's tabs
test("a second citation followed in the open Wiki after Cursor's chat tab took the keyboard again takes the keyboard in the first group under the chat's group name and replaces the citation before", async () => {
  // Arrange: the learner's Wiki shows module.ts; then the chat tab has the keyboard again.
  const { harness, chat } = await cursorBesideChatPart()
  harness.focusMutableDraft('login-form.tsx', 1)
  chat.focusTab()
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    const firstRefusal = await wiki.open(selection).then(
      () => undefined,
      (error: unknown) => String(error),
    )
    chat.focusTab()
    const showsBefore = harness.textDocumentShows().length

    // Act
    const refusal = await wiki.open({ ...selection, anchorIndex: 1 }).then(
      () => undefined,
      (error: unknown) => String(error),
    )

    // Assert: both opens answered; order.ts was shown once with the keyboard in front of the first group, module.ts's copy left it, and the Wiki has the keyboard.
    assert.deepEqual(
      {
        firstRefusal,
        refusal,
        citation: wiki.inspect().view.selection?.anchorIndex,
        shows: harness.textDocumentShows().slice(showsBefore),
        firstGroup: harness.groups[0]!.tabs.map((tab) => tab.label),
        firstGroupFront: harness.groups[0]!.activeTab?.label,
        keyboard: harness.focusedPanel(),
      },
      {
        firstRefusal: undefined,
        refusal: undefined,
        citation: 1,
        shows: [{ name: 'order.ts', viewColumn: 1, preserveFocus: false }],
        firstGroup: ['article-source.ts', 'login-form.tsx', 'order.ts'],
        firstGroupFront: 'order.ts',
        keyboard: 'codebook.repositoryWiki',
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the learner's newer choice during a cold Open Repository Wiki beside Cursor's chat part, end to end: a click into the learner's file of the second group right after the citation took the keyboard in the first group (a group activation, which names that group) is the learner's change, which the citation's receipt refuses although it accepts Cursor's stale name of the chat's group for its own citation (row 660's bound), so the file keeps the keyboard and the Wiki takes nothing; fails_when=the stale name is accepted for any group or any later name, so a learner who went elsewhere loses the keyboard to the Wiki; why_new=Cycle 0046 row 674; seam=workspaceHarness's Cursor model of the chat part, changeAfterNextSourceDisplay with focusExistingSource (the learner's click), createRepositoryWikiReader's open
test("a learner's click into another group's file right after the citation of a cold Open Repository Wiki beside Cursor's chat part took the keyboard is still refused as the learner's newer focus", async () => {
  // Arrange: as the first test, with the learner's notes.ts in the second group; the learner clicks into it as soon as the citation is shown.
  const { harness, chat } = await cursorBesideChatPart()
  const notes = harness.focusMutableDraft('notes.ts', 2)
  harness.focusMutableDraft('login-form.tsx', 1)
  chat.focusTab()
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  harness.changeAfterNextSourceDisplay(() =>
    harness.focusExistingSource(notes.editor),
  )
  try {
    // Act
    const refusal = await wiki.open(selection).then(
      () => undefined,
      (error: unknown) => String(error),
    )

    // Assert: the open is refused with the reader's sentence; notes.ts keeps the keyboard and its group is the named one.
    assert.deepEqual(
      {
        refusal,
        focusedFile: harness.focusedSource()?.document.uri.toString(),
        namedColumn: harness.editor.window.tabGroups.activeTabGroup.viewColumn,
      },
      {
        refusal: NAVIGATION_FOCUS_REFUSAL,
        focusedFile: notes.document.uri.toString(),
        namedColumn: 2,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=reader tests beside Cursor's chat part meeting Cursor's stale group name as it lasts: after the first group's focus command, a document shown with the keyboard that opens a new tab in the first group leaves the chat's group named (the rebuild Cursor answers that tab with names the group its editor groups service holds active, `workbench.desktop.main.js` 17269:31013, which the display does not change: C58 c58-cu-567, C59 c59-cu-2c), while an open tab brought to the front with the keyboard names the first group (the Application's preparation borrows the learner's source that way, focusApplicationSourceGroup); fails_when=the fake clears the stale name at the new tab's rebuild, so a reader that accepts Cursor's stale name for its citation passes without that acceptance; why_new=Cycle 0046 row 674 (the model the end-to-end reader tests above run on); seam=the workspace harness's Cursor model of the chat part, the first-group focus command and showTextDocument
test("the fake editor of Cursor goes on naming the chat's group when a document shown with the keyboard opens a new tab in the first group after that group's focus command, and names the first group when an open tab comes to its front with the keyboard", async () => {
  // Arrange: login-form.tsx behind notes.ts in the first group; the chat tab has the keyboard, then the first group's focus command leaves the chat's group named.
  const { harness, chat } = await cursorBesideChatPart()
  const learnerFile = harness.focusMutableDraft('login-form.tsx', 1)
  harness.focusMutableDraft('notes.ts', 1)
  chat.focusTab()
  const citedPath = join(harness.directory, 'cited.ts')
  await writeFile(citedPath, 'export const cited = true;\n')
  const tabGroups = harness.editor.window.tabGroups
  await harness.editor.commands.executeCommand(
    'workbench.action.focusFirstEditorGroup',
  )
  const namedAfterFocus = tabGroups.activeTabGroup.viewColumn

  try {
    // Act
    const cited = await harness.editor.workspace.openTextDocument(
      harness.editor.Uri.file(citedPath),
    )
    await harness.editor.window.showTextDocument(cited, {
      viewColumn: 1,
      preserveFocus: false,
    })
    const namedAfterNewTab = tabGroups.activeTabGroup.viewColumn
    await harness.editor.window.showTextDocument(learnerFile.document, {
      viewColumn: 1,
      preserveFocus: false,
    })
    const namedAfterOpenTab = tabGroups.activeTabGroup.viewColumn

    // Assert
    assert.deepEqual(
      { namedAfterFocus, namedAfterNewTab, namedAfterOpenTab },
      { namedAfterFocus: 3, namedAfterNewTab: 3, namedAfterOpenTab: 1 },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=reader tests that compare the text editor a display answers with the active one, and its selection with the range they asked for, as the Repository Wiki's citation receipt does: both editors answer showTextDocument with the one text editor they then report as active, and select the given range from its start to its end, so the caret stands at its end (VS Code 1.140.0 `workbench.desktop.main.js` 981:134134, Cursor 3.23.12 11678:42235 `setSelection({startLineNumber,…,endColumn})`); fails_when=the fake answers with another object than its active text editor or collapses the range to its start, so the citation's receipt refuses its own display; why_new=Cycle 0046 row 674; seam=the workspace harness's showTextDocument and activeTextEditor
test('the fake editor answers showTextDocument with the text editor it then reports as active, and selects the given range from its start to its end, as both editors do', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  const citedPath = join(harness.directory, 'cited.ts')
  await writeFile(citedPath, 'export const cited = true;\n')
  try {
    const cited = await harness.editor.workspace.openTextDocument(
      harness.editor.Uri.file(citedPath),
    )

    // Act
    const shown = await harness.editor.window.showTextDocument(cited, {
      viewColumn: 1,
      preserveFocus: false,
      selection: new harness.editor.Range(0, 0, 0, 26),
    })

    // Assert
    assert.equal(shown, harness.editor.window.activeTextEditor)
    assert.deepEqual(
      shown.selections.map((selection) => ({
        anchor: [selection.anchor.line, selection.anchor.character],
        active: [selection.active.line, selection.active.character],
      })),
      [{ anchor: [0, 0], active: [0, 26] }],
    )
  } finally {
    await harness.close()
  }
})

/**
 * Opens the workspace harness with the learner's two columns and no Repository Wiki: login-form.tsx in front of the first group, auth.ts in front of the second, the column a cold Wiki is created in, with the keyboard; in Cursor beside its Agent chat part as {@link cursorBesideChatPart} opens it (Cycle 0046 row 694).
 * @param host - The editor whose model the harness runs.
 * @returns The harness, and the chat part in Cursor.
 * @example const { harness } = await learnerTypingInWikiColumn('VS Code')
 */
async function learnerTypingInWikiColumn(host: 'VS Code' | 'Cursor') {
  const { harness, chat } =
    host === 'Cursor'
      ? await cursorBesideChatPart()
      : { harness: await workspaceHarness(false), chat: undefined }
  if (!chat)
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 490 }, { size: 490 }],
    })
  // The fixture's Wiki tab without a panel goes: no Wiki is open.
  harness.leaveEmptyGroup(2)
  harness.focusMutableDraft('login-form.tsx', 1)
  harness.focusMutableDraft('auth.ts', 2)
  return { harness, chat }
}

for (const host of ['VS Code', 'Cursor'] as const)
  // Value: protects=the learner's keyboard when an agent opens an article through codebook_open_book while no Wiki is open and the learner types in a file in front of the second group, the column the Wiki is created in: the Wiki covers that file without the keyboard and the hidden editor's keyboard falls to the page body, so Codebook gives the Wiki the keyboard and says once what happened and how to type in the file again; fails_when=RepositoryReader.settleAgentEntryKeyboard takes the arrangement's "nothing borrowed" for a keyboard where the learner had it, so the keyboard stays on the page body and nothing is told (C60 in both hosts: auth.ts in front of column 2 with the keyboard, then BODY to the end); why_new=Cycle 0046 row 694; seam=workspaceHarness's two columns (leaveEmptyGroup, focusMutableDraft), workInActiveTextEditor (the learner's key press), Cursor's chat part (addSeparateEditorPart, leavePaneFocusUnreportedBesideChat), createRepositoryWikiReader with the workspace's knowsLearnerTypesInActiveEditor, openFromAgent, Close Repository Wiki, keyboardOnBody, focusedPanel, panelReveals, textDocumentShows and the information messages
  test(`an agent's cold Wiki open created in front of the file the learner was typing in gives the Wiki the keyboard and says so once (${host})`, async () => {
    // Arrange: the learner types in auth.ts in front of the second group; no Wiki is open.
    const { harness } = await learnerTypingInWikiColumn(host)
    harness.workInActiveTextEditor('keyboard')
    const { selection, books } = await publishTwoCitationWiki(harness)
    const wiki = harness.createRepositoryWikiReader()
    const article = { instanceId: harness.service.instanceId, ...selection }
    try {
      // Act: the agent opens the article; after Close Repository Wiki the learner types in auth.ts again, and the agent opens it once more.
      await wiki.openFromAgent(article)
      const afterFirstOpen = {
        keyboardOnBody: harness.keyboardOnBody(),
        keyboard: harness.focusedPanel(),
        secondGroup: harness.groups[1]!.tabs.map(
          (tab) =>
            `${tab === harness.groups[1]!.activeTab ? '*' : ''}${tab.label}`,
        ),
      }
      wiki.close()
      harness.focusMutableDraft('auth.ts', 2)
      harness.workInActiveTextEditor('keyboard')
      await wiki.openFromAgent(article)

      // Assert: each open gave the Wiki the keyboard with one reveal; the cited source was shown without the keyboard, no file was shown with it, and the sentence was told for the first open only.
      assert.deepEqual(
        {
          afterFirstOpen,
          keyboardOnBody: harness.keyboardOnBody(),
          wikiRevealsWithKeyboard: harness
            .panelReveals()
            .filter(
              (reveal) =>
                reveal.kind === 'codebook.repositoryWiki' &&
                reveal.preserveFocus === false,
            ).length,
          shownWithKeyboard: harness
            .textDocumentShows()
            .filter((shown) => !shown.preserveFocus),
          notices: harness.informationMessages.map((notice) => notice.message),
        },
        {
          afterFirstOpen: {
            keyboardOnBody: false,
            keyboard: 'codebook.repositoryWiki',
            secondGroup: ['auth.ts', '*codebook · Repository Wiki'],
          },
          keyboardOnBody: false,
          wikiRevealsWithKeyboard: 2,
          shownWithKeyboard: [],
          notices: [
            'Codebook opened the Repository Wiki an agent asked for in front of the file you were typing in, and the Wiki has the keyboard now. To type in that file again, click its tab in the same editor group.',
          ],
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

for (const host of ['VS Code', 'Cursor'] as const)
  // Value: protects=the learner's keyboard when an agent opens an article through codebook_open_book while no Wiki is open and the learner types in a diff editor in front of the second group (the Source Control view's Open Changes), whose text editors both editors report with no view column (C61 c61-688-diffprobe): the diff proves the main editor the active part as a plain file does, so the layout read borrows nothing, and the Wiki created in front of the diff gets the keyboard with row 694's sentence, told once; fails_when=a diff's text editor without a view column proves nothing, so the read borrows the first group and cannot give the keyboard back (C61 c61-cu-688 in Cursor: focusFirstEditorGroup, the Wiki in front of the diff with the keyboard and REPOSITORY_WIKI_TOOK_AGENT_KEYBOARD_MESSAGE), or the Wiki covers the diff and nothing settles its keyboard, which falls to the page body; why_new=Cycle 0046 row 709; seam=workspaceHarness's two columns (leaveEmptyGroup, focusMutableDraft), focusDiffEditor (a diff's text editors without a view column), workInActiveTextEditor (the learner's key press), Cursor's chat part (addSeparateEditorPart, leavePaneFocusUnreportedBesideChat), createRepositoryWikiReader, openFromAgent, the command log, keyboardOnBody, focusedPanel and the information messages
  test(`an agent's cold Wiki open while the learner types in a diff editor in front of the second group borrows nothing and gives the Wiki the keyboard with the typed-file sentence once (${host})`, async () => {
    // Arrange: the learner types in the diff of auth.ts in front of the second group; no Wiki is open.
    const harness =
      host === 'Cursor'
        ? (await cursorBesideChatPart()).harness
        : await workspaceHarness(false)
    if (host === 'VS Code')
      harness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 490 }, { size: 490 }],
      })
    harness.leaveEmptyGroup(2)
    harness.focusMutableDraft('login-form.tsx', 1)
    harness.focusDiffEditor('auth.ts', 2)
    harness.workInActiveTextEditor('keyboard')
    const { selection, books } = await publishTwoCitationWiki(harness)
    const wiki = harness.createRepositoryWikiReader()
    const commandsBefore = harness.commands.length
    try {
      // Act
      await wiki.openFromAgent({
        instanceId: harness.service.instanceId,
        ...selection,
      })

      // Assert: no group focus ran; the Wiki in front of the diff has the keyboard, and the typed-file sentence was told once.
      assert.deepEqual(
        {
          focusCommands: harness.commands
            .slice(commandsBefore)
            .filter((command) =>
              /^workbench\.action\.focus\w+EditorGroup$/.test(command),
            ),
          keyboardOnBody: harness.keyboardOnBody(),
          keyboard: harness.focusedPanel(),
          secondGroup: harness.groups[1]!.tabs.map(
            (tab) =>
              `${tab === harness.groups[1]!.activeTab ? '*' : ''}${tab.label}`,
          ),
          notices: harness.informationMessages.map((notice) => notice.message),
        },
        {
          focusCommands: [],
          keyboardOnBody: false,
          keyboard: 'codebook.repositoryWiki',
          secondGroup: [
            'auth.ts (Working Tree)',
            '*codebook · Repository Wiki',
          ],
          notices: [
            'Codebook opened the Repository Wiki an agent asked for in front of the file you were typing in, and the Wiki has the keyboard now. To type in that file again, click its tab in the same editor group.',
          ],
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

for (const learnerEditor of ['diff', 'file'] as const)
  // Value: protects=the sentence an agent's cold Wiki open tells when its layout read had to borrow the main editor's first group beside VS Code's floating window of text editors (row 689) while the learner typed in a diff or a file in front of the main editor's second group: the measurement gave the keyboard back to that editor itself (rows 688, 708 and 709), so the reader takes the borrow for returned, and the Wiki created in front of that editor is settled by row 694: the Wiki gets the keyboard and the typed-file sentence is told once; fails_when=the reader asks whether the learner's editor has the keyboard only after the Wiki was created in front of it and hid it, takes the borrow for kept and tells REPOSITORY_WIKI_TOOK_AGENT_KEYBOARD_MESSAGE, which says that Codebook could not give the keyboard back to where the learner was typing although it had; why_new=Cycle 0046 row 719 (the fixer's proposal after row 717); seam=useNativeLayout with two main groups, leaveEmptyGroup, addFloatingEditorWindow (not focused), focusDiffEditor or focusMutableDraft, workInActiveTextEditor (the learner's key press), createRepositoryWikiReader, openFromAgent, the native commands, keyboardOnBody, focusedPanel and the information messages
  test(`an agent's cold Wiki open that borrowed the first group beside VS Code's floating window while the learner typed in a ${learnerEditor} of the second group tells the typed-file sentence, not that the keyboard could not be given back`, async () => {
    // Arrange: VS Code's floating window shows notes.ts; in the main editor login-form.tsx is in the first group and the learner types in auth.ts, as a diff or as a file, in front of the second group; no Wiki is open.
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 490 }, { size: 490 }],
    })
    harness.leaveEmptyGroup(2)
    harness.focusMutableDraft('login-form.tsx', 1)
    harness.addFloatingEditorWindow(['notes.ts'])
    if (learnerEditor === 'diff') harness.focusDiffEditor('auth.ts', 2)
    else harness.focusMutableDraft('auth.ts', 2)
    harness.workInActiveTextEditor('keyboard')
    const { selection, books } = await publishTwoCitationWiki(harness)
    const wiki = harness.createRepositoryWikiReader()
    const commandsBefore = harness.commands.length
    try {
      // Act
      await wiki.openFromAgent({
        instanceId: harness.service.instanceId,
        ...selection,
      })

      // Assert: the borrow ran; the Wiki in front of the learner's editor has the keyboard, and the typed-file sentence was told once.
      assert.deepEqual(
        {
          borrowed: harness.commands
            .slice(commandsBefore)
            .includes('workbench.action.focusFirstEditorGroup'),
          keyboardOnBody: harness.keyboardOnBody(),
          keyboard: harness.focusedPanel(),
          notices: harness.informationMessages.map((notice) => notice.message),
        },
        {
          borrowed: true,
          keyboardOnBody: false,
          keyboard: 'codebook.repositoryWiki',
          notices: [
            'Codebook opened the Repository Wiki an agent asked for in front of the file you were typing in, and the Wiki has the keyboard now. To type in that file again, click its tab in the same editor group.',
          ],
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

// Value: protects=an agent's cold Wiki open beside VS Code's floating window of text editors while the learner's diff editor in front of the main editor's second group has the keyboard: no text editor beyond the first column proves the main editor while another part holds editors (row 689), so the layout read borrows the first group and gives the keyboard back to the diff through its group's focus (rows 688 and 709), and the reader's receipt of the borrow's focus target takes the diff in front of its group for the target's group, so the open answers and the Wiki shows in front of the diff; fails_when=the target's group check asks for a plain text tab in front of the diff's group, so the reader's cold focus receipt never takes the target and reads the return as a change: the open is refused with "Native focus changed during repository navigation; the newer learner focus was preserved." and no Wiki shows; why_new=Cycle 0046 row 717 (the open-code-review delegate's finding F3 of the C61 delta; row 688's tests measured the grid without the reader's receipt); seam=useNativeLayout with two main groups, leaveEmptyGroup, addFloatingEditorWindow (not focused), focusDiffEditor (a diff's text editors without a view column), createRepositoryWikiReader, openFromAgent, the native commands and the second group's tabs
test("an agent's cold Wiki open beside VS Code's floating window while the learner's diff editor has the keyboard borrows the first group, gives the diff its keyboard back and opens the Wiki", async () => {
  // Arrange: VS Code's floating window shows notes.ts; in the main editor login-form.tsx is in the first group and the learner's diff of auth.ts in front of the second group has the keyboard; no Wiki is open.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 490 }, { size: 490 }],
  })
  harness.leaveEmptyGroup(2)
  harness.focusMutableDraft('login-form.tsx', 1)
  harness.addFloatingEditorWindow(['notes.ts'])
  harness.focusDiffEditor('auth.ts', 2)
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  const commandsBefore = harness.commands.length
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({ instanceId: harness.service.instanceId, ...selection })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the borrow of the first group and the diff's group focus ran, the open answered, and the Wiki shows in front of the diff.
    assert.deepEqual(
      {
        refusal,
        focusCommands: harness.commands
          .slice(commandsBefore)
          .filter((command) =>
            /^workbench\.action\.focus\w+EditorGroup$/.test(command),
          ),
        secondGroup: harness.groups[1]!.tabs.map(
          (tab) =>
            `${tab === harness.groups[1]!.activeTab ? '*' : ''}${tab.label}`,
        ),
      },
      {
        refusal: undefined,
        focusCommands: [
          'workbench.action.focusFirstEditorGroup',
          'workbench.action.focusSecondEditorGroup',
        ],
        secondGroup: ['auth.ts (Working Tree)', '*codebook · Repository Wiki'],
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the learner's keyboard in VS Code's floating window of text editors when an agent opens an article through codebook_open_book while no Wiki is open: the layout read borrows the main editor's first group (row 689), measures the main editor, and gives the keyboard back to the floating window's file through its group's numbered focus (row 708), so the open answers, the Wiki stands in the main editor and the learner types on in the floating window with nothing told; fails_when=the borrow gives nothing back, so the keyboard stays in the main editor's first group, or the Repository Wiki's navigation takes the return for a learner's move and refuses the open; why_new=Cycle 0046 row 708; seam=useNativeLayout with two main groups, leaveEmptyGroup, addFloatingEditorWindow (two groups) and its focus, createRepositoryWikiReader, openFromAgent, the native commands, focusedSource and the information messages
test("an agent's cold Wiki open while a text editor of VS Code's floating window has the keyboard gives that editor the keyboard back after the borrow and opens the Wiki in the main editor", async () => {
  // Arrange: the main editor's first group shows login-form.tsx; the learner works in notes.ts, in the first group of a floating window of two groups; no Wiki is open.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 490 }, { size: 490 }],
  })
  harness.leaveEmptyGroup(2)
  harness.focusMutableDraft('login-form.tsx', 1)
  const floating = harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
  floating.focus(0)
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  const commandsBefore = harness.commands.length
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({ instanceId: harness.service.instanceId, ...selection })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: one borrow and the floating group's focus; the Wiki is in the main editor's second group; notes.ts has the keyboard; nothing was told.
    assert.deepEqual(
      {
        refusal,
        focusCommands: harness.commands
          .slice(commandsBefore)
          .filter((command) =>
            /^workbench\.action\.focus\w+EditorGroup$/.test(command),
          ),
        wikiGroup: harness.groups.find((group) =>
          group.tabs.some((tab) => tab.label === 'codebook · Repository Wiki'),
        )?.viewColumn,
        keyboard: harness.focusedSource()?.document.uri.path.split('/').at(-1),
        notices: harness.informationMessages.map((notice) => notice.message),
      },
      {
        refusal: undefined,
        focusCommands: [
          'workbench.action.focusFirstEditorGroup',
          'workbench.action.focusThirdEditorGroup',
        ],
        wikiGroup: 2,
        keyboard: 'notes.ts',
        notices: [],
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

for (const situation of [
  { host: 'VS Code', keyboard: 'the chat view' },
  { host: 'Cursor', keyboard: 'a view' },
] as const)
  // Value: protects=the keyboard of a view the learner typed in when an agent's cold Wiki open is created in front of the file the editor reports as the active text editor (VS Code reports the learner's last file so while its chat view types, rows 612 and 620; Cursor while the terminal or a view does, row 656): with no fresh sign of the learner's hand in that file, Codebook focuses nothing, so the view keeps its keyboard, and says once that the Wiki opened in front of that file and where to click if the learner was typing there; fails_when=the Wiki takes the keyboard whenever it covers the reported active text editor, so the chat view loses the keyboard the learner typed the agent's request with, or nothing is told when the keyboard did fall to the page body; why_new=Cycle 0046 row 694 (the bound of the keyboard rule); seam=workspaceHarness's two columns, focusChatInSecondarySideBar or focusView (the view's keyboard, which the editor does not report), createRepositoryWikiReader, openFromAgent, keyboardInView, panelReveals and the information messages
  test(`an agent's cold Wiki open created in front of the file the editor reports active while ${situation.keyboard} has the keyboard leaves the keyboard there and says once where to click (${situation.host})`, async () => {
    // Arrange: auth.ts in front of the second group is the active text editor; the learner typed into the view since, which the editor does not report.
    const { harness } = await learnerTypingInWikiColumn(situation.host)
    if (situation.host === 'VS Code') harness.focusChatInSecondarySideBar()
    else harness.focusView()
    const { selection, books } = await publishTwoCitationWiki(harness)
    const wiki = harness.createRepositoryWikiReader()
    try {
      // Act
      await wiki.openFromAgent({
        instanceId: harness.service.instanceId,
        ...selection,
      })

      // Assert: the view keeps the keyboard, the Wiki was not revealed with it, and the learner was told once where to click.
      assert.deepEqual(
        {
          keyboardInView: harness.keyboardInView(),
          wikiRevealsWithKeyboard: harness
            .panelReveals()
            .filter(
              (reveal) =>
                reveal.kind === 'codebook.repositoryWiki' &&
                reveal.preserveFocus === false,
            ).length,
          notices: harness.informationMessages.map((notice) => notice.message),
        },
        {
          keyboardInView: true,
          wikiRevealsWithKeyboard: 0,
          notices: [
            'Codebook opened the Repository Wiki an agent asked for in front of the file you had open in its editor group. If you were typing in that file, click its tab in that group to type in it again.',
          ],
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

// Value: protects=the keyboard of VS Code's chat view when an agent's cold Wiki open is created in front of the captured source the learner moved onto earlier: that move (the editor's report of the source as the active text editor, with no click or key press in it) says where the learner was then, not that the learner types there now, and VS Code goes on reporting the source while its chat view has the keyboard, so Codebook focuses nothing and says once where to click; fails_when=the Wiki reader takes row 654's move onto the captured source, which has no time bound, for the fresh sign of row 694, so the Wiki takes the chat view's keyboard and the learner is told that the Wiki opened in front of the file they were typing in; why_new=Cycle 0046 row 715 (the open-code-review delegate's review of the C61 delta, finding F1); seam=workspaceHarness's two columns, the reader's open (the captured source in front of the second group), workbench.action.focusSecondEditorGroup (the learner's move onto the source, no selection), focusChatInSecondarySideBar, createRepositoryWikiReader with the workspace's controls, openFromAgent, keyboardInView, panelReveals and the information messages
test("an agent's cold Wiki open created in front of the captured source the learner moved onto before typing in VS Code's chat view leaves the keyboard there and says once where to click", async () => {
  // Arrange: the Study is open with its captured source in front of the second group; the learner moved onto the source with the editor's group focus, then typed into the chat view, and VS Code still reports the source as the active text editor.
  const { harness } = await learnerTypingInWikiColumn('VS Code')
  await harness.reader.open()
  await harness.editor.commands.executeCommand(
    'workbench.action.focusSecondEditorGroup',
  )
  const movedOnto = harness.editor.window.activeTextEditor?.document.uri.path
    .split('/')
    .at(-1)
  harness.focusChatInSecondarySideBar()
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  const revealsBefore = harness.panelReveals().length
  try {
    // Act
    await wiki.openFromAgent({
      instanceId: harness.service.instanceId,
      ...selection,
    })

    // Assert: the chat view keeps the keyboard, the Wiki stands in front of the source without it, and the learner was told once where to click.
    assert.deepEqual(
      {
        movedOnto,
        keyboardInView: harness.keyboardInView(),
        secondGroupFront: harness.groups[1]!.activeTab?.label,
        wikiRevealsWithKeyboard: harness
          .panelReveals()
          .slice(revealsBefore)
          .filter(
            (reveal) =>
              reveal.kind === 'codebook.repositoryWiki' &&
              reveal.preserveFocus === false,
          ).length,
        notices: harness.informationMessages.map((notice) => notice.message),
      },
      {
        movedOnto: 'Captured-overview.mts',
        keyboardInView: true,
        secondGroupFront: 'codebook · Repository Wiki',
        wikiRevealsWithKeyboard: 0,
        notices: [
          'Codebook opened the Repository Wiki an agent asked for in front of the file you had open in its editor group. If you were typing in that file, click its tab in that group to type in it again.',
        ],
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the keyboard of VS Code's chat view when an agent's cold Wiki open is created in front of a frame's file the learner made the active text editor at a stack frame (a Call Stack selection, then the file's tab) before typing in the chat view: a frame's sign holds until the next stack item, with no time bound, and says where the learner was then, not that the learner types there now, so Codebook focuses nothing and says once where to click; fails_when=the Wiki reader takes the frame's sign (learnerChoseEditorAtFrame) for the fresh sign of row 694, so the Wiki takes the chat view's keyboard and the learner is told that the Wiki opened in front of the file they were typing in; why_new=Cycle 0046 row 715 (finding F1's second case); seam=workspaceHarness's two columns, pauseDebugger and selectStackFrame (a frame selected in the Call Stack view, whose file opens without the keyboard), focusExistingSource (the learner's move onto that file's tab, no selection), focusChatInSecondarySideBar, createRepositoryWikiReader with the workspace's controls, openFromAgent, keyboardInView, panelReveals and the information messages
test("an agent's cold Wiki open created in front of a frame's file the learner made active before typing in VS Code's chat view leaves the keyboard there and says once where to click", async () => {
  // Arrange: the debugger paused; the learner selected a frame of actions.ts in the Call Stack view, which the editor opened in front of the second group without the keyboard, moved onto that file, then typed into the chat view.
  const { harness } = await learnerTypingInWikiColumn('VS Code')
  harness.pauseDebugger()
  const frameFile = harness.selectStackFrame('actions.ts', 2)
  const frameEditor = harness.editor.window.visibleTextEditors.find(
    (editor) => editor.document.uri.toString() === frameFile.uri.toString(),
  )!
  harness.focusExistingSource(frameEditor)
  const madeActive = harness.editor.window.activeTextEditor?.document.uri.path
    .split('/')
    .at(-1)
  harness.focusChatInSecondarySideBar()
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  const revealsBefore = harness.panelReveals().length
  try {
    // Act
    await wiki.openFromAgent({
      instanceId: harness.service.instanceId,
      ...selection,
    })

    // Assert: the chat view keeps the keyboard, the Wiki stands in front of actions.ts without it, and the learner was told once where to click.
    assert.deepEqual(
      {
        madeActive,
        keyboardInView: harness.keyboardInView(),
        secondGroupFront: harness.groups[1]!.activeTab?.label,
        wikiRevealsWithKeyboard: harness
          .panelReveals()
          .slice(revealsBefore)
          .filter(
            (reveal) =>
              reveal.kind === 'codebook.repositoryWiki' &&
              reveal.preserveFocus === false,
          ).length,
        notices: harness.informationMessages.map((notice) => notice.message),
      },
      {
        madeActive: 'actions.ts',
        keyboardInView: true,
        secondGroupFront: 'codebook · Repository Wiki',
        wikiRevealsWithKeyboard: 0,
        notices: [
          'Codebook opened the Repository Wiki an agent asked for in front of the file you had open in its editor group. If you were typing in that file, click its tab in that group to type in it again.',
        ],
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the fidelity of the workspace harness's panes, on which row 694's verdicts rest: a pane created without the keyboard in front of the text editor that has the keyboard hides that editor and leaves the keyboard on the page body, as both editors did natively; fails_when=the fake keeps the hidden editor's keyboard, so a test passes on a keyboard no editor has; why_new=Cycle 0046 row 694 (C60, Cursor 3.23.12 c60-663-cu2 and VS Code 1.140.0 c60-663-vs-probe: auth.ts in column 2 with the keyboard, then BODY once the Wiki was created there with preserveFocus); seam=workspaceHarness's two columns, focusMutableDraft, the fake editor's createWebviewPanel with preserveFocus, keyboardOnBody and the active text editor
test('the fake editor leaves the keyboard on the page body when a pane is created without the keyboard in front of the text editor that has it, as both editors do', async () => {
  // Arrange: auth.ts in front of the second group has the keyboard.
  const { harness } = await learnerTypingInWikiColumn('VS Code')
  try {
    const keyboardBefore = {
      keyboardOnBody: harness.keyboardOnBody(),
      activeTextEditor:
        harness.editor.window.activeTextEditor?.document.uri.path
          .split('/')
          .at(-1),
    }

    // Act
    harness.editor.window.createWebviewPanel(
      'codebook.repositoryWiki',
      'codebook · Repository Wiki',
      { viewColumn: 2, preserveFocus: true },
    )

    // Assert
    assert.deepEqual(
      {
        keyboardBefore,
        keyboardOnBody: harness.keyboardOnBody(),
        activeTextEditor: harness.editor.window.activeTextEditor,
      },
      {
        keyboardBefore: { keyboardOnBody: false, activeTextEditor: 'auth.ts' },
        keyboardOnBody: true,
        activeTextEditor: undefined,
      },
    )
  } finally {
    await harness.close()
  }
})

/**
 * Opens the first citation of the two-citation Wiki as an agent's cold codebook_open_book beside Cursor's chat part, from the precondition of row 696's native rounds: the chat input has the keyboard (Focus Agent) while Cursor names the learner's main group 2; the cold layout borrows the first group and gives the chat its keyboard back with Focus Agent, after which Cursor names group 1 while the chat has the keyboard (C60 c60-cu-7d2 0-before.json).
 * @returns The harness, its chat part, the Wiki reader, the first citation's selection and the book store to dispose.
 * @example const { harness, wiki, selection } = await agentFirstCitationBesideCursorChat()
 */
async function agentFirstCitationBesideCursorChat() {
  const { harness, chat } = await cursorBesideChatPart()
  harness.focusMutableDraft('login-form.tsx', 1)
  harness.focusMutableDraft('auth.ts', 2)
  await harness.editor.commands.executeCommand('composer.focusComposer')
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  await wiki.openFromAgent({
    ...selection,
    instanceId: harness.service.instanceId,
  })
  return { harness, chat, wiki, selection, books }
}

// Value: protects=an agent's second codebook_open_book of the same article's other citation beside Cursor's chat part, after its first cold open borrowed the first group and gave the chat its keyboard back: the reader's own copy shown without the keyboard is answered by Cursor's rebuild, which moves its name from the stale group 1 to the chat part's group, the part that already had the keyboard; that is no learner's move, so the open completes as row 652 designs, with one copy in the first group, and the chat keeps its keyboard; fails_when=RepositoryReader's focus receipt takes that group name change for the learner's, refuses the open with "Native focus changed during repository navigation; the newer learner focus was preserved." (RUNTIME_FAILED to the agent) and leaves the first citation's copy beside the second (C60 c60-cu-7d, c60-cu-7d2: two codebook-repository-source tabs in group 1 until Close); why_new=Cycle 0046 row 696; seam=workspaceHarness's Cursor model (cursorBesideChatPart; a rebuild for a tab opened in the main editor names the chat part's group while the chat part is the active one with its input focused), Focus Agent, createRepositoryWikiReader's openFromAgent, textDocumentShows and the first group's tabs
test("an agent's second citation open beside Cursor's chat part, after its first cold open gave the chat its keyboard back, shows its copy in place of the first and leaves the chat its keyboard", async () => {
  // Arrange: the agent's first cold open showed module.ts in the first group, and the chat has its keyboard again while Cursor names group 1.
  const { harness, chat, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  const namedBefore = harness.editor.window.tabGroups.activeTabGroup.viewColumn
  try {
    // Act: the agent opens the article's second citation, order.ts.
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the open answered; order.ts is the first group's one copy, shown without the keyboard, and the chat has the keyboard.
    assert.deepEqual(
      {
        namedBefore,
        refusal,
        shows: harness.textDocumentShows(),
        firstGroup: harness.groups[0]!.tabs.map((tab) => tab.label),
        firstGroupFront: harness.groups[0]!.activeTab?.label,
        chatHasKeyboard: chat.focused(),
      },
      {
        namedBefore: 1,
        refusal: undefined,
        shows: [
          { name: 'module.ts', viewColumn: 1, preserveFocus: true },
          { name: 'order.ts', viewColumn: 1, preserveFocus: true },
        ],
        firstGroup: ['article-source.ts', 'login-form.tsx', 'order.ts'],
        firstGroupFront: 'order.ts',
        chatHasKeyboard: true,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the learner's newer choice of a page of the editor that is no text editor during an agent's citation open beside Cursor's chat part: the learner gives a terminal in the editor area of group 2 the keyboard while the reader shows its copy without the keyboard; the reader's own show explains only Cursor's chat part's group (row 696), so that choice refuses the open as the learner's newer focus and the terminal keeps the keyboard; fails_when=isOwnQuietCopyShowPlace takes any active tab of another group whose input is no text editor and no webview for the chat's tab (a terminal, a notebook, a notebook diff or a custom editor), adoptOwnQuietCopyShow takes the learner's group change into the receipt, and the open completes over the learner's choice; why_new=Cycle 0046 row 714 (the local CodeRabbit review of e6a3daeb..8ac142df); seam=workspaceHarness's Cursor model, Focus Agent, changeAfterNextSourceDisplay with focusEditorTerminal (the learner's terminal in group 2 right after the show), createRepositoryWikiReader's openFromAgent and the named group
test("an agent's citation open beside Cursor's chat part is refused for the learner's terminal in the editor area of another group chosen while the copy was shown", async () => {
  // Arrange: as above; the learner will give a terminal in group 2 the keyboard right after the reader shows the second copy.
  const { harness, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  harness.changeAfterNextSourceDisplay(() => {
    harness.focusEditorTerminal(2)
  })
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: refused as the learner's newer focus; the terminal in front of group 2 is the named group's tab, and no text editor is active.
    const named = harness.editor.window.tabGroups.activeTabGroup
    assert.deepEqual(
      {
        refusal,
        named: named.viewColumn,
        namedFront: named.activeTab?.label,
        activeTextEditor: harness.editor.window.activeTextEditor,
      },
      {
        refusal: NAVIGATION_FOCUS_REFUSAL,
        named: 2,
        namedFront: 'bash',
        activeTextEditor: undefined,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

for (const editor of ['Settings', 'Keyboard Shortcuts'] as const)
  // Value: protects=the learner's newer choice of an editor whose tab the host gives no input (VS Code's Settings, its Keyboard Shortcuts) during an agent's citation open beside Cursor's chat part: the learner opens it in front of group 2, which holds auth.ts, while the reader shows its copy without the keyboard; a tab without an editor's input in a group that holds an editor's tab is no tab of Cursor's chat part, so the reader's own show does not explain it and the open is refused as the learner's newer focus; fails_when=isOwnQuietCopyShowPlace takes any front tab without an editor's input in another group for the chat's tab, adoptOwnQuietCopyShow takes the learner's group change into the receipt, and the open completes over the learner's choice; why_new=Cycle 0046 AD29 (/ship's adversarial review: a tab with no typed input in the API is taken for Cursor's chat tab, here in row 714's reading); seam=workspaceHarness's Cursor model, Focus Agent, changeAfterNextSourceDisplay with focusEditorWithoutTabInput (the editor in group 2 right after the show), createRepositoryWikiReader's openFromAgent and the named group; no_claim=such an editor alone in a group of its own, which the evidence does not tell from the chat's
  test(`an agent's citation open beside Cursor's chat part is refused for ${editor} the learner opened in another group while the copy was shown`, async () => {
    // Arrange: as above; the learner will open the editor in front of group 2, which holds auth.ts, right after the reader shows the second copy.
    const { harness, wiki, selection, books } =
      await agentFirstCitationBesideCursorChat()
    harness.changeAfterNextSourceDisplay(() => {
      harness.focusEditorWithoutTabInput(editor, 2)
    })
    try {
      // Act
      const refusal = await wiki
        .openFromAgent({
          ...selection,
          anchorIndex: 1,
          instanceId: harness.service.instanceId,
        })
        .then(
          () => undefined,
          (error: unknown) => String(error),
        )

      // Assert: refused as the learner's newer focus; the editor is in front of group 2, and no text editor is active.
      const named = harness.editor.window.tabGroups.activeTabGroup
      assert.deepEqual(
        {
          refusal,
          named: named.viewColumn,
          namedFront: named.activeTab?.label,
          activeTextEditor: harness.editor.window.activeTextEditor,
        },
        {
          refusal: NAVIGATION_FOCUS_REFUSAL,
          named: 2,
          namedFront: editor,
          activeTextEditor: undefined,
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

// Value: protects=the learner's newer choice of a new empty group during an agent's citation open beside Cursor's chat part: right after the reader shows its copy without the keyboard, the learner opens a new empty group right of the main editor's last group (workbench.action.newGroupRight), which the editor names with no active tab and no active text editor; the reader's own show explains only the first group with its copy and Cursor's chat part's group (row 696), so that choice refuses the open as the learner's newer focus and the empty group stays named; fails_when=isOwnQuietCopyShowPlace asks of the named group's front tab without its guard for a group that has none, so the focus receipt breaks on the empty group and the open answers with "TypeError: Cannot destructure property 'input' of 'undefined' …" instead of the learner's change; why_new=Cycle 0046 row 714 (the coverage audit of /ship: the guard group.activeTab !== undefined had no test); seam=workspaceHarness's Cursor model, Focus Agent, changeAfterNextSourceDisplay with focusEmptyGroup (row 727's seam: the learner's new empty group right after the show), createRepositoryWikiReader's openFromAgent and the named group; no_claim=what Cursor does with the keyboard of a learner's new empty group beyond root's probe (named in its own column, no tab, no active text editor)
// Value: protects=the learner's newer choice of a merge editor opened to the side during an agent's citation open beside Cursor's chat part: the merge editor stands alone in a new group of its own while the reader shows its copy without the keyboard; its tab has an editor's input at runtime (TabInputTextMerge, which the API's typings do not name), so its group is no group of Cursor's chat part, the reader's own show does not explain it, and the open is refused as the learner's newer focus; fails_when=the reader reads only the typed editor kinds, so a merge editor alone in a group reads as Cursor's chat tab, adoptOwnQuietCopyShow takes the learner's group change into the receipt, and the open completes over the learner's choice; why_new=Cycle 0046 Q7 (the third OCR review: both hosts export TabInputTextMerge, TabInputTextMultiDiff and TabInputInteractiveWindow at runtime); seam=workspaceHarness's Cursor model, Focus Agent, changeAfterNextSourceDisplay with focusMergeEditor (the new seam: a merge editor in a new group 3 right after the show), createRepositoryWikiReader's openFromAgent and the named group; no_claim=which text editor either host reports active inside a merge editor: this model reports none, the case in which the reader asks the group at all
test("an agent's citation open beside Cursor's chat part is refused for a merge editor the learner opened in a new group of its own while the copy was shown", async () => {
  // Arrange: as above; the learner will open a merge editor of auth.ts to the side, in a new group 3, right after the reader shows the second copy.
  const { harness, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  harness.changeAfterNextSourceDisplay(() => {
    harness.focusMergeEditor('auth.ts', 3)
  })
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: refused as the learner's newer focus; the merge editor alone in group 3 is the named group's tab, and no text editor is active.
    const named = harness.editor.window.tabGroups.activeTabGroup
    assert.deepEqual(
      {
        refusal,
        named: named.viewColumn,
        namedTabs: named.tabs.map((tab) => tab.label),
        activeTextEditor: harness.editor.window.activeTextEditor,
      },
      {
        refusal: NAVIGATION_FOCUS_REFUSAL,
        named: 3,
        namedTabs: ['Merging: auth.ts'],
        activeTextEditor: undefined,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

test("an agent's citation open beside Cursor's chat part is refused for the learner's new empty group chosen while the copy was shown", async () => {
  // Arrange: as above; the learner will open a new empty group right of the main editor's last group right after the reader shows the second copy.
  const { harness, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  harness.changeAfterNextSourceDisplay(() => {
    harness.focusEmptyGroup(3)
  })
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: refused as the learner's newer focus; the new empty group is named with no tab in front, and no text editor is active.
    const named = harness.editor.window.tabGroups.activeTabGroup
    assert.deepEqual(
      {
        refusal,
        named: named.viewColumn,
        namedTabs: named.tabs.length,
        namedFront: named.activeTab?.label,
        activeTextEditor: harness.editor.window.activeTextEditor,
      },
      {
        refusal: NAVIGATION_FOCUS_REFUSAL,
        named: 3,
        namedTabs: 0,
        namedFront: undefined,
        activeTextEditor: undefined,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=an agent's second citation open beside Cursor's chat part while the learner's terminal in the bottom panel has the keyboard: the chat part stays the active editor part without its input's keyboard, so the rebuild Cursor answers the reader's quiet copy show with keeps naming the first group, now with the copy in front, and no text editor is active; the reader's own show explains that group, so the open completes, the copy is the first group's front tab and the terminal keeps the keyboard; fails_when=isOwnQuietCopyShowPlace's first-group branch does not take the first group with the copy in front for its own show, so the focus receipt takes the group's new front tab for the learner's change and refuses the open with "Native focus changed during repository navigation; the newer learner focus was preserved."; why_new=Cycle 0046 T6 (/ship's pre-landing review: the first-group branch of row 696 had no test); seam=workspaceHarness's Cursor model (cursorBesideChatPart; a rebuild for a tab opened in the main editor keeps the name it found while the chat part has no keyboard of its input), Focus Agent, focusTerminalInBottomPanel, createRepositoryWikiReader's openFromAgent, the named group and keyboardInView; no_claim=a native round of this order (the rebuild's naming while a view of Cursor has the keyboard follows the model of rows 674 and 696)
test("an agent's citation open beside Cursor's chat part completes while the editor names the first group with the copy its quiet show put in front", async () => {
  // Arrange: as above; then the learner clicks into the terminal in the bottom panel, so the chat part stays the active part without its input's keyboard, and the editor names the first group.
  const { harness, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  harness.focusTerminalInBottomPanel()
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the open answered; the first group is named with order.ts in front, no text editor is active, and the terminal keeps the keyboard.
    const named = harness.editor.window.tabGroups.activeTabGroup
    assert.deepEqual(
      {
        refusal,
        named: named.viewColumn,
        namedFront: named.activeTab?.label,
        activeTextEditor: harness.editor.window.activeTextEditor,
        terminalHasKeyboard: harness.keyboardInView(),
      },
      {
        refusal: undefined,
        named: 1,
        namedFront: 'order.ts',
        activeTextEditor: undefined,
        terminalHasKeyboard: true,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the newer choice of a file in front of the first group during an agent's second citation open beside Cursor's chat part while the learner's terminal in the bottom panel has the keyboard: right after the reader's quiet copy show, notes.ts opens in front of the first group without the keyboard (as an agent's edit or the Explorer's one click opens a file), the editor names that group and no text editor is active; the reader's own show explains only the group with its copy in front, so the open is refused as the learner's newer focus; fails_when=isOwnQuietCopyShowPlace's first-group branch takes any text tab in front of the first group for its own copy, adoptOwnQuietCopyShow takes the group's new front tab into the receipt, and the open completes over that file; why_new=Cycle 0046 T6 (/ship's pre-landing review: the copy's uri check of row 696's first-group branch had no test); seam=workspaceHarness's Cursor model, Focus Agent, focusTerminalInBottomPanel, changeAfterNextSourceDisplay with openFileWithoutKeyboard (notes.ts in front of the first group right after the show), createRepositoryWikiReader's openFromAgent and the named group; no_claim=a native round of this order
test("an agent's citation open beside Cursor's chat part is refused for the learner's other file the editor names in front of the first group while the copy was shown", async () => {
  // Arrange: as in the test above; right after the reader shows the second copy, notes.ts opens in front of the first group without the keyboard.
  const { harness, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  harness.focusTerminalInBottomPanel()
  harness.changeAfterNextSourceDisplay(() => {
    harness.openFileWithoutKeyboard('notes.ts', 1)
  })
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: refused as the learner's newer focus; the first group is named with notes.ts in front, and no text editor is active.
    const named = harness.editor.window.tabGroups.activeTabGroup
    assert.deepEqual(
      {
        refusal,
        named: named.viewColumn,
        namedFront: named.activeTab?.label,
        activeTextEditor: harness.editor.window.activeTextEditor,
      },
      {
        refusal: NAVIGATION_FOCUS_REFUSAL,
        named: 1,
        namedFront: 'notes.ts',
        activeTextEditor: undefined,
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the learner's first group when an agent's second citation open is refused for the learner's own newer focus (the learner clicked into notes.ts, another file of group 2, while the reader showed the copy): the refused open leaves no copy of its own behind, so the first citation's copy stays the group's one copy and notes.ts keeps the keyboard; fails_when=the refusal leaves the copy its show put in front of the first group, so two codebook-repository-source tabs stand there until Close Repository Wiki (row 683 keeps the reader's record; the copy must not stay either); why_new=Cycle 0046 row 696; seam=workspaceHarness's Cursor model, Focus Agent, changeAfterNextSourceDisplay (the learner's click into notes.ts right after the show), createRepositoryWikiReader's openFromAgent and the first group's tabs
test("an agent's citation open refused for the learner's click right after its copy was shown closes that copy again and leaves the copy before it", async () => {
  // Arrange: as above; the learner will click into notes.ts in group 2 right after the reader shows the second copy.
  const { harness, wiki, selection, books } =
    await agentFirstCitationBesideCursorChat()
  harness.changeAfterNextSourceDisplay(() => {
    harness.focusMutableDraft('notes.ts', 2)
  })
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({
        ...selection,
        anchorIndex: 1,
        instanceId: harness.service.instanceId,
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: refused as the learner's newer focus; module.ts is the first group's one copy again, and notes.ts has the keyboard.
    assert.deepEqual(
      {
        refusal,
        firstGroup: harness.groups[0]!.tabs.map((tab) => tab.label),
        keyboard: harness.editor.window.activeTextEditor?.document.uri.path
          .split('/')
          .at(-1),
      },
      {
        refusal: NAVIGATION_FOCUS_REFUSAL,
        firstGroup: ['article-source.ts', 'login-form.tsx', 'module.ts'],
        keyboard: 'notes.ts',
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

/**
 * Opens the workspace harness with the learner's two columns, the Study open and its pane moved by the learner into the second column, the column a cold Wiki is created in, where its document reports that it has the keyboard; no Repository Wiki is open (Cycle 0046 row 705). In Cursor beside its Agent chat part as {@link cursorBesideChatPart} opens it.
 * @param host - The editor whose model the harness runs.
 * @returns The harness.
 * @example const { harness } = await learnerUsingStudyPaneInWikiColumn('VS Code')
 */
async function learnerUsingStudyPaneInWikiColumn(host: 'VS Code' | 'Cursor') {
  const { harness } = await learnerTypingInWikiColumn(host)
  await harness.reader.open()
  harness.movePanel('codebook.studyContext', 2)
  harness.receiveContext({ type: 'pane-focus', focused: true })
  return { harness }
}

for (const host of ['VS Code', 'Cursor'] as const)
  // Value: protects=the learner's keyboard when an agent opens an article through codebook_open_book while no Wiki is open and the learner works in the Study pane in front of the second group, the column the Wiki is created in: the Wiki covers that pane without the keyboard, the hidden pane's document loses the keyboard to the page body as a covered file does (row 694), so Codebook gives the Wiki the keyboard and says once what happened and how to use the Study pane again; the Study pane's own report that it has the keyboard is the sign that the learner works there; fails_when=RepositoryReader notes only a text editor at the entry, so the Study pane's keyboard stays on the page body and nothing is told; why_new=Cycle 0046 row 705 (the rows 686 to 701 fixer's findings); seam=workspaceHarness's two columns, the reader's open, movePanel (the learner's move of the Study pane), the pane's focus report (receiveContext pane-focus), Cursor's chat part (addSeparateEditorPart, leavePaneFocusUnreportedBesideChat), createRepositoryWikiReader with the workspace's controls, openFromAgent, keyboardOnBody, innerFocusedPanel, panelReveals, textDocumentShows and the information messages
  test(`an agent's cold Wiki open created in front of the Study pane the learner was using gives the Wiki the keyboard and says so once (${host})`, async () => {
    // Arrange: the Study pane in front of the second group reports that it has the keyboard; no Wiki is open.
    const { harness } = await learnerUsingStudyPaneInWikiColumn(host)
    const { selection, books } = await publishTwoCitationWiki(harness)
    const wiki = harness.createRepositoryWikiReader()
    const revealsBefore = harness.panelReveals().length
    try {
      // Act
      await wiki.openFromAgent({
        instanceId: harness.service.instanceId,
        ...selection,
      })

      // Assert: the Wiki in front of the Study pane has the keyboard with one reveal, no file was shown with the keyboard, and the learner was told once.
      assert.deepEqual(
        {
          keyboardOnBody: harness.keyboardOnBody(),
          keyboard: harness.innerFocusedPanel(),
          secondGroup: harness.groups[1]!.tabs.map(
            (tab) =>
              `${tab === harness.groups[1]!.activeTab ? '*' : ''}${tab.label}`,
          ),
          wikiRevealsWithKeyboard: harness
            .panelReveals()
            .slice(revealsBefore)
            .filter(
              (reveal) =>
                reveal.kind === 'codebook.repositoryWiki' &&
                reveal.preserveFocus === false,
            ).length,
          shownWithKeyboard: harness
            .textDocumentShows()
            .filter((shown) => !shown.preserveFocus),
          notices: harness.informationMessages.map((notice) => notice.message),
        },
        {
          keyboardOnBody: false,
          keyboard: 'codebook.repositoryWiki',
          secondGroup: [
            'auth.ts',
            'Captured-overview.mts',
            'codebook · Study',
            '*codebook · Repository Wiki',
          ],
          wikiRevealsWithKeyboard: 1,
          shownWithKeyboard: [],
          notices: [
            'Codebook opened the Repository Wiki an agent asked for in front of the Study pane you were using, and the Wiki has the keyboard now. To use the Study pane again, click its tab, codebook · Study, in the same editor group.',
          ],
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

// Value: protects=the fidelity of the workspace harness's panes, on which row 705's verdicts rest: a pane created without the keyboard in front of a pane whose document has the keyboard hides that pane, and the keyboard falls to the page body, as it does for a covered text editor (row 694, C60 in both hosts); a hidden pane's document is no longer rendered, and the page's focus falls back to its body (the HTML standard's focus fixup rule); fails_when=the fake keeps the keyboard in the hidden pane's document, so a test passes on a keyboard no document has; why_new=Cycle 0046 row 705; seam=workspaceHarness's two columns, the reader's open, movePanel, the fake editor's createWebviewPanel with preserveFocus, innerFocusedPanel and keyboardOnBody
test('the fake editor leaves the keyboard on the page body when a pane is created without the keyboard in front of the pane whose document has it', async () => {
  // Arrange: the Study pane in front of the second group has the keyboard in its document.
  const { harness } = await learnerUsingStudyPaneInWikiColumn('VS Code')
  try {
    const keyboardBefore = {
      keyboardOnBody: harness.keyboardOnBody(),
      keyboard: harness.innerFocusedPanel(),
    }

    // Act
    harness.editor.window.createWebviewPanel(
      'codebook.repositoryWiki',
      'codebook · Repository Wiki',
      { viewColumn: 2, preserveFocus: true },
    )

    // Assert
    assert.deepEqual(
      {
        keyboardBefore,
        keyboardOnBody: harness.keyboardOnBody(),
        keyboard: harness.innerFocusedPanel(),
      },
      {
        keyboardBefore: {
          keyboardOnBody: false,
          keyboard: 'codebook.studyContext',
        },
        keyboardOnBody: true,
        keyboard: undefined,
      },
    )
  } finally {
    await harness.close()
  }
})

for (const host of ['VS Code', 'Cursor'] as const)
  // Value: protects=the learner's keyboard when an agent opens an article through codebook_open_book while no Wiki is open and the learner moved from login-form.tsx in the first group into the Study pane in front of the second group by a click on the pane's tab: the editor goes on reporting login-form.tsx as the active text editor behind the pane (rows 659 and 671), so the Study pane's own report that it has the keyboard is noted first; the Wiki covers that pane, gets the keyboard, and the pane's sentence is told once; fails_when=RepositoryReader.noteAgentEntryKeyboardEditor notes the reported text editor before the Study pane's report, finds the first group's column not covered, and leaves the keyboard on the page body of the hidden pane with nothing told; why_new=Cycle 0046 row 729 (the OCR delegate's review of 8ac142df..b5f8bf97: row 705's native round moved the pane by command and did not meet this order); seam=workspaceHarness's two columns, the reader's open, movePanel, focusMutableDraft and its focus, focusWebviewTabKeepingTextEditorReport on the Study pane's tab with the pane's document taking the keyboard, the pane's focus report (receiveContext pane-focus), Cursor's chat part (addSeparateEditorPart, leavePaneFocusUnreportedBesideChat), createRepositoryWikiReader with the workspace's controls, openFromAgent, keyboardOnBody, innerFocusedPanel and the information messages
  test(`an agent's cold Wiki open created in front of the Study pane the learner clicked into from a file of the first group gives the Wiki the keyboard and says so once (${host})`, async () => {
    // Arrange: the Study pane is moved into the second group; the learner typed in login-form.tsx in the first group, then clicked the Study pane's tab, whose document reports the keyboard while the editor still reports login-form.tsx; no Wiki is open.
    const { harness } =
      host === 'Cursor'
        ? await cursorBesideChatPart()
        : { harness: await workspaceHarness(false) }
    if (host === 'VS Code')
      harness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 490 }, { size: 490 }],
      })
    harness.leaveEmptyGroup(2)
    const loginForm = harness.focusMutableDraft('login-form.tsx', 1)
    harness.focusMutableDraft('auth.ts', 2)
    await harness.reader.open()
    harness.movePanel('codebook.studyContext', 2)
    loginForm.focus()
    harness.workInActiveTextEditor('keyboard')
    const studyPane = harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.studyContext')
    assert.ok(studyPane)
    harness.focusWebviewTabKeepingTextEditorReport(studyPane.nativeTab, true)
    harness.receiveContext({ type: 'pane-focus', focused: true })
    const reportedBefore = harness.editor.window.activeTextEditor?.document.uri
      .toString()
      .split('/')
      .at(-1)
    const { selection, books } = await publishTwoCitationWiki(harness)
    const wiki = harness.createRepositoryWikiReader()
    try {
      // Act
      await wiki.openFromAgent({
        instanceId: harness.service.instanceId,
        ...selection,
      })

      // Assert: login-form.tsx was reported behind the pane; the Wiki in front of the Study pane has the keyboard, and the learner was told once.
      assert.deepEqual(
        {
          reportedBefore,
          keyboardOnBody: harness.keyboardOnBody(),
          keyboard: harness.innerFocusedPanel(),
          notices: harness.informationMessages.map((notice) => notice.message),
        },
        {
          reportedBefore: 'login-form.tsx',
          keyboardOnBody: false,
          keyboard: 'codebook.repositoryWiki',
          notices: [
            'Codebook opened the Repository Wiki an agent asked for in front of the Study pane you were using, and the Wiki has the keyboard now. To use the Study pane again, click its tab, codebook · Study, in the same editor group.',
          ],
        },
      )
    } finally {
      await books.dispose()
      await harness.close()
    }
  })

// Value: protects=the learner's floating window of text editors when an agent's cold Wiki open has to split the main editor into the Wiki's two columns while a text editor of that window has the keyboard: VS Code applies `vscode.setEditorLayout` to the active part (1.149.0 `EditorParts.applyLayout` calls `activePart.applyLayout`), so the split runs only while the main editor's first group is the active part, the Wiki gets the second column of the main editor, notes.ts keeps the floating window's one group and gets the keyboard back (Cycle 0161 P7); fails_when=the split runs after the measurement gave the keyboard back to notes.ts, so the floating window is split instead of the main editor, gains an empty group and the open is refused with "could not reserve separate Wiki/source panes"; no_claim=VS Code's own applyLayout (the fake editor models it from the 1.149.0 source), Cursor's chat part and the pixels of the split; seam=useNativeLayout with one main group, addFloatingEditorWindow and its focus, createRepositoryWikiReader, openFromAgent, the native commands, focusedSource and the information messages
test("an agent's cold Wiki open while a text editor of VS Code's floating window has the keyboard splits the main editor, keeps the floating window's one group and gives notes.ts the keyboard back", async () => {
  // Arrange: the main editor has one group, the learner works in notes.ts, the only group of a floating window; no Wiki is open.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.addFloatingEditorWindow(['notes.ts']).focus(0)
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({ instanceId: harness.service.instanceId, ...selection })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the main editor has the Wiki's second column, the floating window's group follows it with notes.ts alone, and notes.ts has the keyboard.
    assert.deepEqual(
      {
        refusal,
        groups: harness.groups.map((group) => ({
          column: group.viewColumn,
          tabs: group.tabs.map((tab) => tab.label),
        })),
        keyboard: harness.focusedSource()?.document.uri.path.split('/').at(-1),
        notices: harness.informationMessages.map((notice) => notice.message),
      },
      {
        refusal: undefined,
        groups: [
          { column: 1, tabs: ['article-source.ts', 'module.ts'] },
          { column: 2, tabs: ['codebook · Repository Wiki'] },
          { column: 3, tabs: ['notes.ts'] },
        ],
        keyboard: 'notes.ts',
        notices: [],
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the learner's keyboard in VS Code's floating window of text editors when the editor refuses the split of a cold Wiki's main editor: the measurement borrowed the main editor's first group for the split, the refusal ends the open, and notes.ts gets the keyboard back before the open fails, with the floating window's one group and the main editor's one group as they were (Cycle 0161 P7); fails_when=a refused split leaves the keyboard in the main editor's first group because the give-back runs only after a split that succeeded, so the learner who typed in notes.ts finds the keyboard elsewhere with only the refusal told; no_claim=the sentence the learner is told for the refusal and the pixels of the main editor; seam=useNativeLayout with one main group, addFloatingEditorWindow and its focus, failNextCommand on vscode.setEditorLayout, createRepositoryWikiReader, openFromAgent, focusedSource and the tab groups
test("an agent's cold Wiki open whose split the editor refuses while a text editor of VS Code's floating window had the keyboard gives notes.ts the keyboard back and leaves both windows' groups as they were", async () => {
  // Arrange: the main editor has one group, the learner works in notes.ts, the only group of a floating window, and the editor refuses the next layout command.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.addFloatingEditorWindow(['notes.ts']).focus(0)
  harness.failNextCommand('vscode.setEditorLayout')
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({ instanceId: harness.service.instanceId, ...selection })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the open was refused, both windows keep their groups and notes.ts has the keyboard again.
    assert.deepEqual(
      {
        opened: refusal === undefined,
        groups: harness.groups.map((group) => ({
          column: group.viewColumn,
          tabs: group.tabs.map((tab) => tab.label),
        })),
        keyboard: harness.focusedSource()?.document.uri.path.split('/').at(-1),
      },
      {
        opened: false,
        groups: [
          { column: 1, tabs: ['article-source.ts'] },
          { column: 2, tabs: ['notes.ts'] },
        ],
        keyboard: 'notes.ts',
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=an agent's cold Wiki open when the main editor's one group is empty and a text editor of VS Code's floating window has the keyboard: the empty group reports no focus (so the group count alone cannot prove the main part), but the article's cited source takes the first group's keyboard before the split, so the main editor is the active part when `vscode.setEditorLayout` runs (Cycle 0161 P7: no defect on this shape); fails_when=the split runs while the floating window is still the active part, so the window gains an empty group, the Wiki has no second column of the main editor and the open is refused with "could not reserve separate Wiki/source panes"; no_claim=where the keyboard stays afterwards (the agent entry tests of row 620 hold it) and the pixels of the split; seam=useNativeLayout with one main group, leaveEmptyGroup, addFloatingEditorWindow and its focus, createRepositoryWikiReader, openFromAgent, the native commands and the tab groups
test("an agent's cold Wiki open with an empty first group while a text editor of VS Code's floating window has the keyboard splits the main editor and leaves the floating window's group alone", async () => {
  // Arrange: the main editor's one group is empty, the learner works in notes.ts, the only group of a floating window; no Wiki is open.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  harness.addFloatingEditorWindow(['notes.ts']).focus(0)
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    // Act
    const refusal = await wiki
      .openFromAgent({ instanceId: harness.service.instanceId, ...selection })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      )

    // Assert: the cited source and the Wiki stand in the main editor's two columns, and the floating window keeps its one group with notes.ts.
    assert.deepEqual(
      {
        refusal,
        groups: harness.groups.map((group) => ({
          column: group.viewColumn,
          tabs: group.tabs.map((tab) => tab.label),
        })),
      },
      {
        refusal: undefined,
        groups: [
          { column: 1, tabs: ['module.ts'] },
          { column: 2, tabs: ['codebook · Repository Wiki'] },
          { column: 3, tabs: ['notes.ts'] },
        ],
      },
    )
  } finally {
    await books.dispose()
    await harness.close()
  }
})

// Value: protects=the learner who opens the Repository Wiki while a replay is open: the Wiki takes the source's column, the replay reports nothing; fails_when=the layout check waits for three columns while a replay has two, and "The editor did not retain the requested Codebook layout … Timed out waiting for settled reader grid" stands in the summary and the strip; why_new=seen on 0.2.199 in VS Code 1.151.1, since the side-by-side default; seam=the reader harness's editor; no_claim=how the Wiki's page looks
test('Open Repository Wiki over an open replay shows the Wiki beside the application and leaves the replay without an error', async () => {
  // Arrange: a window with one editor column, which the replay splits into two.
  const harness = await recordedReaderHarness(true, true)
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const { selection, books } = await publishTwoCitationWiki(harness)
  const wiki = harness.createRepositoryWikiReader()
  try {
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)

    // Act
    await wiki.open(selection)

    // Assert
    assert.equal(harness.groups.length, 2)
    assert.deepEqual(wiki.inspect().view.selection, selection)
    assert.deepEqual([...harness.reader.inspect().view!.errors], [])
  } finally {
    await books.dispose()
    await harness.close()
  }
})
