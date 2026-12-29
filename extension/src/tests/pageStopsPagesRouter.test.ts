import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { OPEN, pageStopsRun } from './utils/pageStopsRunHarness'

/** A page of the Pages Router in the made-up shop, whose data function holds the stop. */
const RECORD_FILE = 'pages/reports/[id].tsx'

/** Opens a run whose one stop lies in the data function of the report a press leads to, and sends the press. */
async function openedReport(context: TestContext, page: string) {
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopParticipants: ['server'],
      stopPages: [page],
    },
    {
      participant: 'server',
      serverSeal: 'rsc',
      serverRuntime: { route: '/orders' },
      sourcePath: RECORD_FILE,
    },
    [],
    [RECORD_FILE],
  )
  await run.operate()
  return run
}

// Value: protects=a press that opens a page of the Pages Router shows its getServerSideProps with the record that was asked for; fails_when=the pause is let go on, or it names the route without the record; no_claim=what Next itself sends: the stack is the one recorded in Next 16
test('the data function of a page a link opens pauses, and the pause names the record that was asked for', async (context) => {
  // Arrange
  const run = await openedReport(context, '/reports/7')
  run.askForData('31', '/reports/7')

  // Act
  const hit = await run.readyInServer(RECORD_FILE, 'pages-dir-node', '', {
    pages: {
      fixture: 'get-server-side-props-before-await',
      pathname: '/reports/[id]',
    },
  })
  hit()
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(pause.page)), {
    path: '/reports/7',
    route: '/reports/[id]',
    basis: 'route',
  })
  assert.equal(pause.attribution, 'after-operation')
})

for (const { says, asked, pathname, reason } of [
  {
    says: 'for another record of the same page',
    asked: '/reports/8',
    pathname: '/reports/[id]',
    reason: 'other-page',
  },
  {
    says: 'for a page of another route',
    asked: '/reports/7',
    pathname: '/reports',
    reason: 'other-page',
  },
])
  // Value: protects=the learner sees the data of the page they asked about; fails_when=the values of another page are shown as this one's
  test(`the data function that runs ${says} is let go on`, async (context) => {
    // Arrange
    const run = await openedReport(context, '/reports/7')
    run.askForData('31', asked)

    // Act
    const hit = await run.readyInServer(RECORD_FILE, 'pages-dir-node', '', {
      pages: { fixture: 'get-server-side-props-before-await', pathname },
    })
    hit()
    await waitUntil(
      () => run.journaled('breakpoint.page-stop-resumed').length === 1,
      'the hit was let go on',
    )

    // Assert
    assert.deepEqual(run.journaled('breakpoint.page-stop-resumed'), [
      { reason, declaredIndex: 0 },
    ])
    assert.equal(run.run.view().snapshots.length, 0)
  })
