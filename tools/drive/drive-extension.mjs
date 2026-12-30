/**
 * Drives a run of the `chrome-extension` profile through the public MCP endpoint, as drive.mjs does for a page.
 *
 *   node drive-extension.mjs <scenario.mjs> [Code|Cursor|Devin]      in the folder of the application, which the editor has open
 *
 * tools/drive/run.sh starts it for a scenario that says `profile: 'chrome-extension'`. It performs each declared operation, continues
 * each pause and prints what stood there. PRINT=1 prints the configuration, HOLD_MS=<ms> waits at each pause, EXPLAIN=1 saves
 * the run with a step for each recorded event, so that its replay can be looked at.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { connect, keyOf, lineOf, publishArticle } from './client.mjs'

const [, , scenarioPath, editor = 'Code'] = process.argv
const scenario = (await import(resolve(scenarioPath))).default
const endServer = await scenario.serve?.()
const { tool, read, instanceId } = await connect(editor)
/** A stop of the extension names its file below the extension's folder; one of its server, and the article, below the workspace. */
const stops = scenario.stops.map((stop) => {
  const isOfServer = stop.context === 'api-server'
  const path = isOfServer ? stop.path : join(scenario.extensionRoot, stop.path)
  return { ...stop, file: stop.path, path, ...lineOf(path, stop.at) }
})
const { bookId, revision } = await publishArticle(
  { tool, instanceId },
  scenario.name,
  stops,
)
const configuration = {
  version: 1,
  adapter: scenario.adapter ?? 'chrome-mv3-unpacked',
  book: { bookId, revision, nodeId: 'path', anchorIndex: 0 },
  extensionRoot: scenario.extensionRoot,
  surface: scenario.surface,
  clicks: scenario.clicks,
  stops: stops.map(({ file, line, context, afterClick }) => ({
    path: file,
    line,
    context,
    ...(afterClick === undefined ? {} : { afterClick }),
  })),
  observe: scenario.observe,
  ...(scenario.extra ?? {}),
}
if (process.env.PRINT) console.log(JSON.stringify(configuration, null, 1))
const started = Date.now()
const at = () => `${((Date.now() - started) / 1000).toFixed(1)}s`
const pauses = []
const receipt = await tool('codebook_start', {
  instanceId,
  profile: 'chrome-extension',
  key: keyOf('run'),
  configuration,
})
const { runId, runUri } = receipt
console.log(
  at(),
  'started',
  runId,
  receipt.phase,
  JSON.stringify(receipt.failure ?? receipt.extension ?? {}).slice(0, 600),
)
let run
let performed = 0
let hasAsked = false
let isBoxTold = false
/** One request in short: who sent it where, and how far it had come. */
const inShort = ({ sentBy, method, host, path = '', state }) =>
  `${sentBy} ${method} ${host}${path} ${state}`
/** The request that the server answers, in short, or why none is named. */
const servedInShort = ({ sentBy, method, path, reason }) =>
  reason ?? `${sentBy} ${method} ${path}`
const LIMIT_MS = 200_000
try {
  while (Date.now() - started < LIMIT_MS) {
    run = await read(runUri, 5)
    const { phase, pauses: open = [] } = run.chromeExtension ?? {}
    if (run.whileAsking && !hasAsked) {
      hasAsked = true
      console.log(at(), 'ASKING', phase)
    }
    if (run.chromeExtension?.asksForValue && !isBoxTold) {
      isBoxTold = true
      // tools/drive/run.sh types the value of TYPE once this stands there: without the box, it would go into a file.
      if (process.env.ASKS) writeFileSync(process.env.ASKS, '')
    }
    const pause = open.find(({ continueArguments }) => continueArguments)
    if (pause?.status === 'capturing') continue
    if (pause) {
      const { stopIndex, context } = pause
      const { requests } = pause
      console.log(
        at(),
        'PAUSE',
        stopIndex,
        context,
        `after ${performed}`,
        pause.status,
        requests?.sentence,
        pause.servesRequest?.sentence ?? '',
      )
      pauses.push({
        stop: stopIndex,
        after: performed,
        sent: requests?.requests.map(inShort),
        serves: pause.servesRequest && servedInShort(pause.servesRequest),
      })
      // A scenario that stops the run at a pause looks afterwards at what ran on.
      if (scenario.stopAt === stopIndex) break
      if (process.env.HOLD_MS)
        await new Promise((go) => setTimeout(go, Number(process.env.HOLD_MS)))
      await tool('codebook_continue', {
        ...pause.continueArguments,
        instanceId,
        runId,
        answer: 'next',
      })
      continue
    }
    if (phase === 'ready' && performed < scenario.clicks.length) {
      performed++
      await tool('codebook_action', {
        instanceId,
        runId,
        key: keyOf('operation'),
        action: 'extension-click',
      })
      console.log(at(), 'operation', scenario.clicks[performed - 1].title)
      continue
    }
    if (phase === 'completed' || phase === 'failed') break
  }
} catch (error) {
  console.log(at(), 'CLIENT ERROR', error.message)
}
try {
  await tool('codebook_stop', { instanceId, runId })
} catch (error) {
  console.log('stop:', error.message.slice(0, 200))
}
endServer?.()
run = await read(runUri).catch(() => run)
const isLeftAsWritten = (await scenario.isLeftAsWritten?.()) ?? true
const { chromeExtension: end = {} } = run ?? {}
let hasExplanationFailed = false
if (process.env.EXPLAIN) {
  try {
    const { content } = await read(end.historyUri)
    const { citableEvents } = JSON.parse(content)
    await tool('codebook_explain_node_history', {
      studyId: run.studyId,
      expectedRevision: 0,
      content: {
        question: scenario.name,
        title: scenario.name,
        summary: `${scenario.name}, step by step.`,
        participants: [
          { id: 'surface', label: 'Popup' },
          { id: 'worker', label: 'Service worker' },
        ],
        steps: citableEvents.map(
          ({ type, sequence, context, sourceHash }, index) => ({
            id: `s${index + 1}`,
            from: 'surface',
            to: context === 'service-worker' ? 'worker' : 'surface',
            label: `Step ${index + 1}`,
            explanation: `What stood here: ${type}.`,
            evidence: 'observed',
            reference: { type, sequence, context, sourceHash },
          }),
        ),
      },
    })
    console.log('explanation saved')
  } catch (error) {
    hasExplanationFailed = true
    console.log('explain:', error.message.slice(0, 900))
  }
}
const { observed, stopsNotReached, stopsMissed, interventions, failure } = end
const sent = end.requests?.map(({ operation, requests }) => [
  operation,
  ...requests.map(inShort),
])
console.log(
  at(),
  'END',
  JSON.stringify({
    phase: end.phase,
    observed,
    stopsNotReached,
    stopsMissed,
    valueNotes: end.valueNotes,
    sent,
    interventions,
    failure,
    apiServer: end.apiServer,
    cleanup: end.cleanup,
    isLeftAsWritten,
  }).slice(0, 2400),
)
const events = run?.eventsUri
  ? await read(run.eventsUri).catch((error) => error.message)
  : undefined
if (process.env.PRINT)
  for (const { elapsedMs, type, detail } of events?.events ?? [])
    console.log(
      '  ',
      Math.round(elapsedMs),
      type,
      JSON.stringify(detail).slice(0, 220),
    )
mkdirSync(join(homedir(), 'qa/drive'), { recursive: true })
writeFileSync(
  join(homedir(), `qa/drive/${bookId}.json`),
  JSON.stringify({ receipt, pauses, run, events }, null, 1),
)
// `missed` names the stops that were not reached, with the reason. `pauses` of a scenario names each pause it expects: the stop, how many operations had been performed, and what the extension had sent in that operation. `serves` names there which request the server answered. `sent` names what each operation sent, 0 for the opening. `isLeftAsWritten` looks at what the run left behind.
// `notes` names the inputs whose control did not simply hold what was typed or chosen, by the start of their sentence.
// A member that a scenario leaves out is not compared, as what a popup sends that asks its server every second.
const written = scenario.pauses.map((expected, index) =>
  Object.fromEntries(
    Object.keys(expected).map((member) => [member, pauses[index]?.[member]]),
  ),
)
const isAsWritten =
  !hasExplanationFailed &&
  isLeftAsWritten &&
  end.phase === 'completed' &&
  pauses.length === scenario.pauses.length &&
  JSON.stringify(written) === JSON.stringify(scenario.pauses) &&
  (scenario.sent === undefined ||
    JSON.stringify(sent) === JSON.stringify(scenario.sent)) &&
  JSON.stringify(stopsMissed ?? []) === JSON.stringify(scenario.missed ?? []) &&
  (end.valueNotes ?? []).length === (scenario.notes ?? []).length &&
  (scenario.notes ?? []).every((start, index) =>
    end.valueNotes[index].startsWith(start),
  ) &&
  (scenario.after === undefined || observed?.after?.value === scenario.after)
console.log(isAsWritten ? 'AS WRITTEN' : 'NOT AS WRITTEN')
process.exitCode = isAsWritten ? 0 : 1
