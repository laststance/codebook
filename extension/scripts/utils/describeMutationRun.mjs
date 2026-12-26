/** GitHub shows at most ten warnings of one step; the rest are in the job summary. */
const SHOWN_ANNOTATIONS = 10
/** How many survivors the summary lists; more would only repeat the same functions. */
const SHOWN_SURVIVORS = 60
/** How many names a sentence lists before it counts the rest. */
const SHOWN_NAMES = 5
/** The longest piece of code a table cell shows of a change. */
const SHOWN_CODE_LENGTH = 60

/** Writes a piece of code as one short line. @example shortCode("a ||\n b") // => '`a || b`' */
function shortCode(code) {
  const line = code.replaceAll(/\s+/g, ' ').replaceAll('`', "'").trim()
  if (line === '') return '(nothing)'
  return line.length > SHOWN_CODE_LENGTH
    ? `\`${line.slice(0, SHOWN_CODE_LENGTH)}…\``
    : `\`${line}\``
}

/** Escapes a text for a cell of a Markdown table, where a bar would end the cell. @example cellText('`a || b`') // => '`a \\|\\| b`' */
function cellText(text) {
  return text.replaceAll('|', String.raw`\|`)
}

/** Escapes the text of a workflow command: a line end or a `%` would end or change the message. @example commandText('50%\nleft') // => '50%25%0Aleft' */
function commandText(text) {
  return text
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A')
}

/** Writes a change with the code of both sides. Fallow names a longer piece only by its kind (`<condition>`), so its code is read from the source, where the span counts bytes. @example changeOf({ span: [4, 9], change: { from: '<condition>', to: 'true' } }, Buffer.from('if (a > b) …')) // => '`a > b` → `true`' */
function changeOf({ span, change: { from, to } }, source) {
  const code =
    source !== undefined && /^<\w+>$/.test(from)
      ? source.subarray(span[0], span[1]).toString('utf8')
      : from
  return `${shortCode(code)} → ${shortCode(to)}`
}

/** Puts the survivors of the most complex functions first, as Fallow ranked them. @example survivorsOf(report).map((mutant) => mutant.rank) // => [3, 8] */
function survivorsOf(report) {
  return report.mutants
    .filter((mutant) => mutant.status === 'survived')
    .toSorted((left, right) => (left.rank ?? 0) - (right.rank ?? 0))
}

/** Names the test files that fail although no change is active, each with the first line of its first error. @example failingTestsOf(report) // => [{ file: 'src/tests/a.test.ts', error: "Error: Cannot find module '…'" }] */
function failingTestsOf(report) {
  const errors = new Map()
  for (const { file, message } of report.baseline_failures) {
    const name = file ?? 'outside every test file'
    if (!errors.has(name))
      errors.set(name, (message ?? 'no error was given').split('\n')[0])
  }
  return [...errors].map(([file, error]) => ({ file, error }))
}

/** Joins the first names of a list and counts the rest. @example firstNames(['a', 'b', 'c'], 2) // => 'a, b and 1 more' */
function firstNames(names, shown = SHOWN_NAMES) {
  const rest = names.length - shown
  return rest > 0
    ? `${names.slice(0, shown).join(', ')} and ${rest} more`
    : names.join(', ')
}

/**
 * Says why a run that decided no change measured nothing, so that it is never taken for a pass.
 *
 * Why: Fallow writes a report also when every test fails without a change, which is how a broken loader or a missing `dist` looks; read as a score, such a report is only one with few changes, and the job stayed green for good.
 * Called by {@link describeMutationRun}.
 * @param report - The report of `fallow mutation --format json`.
 * @param options.testFiles - How many test files were chosen.
 * @param options.hasFallowFailed - Whether Fallow ended with its code for a run that broke.
 * @returns
 * - The cause as a sentence
 * - `undefined` when a test noticed or missed a change, and when working tests loaded the changed code and reach none of the changes: that is what they say of the pull request
 * @example causeOfNothingMeasured(report, { testFiles: 16, hasFallowFailed: true }) // => '16 of the 16 chosen test files fail without any change: src/tests/a.test.ts, …'
 */
function causeOfNothingMeasured(report, { testFiles, hasFallowFailed }) {
  const { killed, timeout, survived } = report.summary.counts
  if (killed + survived > 0) return undefined
  if (testFiles === 0)
    return 'No test file near the changed code may run here: each one is too slow, or starts a browser, a debugger, a compiler or a server.'
  const failing = failingTestsOf(report)
  if (failing.length > 0)
    return `${failing.length} of the ${testFiles} chosen test files fail without any change: ${firstNames(failing.map(({ file }) => file))}. The first error: ${failing[0].error}`
  if (timeout > 0)
    return `Every change that ran (${timeout}) ended at its time limit, which a slow machine reaches as well as an endless loop does.`
  if (report.completion.reasons.includes('time-budget'))
    return 'The time ran out before a change was tried.'
  const changedFiles = report.files.map(({ path }) => path)
  const unloaded = new Set(report.unloaded_paths)
  if (
    changedFiles.length > 0 &&
    changedFiles.every((path) => unloaded.has(path))
  )
    return `The tests that ran loaded no changed file (${firstNames(changedFiles)}). When a test does import one, scripts/utils/mutationLoader.mjs no longer gives it to Fallow.`
  return hasFallowFailed
    ? `Fallow broke off (${report.completion.reasons.join(', ') || 'it gave no reason'}).`
    : undefined
}

/**
 * Says that a run broke off after some changes were decided, so that their share is never taken for a score.
 *
 * Why: one noticed change of 250 reads 100%. Fallow ends with 0 for every run it finished, also one that its time budget or its limit of changes ended, and with another code for one that broke; an interrupted one ends with 130 and may still write its report (measured with 4.0.1).
 * Called by {@link describeMutationRun}.
 * @param report - The report of `fallow mutation --format json`.
 * @param hasFallowFailed - Whether Fallow ended with the code of a run that broke.
 * @returns The sentences; `undefined` for a finished run, and for one that decided nothing ({@link causeOfNothingMeasured}).
 * @example breakOf(report, true) // => 'The run broke off, so it is no pass. Fallow ended early (interrupted): 1 change was decided and 249 did not run.'
 */
function breakOf({ summary, completion }, hasFallowFailed) {
  const { killed, survived, pending } = summary.counts
  const decided = killed + survived
  const { reasons } = completion
  if (decided === 0 || !(hasFallowFailed || reasons.includes('interrupted')))
    return undefined
  return `The run broke off, so it is no pass. Fallow ended early (${reasons.join(', ') || 'it gave no reason'}): ${decided} ${decided === 1 ? 'change was' : 'changes were'} decided and ${pending} did not run.`
}

/**
 * Decides whether a run's score may fail the job.
 *
 * Why: the score repeats while the same changes run against the same tests. A run that its time ended ran the cheapest changes of that machine, and a few changes move the score by many points, so neither is held against the limit. A change that ended at its time limit counts on neither side: a slow machine reaches that limit as well as an endless loop does, so with it the verdict could change from one machine to the next.
 * Called by {@link describeMutationRun}.
 * @param report - The report of `fallow mutation --format json`.
 * @param options.minScore - The lowest score in percent that passes; `undefined` gates nothing.
 * @param options.fewestMutants - The fewest decided changes a score counts from.
 * @returns `{ passed, score, reason }`: whether the job passes, the share of noticed changes in percent (`undefined` without one that was decided), and the sentence that says why.
 * @example
 * judgeScore({ summary: { counts: { killed: 71, timeout: 3, survived: 29 } }, completion: { reasons: [] } }, { minScore: 60, fewestMutants: 50 })
 * // => { passed: true, score: 71, reason: 'The score is at or above the limit of 60%.' }
 */
export function judgeScore(report, { minScore, fewestMutants }) {
  const { killed, survived } = report.summary.counts
  const decided = killed + survived
  const score = decided === 0 ? undefined : (killed / decided) * 100
  if (minScore === undefined)
    return { passed: true, score, reason: 'No limit was given for the score.' }
  if (report.completion.reasons.includes('time-budget'))
    return {
      passed: true,
      score,
      reason:
        'The time ran out before every chosen change ran, so the score depends on this machine and is not held against the limit.',
    }
  if (decided < fewestMutants)
    return {
      passed: true,
      score,
      reason: `Only ${decided} changes were decided, fewer than the ${fewestMutants} a score needs, so it is not held against the limit.`,
    }
  const passed = score >= minScore
  return {
    passed,
    score,
    reason: `The score is ${passed ? 'at or above' : 'below'} the limit of ${minScore}%.`,
  }
}

/** Says how many changes ended at their time limit, which the score leaves out; nothing when none did. @example timeOutSentence(5) // => '5 more ended at their time limit. …' */
function timeOutSentence(timeouts) {
  return timeouts === 0
    ? ''
    : ` ${timeouts} more ended at their time limit. The score leaves them out, because a slow machine reaches that limit as well as an endless loop does.`
}

/** Lists the survivors as a table. @example survivorTable(survivors, sources) // => ['### No test that ran notices these changes (2)', …] */
function survivorTable(survivors, sources) {
  if (survivors.length === 0) return []
  const rest = survivors.length - SHOWN_SURVIVORS
  return [
    `### No test that ran notices these changes (${survivors.length})`,
    '',
    '| Line | Function | Change | Mutant |',
    '| --- | --- | --- | --- |',
    ...survivors
      .slice(0, SHOWN_SURVIVORS)
      .map(
        (mutant) =>
          `| \`${mutant.file}:${mutant.line}\` | ${cellText(shortCode(mutant.function ?? ''))} | ${cellText(changeOf(mutant, sources.get(mutant.file)))} | \`${mutant.mutant_id}\` |`,
      ),
    '',
    ...(rest > 0 ? [`${rest} more are not listed.`, ''] : []),
  ]
}

/** Lists what a run found beside its score: the tests that fail without a change, and the files that tests changed. @example besidesOf({ failing: [], changedPaths: ['extension/a.txt'] }) // => ['### Tests changed these files (1)', …] */
function besidesOf({ failing, changedPaths }) {
  return [
    ...(failing.length === 0
      ? []
      : [
          `### Chosen test files that fail without any change (${failing.length})`,
          '',
          ...failing.map(({ file, error }) => `- \`${file}\`: ${error}`),
          '',
        ]),
    ...(changedPaths.length === 0
      ? []
      : [
          `### Tests changed these files (${changedPaths.length})`,
          '',
          'A change that was tried can make a test write into the checkout. Look at each file before a commit.',
          '',
          ...changedPaths.map((path) => `- \`${path}\``),
          '',
        ]),
  ]
}

/** Writes the warnings beside those on the survivors' lines. @example besidesAnnotations({ failing: [], changedPaths: [] }) // => [] */
function besidesAnnotations({ failing, changedPaths }) {
  return [
    ...(failing.length === 0
      ? []
      : [
          `::warning title=Mutation::${commandText(`${failing.length} chosen test files fail without any change: ${firstNames(failing.map(({ file }) => file))}`)}`,
        ]),
    ...(changedPaths.length === 0
      ? []
      : [
          `::warning title=Mutation::${commandText(`Tests changed files of the checkout: ${firstNames(changedPaths)}`)}`,
        ]),
  ]
}

/**
 * Words a run that measured nothing, which is no pass.
 * Called by {@link describeMutationRun} and {@link describeEmptyPlan}, and by `scripts/run-mutation.mjs` when Fallow wrote no report in time.
 * @param cause - Why nothing was measured, as a sentence.
 * @returns `{ exitCode: 2, summary, annotations }` with one error that names the cause.
 * @example describeNothingMeasured('The time ran out before a change was tried.').summary // => '## Mutation\n\nNothing was measured, so this run is no pass. The time ran out before a change was tried.\n'
 */
export function describeNothingMeasured(cause) {
  return noPassOf(`Nothing was measured, so this run is no pass. ${cause}`)
}

/** Builds the end of a run that is no pass, with one error that says why. @example noPassOf('The run broke off, so it is no pass. …').exitCode // => 2 */
function noPassOf(text) {
  return {
    exitCode: 2,
    summary: `## Mutation\n\n${text}\n`,
    annotations: [`::error title=Mutation::${commandText(text)}`],
  }
}

/** Counts equal words and lists them, the most frequent first. @example countedWords(['a', 'b', 'b']) // => 'b (2), a (1)' */
function countedWords(words, write = (word, count) => `${word} (${count})`) {
  const counts = new Map()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  return [...counts]
    .toSorted((left, right) => right[1] - left[1])
    .map(([word, count]) => write(word, count))
    .join(', ')
}

/**
 * Says why a plan without a planned change cannot be read as "nothing to try".
 * Called by {@link describeEmptyPlan}.
 * @returns The cause as a sentence; `undefined` for a whole plan that lists nothing, or only changes Fallow left out by its own rules.
 * @example causeOfUnreadPlan({ mutants: [{ disposition: 'scheduled' }, { disposition: 'pruned' }] }, false) // => "Fallow's plan holds 2 changes and calls none of them planned: scheduled (1), pruned (1). …"
 */
function causeOfUnreadPlan({ mutants, counts }, hasFallowFailed) {
  if (hasFallowFailed) return 'Fallow broke off while it planned.'
  const reader =
    'Compare the plan of this Fallow version with what scripts/run-mutation.mjs reads.'
  if (!Array.isArray(mutants))
    return `Fallow's plan has no list of changes. ${reader}`
  if (mutants.length === 0 && counts?.total > 0)
    return `Fallow's plan counts ${counts.total} changes and lists none. ${reader}`
  const dispositions = mutants.map(({ disposition }) => String(disposition))
  return dispositions.every((disposition) => disposition === 'pruned')
    ? undefined
    : `Fallow's plan holds ${mutants.length} changes and calls none of them planned: ${countedWords(dispositions)}. ${reader}`
}

/**
 * Words the end of a run whose plan names no change to try, and decides whether that is a pass.
 *
 * Why: a pull request that changes a comment, a type or only code that writes files has nothing to try and must not fail; a plan this script cannot read, after an update of Fallow, looks the same and kept the job green while it measured nothing.
 * Called by `scripts/run-mutation.mjs` after the plan.
 * @param plan - The plan of `fallow mutation --plan --format json`.
 * @param options.hasFallowFailed - Whether Fallow ended with its code for a run that broke.
 * @returns `{ exitCode, summary, annotations }`: 0 when there was nothing to try, with what Fallow left out and why; 2 when the plan cannot be read.
 * @example describeEmptyPlan({ counts: { total: 0 }, mutants: [] }, { hasFallowFailed: false }).exitCode // => 0
 */
export function describeEmptyPlan(plan, { hasFallowFailed }) {
  const cause = causeOfUnreadPlan(plan, hasFallowFailed)
  if (cause !== undefined) return describeNothingMeasured(cause)
  const reasons = plan.mutants.map(
    ({ prune_reason: reason }) => reason ?? 'no reason given',
  )
  const text =
    reasons.length === 0
      ? 'No line of the shipped code changed in a way a test could be tried on.'
      : `No test was tried: Fallow left out all ${reasons.length} changes it could make to the changed lines (${countedWords(reasons, (reason, count) => `${reason}: ${count}`)}).`
  return { exitCode: 0, summary: `## Mutation\n\n${text}\n`, annotations: [] }
}

/**
 * Turns the report of a mutation run into what a reader of the pull request sees and into the exit code of the job.
 *
 * Why: Fallow prints either JSON or one format of a run, and its GitHub summary names no line of a survivor; one report gives the summary, the warnings on the lines and the verdict.
 * Called by `scripts/run-mutation.mjs` after the run.
 * @param report - The report of `fallow mutation --format json`.
 * @param options.minScore - See {@link judgeScore}.
 * @param options.fewestMutants - See {@link judgeScore}.
 * @param options.testFiles - How many test files were chosen to run against the changes.
 * @param options.hasFallowFailed - Whether Fallow ended with its code for a run that broke.
 * @param options.sources - The bytes of the changed files by path, for the code of a change.
 * @returns `{ exitCode, summary, annotations }`: 0 for a pass, 1 for a score below the limit and 2 for a run that measured nothing or broke off; the Markdown for the job summary; and the workflow commands, one for each of the first survivors among them.
 * @example
 * describeMutationRun(report, { minScore: 60, fewestMutants: 50, testFiles: 80, hasFallowFailed: false, sources }).annotations[0]
 * // => '::warning file=extension/src/a.ts,line=3,title=No test notices this change::`>` → `>=` in sizeOf …'
 */
export function describeMutationRun(
  report,
  { minScore, fewestMutants, testFiles, hasFallowFailed, sources },
) {
  const besides = {
    failing: failingTestsOf(report),
    changedPaths: report.worktree.changed_paths,
  }
  const cause = causeOfNothingMeasured(report, { testFiles, hasFallowFailed })
  const brokenOff = breakOf(report, hasFallowFailed)
  if (cause !== undefined || brokenOff !== undefined) {
    const noPass =
      brokenOff === undefined
        ? describeNothingMeasured(cause)
        : noPassOf(brokenOff)
    return {
      ...noPass,
      summary: [noPass.summary, ...besidesOf(besides)].join('\n'),
      annotations: [...noPass.annotations, ...besidesAnnotations(besides)],
    }
  }
  const { counts } = report.summary
  const { passed, score, reason } = judgeScore(report, {
    minScore,
    fewestMutants,
  })
  const survivors = survivorsOf(report)
  const shownScore = score === undefined ? 'none' : `${score.toFixed(1)}%`
  const summary = [
    '## Mutation',
    '',
    `Score ${shownScore}: tests noticed ${counts.killed} of ${counts.killed + counts.survived} small changes to the lines of this pull request.${timeOutSentence(counts.timeout)} ${reason}`,
    '',
    `${testFiles} test files near the changed code were chosen. ${counts.pending} more changes did not run. None of these tests reaches ${counts.no_coverage} others.`,
    '',
    ...besidesOf(besides),
    ...survivorTable(survivors, sources),
  ].join('\n')
  const annotations = survivors
    .slice(0, SHOWN_ANNOTATIONS)
    .map(
      (mutant) =>
        `::warning file=extension/${mutant.file},line=${mutant.line},title=No test notices this change::${commandText(`${changeOf(mutant, sources.get(mutant.file))}${mutant.function ? ` in ${mutant.function}` : ''}: every test that ran still passes.`)}`,
    )
  return {
    exitCode: passed ? 0 : 1,
    summary,
    // GitHub shows the first ten: what the whole run is worth comes before single lines.
    annotations: [...besidesAnnotations(besides), ...annotations],
  }
}
