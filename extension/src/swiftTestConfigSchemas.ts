import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
  REPOSITORY_INSPECTION_SEGMENT_LIMIT,
  SWIFT_TEST_NAME_LIMIT_CHARS,
  SWIFT_TEST_NAME_SEARCH_LINES,
} from './constants'
import { lldbStopInspectionsSchema } from './lldbStopInspectionsSchema'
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

/**
 * Bounds a run of one Swift test (`profile: "swift-test"`, `adapter: "swiftc-command"`) before the learner is asked, anything is compiled or `codebook-lldb` launches.
 *
 * Why it exists: the project's own command decides how its tests are built, so the declaration names that command and the test, and never a compiler flag. The test is named by the first statement of its body: Swift programs that hold their own tests have no common way to choose one.
 * Called by `StudyService` when starting a `swift-test` run and by {@link planSwiftTestExecution}. `adapter` is the switch for other ways to build Swift tests.
 *
 * @example
 * ```ts
 * swiftTestConfigSchema.parse({
 *   version: 1,
 *   adapter: 'swiftc-command',
 *   book,
 *   command: 'scripts/unit-tests',
 *   testFile: 'Tests/PriceTests.swift',
 *   testHash,
 *   testName: 'P7',
 *   testLine: 41,
 *   source,
 *   inspections,
 * })
 * ```
 */
export const swiftTestConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('swiftc-command')
      .describe(
        'How the project builds its Swift tests: "swiftc-command" is an executable file of the repository that calls bare `swiftc` once and then starts the program it built. `swift test` (SwiftPM), XCTest and Xcode projects are not supported in this version.',
      ),
    book: repositoryBookSelectionSchema,
    command: plainPathSchema.describe(
      "Repository-relative path of the project's own executable file that builds and runs the tests, for example `scripts/unit-tests`. Codebook starts it without arguments, in the repository's root, after the learner confirmed.",
    ),
    testFile: swiftSourcePathSchema.describe(
      'Repository-relative `.swift` file that holds the test.',
    ),
    testHash: repositoryHashSchema,
    testName: z
      .string()
      .min(1)
      .max(SWIFT_TEST_NAME_LIMIT_CHARS)
      .refine(
        (name) => name.trim() === name && !/[\p{Cc}]/u.test(name),
        'Use the text as the source writes it, on one line and with no space around it.',
      )
      .describe(
        `The text that names the test in \`testFile\`, copied from where the test that holds \`testLine\` begins, at most ${SWIFT_TEST_NAME_SEARCH_LINES} lines above it: an id the test passes to its runner (\`U12\`), or the name of its function. A name of another test is refused, and so is a mention (in a comment or a title) of a name that another test has. The result quotes the output lines that hold it, so an id the program prints is the best choice.`,
      ),
    testLine: z
      .number()
      .int()
      .positive()
      .describe(
        "The line of the first statement inside the test's body (its closure or function), not the line that opens it. The run waits for the program to reach it, and shows a declared stop only where that body is on the stopped thread's own stack.",
      ),
    source: swiftStopSchema,
    inspections: swiftStopInspectionsSchema,
    additionalStops: z
      .array(swiftAdditionalStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine((configuration, context) => {
    addStopInspectionIssues(configuration, context)
    addConfigurationSizeIssue(configuration, context, 'Swift test')
  })

/** A parsed `swift-test` declaration. */
export type SwiftTestConfiguration = z.infer<typeof swiftTestConfigSchema>
