import { readFile } from 'node:fs/promises'

import type { OneBasedLine } from '../domainTypes'
import type { StudyError } from '../errors'
import type { ReadPhpCodeLines } from '../phpDebugTypes'

import { missingPhpPrerequisite } from './missingPhpPrerequisite'
import { isBladeTemplate, phpBlockOfTemplate } from './phpBlockOfTemplate'
import type { CheckedRustStop } from './planRustTestExecution'
import type { PhpInstallation } from './readPhpInstallation'

/** Builds the profile's refusal of a line, or of a file PHP cannot read. */
type PhpStopRefusal = (
  reason: 'stop-line' | 'syntax-error',
  message: string,
  details: Readonly<Record<string, unknown>>,
) => StudyError

/** What {@link checkPhpStopLines} asks with. */
type PhpLineCheck = {
  installation: PhpInstallation
  environment: Readonly<Record<string, string>>
  readCodeLines: ReadPhpCodeLines
  signal: AbortSignal
  refuse: PhpStopRefusal
}

/**
 * Words PHP's own sentence about a file it cannot read as a refusal.
 * Called by {@link checkPhpStopLines} and, for a test's file, by {@link planPhpTestExecution}.
 * @example phpSyntaxError('app/Cart.php', 'unexpected "{" on line 4', refuse).message // => 'PHP cannot read "app/Cart.php": unexpected "{" on line 4. …'
 */
export function phpSyntaxError(
  path: string,
  sentence: string,
  refuse: PhpStopRefusal,
): StudyError {
  return refuse('syntax-error', `PHP cannot read "${path}": ${sentence}.`, {
    path,
  })
}

/** Says at which lines around a stop PHP can pause. Called by {@link checkLinesOfFile}. @example nearestSentence(5, [4, 6]) // => 'The nearest lines where it can are 4 and 6.' */
function nearestSentence(
  line: OneBasedLine,
  codeLines: readonly number[],
): string {
  const before = codeLines.filter((near) => near < line).at(-1)
  const after = codeLines.find((near) => near > line)
  if (before !== undefined && after !== undefined)
    return `The nearest lines where it can are ${before} and ${after}.`
  const only = before ?? after
  return only === undefined
    ? 'It can at no line near it.'
    : `The nearest line where it can is ${only}.`
}

/**
 * Refuses a stop on a line of a Blade template that PHP runs from a compiled copy alone.
 *
 * Why it exists: PHP reads the text around a template's tags as code of its own, so asked for the lines of code it would name every line of the page.
 * Called by {@link checkLinesOfFile} for a Blade template.
 */
async function refuseLinesOfTemplate(
  stops: readonly CheckedRustStop[],
  refuse: PhpStopRefusal,
): Promise<void> {
  const [first] = stops
  if (!first) return
  const block = phpBlockOfTemplate(await readFile(first.realPath, 'utf8'))
  const outside = stops.find(
    ({ line }) => !block || line < block.first || line > block.last,
  )
  if (!outside) return
  const { index, line, citedPath } = outside
  throw refuse(
    'stop-line',
    `Stop ${index} cannot pause: "${citedPath}" is a Blade template, and PHP runs a compiled copy of its line ${line}. ${
      block
        ? `Only the PHP it begins with (lines ${block.first} to ${block.last}), such as the class of a component, runs as it stands there.`
        : 'Declare a stop in the controller, the component class or the model that the page uses.'
    }`,
    { path: citedPath, line, stopIndex: index },
  )
}

/** Asks PHP about the stops of one file, and refuses the first one at whose line it cannot pause. Called by {@link checkPhpStopLines}. */
async function checkLinesOfFile(
  stops: readonly CheckedRustStop[],
  { installation, environment, readCodeLines, signal, refuse }: PhpLineCheck,
): Promise<void> {
  const [first] = stops
  if (!first) return
  if (isBladeTemplate(first.realPath))
    await refuseLinesOfTemplate(stops, refuse)
  const { php, version, xdebug, opcacheFile, readingSettings } = installation
  const read = await readCodeLines(
    {
      php,
      environment,
      xdebugFile: xdebug.file,
      ...(opcacheFile === undefined ? {} : { opcacheFile }),
      readingSettings,
    },
    { realPath: first.realPath, lines: stops.map(({ line }) => line) },
    signal,
  ).catch((error: unknown) => {
    signal.throwIfAborted()
    throw missingPhpPrerequisite(
      `PHP ${version} (${php}) did not say which lines of a known file hold code, so Codebook cannot check the stops.`,
      error,
    )
  })
  if ('syntaxError' in read)
    throw phpSyntaxError(first.citedPath, read.syntaxError, refuse)
  const codeLines = [...read.codeLines].sort((left, right) => left - right)
  for (const { index, line, citedPath } of stops)
    if (!codeLines.includes(line))
      throw refuse(
        'stop-line',
        `Stop ${index} cannot pause: PHP cannot pause at the start of "${citedPath}" line ${line}. ${nearestSentence(line, codeLines)}`,
        { path: citedPath, line, stopIndex: index },
      )
}

/**
 * Checks that PHP can pause on the line of every stop, one question for each file.
 *
 * Why it exists: a breakpoint on a line without code would silently pause on another one or never, and only PHP knows which lines hold code.
 * Called by {@link planPhpTestExecution} and {@link planLaravelRun} before the learner is asked.
 * @param stops - The stops with the real paths of their files.
 * @param check - The PHP that is asked, how, and the profile's refusal.
 * @throws What `check.refuse` builds for a line without code (`stop-line`) and for a file PHP cannot read (`syntax-error`); `PREREQUISITE_MISSING` for a PHP that does not say.
 * @example await checkPhpStopLines(stops, { installation, environment, readCodeLines, signal, refuse: laravelRefusal })
 */
export async function checkPhpStopLines(
  stops: readonly CheckedRustStop[],
  check: PhpLineCheck,
): Promise<void> {
  for (const realPath of new Set(stops.map((stop) => stop.realPath)))
    await checkLinesOfFile(
      stops.filter((stop) => stop.realPath === realPath),
      check,
    )
}
