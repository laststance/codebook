import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { SingleBundleCache } from '../utils/readSingleServedBundle'
import { sealSingleBundleStop } from '../utils/sealSingleBundleStop'

import { PLAIN_SINGLE_BUNDLE_PROFILE } from './utils/plainSingleBundleProfile'
import {
  createReactScriptsRepository,
  type ReactScriptsRepository,
} from './utils/reactScriptsFixture'

const APP_FOLDER = 'examples/clicker'
/** Generated lines before the stop's mappings: what one development bundle of a large application holds. */
const LEADING_GENERATED_LINES = 150_000
/** The first generated line the stop file is mapped on (the original lines 1 to 3 follow). */
const STOP_GENERATED_LINE = LEADING_GENERATED_LINES
const MIB = 1_048_576

/** How the served map differs from a small one: the generated lines before the stop and padding. */
type ServedMetroMap = {
  leadingGeneratedLines: number
  /** Pads the map's JSON to this many bytes. */
  padToBytes?: number
  /** Replaces the `mappings` altogether (a map the stop is never mapped in). */
  mappings?: string
}

/** Serves a Metro-shaped entry page, bundle and map for the stop file of a staged app. */
async function serveMetroBundle(
  context: TestContext,
  repository: ReactScriptsRepository,
  served: ServedMetroMap,
) {
  const stopPath = join(repository.appRoot, 'src/App.js')
  let port = 0
  const query = '?platform=web&dev=true'
  const server = createServer((request, response) => {
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html')
      response.end(`<script src="/entry.bundle${query}" defer></script>`)
    } else if (request.url === `/entry.bundle${query}`) {
      response.setHeader('content-type', 'application/javascript')
      response.end(
        `${'\n'.repeat(served.leadingGeneratedLines)}a()\nb()\nc()\n//# sourceMappingURL=http://localhost:${port}/entry.map${query}\n`,
      )
    } else if (request.url === `/entry.map${query}`) {
      const body = {
        version: 3,
        sources: [stopPath],
        sourcesContent: [repository.sourceText],
        names: [] as string[],
        mappings:
          served.mappings ??
          `${';'.repeat(served.leadingGeneratedLines)}AAAA;AACA;AACA`,
        padding: '',
      }
      const bytes = Buffer.byteLength(JSON.stringify(body))
      body.padding = 'x'.repeat(Math.max(0, (served.padToBytes ?? 0) - bytes))
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(body))
    } else {
      response.statusCode = 404
      response.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => new Promise<void>((done) => server.close(() => done())))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('The fixture server has no port.')
  port = address.port
  return { origin: `http://127.0.0.1:${port}`, stopPath }
}

/** Seals the stop on line 2 of the staged app from the served bundle and map. */
async function sealServed(context: TestContext, served: ServedMetroMap) {
  const repository = await createReactScriptsRepository(context)
  const server = await serveMetroBundle(context, repository, served)
  return () =>
    sealSingleBundleStop(
      {
        appRoot: repository.appRoot,
        packageRootRelative: APP_FOLDER,
        packageRelativePath: 'src/App.js',
        source: {
          path: `${APP_FOLDER}/src/App.js`,
          hash: repository.sourceHash,
          line: 2,
          column: 1,
        },
        citationEndLine: 3,
        ownedOrigin: server.origin,
        signal: new AbortController().signal,
        cache: new SingleBundleCache('/'),
      },
      PLAIN_SINGLE_BUNDLE_PROFILE,
    )
}

/** Reads the refusal a seal ended with: reason, limit and limit value. */
async function refusalOf(sealing: () => Promise<unknown>) {
  const error = await sealing().then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(error instanceof StudyError, String(error))
  return {
    reason: error.details?.reason,
    limit: error.details?.limit,
    limitValue: error.details?.limitValue,
  }
}

// Value: protects=a large application is explained whatever tool built its bundle: a stop after 150,000 generated lines in a 17 MiB map is sealed; fails_when=one of the readers on the seal's path keeps a smaller limit of its own; seam=a loopback server serving a generated bundle and map; no_claim=a real build tool's bundle
test('a stop after 150,000 generated lines of a 17 MiB map is sealed', async (context) => {
  // Arrange
  const sealing = await sealServed(context, {
    leadingGeneratedLines: LEADING_GENERATED_LINES,
    padToBytes: 17 * MIB,
  })
  // Act
  const { bundle } = await sealing()
  // Assert
  assert.equal(bundle.sourcePath.endsWith('src/App.js'), true)
  assert.equal(bundle.source.startsWith('export function App'), true)
})

// Value: protects=a map over the byte limit is refused naming that limit and its value; fails_when=it is read whole, or the refusal names another number; seam=a loopback server padding the map JSON; no_claim=a real map of this size
test('a map over 64 MiB is refused with map-bytes and that number', async (context) => {
  // Arrange
  const sealing = await sealServed(context, {
    leadingGeneratedLines: 0,
    padToBytes: 65 * MIB,
  })
  // Act
  const refusal = await refusalOf(sealing)
  // Assert
  assert.deepEqual(refusal, {
    reason: 'map-limit',
    limit: 'map-bytes',
    limitValue: 64 * MIB,
  })
})

// Value: protects=map-limit names the limit reached and its value; fails_when=the refusal names the wrong counter; seam=a loopback server whose mappings begin 1,000,001 generated lines; no_claim=the scanned-characters limit (the same replay, pinned by the default-profile tests)
test('a map beyond 1,000,000 generated lines is refused naming mapped-generated-lines and its value', async (context) => {
  // Arrange
  const sealing = await sealServed(context, {
    leadingGeneratedLines: 0,
    mappings: `${';'.repeat(1_000_001)}AAAA`,
  })
  // Act
  const refusal = await refusalOf(sealing)
  // Assert
  assert.deepEqual(refusal, {
    reason: 'map-limit',
    limit: 'mapped-generated-lines',
    limitValue: 1_000_000,
  })
})

// Value: protects=a map beyond 4,000,000 segments is refused naming mapped-position-segments and its value; fails_when=the segment counter stops at another number or the refusal names it; seam=a loopback server whose mappings hold 4,000,001 empty segments; no_claim=real maps near the limit
test('a map beyond 4,000,000 segments is refused naming mapped-position-segments and its value', async (context) => {
  // Arrange
  const sealing = await sealServed(context, {
    leadingGeneratedLines: 0,
    mappings: ','.repeat(4_000_001),
  })
  // Act
  const refusal = await refusalOf(sealing)
  // Assert
  assert.deepEqual(refusal, {
    reason: 'map-limit',
    limit: 'mapped-position-segments',
    limitValue: 4_000_000,
  })
})

// Value: protects=the verifier of a large sealed bundle reads a stop at generated line 150,001 whole and verifies an exact pause there; fails_when=the scan, the generated range or the pause check stops earlier; seam=a sealed bundle from a loopback server; no_claim=js-debug's binding
test('the verifier of a large sealed bundle reads the stop whole and verifies a pause at generated line 150,001', async (context) => {
  // Arrange
  const sealing = await sealServed(context, {
    leadingGeneratedLines: LEADING_GENERATED_LINES,
  })
  const { bundle } = await sealing()
  const verifier = createBundleVerifier(bundle)
  const location = {
    scriptId: '1',
    lineNumber: STOP_GENERATED_LINE + 1,
    columnNumber: 0,
  }
  // Act
  const scan = verifier.mappedPositions(2, 2)
  const range = verifier.generatedRangeOfLine(2)
  const verified = verifier.verify(
    bundle.javascript,
    bundle.source,
    location,
    '1',
    2,
    1,
  )
  // Assert
  assert.deepEqual(scan, {
    positions: [{ line: 2, column: 1 }],
    complete: true,
  })
  assert.equal(range.complete, true)
  assert.deepEqual(range.range?.start, {
    lineNumber: STOP_GENERATED_LINE + 1,
    columnNumber: 0,
  })
  assert.equal(verified.mapping.originalLine, 1)
})

// Value: protects=a script within the byte limit is accepted by the verifier and one over it is refused; fails_when=the sealed bundle's check and the served read use different numbers; seam=a bundle object built in the test; no_claim=the served read (the seal tests)
test('the verifier takes a 31 MiB script and refuses a 33 MiB one', async (context) => {
  // Arrange
  const sealing = await sealServed(context, { leadingGeneratedLines: 0 })
  const { bundle } = await sealing()
  const within = {
    ...bundle,
    javascript: `${bundle.javascript}${' '.repeat(31 * MIB)}`,
  }
  const over = {
    ...bundle,
    javascript: `${bundle.javascript}${' '.repeat(33 * MIB)}`,
  }
  // Act
  const accepted = createBundleVerifier(within)
  const refused = (): unknown => createBundleVerifier(over)
  // Assert
  assert.equal(accepted.hashes.javascript.length, 64)
  assert.throws(refused, /JavaScript exceeds byte limit/)
})
