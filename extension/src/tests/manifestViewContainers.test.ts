import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

// Value: protects=the Learning summary view having a container Cursor accepts, and VS Code and Devin Desktop having an empty own container to move it into: the view stays declared in the Activity Bar container `codebookLearning`, and the secondary side bar holds one container, `codebookLearningSide`, with no view declared in it; fails_when=a view is declared in a secondary side bar container (Cursor puts such a container into its primary side bar as a 120 px Explorer section), `codebookLearning` loses its view, or the own container is missing, so `vscode.moveViews` has no `workbench.view.extension.codebookLearningSide` to move into; why_new=Cycle 0050 F209 and D31 (Cursor rejects a secondary side bar container with "View containers cannot be contributed to the Secondary Side Bar in Cursor"), changed by Cycle 0161 D1 (Issue 405: E1 proved an empty own container in VS Code 1.149.0, Devin Desktop 1.141.2 and Cursor 3.32.25); seam=the manifest file; no_claim=how any host draws the container (Task 5's native check in VS Code, Devin Desktop and Cursor)
test('the Learning summary view stays in the Activity Bar container and the secondary side bar holds one empty container of its own', async () => {
  // Arrange
  const manifest: {
    contributes: {
      viewsContainers: Record<
        string,
        Array<{ id: string; title: string; icon: string }>
      >
      views: Record<string, Array<{ id: string }>>
    }
  } = JSON.parse(
    await readFile(resolve(__dirname, '../../package.json'), 'utf8'),
  )

  // Act
  const containers = manifest.contributes.viewsContainers

  // Assert
  assert.deepEqual(
    containers.activitybar?.map((container) => container.id),
    ['codebook', 'codebookLearning'],
  )
  assert.deepEqual(containers.secondarySidebar, [
    {
      id: 'codebookLearningSide',
      title: 'Learning summary',
      icon: 'src/assets/learning.svg',
    },
  ])
  assert.equal(manifest.contributes.views.codebookLearningSide, undefined)
  assert.deepEqual(
    manifest.contributes.views.codebookLearning?.map((view) => view.id),
    ['codebook.learningSummary'],
  )
})
