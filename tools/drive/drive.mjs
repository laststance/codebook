/**
 * Drives the installed extension through its public MCP endpoint with a written configuration, where a chat would write one.
 *
 *   node drive.mjs <scenario.mjs> [Code|Cursor|Devin]      in the folder of the application, which the editor has open
 *
 * tools/drive/run.sh starts it in the QA machine. It publishes an article with an anchor for each stop, starts the run, sends each
 * operation, continues each pause and prints what each pause saw. Every wait has a limit. It checks the product's mechanism on an
 * application made for it: neither a trial of a real project nor of what a chat does.
 * PRINT=1 prints the configuration, HOLD_MS=<ms> waits at each pause, EXPLAIN=1 explains each pause and saves a summary.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { connect, hashOf, keyOf, lineOf, publishArticle } from './client.mjs'

const [, , scenarioPath, editor = 'Code'] = process.argv
const scenario = (await import(resolve(scenarioPath))).default
const { tool, read, instanceId } = await connect(editor)
const stops = scenario.stops.map((s, index) => ({
  ...s,
  ...lineOf(s.path, s.at),
  anchorIndex: index,
}))
const { bookId, revision } = await publishArticle(
  { tool, instanceId },
  scenario.name,
  stops,
)
const [first, ...rest] = stops
const source = (s) => ({
  path: s.path,
  hash: hashOf(s.path),
  line: s.line,
  column: s.column,
})
const inspections = (s) =>
  s.see.map((path, i) => ({ path, mode: 'value', required: i === 0 }))
const configuration = {
  version: 3,
  adapter: scenario.adapter ?? 'next-dev-webpack',
  book: { bookId, revision, nodeId: 'path', anchorIndex: 0 },
  source: source(first),
  participant: first.in,
  afterOperation: first.after,
  ...(first.page ? { page: first.page } : {}),
  ...(first.runsIn ? { runsIn: first.runsIn } : {}),
  before: scenario.before,
  after: scenario.afterAll,
  operations: scenario.operations,
  inspections: inspections(first),
  additionalStops: rest.map((s) => ({
    participant: s.in,
    source: source(s),
    anchorIndex: s.anchorIndex,
    inspections: inspections(s),
    afterOperation: s.after,
    ...(s.page ? { page: s.page } : {}),
    ...(s.runsIn ? { runsIn: s.runsIn } : {}),
  })),
  entryPath: scenario.entryPath,
  ...(scenario.extra ?? {}),
}
if (process.env.PRINT) console.log(JSON.stringify(configuration, null, 1))
// The site that the path leads over stands for this run alone.
const endOtherSite = scenario.otherSite
  ? await (await import('./scenarios/shared/other-site.mjs')).serveOtherSite()
  : undefined
const started = Date.now(),
  at = () => `${((Date.now() - started) / 1000).toFixed(1)}s`
const receipt = await tool('codebook_start', {
  instanceId,
  profile: 'repository-browser',
  key: keyOf('run'),
  configuration,
})
const { runId, runUri } = receipt
console.log(at(), 'started', runId)
const out = { scenario: scenario.name, pauses: [], states: [] }
let hasExplanationFailed = false
let sent = 0,
  last,
  quiet = 0
const LIMIT = 240_000
try {
  while (Date.now() - started < LIMIT) {
    const t1 = Date.now()
    const run = await read(runUri, 20)
    if (run.message && run.message !== out.told?.at(-1)) {
      console.log(at(), 'SAYS', run.message, run.waitedSeconds ?? '')
      out.told = [...(out.told ?? []), run.message]
    }
    if (Date.now() - t1 > 3000)
      console.log('   read took', Date.now() - t1, 'ms', run.state)
    const actions = JSON.stringify(run.nextActions ?? [])
    if (run.state !== last) {
      console.log(at(), run.state, actions.slice(0, 160))
      last = run.state
      out.states.push([at(), run.state])
    }
    const paused = ['browser', 'server']
      .map((p) => run.participants?.[p])
      .find((p) => p?.continueArguments)
    if (paused) {
      const uri =
        paused.inspectionUri ??
        run.inspectionUri ??
        paused.snapshotUri ??
        run.currentPause?.inspectionUri
      const snapshot = uri ? await read(uri) : paused
      const { page, values, execution, attribution } =
        snapshot.snapshot ?? snapshot
      const place = `${snapshot.citation?.path ?? snapshot.source?.path ?? snapshot.anchor?.path ?? ''}:${snapshot.source?.line ?? ''}`
      console.log(
        at(),
        'PAUSE',
        place,
        JSON.stringify({ page, execution, attribution, values }),
      )
      out.pauses.push({ at: at(), place, page, execution, attribution, values })
      if (process.env.HOLD_MS)
        await new Promise((r) => setTimeout(r, Number(process.env.HOLD_MS)))
      if (process.env.EXPLAIN) {
        const cite = {
          snapshotUri: paused.snapshotUri,
          sourceHash: snapshot.source?.hash ?? snapshot.source?.typescriptHash,
        }
        const stop =
          stops.find(
            (s) =>
              s.path === (snapshot.source?.path ?? s.path) &&
              Math.abs(s.line - (snapshot.source?.line ?? 0)) <= (s.more ?? 0),
          ) ?? stops[out.pauses.length - 1]
        out.cites ??= []
        out.cites.push({ ...cite, stop, page })
        try {
          await tool('codebook_explain', {
            instanceId,
            runId,
            key: keyOf('explain'),
            ...cite,
            valuePaths: Object.keys(values ?? {}),
            interpretation: `${stop.path} runs here on ${page?.path ?? page?.route}. The value ${Object.keys(values ?? {})[0]} decides what comes next.`,
          })
        } catch (e) {
          hasExplanationFailed = true
          console.log('explain:', e.message.slice(0, 700))
        }
      }
      const t0 = Date.now()
      await tool('codebook_continue', {
        ...paused.continueArguments,
        instanceId,
        runId,
      })
      console.log('   continue answered after', Date.now() - t0, 'ms')
      quiet = 0
      continue
    }
    // Refused unsent: a chat would correct the selector, and the same one is refused again.
    if (run.operationRefused) {
      console.log(at(), 'REFUSED', JSON.stringify(run.operationRefused))
      out.refused = run.operationRefused
      break
    }
    if (/repository-operation/.test(actions) && run.state === 'ready') {
      sent++
      await tool('codebook_action', {
        instanceId,
        runId,
        key: keyOf('operation'),
        action: 'repository-operation',
      })
      console.log(at(), 'operation', sent, scenario.operations[sent - 1]?.title)
      continue
    }
    if (/failed|completed|stopped|demonstrated|cancelled/.test(run.state)) {
      out.final = run
      break
    }
    if (++quiet > 12) {
      console.log('no news', JSON.stringify(run).slice(0, 1500))
      break
    }
  }
} catch (e) {
  console.log(at(), 'CLIENT ERROR', e.message)
}
if (process.env.EXPLAIN && out.cites?.length) {
  try {
    await tool('codebook_stop', { instanceId, runId })
  } catch {}
  let ended = await read(runUri)
  for (
    let i = 0;
    i < 20 && /pending/.test(ended.finalOutcome ?? 'pending');
    i++
  ) {
    await new Promise((r) => setTimeout(r, 500))
    ended = await read(runUri)
  }
  const names = [
    ...new Set(
      out.cites.map((c) => c.stop.path.split('/').at(-1).replace(/\W/g, '-')),
    ),
  ]
  const id = (c) => c.stop.path.split('/').at(-1).replace(/\W/g, '-')
  const steps = out.cites.map((c, i) => ({
    id: `s${i + 1}`,
    from: id(out.cites[Math.max(0, i - 1)]),
    to: id(c),
    label: `${c.stop.at.slice(0, 40)}`,
    explanation: `Step ${i + 1}: ${c.stop.path} on ${c.page?.path ?? c.page?.route}.`,
    evidence: 'observed',
    reference: { snapshotUri: c.snapshotUri, sourceHash: c.sourceHash },
  }))
  const lastCite = out.cites.at(-1)
  try {
    await tool('codebook_explain', {
      instanceId,
      runId,
      key: 'summary',
      snapshotUri: lastCite.snapshotUri,
      sourceHash: lastCite.sourceHash,
      valuePaths: Object.keys(out.pauses.at(-1).values),
      interpretation: 'The whole way.',
      learningSummary: {
        question: scenario.name,
        title: scenario.name,
        summary: scenario.name,
        participants: names.map((n) => ({ id: n, label: n })),
        steps,
      },
      ...(scenario.explainers
        ? { explainers: scenario.explainers(out.cites) }
        : {}),
    })
    console.log('summary saved')
  } catch (e) {
    hasExplanationFailed = true
    console.log('summary:', e.message.slice(0, 1500))
  }
}
try {
  await tool('codebook_stop', { instanceId, runId })
} catch (e) {
  console.log('stop:', e.message.slice(0, 200))
}
// The outcome of a completed run stands only after its application has ended.
let final = await read(runUri)
for (
  let i = 0;
  i < 60 && /^pending/.test(final.finalOutcome ?? 'pending');
  i++
) {
  await new Promise((r) => setTimeout(r, 500))
  final = await read(runUri)
}
console.log(
  at(),
  'END',
  final.state,
  JSON.stringify(
    {
      outcome: final.finalOutcome,
      study: final.studyOutcome,
      failures: final.failures ?? final.failure,
      reason: final.terminalReason,
      nextBundler: final.nextBundler,
      notReached: final.stopsNotReached?.map((s) => s.reason),
      operations: final.operations?.map((o) => [
        o.state,
        o.page,
        ...(o.redirects ?? []).map((r) => `${r.status} ${r.from} -> ${r.to}`),
      ]),
    },
    null,
    1,
  ),
)
endOtherSite?.()
mkdirSync(join(homedir(), 'qa/drive'), { recursive: true })
writeFileSync(
  join(homedir(), `qa/drive/${bookId}.json`),
  JSON.stringify({ ...out, final }, null, 1),
)
// What the run says in the end, beside its values and source: why it stopped, which stops it did not reach, and the operation that it refused unsent.
const reasons = JSON.stringify([
  final.terminalReason,
  final.failure,
  final.failures,
  final.stopsNotReached?.map(({ reason }) => reason),
  out.refused,
])
// `outcome` names another end than a demonstrated one, for a path on which pictures are missing on purpose.
// A scenario names in `pauses` how often it pauses when not every stop is reached, and in `endsWith` what the run then says.
// `misses` names how many of its stops the run says it did not reach, and `tells` what it has to say while it waits.
// `sees` names what the first value of each pause has to read, and `traces` what may stand nowhere in what the run tells.
const isSeenAsWritten =
  scenario.sees === undefined ||
  scenario.sees.every(
    (value, index) =>
      Object.values(out.pauses[index]?.values ?? {})[0] === value,
  )
const traces = (scenario.traces ?? []).filter((trace) =>
  JSON.stringify([out, final]).includes(trace),
)
if (traces.length > 0) console.log('TOLD', traces)
const isToldAsWritten =
  scenario.tells === undefined ||
  (out.told ?? []).some((message) => message.includes(scenario.tells))
// TURBOPACK=1 is a drive of Turbopack: a run that went back to webpack shows nothing of it, unless `bundler` names webpack for a form that Codebook follows there alone (extension/src/utils/formsOnWebpack.ts).
const isBuiltAsWritten =
  !process.env.TURBOPACK ||
  configuration.adapter !== 'next-dev-webpack' ||
  final.nextBundler?.bundler === (scenario.bundler ?? 'turbopack')
if (!isBuiltAsWritten) console.log('OTHER BUNDLER', final.nextBundler)
const isAsWritten =
  isBuiltAsWritten &&
  isSeenAsWritten &&
  isToldAsWritten &&
  (final.stopsNotReached?.length ?? 0) ===
    (scenario.misses ?? final.stopsNotReached?.length ?? 0) &&
  traces.length === 0 &&
  out.pauses.length === (scenario.pauses ?? stops.length) &&
  (scenario.endsWith
    ? reasons.includes(scenario.endsWith)
    : final.finalOutcome === (scenario.outcome ?? 'demonstrated')) &&
  !hasExplanationFailed
console.log(isAsWritten ? 'AS WRITTEN' : 'NOT AS WRITTEN')
process.exitCode = isAsWritten ? 0 : 1
