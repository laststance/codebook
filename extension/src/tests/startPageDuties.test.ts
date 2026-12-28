import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { readResource } from '../resources'

import { createHarness } from './helpers'

const REFERENCES = join(__dirname, '../../skills/codebook/references')

/** The two references that hold what the learner hears before a run starts; both are read once it has started. */
const RUN_REFERENCES = [
  'browser-and-server-runs.md',
  'test-extension-script-runs.md',
]

/** The start pages below `codebook://help/`. */
const NEXT = 'repository-browser/nextQuickStart'
const VITE = 'repository-browser/viteQuickStart'
const REACT_SCRIPTS = 'repository-browser/reactScriptsQuickStart'
const EXPO = 'repository-browser/expoWebQuickStart'
const STATIC_PAGE = 'repository-browser/staticPageQuickStart'
const EVERY_BROWSER_PAGE = [NEXT, VITE, REACT_SCRIPTS, EXPO, STATIC_PAGE]

/** Every duty the references name for the time before a start, by how its sentence begins there: the start pages it belongs to, and the words that carry it on the page. A sentence that begins alike twice is two duties. */
const DUTIES: readonly {
  reference: string
  pages: readonly string[]
  says: readonly string[]
}[] = [
  {
    reference: 'For a server path behind sign-in, and only when',
    pages: ['node-server'],
    says: [
      'ask which account, its non-secret fields only',
      'never into the chat',
    ],
  },
  {
    reference: 'Before a request that changes data',
    pages: ['node-server'],
    says: [
      'POST, PUT, PATCH or DELETE',
      'its method and path',
      "the repository's configured database",
      'which the chat cannot answer',
    ],
  },
  {
    reference: 'ask the learner one question unless they stated both',
    pages: [NEXT],
    says: [
      'ask one question',
      'unless they stated both',
      'never guess the port',
    ],
  },
  {
    reference: 'Before the start, tell the learner the origin and port',
    pages: [NEXT],
    says: [
      'Then name both',
      'Codebook starts the development server on that port itself',
    ],
  },
  {
    reference:
      "Before `codebook_start`, tell the learner that Codebook starts the API's entry",
    pages: [VITE, EXPO],
    says: [
      "starts the API's entry with node",
      "the repository's own tsx",
      'listens where its own code listens',
      "the repository's configured services",
      'the operations can change its data',
    ],
  },
  {
    reference: 'ask the learner which account (non-secret fields only)',
    pages: EVERY_BROWSER_PAGE,
    says: [
      'ask which account, its non-secret fields only',
      'never into the chat',
    ],
  },
  {
    reference: 'Before `codebook_start`, when that data function',
    pages: [NEXT],
    says: ['executes it at least twice', 'Ask first; the learner decides'],
  },
  {
    reference:
      'Before `codebook_start`, tell the learner which test will be compiled',
    pages: ['rust-test'],
    says: [
      'Which test Cargo will compile and run',
      'a first build can take minutes',
      'the test does whatever its code does',
    ],
  },
  {
    reference: 'Before `codebook_start`, tell the learner which Cargo package',
    pages: ['rust-bin'],
    says: [
      'Which Cargo package, binary, working directory (cwd) and arguments',
      'a first build can take minutes',
      'the editor asks them to confirm',
      'real effects',
    ],
  },
  {
    reference:
      'Before `codebook_start`, tell the learner that the editor will ask them to confirm, and',
    pages: ['swift-test'],
    says: [
      'the editor will ask them to confirm',
      'what then runs with its real effects',
      'the build of the package and this one test',
      'the script up to its build and all tests of the program',
    ],
  },
  {
    reference:
      'Before `codebook_start`, tell the learner what the script changes with these arguments',
    pages: ['bash-script'],
    says: [
      'Which script runs, in which folder and with which arguments',
      'what it changes with them',
      'files, databases and remote services',
      'The editor will ask them to confirm',
      'the chat cannot answer that dialog',
    ],
  },
  {
    reference:
      'Before `codebook_start`, tell the learner which test runs, with all its data sets',
    pages: ['php-test'],
    says: [
      'Which test runs, with all its data sets',
      'what it changes',
      'rows of the database that phpunit.xml and .env.testing name',
      'The editor will ask them to confirm',
      'the chat cannot answer that dialog',
      'If the editor is closed by force, the test may run on, and can end in the middle',
    ],
  },
  {
    reference: 'When the repository holds several Manifest V3 extensions',
    pages: ['chrome-extension'],
    says: ['holds several extensions', 'ask which one, once'],
  },
  {
    reference: 'Before `codebook_start`, tell the learner which extension',
    pages: ['chrome-extension'],
    says: [
      'Which extension and surface will run',
      'which actions you will perform',
      'a fresh one with seeded test data',
      "the learner's own Chrome data",
      'may reach the hosts its manifest declares',
      'With background.service_worker in the manifest: Codebook restarts that worker before the clicks',
      'Startup code of its page and its worker cannot be paused',
      'The run is recorded',
    ],
  },
  {
    reference: 'name every permission',
    pages: ['chrome-extension'],
    says: ['configuration.acknowledgedPermissions', 'tell the learner first'],
  },
  {
    reference: 'Before a start that builds, also tell the learner',
    pages: ['chrome-extension'],
    says: [
      "the project's own build script, or its WXT config, modules and Vite plugins",
    ],
  },
  {
    reference: 'Before `codebook_start`, tell the learner which script',
    pages: ['node-script'],
    says: [
      'which script runs',
      'the editor asks them to confirm one run',
      'does whatever the script does',
      'Name its arguments too, and Bun when loader is bun',
    ],
  },
  {
    reference:
      "before the start, tell the learner the build runs the project's own build scripts, and say",
    pages: ['node-script'],
    says: ["the project's own build scripts", 'asks the learner to confirm it'],
  },
  {
    reference:
      "before the start, tell the learner the build runs the project's own build scripts and to answer",
    pages: [NEXT, VITE, REACT_SCRIPTS, STATIC_PAGE],
    says: ["the project's own build scripts", 'asks the learner to confirm it'],
  },
]

/** Finds the sentences of a reference that name something the learner hears, or is asked, before a run starts. */
function dutiesOf(reference: string): string[] {
  return reference
    .split(/(?<=[.;:])\s+/)
    .filter(
      (sentence) =>
        /\bask the learner (?:which|one question)\b/.test(sentence) ||
        (/\btell the learner\b|\bask the learner\b|\bname every permission\b/.test(
          sentence,
        ) &&
          /\bbefore (?:`codebook_start`|the start|starting|a request that|a start that builds|you pass it)/i.test(
            sentence,
          )),
    )
}

// protects=what the learner must hear before a program runs for real on their machine: the skill reads its references only once the run has started, so each such duty stands on the start page; fails_when=a duty leaves its page, a reference gains one that no page carries, or a page's own sentence loses the fact; no_claim=whether a chat model says it
test('every duty the references name for the time before a start stands on the start page of its kind of run', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const references = await Promise.all(
    RUN_REFERENCES.map((name) => readFile(join(REFERENCES, name), 'utf8')),
  )
  const named = references.flatMap(dutiesOf)

  // Act
  const missing: string[] = []
  for (const { reference, pages, says } of DUTIES)
    for (const page of pages) {
      const resource = await readResource(
        harness.service,
        `codebook://help/${page}`,
      )
      assert.ok('text' in resource)
      const { tellTheLearnerFirst } = JSON.parse(resource.text)
      const spoken = tellTheLearnerFirst.join('\n')
      for (const words of says)
        if (!spoken.includes(words))
          missing.push(`${page} lacks "${words}" (${reference})`)
    }

  // Assert
  assert.deepEqual(missing, [])
  assert.deepEqual(
    named.map(
      (sentence) =>
        DUTIES.find(({ reference }) => sentence.startsWith(reference))
          ?.reference ?? `No start page carries: ${sentence}`,
    ),
    DUTIES.map(({ reference }) => reference),
  )
})

// protects=a learner whose app data a run changes: they are promised a question before the operations only where the editor asks one; fails_when=a browser page promises the confirmation without the setting that turns it off, or to a run without the saved session; no_claim=when the editor asks (the service's own tests)
test('every browser start page says when the editor asks before the operations and when it does not', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  for (const page of EVERY_BROWSER_PAGE) {
    // Act
    const resource = await readResource(
      harness.service,
      `codebook://help/${page}`,
    )
    assert.ok('text' in resource)
    const { tellTheLearnerFirst } = JSON.parse(resource.text)
    // Assert
    assert.ok(
      tellTheLearnerFirst[0].includes(
        'By default the editor asks the learner once to confirm the operations of a run with their saved session; it does not ask when their setting codebook.confirmSavedSessionOperations is off, nor for a run without the saved session.',
      ),
      page,
    )
  }
})
