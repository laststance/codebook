/** GitHub shows at most ten warnings of one step; the rest are in the job summary. */
const SHOWN_ANNOTATIONS = 10
/** How many survivors the summary lists; more would only repeat the same functions. */
const SHOWN_SURVIVORS = 60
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

/**
 * Decides whether a run's score may fail the job.
 *
 * Why: the score repeats while the same changes run against the same tests. A run that its time ended ran the cheapest changes of that machine, and a few changes move the score by many points, so neither is held against the limit.
 * Called by {@link describeMutationRun}.
 * @param report - The report of `fallow mutation --format json`.
 * @param options.minScore - The lowest score in percent that passes; `undefined` gates nothing.
 * @param options.fewestMutants - The fewest decided changes a score counts from.
 * @returns `{ passed, reason }`: whether the job passes, and the sentence that says why.
 * @example
 * judgeScore({ summary: { score: 0.71, counts: { killed: 71, timeout: 0, survived: 29 } }, completion: { reasons: [] } }, { minScore: 60, fewestMutants: 50 })
 * // => { passed: true, reason: 'The score is at or above the limit of 60%.' }
 */
export function judgeScore(report, { minScore, fewestMutants }) {
  const { killed, timeout, survived } = report.summary.counts
  const decided = killed + timeout + survived
  if (minScore === undefined)
    return { passed: true, reason: 'No limit was given for the score.' }
  if (report.completion.reasons.includes('time-budget'))
    return {
      passed: true,
      reason:
        'The time ran out before every chosen change ran, so the score depends on this machine and is not held against the limit.',
    }
  if (decided < fewestMutants)
    return {
      passed: true,
      reason: `Only ${decided} changes ran, fewer than the ${fewestMutants} a score needs, so it is not held against the limit.`,
    }
  const passed = report.summary.score * 100 >= minScore
  return {
    passed,
    reason: `The score is ${passed ? 'at or above' : 'below'} the limit of ${minScore}%.`,
  }
}

/**
 * Turns the report of a mutation run into what a reader of the pull request sees and into the verdict of the job.
 *
 * Why: Fallow prints either JSON or one format of a run, and its GitHub summary names no line of a survivor; one report gives the summary, the warnings on the lines and the verdict.
 * Called by `scripts/run-mutation.mjs` after the run.
 * @param report - The report of `fallow mutation --format json`.
 * @param options.minScore - See {@link judgeScore}.
 * @param options.fewestMutants - See {@link judgeScore}.
 * @param options.testFiles - How many test files ran against the changes.
 * @param options.sources - The bytes of the changed files by path, for the code of a change.
 * @returns `{ passed, summary, annotations }`: the verdict, the Markdown for the job summary, and one workflow command for each of the first survivors.
 * @example
 * describeMutationRun(report, { minScore: 60, fewestMutants: 50, testFiles: 80, sources }).annotations[0]
 * // => '::warning file=extension/src/a.ts,line=3,title=No test notices this change::`>` → `>=` in sizeOf …'
 */
export function describeMutationRun(
  report,
  { minScore, fewestMutants, testFiles, sources },
) {
  const { counts, score } = report.summary
  const { passed, reason } = judgeScore(report, { minScore, fewestMutants })
  const survivors = survivorsOf(report)
  const shownScore = score === null ? 'none' : `${(score * 100).toFixed(1)}%`
  const rows = survivors
    .slice(0, SHOWN_SURVIVORS)
    .map(
      (mutant) =>
        `| \`${mutant.file}:${mutant.line}\` | ${cellText(shortCode(mutant.function ?? ''))} | ${cellText(changeOf(mutant, sources.get(mutant.file)))} | \`${mutant.mutant_id}\` |`,
    )
  const summary = [
    '## Mutation',
    '',
    `Score ${shownScore}: tests noticed ${counts.killed + counts.timeout} of ${counts.killed + counts.timeout + counts.survived} small changes to the lines of this pull request. ${reason}`,
    '',
    `${testFiles} test files near the changed code ran. ${counts.pending} more changes did not run, and none of these tests reaches ${counts.no_coverage}.`,
    '',
    ...(rows.length === 0
      ? []
      : [
          `### No test that ran notices these changes (${survivors.length})`,
          '',
          '| Line | Function | Change | Mutant |',
          '| --- | --- | --- | --- |',
          ...rows,
          '',
          ...(survivors.length > SHOWN_SURVIVORS
            ? [`${survivors.length - SHOWN_SURVIVORS} more are not listed.`, '']
            : []),
        ]),
  ].join('\n')
  const annotations = survivors
    .slice(0, SHOWN_ANNOTATIONS)
    .map(
      (mutant) =>
        `::warning file=extension/${mutant.file},line=${mutant.line},title=No test notices this change::${commandText(`${changeOf(mutant, sources.get(mutant.file))}${mutant.function ? ` in ${mutant.function}` : ''}: every test that ran still passes.`)}`,
    )
  return { passed, summary, annotations }
}
