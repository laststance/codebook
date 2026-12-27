import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { sha256 } from '../runtimeSupport/utils/sha256'
import { startServer } from '../server'

import { workspaceHarness } from './studyWorkspaceHarness'
import { fakeLldbEditor } from './utils/fakeLldbDap'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import {
  linkVendor,
  phpunitOfShop,
  realPhpTestRun,
  SHOP_CART,
  SHOP_PHPUNITS,
  SHOP_PROJECT,
  SHOP_SECRET,
} from './utils/phpShopProject'
import { phpTestDeclaration } from './utils/phpTestFixture'
import { runFolders } from './utils/phpTestRunHarness'
import {
  moveTo,
  openServerReplay,
  slotUri,
} from './utils/serverWorkspaceHarness'
import { shownApplicationView } from './utils/shownTestOutput'
import { lastView } from './utils/twoStopNodeHistory'

const CART_HASH = sha256(SHOP_CART)

/** What an answer of a tool holds that this test reads. */
type Answer = {
  isError?: boolean
  structuredContent: { data?: Record<string, any> }
}

/** What a step of the chat's explanation cites for an event that the history lists. */
const referenceTo = ({ type, sequence, sourceHash }: Record<string, any>) =>
  type === 'stop'
    ? { type: 'stop' as const, sequence, sourceHash }
    : { type: 'end' as const, sequence }

/** Every file of the window's folder that holds a text: the project, the learning storage and the editor's own. */
async function filesHolding(folder: string, text: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
  const holding = []
  for (const path of paths) {
    // The window saves where the learner reads by writing a file beside the old one, which is gone once it took its place.
    const bytes = await readFile(path).catch(() => undefined)
    if (bytes?.includes(text)) holding.push(relative(folder, path))
  }
  return holding.toSorted()
}

/** Puts the shop into the window's repository; its `.env` and `vendor` stay outside of Git, as a project keeps them. */
async function openShop(folder: string, vendor?: string): Promise<void> {
  for (const [path, text] of Object.entries({
    ...SHOP_PROJECT,
    ...phpunitOfShop(vendor),
  })) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  linkVendor(folder, vendor)
  execFileSync('git', ['add', '--', 'src', 'tests'], { cwd: folder })
}

/** A window with the shop open, its Study pane, and a chat that has Codebook's tools and nothing else. */
async function chatInShop(context: TestContext, php: string, vendor?: string) {
  const window = await workspaceHarness()
  context.after(() => window.close())
  const { service, directory } = window
  await openShop(directory, vendor)
  const fake = await fakeLldbEditor()
  service.environment.createPhpTestRun = (input) =>
    realPhpTestRun(input, { workspace: directory, php, fake })
  service.environment.phpTestStartPrerequisites = async () => ({
    ready: true,
    missing: [],
  })
  const endpoint = await startServer(service)
  context.after(() => endpoint.close())
  const client = new Client({ name: 'shop-chat', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(() => client.close())
  /** Calls a tool and gives its result; a refusal ends the test with its words. */
  const call = async (
    name: string,
    input: Record<string, unknown>,
  ): Promise<Answer['structuredContent']> => {
    const answer = (await client.callTool({ name, arguments: input })) as Answer
    assert.notEqual(answer.isError, true, JSON.stringify(answer))
    return answer.structuredContent
  }
  /** Reads a resource of Codebook; a run is waited for until it pauses, ends or asks. */
  const read = async (
    uri: string,
    waitSeconds?: number,
  ): Promise<Record<string, any>> => {
    const { data = {} } = await call('codebook_read_resource', {
      uri,
      ...(waitSeconds ? { waitSeconds } : {}),
    })
    return typeof data.content === 'string' ? JSON.parse(data.content) : data
  }
  return { window, service, directory, fake, call, read }
}

for (const { label, vendor, skip } of SHOP_PHPUNITS)
  // Value: protects=the whole way of a learner's question with nothing in between replaced but the editor: a chat's tool call, PHP under Xdebug, the saved history and its replay; fails_when=a value, the data set, the call stack or the output is lost or changed between two of them, a stop is left out, or the secret of the project's .env stands in an answer, a file or the replay; no_claim=how the editor draws it, and the dialog, which this learner accepts
  test(
    `with ${label}, a chat runs a PHP test through its two stops, saves what it explained, and the learner opens the same values as a replay`,
    { skip },
    async (context) => {
      // Arrange
      const here = await phpWithXdebug()
      if ('skip' in here) {
        context.skip(here.skip)
        return
      }
      const { window, service, directory, fake, call, read } = await chatInShop(
        context,
        here.installation.php,
        vendor,
      )
      const { instanceId } = service
      const stopAt = (line: number) => ({
        path: 'src/Cart.php',
        hash: CART_HASH,
        line,
        column: 5,
      })
      await call('codebook_publish_book', {
        instanceId,
        bookId: 'shop-book',
        key: 'book',
        expectedRevision: 0,
        document: {
          title: 'Shop',
          summary: 'How the shop adds prices.',
          nodes: [
            {
              id: 'total',
              title: 'The total of a cart',
              sections: [{ title: 'Total', text: 'The prices are added.' }],
              anchors: [
                {
                  path: 'src/Cart.php',
                  hash: CART_HASH,
                  startLine: 1,
                  endLine: 7,
                },
              ],
              observations: [],
            },
          ],
          edges: [],
        },
      })

      /** Goes on from a pause as its run resource says, and gives the state the test reached. */
      const goOn = async (
        paused: Record<string, any>,
      ): Promise<Record<string, any>> => {
        const { data } = await call(
          'codebook_continue',
          paused.phpTest.continueArguments,
        )
        return data!.state
      }

      // Act
      const { data: started } = await call('codebook_start', {
        instanceId,
        profile: 'php-test',
        key: 'run',
        configuration: phpTestDeclaration({
          book: {
            bookId: 'shop-book',
            revision: 1,
            nodeId: 'total',
            anchorIndex: 0,
          },
          source: stopAt(4),
          inspections: [
            { path: '$prices[0]', mode: 'value', required: true },
            { path: '$password', mode: 'value', required: true },
          ],
          additionalStops: [
            {
              ...stopAt(6),
              anchorIndex: 0,
              inspections: [{ path: '$sum', mode: 'value', required: true }],
            },
          ],
        }),
      })
      const { runUri } = started!
      let atFirst = await read(runUri, 45)
      // As the help tells a chat: the read also answers when the editor asks the learner, and is then made again.
      while (['preparing', 'confirming', 'running'].includes(atFirst.state))
        atFirst = await read(runUri, 45)
      const atSecond = await goOn(atFirst)
      const atEnd = await goOn(atSecond)
      const studyId = atEnd.phpTest.historyUri.split('/').at(-1)
      const { citableEvents } = await read(atEnd.phpTest.historyUri)
      await call('codebook_explain_node_history', {
        studyId,
        expectedRevision: 0,
        content: scriptMaterialCiting(citableEvents.map(referenceTo)),
      })
      const saved = await read(runUri)
      await openServerReplay(window, studyId)
      const replayAtFirst = lastView(window)
      const firstDebug = window.historicalDebugPresentations.at(-1)
      const source = window.documentTextOf(slotUri(window))
      await moveTo(
        window,
        studyId,
        { direction: 'next', unit: 'stop' },
        citableEvents[1].sequence,
      )
      const secondDebug = window.historicalDebugPresentations.at(-1)

      // Assert
      // What the chat reads at each pause.
      const dataSet = '"key [masked]"'
      assert.deepEqual(
        [atFirst, atSecond].map(({ state, phpTest: { pause } }) => [
          state,
          `${pause.path}:${pause.line}`,
          pause.function,
          pause.dataSet,
          ...pause.facts.map(
            ({ path, display }: Record<string, string>) =>
              `${path} = ${display}`,
          ),
        ]),
        [
          [
            'paused',
            'src/Cart.php:4',
            'total',
            dataSet,
            '$prices[0] = 4',
            '$password = [masked]',
          ],
          ['paused', 'src/Cart.php:6', 'total', dataSet, '$sum = 12'],
        ],
      )
      assert.equal(atEnd.state, 'ended')
      assert.deepEqual(atEnd.phpTest.result, {
        exitCode: 0,
        expectedExitCode: 0,
      })
      assert.ok(
        atEnd.phpTest.outputTail.includes('opened the till with [masked]'),
      )
      assert.equal(saved.phpTest.learningCoverage, 'complete')
      assert.deepEqual(saved.phpTest.captureMissing, [])
      // What the learner sees in the replay.
      assert.equal(source, SHOP_CART)
      assert.deepEqual(
        replayAtFirst?.nodeServerEvents
          ?.filter(({ heading }) => heading.startsWith('Stop'))
          .map(({ body }) => body),
        [
          'total\nData set: "key [masked]"\nvalue:$prices[0]: 4\nvalue:$password: [masked]',
          'total\nData set: "key [masked]"\nvalue:$sum: 12',
        ],
      )
      assert.deepEqual(
        [firstDebug, secondDebug].map((presentation) => [
          presentation?.label,
          ...(presentation?.snapshot?.variables ?? []).map(
            ({ name, value }) => `${name} = ${value}`,
          ),
        ]),
        [
          [
            'Recorded PHP test stop 1 · src/Cart.php:4',
            '$prices[0] = 4',
            '$password = [masked]',
            '$prices = array(2)',
            '[0] = 4',
            '[1] = 8',
          ],
          [
            'Recorded PHP test stop 2 · src/Cart.php:6',
            '$sum = 12',
            '$prices = array(2)',
            '$password = [masked]',
            '[0] = 4',
            '[1] = 8',
          ],
        ],
      )
      const frames = firstDebug?.snapshot?.frames ?? []
      assert.deepEqual(
        [frames[0], frames[1], frames.at(-1)].map((frame) => frame?.name),
        ['total', 'Shop\\Tests\\CartTest->testTotal', '{main}'],
      )
      assert.equal(
        shownApplicationView(window)?.name,
        'PHP test replay · testTotal',
      )
      // The secret stands where the project itself has it, and nowhere else; the journal is among the files that were searched.
      const [journal] = await filesHolding(directory, 'opened the till with')
      assert.match(journal!, /php-tests\.v1\/.*\/events\.jsonl$/)
      assert.deepEqual(await filesHolding(directory, SHOP_SECRET), [
        '.env',
        'tests/CartTest.php',
      ])
      assert.equal(
        JSON.stringify([
          atFirst,
          atSecond,
          atEnd,
          saved,
          replayAtFirst?.nodeServerEvents,
          firstDebug,
          secondDebug,
          fake.editorEvents,
        ]).includes(SHOP_SECRET),
        false,
      )
      assert.deepEqual(runFolders(), [])
    },
  )
