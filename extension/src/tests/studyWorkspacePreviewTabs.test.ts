import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import { startRunOutput } from './utils/startRunOutput'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** Reads the tabs of the editor's columns from left to right, a preview in brackets. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) =>
    group.tabs.map(({ label, isPreview }) =>
      isPreview ? `[${label}]` : label,
    ),
  )
}

/** Finds every place a tab stands in. */
function places(harness: Harness, label: string): number {
  return harness.groups
    .flatMap((group) => group.tabs)
    .filter((tab) => tab.label === label).length
}

/**
 * Makes a window of three columns with a preview tab in each, as the learner's single clicks leave them, and a closed Study.
 * The first column shows a file the debugger of an ended run left, the second an image, and in the third a file stands behind the tab in front.
 */
async function windowWithPreviews(host: 'VS Code' | 'Cursor') {
  const harness = await recordedReaderHarness(true, true)
  await harness.reader.close()
  if (host === 'Cursor') harness.useHostAppName('Cursor')
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  harness.leaveEmptyGroup(1)
  harness.leaveEmptyGroup(2)
  harness.leaveEmptyGroup(3)
  const file = (name: string) => join(harness.directory, name)
  // The editor reads a text file again when it shows it as a kept tab.
  await writeFile(file('service-worker.js'), 'self.skipWaiting()\n')
  const previews = [
    harness.addTextPreview(file('service-worker.js'), 1, false, true),
    harness.addNonTextPreview('logo.png', 2, true, file('logo.png')),
    harness.addTextPreview(file('notes.md'), 3),
  ]
  harness.focusMutableDraft('actions.ts', 3)
  harness.closeDisposedPanelTabsLater()
  harness.letStartsOpenStudy()
  // Cursor's main editor reports no focus of the first group while a preview stands there.
  const hasMainEditorFocus = harness.reader['hasMainEditorFocus'].bind(
    harness.reader,
  )
  if (host === 'Cursor')
    harness.reader['hasMainEditorFocus'] = (groupCount: number): boolean =>
      !previews.some(({ isPreview }) => isPreview) &&
      hasMainEditorFocus(groupCount)
  return { harness, previews }
}

for (const host of ['VS Code', 'Cursor'] as const) {
  // protects=an ordinary preview tab refuses the Study, and the chat asks the learner to double-click or close it (seen natively in Cursor); fails_when=a preview in any column, in front or behind another tab, keeps the Study closed, is closed or is replaced
  test(`in ${host} a browser run opens the Study beside a preview tab in each column and keeps every one of them`, async () => {
    // Arrange
    const { harness, previews } = await windowWithPreviews(host)
    try {
      // Act
      harness.service.start({
        instanceId: harness.service.instanceId,
        profile: 'repository-browser',
        configuration: harness.configuration,
        key: randomUUID(),
      })
      const run = [...harness.service.records.values()].at(-1)!
      await run.preparation

      // Assert
      assert.equal(run.error, undefined)
      assert.equal(harness.reader.presentationState().state, 'open')
      assert.deepEqual(harness.reader.inspect().view!.errors.length, 0)
      assert.equal(columns(harness)[0]?.[0], 'codebook · Application')
      assert.deepEqual(
        previews.map(({ label, isPreview }) => [
          label,
          isPreview,
          places(harness, label),
        ]),
        [
          ['service-worker.js', false, 1],
          ['logo.png', false, 1],
          ['notes.md', false, 1],
        ],
      )
      assert.deepEqual(harness.warningDialogs, [])
    } finally {
      await harness.close()
    }
  })

  // protects=the chat's own codebook_presentation, or the learner's Open Study Workspace, is refused for the same tabs.
  test(`in ${host} the Study a chat selects opens beside those preview tabs too`, async () => {
    // Arrange
    const { harness, previews } = await windowWithPreviews(host)
    try {
      const state = harness.reader.presentationState()

      // Act
      const answer = await harness.reader.changePresentation(
        {
          presentationId: state.presentationId,
          expectedRevision: state.presentationControlRevision,
          mode: 'study-workspace',
          action: 'select',
        },
        'agent',
      )

      // Assert
      assert.equal(answer.layoutConfirmed, true)
      assert.deepEqual(
        previews.map(({ label, isPreview }) => [
          label,
          isPreview,
          places(harness, label),
        ]),
        [
          ['service-worker.js', false, 1],
          ['logo.png', false, 1],
          ['notes.md', false, 1],
        ],
      )
    } finally {
      await harness.close()
    }
  })

  for (const learner of [
    {
      opens: 'the Study workspace',
      application: 'codebook · Application',
      open: ({ reader }: Harness): Promise<void> => reader.open(),
    },
    {
      opens: 'a saved replay',
      application: 'codebook · Recorded application',
      open: ({ reader, studyId }: Harness): Promise<unknown> =>
        reader.openLearningReplay(studyId),
    },
  ])
    // protects=the learner's own Open is answered with a dialog about an ordinary preview tab, or a pane takes that tab's place.
    test(`in ${host} the learner opens ${learner.opens} beside those preview tabs without a dialog, and every one of them stays`, async () => {
      // Arrange
      const { harness, previews } = await windowWithPreviews(host)
      try {
        // Act
        await learner.open(harness)

        // Assert
        assert.equal(harness.reader.presentationState().state, 'open')
        assert.equal(columns(harness)[0]?.includes(learner.application), true)
        assert.deepEqual(
          previews.map(({ label }) => [label, places(harness, label)]),
          [
            ['service-worker.js', 1],
            ['logo.png', 1],
            ['notes.md', 1],
          ],
        )
        assert.deepEqual(harness.warningDialogs, [])
      } finally {
        await harness.close()
      }
    })
}

// protects=the file a run's debugger opens at its first stop takes the place of a file or an image the learner opened by one click.
test('a script run keeps the preview tabs beside its output before the first stop opens a file', async () => {
  // Arrange
  const { harness, previews } = await windowWithPreviews('VS Code')
  try {
    // Act
    const { slot } = await startRunOutput(harness)
    slot.writeText('rules: 12\n')

    // Assert
    assert.deepEqual(
      previews.map(({ label, isPreview }) => [
        label,
        isPreview,
        places(harness, label),
      ]),
      [
        ['service-worker.js', false, 1],
        ['logo.png', false, 1],
        ['notes.md', false, 1],
      ],
    )
  } finally {
    await harness.close()
  }
})

// protects=keeping a preview behind another tab brings it in front of what the learner reads.
test('keeping the preview tabs changes no tab in front and moves no focus', async () => {
  // Arrange
  const { harness } = await windowWithPreviews('VS Code')
  try {
    const front = () => harness.groups.map((group) => group.activeTab?.label)
    const frontBefore = front()

    // Act
    await harness.reader['keepPreviewTabs'](undefined, 'all')

    // Assert
    assert.deepEqual(frontBefore, [
      'service-worker.js',
      'logo.png',
      'actions.ts',
    ])
    assert.deepEqual(front(), frontBefore)
    assert.deepEqual(columns(harness), [
      ['service-worker.js'],
      ['logo.png'],
      ['notes.md', 'actions.ts'],
    ])
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 3)
  } finally {
    await harness.close()
  }
})

// protects=Codebook opens the file the learner just left over the one they opened in its place, because both are called index.ts.
test('a preview the learner replaces by another file of the same name while the tabs are kept is not opened again', async () => {
  // Arrange
  const { harness } = await windowWithPreviews('VS Code')
  try {
    const file = (name: string): string => join(harness.directory, name)
    const left = harness.addTextPreview(file('a/index.ts'), 2, false, true)
    const show = harness.editor.window.showTextDocument
    const shown: string[] = []
    harness.editor.window.showTextDocument = async (...args) => {
      shown.push(String(args[0]))
      if (shown.length === 1) {
        // The learner's next single click, while the first tab is being kept.
        const { tabs } = harness.groups[1]!
        tabs.splice(tabs.indexOf(left), 1)
        harness.addTextPreview(file('b/index.ts'), 2, false, true)
      }
      return show.apply(harness.editor.window, args)
    }

    // Act
    await harness.reader['keepPreviewTabs'](undefined, 'all')

    // Assert
    assert.equal(shown.length, 1)
    assert.match(shown[0]!, /service-worker\.js$/)
    assert.equal(harness.groups[1]!.activeTab?.label, 'index.ts')
    assert.match(
      String(Reflect.get(harness.groups[1]!.activeTab.input, 'uri')),
      /b\/index\.ts$/,
    )
  } finally {
    await harness.close()
  }
})

for (const page of ['a browser run', 'a Chrome extension run'] as const)
  // protects=the file the learner looks at after a script ended is gone at the first stop of the next page run, because the script's output still stands and only a stop's file was expected beside it.
  test(`a file the learner opened by one click beside a finished run’s output stays open when ${page} starts`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      await harness.reader.close()
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{}] })
      harness.leaveEmptyGroup(1)
      harness.focusMutableDraft('actions.ts', 1)
      harness.closeDisposedPanelTabsLater()
      harness.letStartsOpenStudy()
      const { slot } = await startRunOutput(harness)
      slot.writeText('rules: 12\n')
      await slot.close()
      const notes = join(harness.directory, 'notes.md')
      await writeFile(notes, 'rules\n')
      const preview = harness.addTextPreview(notes, 2, false, true)

      // Act
      if (page === 'a browser run') {
        harness.service.start({
          instanceId: harness.service.instanceId,
          profile: 'repository-browser',
          configuration: harness.configuration,
          key: randomUUID(),
        })
        await [...harness.service.records.values()].at(-1)!.preparation
      } else
        await harness.reader.presentation.createChromeExtensionViewport!(
          'extension-run-1',
        )

      // Assert
      assert.equal(preview.isPreview, false)
      assert.equal(places(harness, 'notes.md'), 1)
    } finally {
      await harness.close()
    }
  })
