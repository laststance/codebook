import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
  REPOSITORY_INSPECTION_SEGMENT_LIMIT,
  SWIFT_PACKAGE_TEST_NAME_LIMIT_CHARS,
  SWIFT_TEST_NAME_LIMIT_CHARS,
  SWIFT_TEST_NAME_SEARCH_LINES,
} from './constants'
import { lldbStopInspectionsSchema } from './lldbStopInspectionsSchema'
import { nodePackageFolderSchema } from './nodeLaunchSchemas'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { addConfigurationSizeIssue } from './utils/addConfigurationSizeIssue'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** A repository path the declaration names: never one a program could read as an option. */
const plainPathSchema = repositoryPathSchema.refine(
  (path) => !path.startsWith('-'),
  'The path cannot begin with "-".',
)

const swiftSourcePathSchema = plainPathSchema.refine(
  (path) => path.endsWith('.swift'),
  'Select a Swift source file ending with ".swift".',
)

const swiftStopSchema = repositorySourceStopSchema.extend({
  path: swiftSourcePathSchema,
})

/** What a chat reads about the inspections of a Swift stop, in the `codebook://help/swift-test` schema. */
const SWIFT_INSPECTIONS_DESCRIPTION =
  "Every stop needs at least one inspection with mode \"value\" and required true, of a value the paused function holds in its locals or arguments; type inspections may be added beside it, and a stop cannot consist of type inspections only. A required value is read when the debugger pauses, before the stop's line runs, so a value that the stop's own line declares does not exist there yet; require one that exists before that line, or declare the stop on a later line. A number, a `String`, a `Bool`, an enum case without a payload, an optional of one of these, or a stored property (as `config.name`) reads as its value; a struct or a class reads as its type and an array or dictionary as its count, so require one of its properties or elements instead. A path is a name or up to four names joined by dots, read from the debugger's lists and never evaluated: `self.count`, an array element `rows.[0]`, a tuple field `pair.0`. The payload of an optional is read without `some`: `link.owner`. A computed property and a method call have no value there."

/** A Swift identifier, a tuple position or an element position, joined by dots; the first is an identifier. */
const SWIFT_INSPECTION_PATH_PATTERN =
  /^[\p{L}_][\p{L}\p{M}\p{N}_]*(?:\.(?:[\p{L}_][\p{L}\p{M}\p{N}_]*|\d+|\[\d+\]))*$/u

/** The path of a value a Swift stop reads; {@link inspectRustVariables} finds each name in the lists of variables the debugger reports, so nothing of it is evaluated. */
const swiftInspectionPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_INSPECTION_PATH_LIMIT_CHARS)
  .refine(
    (path) =>
      SWIFT_INSPECTION_PATH_PATTERN.test(path) &&
      path.split('.').length <= REPOSITORY_INSPECTION_SEGMENT_LIMIT,
    `Use up to ${REPOSITORY_INSPECTION_SEGMENT_LIMIT} names joined by dots, for example \`order.customer\`, \`pair.0\` or \`rows.[0]\`.`,
  )

/** The inspections of one Swift stop, with {@link SWIFT_INSPECTIONS_DESCRIPTION}. */
const swiftStopInspectionsSchema = lldbStopInspectionsSchema(
  swiftInspectionPathSchema,
  SWIFT_INSPECTIONS_DESCRIPTION,
)

const swiftAdditionalStopSchema = nodeTestStopSchema.extend({
  path: swiftSourcePathSchema,
  inspections: swiftStopInspectionsSchema,
})

/** The stops of a Swift declaration, whichever way its test is built. */
const swiftStopFields = {
  source: swiftStopSchema,
  inspections: swiftStopInspectionsSchema,
  additionalStops: z
    .array(swiftAdditionalStopSchema)
    .max(CONFIGURED_OBSERVATION_LIMIT - 1)
    .optional(),
}

/** Adds the rules that a stop asks for a value and that the declaration stays within its size. */
function addSwiftTestIssues(
  configuration: Parameters<typeof addStopInspectionIssues>[0],
  context: z.RefinementCtx,
): void {
  addStopInspectionIssues(configuration, context)
  addConfigurationSizeIssue(configuration, context, 'Swift test')
}

/** A name on one line, with no space around it. */
function isPlainLine(name: string): boolean {
  return name.trim() === name && !/[\p{Cc}]/u.test(name)
}

/** The start of a test's name as `swift test list` prints it: the test target's module, a dot, and more. */
const SWIFT_PACKAGE_TEST_NAME_PATTERN = /^[\p{L}_][\p{L}\p{M}\p{N}_]*\../u

/** The name `swift test list` gives a package's test. */
export const swiftPackageTestNameSchema = z
  .string()
  .max(SWIFT_PACKAGE_TEST_NAME_LIMIT_CHARS)
  .refine(
    (name) => isPlainLine(name) && SWIFT_PACKAGE_TEST_NAME_PATTERN.test(name),
    'Use the whole name as `swift test list` prints it, for example `PriceTests.DiscountTests/testCutsPrice` (XCTest) or `PriceTests.DiscountSuite/cutsPrice()` (Swift Testing).',
  )

/** The text that names a test of a program that holds its own tests. */
export const swiftCommandTestNameSchema = z
  .string()
  .min(1)
  .max(SWIFT_TEST_NAME_LIMIT_CHARS)
  .refine(
    isPlainLine,
    'Use the text as the source writes it, on one line and with no space around it.',
  )

/** One test of a Swift package. */
const swiftPackageConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('swift-package')
      .describe(
        'A test of a Swift package (a folder with a `Package.swift`), written with XCTest or Swift Testing: what `swift test --filter` runs.',
      ),
    book: repositoryBookSelectionSchema,
    packageRoot: nodePackageFolderSchema.describe(
      'Repository-relative folder that holds the `Package.swift`: "." for the root of the repository, or a folder such as "packages/pricing".',
    ),
    testName: swiftPackageTestNameSchema.describe(
      "The test's whole name, as `swift test list` prints it: `<test target>.<class>/<method>` for XCTest (`PriceTests.DiscountTests/testCutsPrice`), `<test target>.<suite>/<function>(<labels>)` for Swift Testing (`PriceTests.DiscountSuite/cutsPrice()`, `PriceTests.cutsPrice(percent:)` for a function outside a suite). A `-` in the target's name reads `_`. Write it from the source; you need not run the command. A name the package does not have ends the run after its build, with the closest names in the error.",
    ),
    ...swiftStopFields,
  })
  .superRefine(addSwiftTestIssues)

/** One test of a program that holds its own tests and that a command of the project builds. */
const swiftCommandConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('swiftc-command')
      .describe(
        'A test of a program that holds its own tests: an executable file of the repository calls bare `swiftc` once and then starts the program it built. For a package use "swift-package". Xcode projects without a `Package.swift` are not supported in this version.',
      ),
    book: repositoryBookSelectionSchema,
    command: plainPathSchema.describe(
      "Repository-relative path of the project's own executable file that builds and runs the tests, for example `scripts/run-tests`. Codebook starts it without arguments, in the repository's root, after the learner confirmed.",
    ),
    testFile: swiftSourcePathSchema.describe(
      'Repository-relative `.swift` file that holds the test.',
    ),
    testHash: repositoryHashSchema,
    testName: swiftCommandTestNameSchema.describe(
      `The text that names the test in \`testFile\`, copied from where the test that holds \`testLine\` begins, at most ${SWIFT_TEST_NAME_SEARCH_LINES} lines above it: the name of its function (\`testRoundsUp\`), or an id the test passes to its runner. A name of another test is refused, and so is a mention (in a comment or a title) of a name that another test has. The result quotes the output lines that hold it, so a name the program prints is the best choice.`,
    ),
    testLine: z
      .number()
      .int()
      .positive()
      .describe(
        "The line of the first statement inside the test's body (its closure or function), not the line that opens it. The run waits for the program to reach it, and shows a declared stop only where that body is on the stopped thread's own stack.",
      ),
    ...swiftStopFields,
  })
  .superRefine(addSwiftTestIssues)

/**
 * Bounds a run of one Swift test (`profile: "swift-test"`) before the learner is asked, anything is compiled or `codebook-lldb` launches.
 *
 * Why it exists: the project decides how its tests are built, so the declaration names the package or the project's command and the test, and never a compiler flag. `adapter` tells the two ways apart: a package's tests have names of their own, while a program that holds its own tests has no common way to choose one, so there the first statement of the test's body names it.
 * Called by `StudyService` when starting a `swift-test` run and by {@link OwnedSwiftTestRun}'s planners.
 *
 * @example
 * ```ts
 * swiftTestConfigSchema.parse({
 *   version: 1,
 *   adapter: 'swift-package',
 *   book,
 *   packageRoot: '.',
 *   testName: 'PriceTests.DiscountTests/testCutsPrice',
 *   source,
 *   inspections,
 * })
 * ```
 */
export const swiftTestConfigSchema = z.discriminatedUnion('adapter', [
  swiftPackageConfigSchema,
  swiftCommandConfigSchema,
])

/** A parsed `swift-test` declaration. */
export type SwiftTestConfiguration = z.infer<typeof swiftTestConfigSchema>
/** The declaration of a package's test. */
export type SwiftPackageConfiguration = z.infer<typeof swiftPackageConfigSchema>
/** The declaration of a test that a command of the project builds. */
export type SwiftCommandConfiguration = z.infer<typeof swiftCommandConfigSchema>
