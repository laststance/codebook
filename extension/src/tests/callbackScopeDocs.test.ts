import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { readResource } from '../resources'
import { startServer } from '../server'

import { createHarness } from './helpers'

/** The sentence Issue 429 (Task 1) says before a stop is declared, written out so a change of its words fails here. */
const CALLBACK_SENTENCE =
  "A stop inside a callback (a function passed to map, forEach or then, or an event handler) reads that callback's parameters, the bindings its own body declares and those names of the enclosing functions that the callback's own code uses; an outer name the callback does not use can be unavailable there, so require a name the callback uses, declare the outer value optional (required: false), or declare a stop on a line of the enclosing function for it."

/**
 * Counts how often a sentence occurs in a text, so a test can tell "once" from "twice" and from "missing".
 * @param text - The text read.
 * @param sentence - The sentence counted.
 * @returns The number of non-overlapping occurrences.
 * @example occurrencesOf('a. b. a.', 'a.') // => 2
 */
function occurrencesOf(text: string, sentence: string): number {
  return text.split(sentence).length - 1
}

/**
 * Lists the description of every `inspections` field anywhere in a JSON schema, with the JSON pointer of that field, so a test reads each one the chat reads.
 * @param node - The schema node walked.
 * @param pointer - The JSON pointer of `node`.
 * @returns One entry per `inspections` property that carries a description, in document order.
 * @example inspectionsDescriptionsOf({ properties: { inspections: { description: 'Rule.' } } }, '') // => [{ pointer: '/properties/inspections', description: 'Rule.' }]
 */
function inspectionsDescriptionsOf(
  node: unknown,
  pointer: string,
): Array<{ pointer: string; description: string }> {
  // Only objects and arrays hold further schema nodes.
  if (typeof node !== 'object' || node === null) return []
  return Object.entries(node).flatMap(([key, child]) => {
    const childPointer = `${pointer}/${key}`
    const described = z.object({ description: z.string() }).safeParse(child)
    // An `inspections` property of an object schema is a field the chat fills in.
    const own =
      key === 'inspections' &&
      pointer.endsWith('/properties') &&
      described.success
        ? [{ pointer: childPointer, description: described.data.description }]
        : []
    return [...own, ...inspectionsDescriptionsOf(child, childPointer)]
  })
}

/**
 * Reads the served repository-browser help's `inspections` text as an agent does.
 * @param context - Test context that closes the harness.
 * @returns The `inspections` text of the help.
 * @example await readHelpInspections(context) // => 'Declare unique value:<path> or type:<path> inspections; …'
 */
async function readHelpInspections(context: TestContext): Promise<string> {
  const harness = await createHarness()
  context.after(() => harness.close())
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
  )
  return z
    .object({ inspections: z.string() })
    .parse(JSON.parse('text' in resource ? resource.text : '{}')).inspections
}

// Value: protects=a chat reading the repository-browser help before it declares a stop learning what a stop inside a callback reads, right after the rule for a binding the stop's own line declares (Issue 429, criterion 2); fails_when=the help's inspections text lacks the sentence, says it twice, or moves it away from the self-declared-binding rule; no_claim=how a chat model follows the sentence, which the native check observes
test('the repository-browser help says once, right after the self-declared-binding rule, what a stop inside a callback reads', async (context) => {
  // Arrange
  const inspections = await readHelpInspections(context)

  // Act
  const count = occurrencesOf(inspections, CALLBACK_SENTENCE)

  // Assert
  assert.equal(count, 1)
  assert.equal(
    inspections.includes(
      `when you know the statement spans several lines, declare the stop on a statement after it. ${CALLBACK_SENTENCE} DOM conditions use literals, never patterns`,
    ),
    true,
  )
})

// Value: protects=a chat reading the input schema of codebook_start last before it declares a run learning, at every inspections field of both profiles (first stop and later stops), what a stop inside a callback reads (Issue 429, criterion 2); fails_when=an inspections field's description lacks the sentence or says it twice, or a profile's field is no longer found; no_claim=the wording of the rest of each description, which configuredService's schema tests pin
test('every inspections field of codebook_start describes once what a stop inside a callback reads', async () => {
  // Arrange
  const harness = await createHarness()
  const endpoint = await startServer(harness.service)
  const transport = new StreamableHTTPClientTransport(
    new URL(endpoint.descriptor.url),
    {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    },
  )
  const client = new Client({
    name: 'codebook-callback-scope-test',
    version: '1.0',
  })
  try {
    await client.connect(transport)

    // Act
    const startTool = (await client.listTools()).tools.find(
      (tool) => tool.name === 'codebook_start',
    )
    const counted = inspectionsDescriptionsOf(startTool?.inputSchema, '').map(
      ({ pointer, description }) => [
        pointer,
        occurrencesOf(description, CALLBACK_SENTENCE),
      ],
    )

    // Assert: the three repository-browser variants (next-dev-webpack versions 1 to 3) and the node-test variant, each for its first stop and its later stops.
    assert.deepEqual(counted, [
      ['/properties/configuration/anyOf/0/anyOf/0/properties/inspections', 1],
      [
        '/properties/configuration/anyOf/0/anyOf/0/properties/additionalStops/items/properties/inspections',
        1,
      ],
      ['/properties/configuration/anyOf/0/anyOf/1/properties/inspections', 1],
      [
        '/properties/configuration/anyOf/0/anyOf/1/properties/additionalStops/items/properties/inspections',
        1,
      ],
      ['/properties/configuration/anyOf/0/anyOf/2/properties/inspections', 1],
      [
        '/properties/configuration/anyOf/0/anyOf/2/properties/additionalStops/items/properties/inspections',
        1,
      ],
      ['/properties/configuration/anyOf/1/properties/inspections', 1],
      [
        '/properties/configuration/anyOf/1/properties/additionalStops/items/properties/inspections',
        1,
      ],
    ])
  } finally {
    await transport.terminateSession().catch(() => undefined)
    await client.close()
    await endpoint.close()
    await harness.close()
  }
})

// Value: protects=a learner reading the packaged README learning what a stop inside a callback reads and that a run requiring an outer value the callback does not use ends with a failure that says so (Issue 429, Task 6 clause (a)); fails_when=the README's paragraph on what a stop reads loses either sentence; no_claim=the README's other clauses of Task 6, which serverRenderDocs.test.ts pins
test('the packaged README says what a stop inside a callback reads and that a run requiring an outer value it does not use fails saying so', async () => {
  // Arrange
  const readmePath = join(__dirname, '..', '..', 'README.md')

  // Act
  const readme = await readFile(readmePath, 'utf8')

  // Assert
  assert.equal(
    readme.includes(
      "A stop inside a callback (a function passed to `map`, `forEach` or `then`, or an event handler) reads that callback's parameters, the bindings its own body declares and the names of the enclosing functions that the callback's own code uses, so an outer name the callback does not use can be unavailable there. When such a name is a required value, the run ends at that stop and its failure says so: require a name the callback uses, declare the outer value optional (`required:false`), or declare a stop on a line of the enclosing function for it.",
    ),
    true,
  )
})
