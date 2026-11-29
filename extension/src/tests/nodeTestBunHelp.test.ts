import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import { readResource } from '../resources'

import { createHarness } from './helpers'

/** The served help's `bunTest` section, as an agent reads it. */
const bunTestSectionSchema = z.object({
  declare: z.string(),
  workingFolder: z.string(),
  prerequisite: z.string(),
  command: z.string(),
  titlePattern: z.string(),
  refusals: z.array(
    z.object({ code: z.string(), when: z.string(), message: z.string() }),
  ),
  results: z.array(z.string()),
  limits: z.array(z.string()),
})

/** Reads the served node-test help's `bunTest` section. */
async function servedBunTestHelp() {
  const harness = await createHarness()
  try {
    const resource = await readResource(
      harness.service,
      'codebook://help/node-test',
    )
    assert.ok('text' in resource)
    const help: unknown = JSON.parse(resource.text)
    return bunTestSectionSchema.parse(
      typeof help === 'object' && help !== null
        ? Reflect.get(help, 'bunTest')
        : undefined,
    )
  } finally {
    await harness.close()
  }
}

// protects=AC 6's bunTest help section and Task 4's declaration rule: an agent learns from codebook://help/node-test when to declare adapter "bun-test" (the test file imports bun:test or the package's test script runs bun test, on API 1.47 or later), where the test runs (the nearest folder with a package.json, which reads bunfig.toml) and how testTitles become one anchored pattern whose double match is rejected after the run; fails_when=the section is missing, names no API, lets the agent expect detection, names another working folder, or hides that a pattern matching two tests runs both; no_claim=that the agent follows it (the native checks)
test('the node-test help’s bunTest section says when to declare bun-test, where the test runs and how its titles match', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.equal(
    section.declare,
    'Declare adapter "bun-test" (API 1.47 or later) when the test file imports bun:test or the package\'s test script runs bun test; a Vitest test keeps adapter "vitest-node". The adapter is declared, never detected: bun test also runs node:test and globals-only files, so a file\'s imports cannot choose it.',
  )
  assert.equal(
    section.workingFolder,
    "The test runs in its working folder: the nearest folder at or above the test file, inside the repository, that holds a package.json (the repository root when none does). That is where the package's own bun test runs and reads bunfig.toml. The run manifest names runner bun-test, workingFolder (repository-relative, . at the root), workingFolderHasBunfig and bunVersion, and not where Bun is installed.",
  )
  assert.equal(
    section.titlePattern,
    'testTitles are the titles as bun test names them: every enclosing describe title, outermost first, then the test title. Codebook joins them with one space, escapes every regular-expression character and anchors the pattern at both ends (^…$), because bun test matches --test-name-pattern against the titles joined by one space. Two tests whose titles join to the same text (they differ only in how they nest) both match one pattern: Bun has no listing, so both run, and the run is rejected after the fact from Bun\'s report ("The title pattern matched <N> tests in <testFile>: <their title paths>; Codebook requires exactly the cited test."), with none of its captures claimable.',
  )
})

// protects=AC 3's refusals as the help states them: each refusal a bun-test start can meet is listed with its code and the exact sentence the run prints (the import mismatch both ways, a missing, older, silent or unreadable Bun, an unbound stop); fails_when=a refusal's sentence in the help differs from the run's, a code is wrong (a missing Bun as NODE_SERVER_SOURCE_REFUSED), or a refusal is missing; no_claim=that the run raises each of them (the run's own tests do)
test('the node-test help’s bunTest refusals carry the codes and sentences the run refuses with', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.deepEqual(
    section.refusals.map(({ code, message }) => ({ code, message })),
    [
      {
        code: 'INVALID_CONFIGURATION',
        message:
          'node-test preparation refused: testFile <testFile> calls require(\'vitest\'), which Bun\'s test runner cannot load (it runs an import of vitest as bun:test, but not a require), but the configuration declares adapter "bun-test". Declare adapter "vitest-node" and start with a new key.',
      },
      {
        code: 'INVALID_CONFIGURATION',
        message:
          'node-test preparation refused: testFile <testFile> imports bun:test, Bun\'s test runner, but the configuration declares adapter "vitest-node". Declare adapter "bun-test" (API 1.47 or later) and start with a new key.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun), so nothing was launched.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is <version>, so nothing was launched.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) <how it failed, for example: did not answer `bun -e` within 5 s>, so nothing was launched.',
      },
      {
        code: 'PREREQUISITE_MISSING',
        message:
          'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the release of the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) could not be read, so nothing was launched.',
      },
      {
        code: 'RUNTIME_FAILED',
        message:
          "Declared stop 1 at src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads, then start the test again with a new key.",
      },
    ],
  )
})

// protects=the limits the help promises for bun-test: no pause in code that runs while the file loads or in modules loaded later, only declared inspections saved, a test's own shorter timeout still failing it during a pause, and the package test script's options unused; fails_when=a limit is missing, so an agent declares a top-level stop, promises the learner the whole scope in the replay, or expects the script's --env-file; no_claim=Bun's behavior itself (the real-Bun tests show the top-level limit)
test('the node-test help’s bunTest limits name load-time code, saved inspections, a test’s own timeout and the script’s options', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.deepEqual(section.limits, [
    'No pause in code that runs while the file loads (module top level, describe callbacks, bunfig.toml preloads): such a stop is never reached and the run ends at the test’s exit. No pause either in a module the test loads later: its stop does not bind and is refused.',
    "Only the declared inspections are saved: Bun shows a paused function's own variables as Closure (<function>) scopes, like an enclosing function's and the module's, so the replay keeps no automatic copy of the stop's scopes.",
    "Codebook raises only Bun's default test timeout (--timeout=600000): a test's own shorter timeout (test(name, fn, { timeout })) still fails that test while it is paused at a stop.",
    "The options of the package's test script (--env-file and others) are not used: Codebook runs its own fixed command and environment; the working folder's bunfig.toml still applies.",
  ])
})

// protects=AC 3's result sentences as the help states them for bun-test: the report must show exactly the cited test, a passing report with a non-zero exit reads failed with that exit code (as for Vitest), and every refusal of Bun's report is quoted with its sentence, beside the early-exit sentence of a stop the test never reached; fails_when=the help promises a pass for a run Bun exited non-zero, omits a refusal the run can end with (the hook failure, another file, a different test), or words one otherwise than the reader prints it; no_claim=the reader's rules themselves (verifyBunTestResult's own tests)
test('the node-test help’s bunTest results quote every refusal of Bun’s report and the exit-code rule', async () => {
  // Arrange / Act
  const section = await servedBunTestHelp()

  // Assert
  assert.deepEqual(section.results, [
    'The result is read from Bun\'s JUnit report, which must show exactly the cited test executed in the cited file; a test that ran and failed reads failed, never passed. An exit code 0 whose report cannot confirm the cited test still fails the run, and a report that shows the cited test passed while Bun exits with another code (a timer error in a beforeAll hook, or another describe block that threw, for example) reads failed with that exit code, as for Vitest. The report\'s refusals: "Bun wrote no test report, so Codebook cannot confirm that the cited test ran." (Bun ended before it wrote one, for example when the test file failed to load), "The title pattern matched no test in <testFile>.", "Bun reported an error between tests while it loaded <testFile> (a describe callback threw), so the cited test did not run.", "The title pattern matched <N> tests in <testFile>: <their title paths>; Codebook requires exactly the cited test.", "Bun ran a different test instead of the cited test: <its title path>.", "Bun reported another test file, <file>, beside the cited one.", "A beforeAll or afterAll hook failed or timed out while Bun ran <testFile>, so Bun reported an unnamed failure for it; Codebook cannot confirm the cited test\'s result.", "Bun wrote an unreadable test report." and "Bun\'s test report is larger than 1 MiB.".',
    'A stop the test never reached ends the run as for Vitest, at the test\'s exit: "Owned Node test exited with code <n> before declared stop <N>. …", followed by the report\'s sentence when the report shows that the cited test did not run alone, otherwise by: On Bun, Codebook arms a declared stop once the test file has loaded, so a line that runs only while a file loads (module top level, describe callbacks, bunfig.toml preloads) is never reached: declare a line the test itself runs.',
  ])
})
