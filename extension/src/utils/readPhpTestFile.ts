import { z } from 'zod'

import { askPhpCheck, type PhpChecker } from './askPhpCheck'
import { phpTestRefusal } from './phpTestRefusal'

/** A class a test file declares, as its text says it; nothing was loaded. */
export type PhpTestClass = {
  /** With its namespace. */
  name: string
  isAbstract: boolean
  /** Whether it extends another class, without which PHPUnit takes it for no test. */
  hasParent: boolean
  /** The methods written in the class itself. */
  methods: string[]
  /** Whether it can have test methods that stand elsewhere: it uses a trait, or its parent is not PHPUnit's own `TestCase`. */
  mayInheritTests: boolean
}

const pestTestSchema = z.object({
  /** As the file writes it; `null` when the program puts it together, from a variable or a loop. */
  title: z.string().nullable(),
  /** Whether it is declared with `it()`, which Pest puts before the title. */
  isIt: z.boolean(),
  /** The titles of the `describe` blocks around it, the outermost first. */
  blocks: z.array(z.string().nullable()),
})

/** A test a file declares with Pest's functions, as its text says it; nothing was loaded. */
export type PestTest = z.infer<typeof pestTestSchema>

const testFileAnswerSchema = z.union([
  z.object({
    classes: z.array(
      z.object({
        name: z.string(),
        isAbstract: z.boolean(),
        hasParent: z.boolean(),
        methods: z.array(z.string()),
        mayInheritTests: z.boolean(),
      }),
    ),
    pestTests: z.array(pestTestSchema),
  }),
  z.object({ syntaxError: z.string() }),
])

/**
 * Reads which classes and methods, and which tests of Pest, a test file declares, by PHP's own tokenizer.
 *
 * Why it exists: a test that PHPUnit would not find ends as a run without a stop, which says nothing about the reason; here the refusal can list what is there. PHP reads the file as it does before a run and executes none of it.
 * Called by {@link planPhpTestExecution}.
 *
 * @param checker - The PHP of the run.
 * @param file - The file's real path, and how a sentence names it.
 * @returns The classes and the tests of Pest, each in the file's order; or PHP's sentence about a file it cannot parse.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`test-file`) when PHP gives no answer about it.
 * @example await readPhpTestFile(checker, { realPath: '/repo/tests/CartTest.php', path: 'tests/CartTest.php' })
 * // => { classes: [{ name: 'Shop\\Tests\\CartTest', isAbstract: false, hasParent: true, methods: ['testTotal'], mayInheritTests: false }], pestTests: [] }
 */
export async function readPhpTestFile(
  checker: PhpChecker,
  file: { realPath: string; path: string },
): Promise<z.infer<typeof testFileAnswerSchema>> {
  const asked = await askPhpCheck(
    checker,
    { ask: 'test-file', files: [file.realPath] },
    testFileAnswerSchema,
  )
  if ('answer' in asked) return asked.answer
  throw phpTestRefusal(
    'test-file',
    `PHP could not read test file "${file.path}"${asked.failure === 'timeout' ? ' in time' : ''}.`,
    { path: file.path },
  )
}
