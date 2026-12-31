import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { readResource } from '../resources'
import { captureStudyRaw, projectCapturedStudy } from '../utils/captureStudy'
import { commitStudyCheckpoint } from '../utils/commitStudyCheckpoint'

import { LIST_FILE, OPEN } from './utils/pageStopsRunHarness'
import { recordedRunInService } from './utils/recordedRunInService'
import { DRAWING, turbopackPageRun } from './utils/turbopackPageRun'

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex')

/** Hosts a run on Turbopack in a service, and lets the server pause in the list page, whose script holds another file too. */
async function pausedInTheList(context: TestContext) {
  let run: Awaited<ReturnType<typeof turbopackPageRun>> | undefined
  const hosted = await recordedRunInService(context, async () => {
    run = await turbopackPageRun(
      context,
      {
        operations: [OPEN],
        stopOperations: [1],
        stopParticipants: ['server'],
        stopPages: ['/orders'],
      },
      {
        participant: 'server',
        serverRuntime: {},
        entryPath: '/sign-in',
        sourcePath: LIST_FILE,
      },
    )
    // The entry page stands already; the service prepares the run it hosts.
    run.run.prepare = async () => undefined
    return run
  })
  assert.ok(run)
  await run.operate()
  run.follow('22', '/orders')
  const chunk = await run.loadInServer('_orders._.js', [
    {
      name: '[project]/lib/other.ts [app-rsc] (ecmascript)',
      code: 'codeOfAnotherFile()',
    },
    await run.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await run.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  return { ...hosted, run, chunk, pause: await run.pauseOf('server') }
}

// Value: protects=a chat reads the script that ran at a stop on Turbopack, and the part it is shown is the stop's own file; fails_when=the part is checked against the hash of the whole script, and every read of it fails as damaged evidence
test('a chat reads the script and the map of a stop on Turbopack', async (context) => {
  // Arrange
  const { service, record, chunk, pause } = await pausedInTheList(context)
  const read = async (kind: string): Promise<string> => {
    const content = await readResource(
      service,
      service.uri(
        record.id,
        `snapshots/${encodeURIComponent(pause.id)}/source/${kind}`,
      ),
    )
    return 'text' in content ? content.text : ''
  }

  // Act
  const javascript = await read('javascript')
  const map = JSON.parse(await read('map'))

  // Assert
  assert.match(javascript, /const nextTheme = "dark";/)
  assert.doesNotMatch(javascript, /codeOfAnotherFile/)
  assert.equal(map.sources.length, 1)
  assert.equal(pause.source.javascriptHash, sha256(chunk.scriptText))
})

// Value: protects=what a learner saved of an application on Turbopack opens again after a restart, with its value and its file, and names no folder of the learner's machine; fails_when=the study is refused for a field that webpack's stops have otherwise, or keeps the full path of the project
test('a study of a run on Turbopack is saved and opens again', async (context) => {
  // Arrange
  const { service, record, library, directory, run, pause } =
    await pausedInTheList(context)
  const raw = await captureStudyRaw(service, record, library.workspaceKey, [
    ...(record.runtime?.structuralEvents?.() ?? []),
  ])
  assert.ok(raw)

  // Act
  const { archive, contextFailure } = await commitStudyCheckpoint({
    library,
    recordings: service.recordings,
    service,
    record,
    previewArchive: projectCapturedStudy(raw, library.workspaceKey, {
      secrets: new Set<string>(),
    }),
    raw,
    checkpointRevision: service.beginHistory(record, raw.materialSignature)!,
    isTakenAfterSealedStop: false,
  })
  const study = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  assert.equal(contextFailure, undefined)
  assert.ok(study.profile === 'repository-browser')
  const [observation] = study.observations
  assert.equal(observation?.execution, 'server-render')
  assert.equal(observation?.page?.path, '/orders')
  assert.equal(observation?.values['value:nextTheme'], 'dark')
  assert.equal(observation?.source.text, pause.source.text)
  assert.equal(
    observation?.source.scriptUrl,
    '.next/dev/server/chunks/ssr/_orders._.js',
  )
  assert.doesNotMatch(JSON.stringify(study), new RegExp(run.root))
})
