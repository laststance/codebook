import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { readResource } from '../resources'
import { startServer } from '../server'

import { createHarness } from './helpers'

const EXTENSION = join(__dirname, '../..')
/** The list of `tools/trial-repositories/pick.mjs`: the projects it refuses, and every repository a trial used. */
const LEDGER = join(EXTENSION, '../tools/trial-repositories/used.json')

const ledgerSchema = z.object({
  forbidden: z.array(z.string()),
  used: z.array(z.object({ repository: z.string() })),
})

/** Whose repositories are applications and no tools, so that a name of one word points at a trial too. */
const APPLICATION_OWNERS = ['laststance', 'ryota-murakami']

/** A text with the place a maintainer finds it at. */
type PlacedText = { place: string; text: string }

/**
 * Gives the forms of a repository's name that stand in a text only when that repository is meant.
 *
 * The rule: `owner/name` always counts. The name alone counts when it joins several words with `-` and its owner is
 * not named after one of them. One word is an ordinary word or the name of a tool (`query`, `void`, `bun`), and a
 * project its owner is named after (`reduxjs/react-redux`) is a tool that people of any codebase write about; one word
 * counts where the owner publishes applications ({@link APPLICATION_OWNERS}).
 */
function formsOf(repository: string): string[] {
  const [owner = '', name = ''] = repository.toLowerCase().split('/')
  const words = name.split('-')
  const isOneProjectsName =
    APPLICATION_OWNERS.includes(owner) ||
    (words.length > 1 && !words.some((word) => owner.includes(word)))
  return isOneProjectsName ? [`${owner}/${name}`, name] : [`${owner}/${name}`]
}

/** Lists each name of the repositories that a text holds, with its place. A longer name that only begins or ends alike is another name, and one behind `vendor/` is none: Composer installs a package there in every application that uses it, so that path says where a library lies and points at no repository. */
function namesIn(
  texts: readonly PlacedText[],
  repositories: readonly string[],
): string[] {
  const forms = [...new Set(repositories.flatMap(formsOf))]
    .sort((left, right) => right.length - left.length)
    .map((form) => form.replaceAll('.', String.raw`\.`))
  const anyForm = new RegExp(
    String.raw`(?<![\w-]|\bvendor/)(?:${forms.join('|')})(?![\w-])`,
    'gi',
  )
  return texts.flatMap(({ place, text }) =>
    [...new Set(text.match(anyForm))].map((name) => `${place}: ${name}`),
  )
}

/** Reads the names no text may hold, as the picker reads them. */
async function readChosenRepositories(): Promise<string[]> {
  const { forbidden, used } = ledgerSchema.parse(
    JSON.parse(await readFile(LEDGER, 'utf8')),
  )
  return [...forbidden, ...used.map(({ repository }) => repository)]
}

/** Reads every file below a folder of the extension whose path the filter takes. */
async function readFilesBelow(
  folder: string,
  isRead: (path: string) => boolean,
): Promise<PlacedText[]> {
  const entries = await readdir(join(EXTENSION, folder), {
    recursive: true,
    withFileTypes: true,
  })
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter(isRead)
      .map(async (path) => ({
        place: path.slice(EXTENSION.length + 1),
        text: await readFile(path, 'utf8'),
      })),
  )
}

/** Reads what the server tells a chat before and beside a run: its instructions, every tool with the descriptions of its fields, and every help, whole and as its start page. The recovery texts of all errors are one of the helps. */
async function readServedTexts(context: TestContext): Promise<PlacedText[]> {
  const harness = await createHarness()
  const endpoint = await startServer(harness.service)
  const client = new Client({ name: 'neutral-guidance-test', version: '1.0' })
  context.after(async () => {
    await client.close()
    await endpoint.close()
    await harness.close()
  })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  const { tools } = await client.listTools()
  const { resources } = await client.listResources()
  const helpAddresses = resources
    .map(({ uri }) => uri)
    .filter((uri) => uri.startsWith('codebook://help/'))
    .flatMap((uri) => [uri, `${uri}/all`])
  const helps = await Promise.all(
    helpAddresses.map(async (place) => {
      const resource = await readResource(harness.service, place)
      assert.ok('text' in resource, place)
      return { place, text: resource.text }
    }),
  )
  assert.ok(tools.length > 0)
  assert.ok(helps.length > 0)
  return [
    { place: 'server instructions', text: client.getInstructions() ?? '' },
    ...tools.map((tool) => ({ place: tool.name, text: JSON.stringify(tool) })),
    ...helps,
  ]
}

// protects=guidance that fits any codebase: a chat that reads the name of a project Codebook's trials ran on takes its files, flows or commands for the learner's; fails_when=the skill, a reference, a help, a tool's description or the README names a project of tools/trial-repositories/used.json; no_claim=a path or a flow of such a project that is told without its name
test('no guidance a chat or a learner reads names a project that a trial or the final acceptance uses', async (context) => {
  // Arrange
  const repositories = await readChosenRepositories()
  const guidance = [
    ...(await readFilesBelow('skills/codebook', (path) =>
      path.endsWith('.md'),
    )),
    {
      place: 'README.md',
      text: await readFile(join(EXTENSION, 'README.md'), 'utf8'),
    },
    ...(await readServedTexts(context)),
  ]
  // Act
  const names = namesIn(guidance, repositories)
  // Assert
  assert.deepEqual(names, [])
})

// protects=refusals, error texts and the words of the panes, which are written all over the source, and the reasons beside them; fails_when=a file of the product's source or of the skill's scripts names such a project, in a text or in a comment, as when a limit is explained by the one project it was measured on; no_claim=whether a rule was made for one project and does not say so
test('no source of the product names a project that a trial or the final acceptance uses', async () => {
  // Arrange
  const repositories = await readChosenRepositories()
  const tests = join(EXTENSION, 'src/tests')
  const sources = [
    ...(await readFilesBelow('src', (path) => !path.startsWith(tests))),
    ...(await readFilesBelow('skills/codebook', (path) =>
      /\.(?:mjs|html)$/.test(path),
    )),
  ]
  // Act
  const names = namesIn(sources, repositories)
  // Assert
  assert.ok(sources.length > 1_000, `${sources.length} files were read`)
  assert.deepEqual(names, [])
})

// protects=the two tests above from passing because they look for nothing, or failing on ordinary words; fails_when=a repository is no longer found by its full name or by a name of several words, or a tool's own name or the folder of an installed package counts as a project's; no_claim=the names the list holds
test('a project is found by its full name and by a name of several words, a tool’s name, an ordinary word and an installed package are not', () => {
  // Arrange
  const repositories = [
    'acme/shop-template',
    'cartjs/react-cart',
    'acme/orders',
    'laststance/ledger',
    'acme/kit',
  ]
  const text =
    'Copy github.com/Acme/Shop-Template, as shop-template does; my-shop-template, react-cart and the orders of cartjs/react-cart2 are others. See acme/orders and ledger, and vendor/acme/kit/src.'
  // Act
  const names = namesIn([{ place: 'a.md', text }], repositories)
  // Assert
  assert.deepEqual(names, [
    'a.md: Acme/Shop-Template',
    'a.md: shop-template',
    'a.md: acme/orders',
    'a.md: ledger',
  ])
})
