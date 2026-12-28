import { PHP_REFUSAL_LISTED_NAMES } from '../constants'
import type { StudyError } from '../errors'

import { phpTestRefusal } from './phpTestRefusal'
import type { PestTest } from './readPhpTestFile'

/** What {@link findPestTest} looks in. */
type PestFile = {
  /** As sentences name it. */
  path: string
  tests: readonly PestTest[]
  /** See {@link PestInstallation}. */
  doesNameAllBlocks: boolean
}

/** What Pest writes between the title of a block and what stands in it. */
const ARROW = ' → '

/** Pest writes the titles of blocks between backticks and the lines of its report leave them out, so a name counts with and without them. */
const withoutBackticks = (name: string): string => name.replaceAll('`', '')

/** The name Pest gives a test from its title and the titles of its blocks. */
const nameOf = (blocks: readonly string[], title: string): string =>
  [...blocks.map((block) => `\`${block}\``), title].join(ARROW)

/** Puts Pest's own `it` before a title that `it()` declares. */
const titleOf = (title: string, isIt: boolean): string =>
  isIt ? `it ${title}` : title

/** The names by which a declaration can mean a test that the file writes out, the one Pest gives it first; nothing for one whose name the program puts together. */
function writtenForms(
  { title, isIt, blocks }: PestTest,
  doesNameAllBlocks: boolean,
): [reported: string, ...others: string[]] | undefined {
  const written = blocks.filter((block) => block !== null)
  if (title === null || written.length < blocks.length) return undefined
  const named = titleOf(title, isIt)
  const naming = doesNameAllBlocks ? written : written.slice(-1)
  return [
    nameOf(naming, named),
    nameOf(written, named),
    named,
    // As a reader puts the titles of the file together, without Pest's `it`.
    nameOf(naming, title),
    nameOf(written, title),
    title,
  ]
}

/** The name a declared one stands for when the program puts the title of the test or of a block together: only running the file would tell whether it exists. */
function computedName(
  { title, isIt, blocks }: PestTest,
  { tests, doesNameAllBlocks }: PestFile,
  declared: string,
): string | undefined {
  const naming = doesNameAllBlocks ? blocks : blocks.slice(-1)
  const parts = withoutBackticks(declared).split(ARROW)
  const given = parts.slice(0, naming.length)
  const last = parts.slice(naming.length).join(ARROW)
  // Without a block the name stands as it was declared, with backticks of its own.
  const named = naming.length === 0 ? declared : last
  const rest = isIt ? named.replace(/^it /, '') : named
  const writtenBlocks = tests
    .flatMap((test) => test.blocks)
    .map((block) => block && withoutBackticks(block))
  const doesFit =
    rest !== '' &&
    [...naming, title].every((written, index) =>
      written === null
        ? // What begins with a written block of the file means a test in that block, not one whose title only running the file would tell.
          index === parts.length - 1 || !writtenBlocks.includes(parts[index]!)
        : withoutBackticks(written) === [...given, rest][index],
    )
  return doesFit
    ? nameOf(
        naming.map((block, index) => block ?? given[index] ?? ''),
        titleOf(title ?? rest, isIt),
      )
    : undefined
}

/** The names a declared one stands for among tests whose names the program puts together. One inside blocks that fit is nearer than one outside of any, which every name fits. */
function computedNames(
  computed: readonly PestTest[],
  file: PestFile,
  declared: string,
): string[] {
  const fitting = computed.flatMap((test) => {
    const name = computedName(test, file, declared)
    return name === undefined ? [] : [{ name, depth: test.blocks.length }]
  })
  const deepest = Math.max(...fitting.map(({ depth }) => depth))
  return fitting
    .filter(({ depth }) => depth === deepest)
    .map(({ name }) => name)
}

/** Lists names between quotes, the first {@link PHP_REFUSAL_LISTED_NAMES} of them. */
function quoted(names: readonly string[]): string {
  const more = names.length - PHP_REFUSAL_LISTED_NAMES
  return (
    names
      .slice(0, PHP_REFUSAL_LISTED_NAMES)
      .map((name) => `"${name}"`)
      .join(', ') + (more > 0 ? ` and ${more} more` : '')
  )
}

/** Refuses a name that no test of the file has, with those there are. */
function noSuchTest(
  file: PestFile,
  declared: string,
  reported: readonly string[],
  computedCount: number,
): StudyError {
  const listed =
    reported.length > 0 ? ` Its tests are ${quoted(reported)}.` : ''
  const computed =
    computedCount > 0
      ? ` The program puts ${computedCount === 1 ? 'one name' : `${computedCount} names`} together while it runs: declare such a test as Pest's report names it, behind the titles of its blocks, as in "a block${ARROW}it adds tea".`
      : ''
  return phpTestRefusal(
    'test-name',
    `"${file.path}" declares no Pest test "${declared}".${listed}${computed}`,
    { path: file.path, tests: reported.slice(0, PHP_REFUSAL_LISTED_NAMES) },
  )
}

/**
 * Finds the one test of Pest that a declaration means, by the title a reader sees in the file or by the name Pest reports.
 *
 * Why it exists: Pest names a test by its title behind `it` and the titles of its blocks, and a filter needs exactly that name. A title that stands twice in a file, or not at all, would else run another test or none.
 * Called by {@link planPhpTestExecution}.
 *
 * @param file - The tests the file declares, and how this release of Pest names them.
 * @param declared - `testName` of the declaration.
 * @returns The name as Pest has it: `` `a closed till` → it keeps its money ``.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`test-name`) with the names there are.
 * @example findPestTest({ path: 'tests/TillTest.php', tests: [{ title: 'adds', isIt: true, blocks: [] }], doesNameAllBlocks: true }, 'adds') // => 'it adds'
 */
export function findPestTest(file: PestFile, declared: string): string {
  const { tests, doesNameAllBlocks } = file
  const written = tests
    .map((test) => writtenForms(test, doesNameAllBlocks))
    .filter((forms) => forms !== undefined)
  const plain = withoutBackticks(declared)
  const isDeclared = (form: string): boolean => withoutBackticks(form) === plain
  const reported = [...new Set(written.map(([name]) => name))]
  // The name Pest reports means its own test, also where another one has it for a title.
  const exact = reported.find(isDeclared)
  if (exact !== undefined) return exact
  const meant = written
    .filter((forms) => forms.some(isDeclared))
    .map(([name]) => name)
  const computed = tests.filter(
    (test) => !writtenForms(test, doesNameAllBlocks),
  )
  const found = [
    ...new Set(
      meant.length > 0 ? meant : computedNames(computed, file, declared),
    ),
  ]
  const [first] = found
  if (first === undefined)
    throw noSuchTest(file, declared, reported, computed.length)
  if (found.length > 1)
    throw phpTestRefusal(
      'test-name',
      `"${declared}" can mean several tests of "${file.path}": ${quoted(found)}. Declare one of these names.`,
      { path: file.path, tests: found.slice(0, PHP_REFUSAL_LISTED_NAMES) },
    )
  return first
}
