import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { SourceMap, type SourceMapping } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  API_VERSION,
  EXPO_WEB_58_MINIMUM_API,
  EXPO_WEB_SUPPORTED_MAJOR,
  EXPO_WEB_SUPPORTED_MAJORS,
} from '../constants'
import { StudyError } from '../errors'
import { expoWebHelp } from '../expoWebHelp'
import { expoWebVersionRefusal } from '../expoWebRefusals'
import { EXPO_WEB_SINGLE_BUNDLE_PROFILE } from '../expoWebSingleBundleProfile'
import { REACT_SCRIPTS_SINGLE_BUNDLE_PROFILE } from '../reactScriptsSingleBundleProfile'
import { sha256 } from '../runtimeSupport/utils/sha256'
import {
  EXPO_WEB_SOURCE_MAP_LIMITS,
  type SourceMapLimits,
} from '../sourceMapLimits'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import {
  flattenIndexedSourceMap,
  isIndexedSourceMapObject,
} from '../utils/flattenIndexedSourceMap'
import { readExpoWebPackageReadiness } from '../utils/readExpoWebPackageReadiness'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'
import {
  readSingleServedBundle,
  SingleBundleCache,
} from '../utils/readSingleServedBundle'
import { sealSingleBundleStop } from '../utils/sealSingleBundleStop'
import { walkSourceMapSegments } from '../utils/walkSourceMapSegments'

import { removeTestFolder } from './utils/removeTestFolder'

/** Creates a temporary directory cleaned up after the test finishes. */
async function makeTempDir(context: TestContext, prefix: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  context.after(() => removeTestFolder(dir))
  return dir
}

/** Starts a loopback HTTP server closed automatically when the test ends. */
async function startServer(
  context: TestContext,
  handler: RequestListener,
): Promise<{ origin: string; port: number }> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  )
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return { origin: `http://127.0.0.1:${address.port}`, port: address.port }
}

/** Narrows `SourceMap.findEntry` to a `SourceMapping` when mapped. */
function asMapping(
  entry: ReturnType<SourceMap['findEntry']>,
): SourceMapping | undefined {
  return 'originalSource' in entry ? entry : undefined
}

/** Asserts that `action` throws a `StudyError` and returns it. */
function expectStudyErrorSync(action: () => unknown): StudyError {
  try {
    action()
  } catch (error) {
    assert.ok(
      error instanceof StudyError,
      `Expected StudyError, got ${String(error)}`,
    )
    return error
  }
  assert.fail('Expected StudyError to be thrown')
}

/** Asserts that async `action` rejects with a `StudyError` and returns it. */
async function expectStudyError(
  action: () => Promise<unknown>,
): Promise<StudyError> {
  try {
    await action()
  } catch (error) {
    assert.ok(
      error instanceof StudyError,
      `Expected StudyError, got ${String(error)}`,
    )
    return error
  }
  assert.fail('Expected StudyError rejection')
}

// Value: protects=ECMA-426 Section 5 indexed source maps (empty prelude sections, Metro metadata, multi-line offsets, 5-field named segments, preserved 1-field unmapped segments, trailing semicolons) flatten cleanly and round-trip through both walkSourceMapSegments and node:module SourceMap; fails_when=VLQ deltas, name shifts, or offsets drift; seam=pure flattener + real Node SourceMap
test('flattens a multi-section Metro indexed source map with empty preludes, names, unmapped segments, and trailing semicolons and round-trips through Node SourceMap', () => {
  // Arrange
  const indexed = {
    version: 3,
    file: 'entry.bundle',
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: {
          version: 3,
          sources: [],
          names: [],
          mappings: '',
          x_facebook_sources: [],
        },
      },
      {
        offset: { line: 1, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/apps/app/src/a.tsx'],
          sourcesContent: ['const first = 1\nconst second = 2\n'],
          names: ['first'],
          // line 0: col 0 -> a.tsx:0:0 name[0] (AAAAA), col 6 -> unmapped (M); line 1: col 0 -> a.tsx:1:0 (AACA); trailing ;
          mappings: 'AAAAA,M;AACA;',
          x_google_ignoreList: [],
        },
      },
      {
        offset: { line: 4, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/apps/app/src/b.tsx'],
          sourcesContent: ['export function submit() { return 42 }\n'],
          names: ['submit'],
          // line 0: col 2 -> b.tsx:0:16 name[0] (EAAgBA)
          mappings: 'EAAgBA',
        },
      },
    ],
  }

  // Act
  assert.equal(isIndexedSourceMapObject(indexed), true)
  const flat = flattenIndexedSourceMap(
    indexed,
    EXPO_WEB_SOURCE_MAP_LIMITS,
    EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals,
  )
  const walked: Array<{
    generatedLine: number
    generatedColumn: number
    sourceIndex?: number
    line?: number
    column?: number
    nameIndex?: number
  }> = []
  const complete = walkSourceMapSegments(
    flat.mappings,
    (seg) =>
      walked.push({
        generatedLine: seg.generatedLine,
        generatedColumn: seg.generatedColumn,
        ...(seg.original ? seg.original : {}),
      }),
    EXPO_WEB_SOURCE_MAP_LIMITS,
  )
  const sm = new SourceMap({
    ...flat,
    file: flat.file ?? '',
    sourceRoot: flat.sourceRoot ?? '',
    sourcesContent: (flat.sourcesContent ?? []).map((entry) => entry ?? ''),
  })

  // Assert
  assert.equal(complete, true)
  assert.deepEqual(flat.sources, [
    '/repo/apps/app/src/a.tsx',
    '/repo/apps/app/src/b.tsx',
  ])
  assert.deepEqual(flat.names, ['first', 'submit'])
  assert.deepEqual(walked, [
    {
      generatedLine: 1,
      generatedColumn: 0,
      sourceIndex: 0,
      line: 0,
      column: 0,
      nameIndex: 0,
    },
    { generatedLine: 1, generatedColumn: 6 },
    {
      generatedLine: 2,
      generatedColumn: 0,
      sourceIndex: 0,
      line: 1,
      column: 0,
    },
    {
      generatedLine: 4,
      generatedColumn: 2,
      sourceIndex: 1,
      line: 0,
      column: 16,
      nameIndex: 1,
    },
  ])
  const atA = asMapping(sm.findEntry(1, 0))
  assert.ok(atA)
  assert.equal(atA.originalSource, '/repo/apps/app/src/a.tsx')
  assert.equal(atA.originalLine, 0)
  assert.equal(Reflect.get(atA, 'name'), 'first')
  const atUnmapped = asMapping(sm.findEntry(1, 6))
  assert.equal(atUnmapped?.originalSource, undefined)
  const atB = asMapping(sm.findEntry(4, 2))
  assert.ok(atB)
  assert.equal(atB.originalSource, '/repo/apps/app/src/b.tsx')
  assert.equal(atB.originalLine, 0)
  assert.equal(atB.originalColumn, 16)
  assert.equal(Reflect.get(atB, 'name'), 'submit')
})

// Value: protects=same-line section boundaries without local (0, 0) emit an unmapped 1-field guard so gaps never inherit the previous section, and cross-line unmapped lines are rejected by both originalLine() and createBundleVerifier.verify(); fails_when=unmapped columns or lines are misattributed to an earlier mapping; seam=real flattenIndexedSourceMap + createBundleVerifier
test('prevents unmapped same-line section gaps and cross-line gaps from being attributed in createBundleVerifier.verify()', () => {
  // Arrange: Section A maps (0,0) -> a.ts; Section B starts at (0,5) with first mapping at local col 5 (abs col 10) -> b.ts; line 1 is completely unmapped
  const sourceA = 'const a = 1\n'
  const sourceB = 'const b = 2\n'
  const js = 'var a=1;  var b=2;\n// unmapped line 1\n'
  const indexed = {
    version: 3,
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/a.ts'],
          sourcesContent: [sourceA],
          names: [],
          mappings: 'AAAA',
        },
      },
      {
        offset: { line: 0, column: 5 },
        map: {
          version: 3,
          sources: ['/repo/b.ts'],
          sourcesContent: [sourceB],
          names: [],
          // local col 5 -> abs col 10
          mappings: 'KAAA',
        },
      },
    ],
  }

  // Act
  const flat = flattenIndexedSourceMap(
    indexed,
    EXPO_WEB_SOURCE_MAP_LIMITS,
    EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals,
  )
  const verifierA = createBundleVerifier({
    sourcePath: '/repo/a.ts',
    mapSource: '/repo/a.ts',
    scriptUrl: 'http://example.invalid/entry.bundle',
    source: sourceA,
    javascript: js,
    sourceMap: JSON.stringify({
      ...flat,
      file: '',
      sourceRoot: '',
      sourcesContent: [sourceA, ''],
    }),
    chunkPath: '',
    chunkHash: sha256(js),
  })
  const verifierB = createBundleVerifier({
    sourcePath: '/repo/b.ts',
    mapSource: '/repo/b.ts',
    scriptUrl: 'http://example.invalid/entry.bundle',
    source: sourceB,
    javascript: js,
    sourceMap: JSON.stringify({
      ...flat,
      file: '',
      sourceRoot: '',
      sourcesContent: ['', sourceB],
    }),
    chunkPath: '',
    chunkHash: sha256(js),
  })

  // Assert: col 0 belongs to a.ts, col 7 (inside Section B's unmapped prefix [5..9]) is unmapped in BOTH verifiers, col 10 belongs to b.ts, and line 1 (unmapped) is rejected by BOTH originalLine() and verify()
  assert.equal(verifierA.originalLine({ lineNumber: 0, columnNumber: 0 }), 1)
  assert.equal(
    verifierA.originalLine({ lineNumber: 0, columnNumber: 7 }),
    undefined,
  )
  assert.equal(
    verifierB.originalLine({ lineNumber: 0, columnNumber: 7 }),
    undefined,
  )
  assert.equal(verifierB.originalLine({ lineNumber: 0, columnNumber: 10 }), 1)
  assert.equal(
    verifierA.originalLine({ lineNumber: 1, columnNumber: 0 }),
    undefined,
  )
  // verify() must succeed at mapped positions and throw at same-line gap (0,7) AND cross-line unmapped (1,0)
  verifierA.verify(
    js,
    sourceA,
    { scriptId: 's1', lineNumber: 0, columnNumber: 0 },
    's1',
    1,
    1,
  )
  verifierB.verify(
    js,
    sourceB,
    { scriptId: 's1', lineNumber: 0, columnNumber: 10 },
    's1',
    1,
    1,
  )
  assert.throws(
    () =>
      verifierA.verify(
        js,
        sourceA,
        { scriptId: 's1', lineNumber: 0, columnNumber: 7 },
        's1',
        1,
        1,
      ),
    /Generated location does not match exact DAP source position/,
  )
  assert.throws(
    () =>
      verifierA.verify(
        js,
        sourceA,
        { scriptId: 's1', lineNumber: 1, columnNumber: 0 },
        's1',
        1,
        1,
      ),
    /Generated location does not match exact DAP source position/,
  )
})

// Value: protects=empty section starting on a mapped line also emits an unmapped guard, while a section starting with local (0, 0) avoids duplicate same-column guards; fails_when=empty section inherits previous section or duplicate column segments are emitted; seam=pure flattener + Node SourceMap
test('handles empty same-line sections and local (0, 0) same-line sections without leaking or duplicating segments', () => {
  // Arrange
  const emptyAfterMapped = {
    version: 3,
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/a.ts'],
          sourcesContent: ['a\n'],
          names: [],
          mappings: 'AAAA',
        },
      },
      {
        offset: { line: 0, column: 4 },
        map: { version: 3, sources: [], names: [], mappings: '' },
      },
    ],
  }
  const immediateLocalZero = {
    version: 3,
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/a.ts'],
          sourcesContent: ['a\n'],
          names: [],
          mappings: 'AAAA',
        },
      },
      {
        offset: { line: 0, column: 4 },
        map: {
          version: 3,
          sources: ['/repo/b.ts'],
          sourcesContent: ['b\n'],
          names: [],
          mappings: 'AAAA',
        },
      },
    ],
  }

  // Act
  const flatEmpty = flattenIndexedSourceMap(
    emptyAfterMapped,
    EXPO_WEB_SOURCE_MAP_LIMITS,
    EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals,
  )
  const flatZero = flattenIndexedSourceMap(
    immediateLocalZero,
    EXPO_WEB_SOURCE_MAP_LIMITS,
    EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals,
  )
  const smEmpty = new SourceMap({
    ...flatEmpty,
    file: '',
    sourceRoot: '',
    sourcesContent: ['a\n'],
  })
  const smZero = new SourceMap({
    ...flatZero,
    file: '',
    sourceRoot: '',
    sourcesContent: ['a\n', 'b\n'],
  })

  // Assert
  assert.equal(asMapping(smEmpty.findEntry(0, 3))?.originalSource, '/repo/a.ts')
  assert.equal(asMapping(smEmpty.findEntry(0, 4))?.originalSource, undefined)
  assert.equal(asMapping(smZero.findEntry(0, 3))?.originalSource, '/repo/a.ts')
  assert.equal(asMapping(smZero.findEntry(0, 4))?.originalSource, '/repo/b.ts')
  assert.equal(flatZero.mappings, 'AAAA,ICAA')
})

// Value: protects=aggregate input and output limits refuse oversized offsets, segment totals, scanned chars, and serialized flat bytes with exact map-limit name and value, never returning a partial map even when section 0 holds the stop; fails_when=per-section resets or huge offset.line bypass bounds; seam=pure flattener with small injected limits
test('enforces aggregate input/output limits and serialized mapBytes with exact map-limit refusals', () => {
  // Arrange
  const refusals = EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals
  const tinyLimits: SourceMapLimits = {
    bundleBytes: 4096,
    mapBytes: 512,
    mappedGeneratedLines: 5,
    mappedSegments: 6,
    mappedScannedChars: 24,
  }

  // Act & Assert 1: huge offset.line refused BEFORE allocating ';' padding
  const lineErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 10_000_000, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/a.ts'],
              sourcesContent: ['a\n'],
              names: [],
              mappings: 'AAAA',
            },
          },
        ],
      },
      tinyLimits,
      refusals,
    ),
  )
  assert.equal(lineErr.code, 'EXPO_WEB_SEAL_FAILED')
  assert.deepEqual(lineErr.details, {
    reason: 'map-limit',
    limit: 'mapped-generated-lines',
    limitValue: 5,
    sideEffects: 'partial',
  })

  // Act & Assert 2: cumulative segments across sections exceed mappedSegments even though section 0 was valid
  const segErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/a.ts'],
              sourcesContent: ['a\n'],
              names: [],
              mappings: 'AAAA,CAAA,CAAA',
            },
          },
          {
            offset: { line: 1, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/b.ts'],
              sourcesContent: ['b\n'],
              names: [],
              mappings: 'AAAA,CAAA,CAAA,CAAA',
            },
          },
        ],
      },
      { ...tinyLimits, mappedScannedChars: 100 },
      refusals,
    ),
  )
  assert.equal(segErr.code, 'EXPO_WEB_SEAL_FAILED')
  assert.deepEqual(segErr.details, {
    reason: 'map-limit',
    limit: 'mapped-position-segments',
    limitValue: 6,
    sideEffects: 'partial',
  })

  // Act & Assert 3: cumulative scanned chars across sections exceed mappedScannedChars
  const charErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/a.ts'],
              sourcesContent: ['a\n'],
              names: [],
              mappings: 'AAAA,CAAA,CAAA',
            },
          },
          {
            offset: { line: 1, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/b.ts'],
              sourcesContent: ['b\n'],
              names: [],
              mappings: 'AAAA,CAAA,CAAA',
            },
          },
        ],
      },
      { ...tinyLimits, mappedSegments: 50 },
      refusals,
    ),
  )
  assert.equal(charErr.code, 'EXPO_WEB_SEAL_FAILED')
  assert.deepEqual(charErr.details, {
    reason: 'map-limit',
    limit: 'mapped-scanned-chars',
    limitValue: 24,
    sideEffects: 'partial',
  })

  // Act & Assert 4: serialized flattened bytes exceed mapBytes before caching
  const bytesErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/a.ts'],
              sourcesContent: ['x'.repeat(600)],
              names: [],
              mappings: 'AAAA',
            },
          },
        ],
      },
      { ...tinyLimits, mappedSegments: 50, mappedScannedChars: 100 },
      refusals,
    ),
  )
  assert.equal(bytesErr.code, 'EXPO_WEB_SEAL_FAILED')
  assert.deepEqual(bytesErr.details, {
    reason: 'map-limit',
    limit: 'map-bytes',
    limitValue: 512,
    sideEffects: 'partial',
  })
})

// Value: protects=structural validation refuses mixed flat+indexed maps, external url sections, nested sections, non-empty sourceRoot, excess sourcesContent, zero original mappings, decreasing/overlapping offsets, and invalid VLQ/index fields as map-unreadable; fails_when=malformed indexed maps slip through or throw untyped errors; seam=pure flattener
test('rejects invalid indexed source map structures with map-unreadable', () => {
  // Arrange
  const refusals = EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals
  const validChild = {
    version: 3,
    sources: ['/repo/a.ts'],
    sourcesContent: ['a\n'],
    names: [],
    mappings: 'AAAA',
  }
  const cases: Array<[string, Record<string, unknown>]> = [
    [
      'mixed flat+indexed',
      {
        version: 3,
        sources: ['/repo/a.ts'],
        mappings: 'AAAA',
        sections: [{ offset: { line: 0, column: 0 }, map: validChild }],
      },
    ],
    [
      'external url section',
      {
        version: 3,
        sections: [
          { offset: { line: 0, column: 0 }, url: 'http://127.0.0.1/other.map' },
        ],
      },
    ],
    [
      'nested sections',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sections: [{ offset: { line: 0, column: 0 }, map: validChild }],
            },
          },
        ],
      },
    ],
    [
      'non-empty sourceRoot',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, sourceRoot: '/prefix/' },
          },
        ],
      },
    ],
    [
      'excess sourcesContent',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, sourcesContent: ['a\n', 'extra\n'] },
          },
        ],
      },
    ],
    [
      'zero original mappings',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { version: 3, sources: [], names: [], mappings: '' },
          },
        ],
      },
    ],
    [
      'overlapping same-line section',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, mappings: 'KAAA' },
          },
          { offset: { line: 0, column: 5 }, map: validChild },
        ],
      },
    ],
    [
      'overlapping earlier-line section',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, mappings: 'AAAA;AACA' },
          },
          { offset: { line: 1, column: 0 }, map: validChild },
        ],
      },
    ],
    [
      'decreasing offset',
      {
        version: 3,
        sections: [
          { offset: { line: 2, column: 0 }, map: validChild },
          { offset: { line: 1, column: 0 }, map: validChild },
        ],
      },
    ],
    [
      'out-of-bounds source index',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, mappings: 'ACAA' },
          },
        ],
      },
    ],
    [
      'out-of-bounds name index',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, mappings: 'AAAAA' },
          },
        ],
      },
    ],
    [
      'invalid VLQ digit',
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { ...validChild, mappings: 'AA!A' },
          },
        ],
      },
    ],
  ]

  // Act & Assert
  for (const [label, payload] of cases) {
    const err = expectStudyErrorSync(() =>
      flattenIndexedSourceMap(payload, EXPO_WEB_SOURCE_MAP_LIMITS, refusals),
    )
    assert.equal(err.code, 'EXPO_WEB_SEAL_FAILED', label)
    assert.equal(err.details?.reason, 'map-unreadable', label)
  }
})

// Value: protects=Expo 58 indexed maps seal stops via real HTTP + sealSingleBundleStop with null-padded missing sourcesContent and duplicate-source ambiguity preserved, while react-scripts-dev keeps refusing indexed maps; fails_when=react-scripts accepts indexed maps, missing sourcesContent misaligns later sections, or duplicate sources stop refusing ambiguous-source; seam=real loopback HTTP server + sealSingleBundleStop
test('seals Expo 58 indexed maps end-to-end with padded missing sourcesContent and ambiguous-source retention while react-scripts refuses indexed maps', async (context) => {
  // Arrange
  const appRoot = await makeTempDir(context, 'codebook-expo58-seal-')
  await mkdir(join(appRoot, 'src/app'), { recursive: true })
  const targetPath = join(appRoot, 'src/app/sign-in.tsx')
  const duplicatePath = join(appRoot, 'src/app/dup.tsx')
  const targetSource = 'export function onSubmit() {\n  return 42\n}\n'
  const duplicateSource = 'export const dup = 1\n'
  await writeFile(targetPath, targetSource)
  await writeFile(duplicatePath, duplicateSource)
  const bundleBody = (port: number, sameOriginRelative: boolean) =>
    sameOriginRelative
      ? '// prelude\nfunction onSubmit() { return 42 }\n//# sourceMappingURL=/entry.map?platform=web\n'
      : `// prelude\nfunction onSubmit() { return 42 }\n//# sourceMappingURL=http://localhost:${port}/entry.map?platform=web\n`
  let servedMapPayload: unknown
  const { origin, port } = await startServer(context, (req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(
        '<html><script src="/entry.bundle?platform=web"></script><script src="/static/js/bundle.js"></script></html>',
      )
      return
    }
    if (req.url?.startsWith('/entry.bundle')) {
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end(bundleBody(port, false))
      return
    }
    if (req.url === '/static/js/bundle.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end(bundleBody(port, true))
      return
    }
    if (req.url?.startsWith('/entry.map')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(servedMapPayload))
      return
    }
    res.writeHead(404).end()
  })

  // Section 0 omits sourcesContent (must be padded with null), Section 1 carries sign-in.tsx, Sections 2 & 3 duplicate dup.tsx
  servedMapPayload = {
    version: 3,
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/runtime/prelude.js'],
          names: [],
          mappings: 'AAAA',
        },
      },
      {
        offset: { line: 1, column: 0 },
        map: {
          version: 3,
          sources: [targetPath],
          sourcesContent: [targetSource],
          names: [],
          // generated line 1 col 0 -> sign-in.tsx line 2 (index 1) col 2
          mappings: 'AACE',
        },
      },
      {
        offset: { line: 2, column: 0 },
        map: {
          version: 3,
          sources: [duplicatePath],
          sourcesContent: [duplicateSource],
          names: [],
          mappings: 'AAAA',
        },
      },
      {
        offset: { line: 3, column: 0 },
        map: {
          version: 3,
          sources: [duplicatePath],
          sourcesContent: [duplicateSource],
          names: [],
          mappings: 'AAAA',
        },
      },
    ],
  }

  // Act 1: Expo seals sign-in.tsx cleanly through the flattened indexed map
  const cache = new SingleBundleCache()
  const sealed = await sealSingleBundleStop(
    {
      appRoot,
      packageRootRelative: 'apps/app',
      packageRelativePath: 'src/app/sign-in.tsx',
      source: {
        path: 'apps/app/src/app/sign-in.tsx',
        hash: sha256(targetSource),
        line: 2,
        column: 3,
      },
      citationEndLine: 3,
      ownedOrigin: origin,
      signal: AbortSignal.timeout(10_000),
      cache,
    },
    EXPO_WEB_SINGLE_BUNDLE_PROFILE,
  )

  // Assert 1: Sealed flat map verifies line 2 in createBundleVerifier
  const verifier = createBundleVerifier(sealed.bundle, sealed.limits)
  assert.equal(verifier.originalLine({ lineNumber: 1, columnNumber: 0 }), 2)
  assert.equal(cache.mapReads, 1)

  // Act & Assert 2: Duplicate source paths across sections still refuse as ambiguous-source
  const ambiguous = await expectStudyError(() =>
    sealSingleBundleStop(
      {
        appRoot,
        packageRootRelative: 'apps/app',
        packageRelativePath: 'src/app/dup.tsx',
        source: {
          path: 'apps/app/src/app/dup.tsx',
          hash: sha256(duplicateSource),
          line: 1,
          column: 1,
        },
        citationEndLine: 1,
        ownedOrigin: origin,
        signal: AbortSignal.timeout(10_000),
        cache,
      },
      EXPO_WEB_SINGLE_BUNDLE_PROFILE,
    ),
  )
  assert.equal(ambiguous.code, 'EXPO_WEB_SEAL_FAILED')
  assert.equal(ambiguous.details?.reason, 'ambiguous-source')

  // Act & Assert 3: react-scripts-dev (allowIndexedMap absent) fetches /entry.map and refuses indexed maps as non-flat
  const reactScriptsCache = new SingleBundleCache()
  const reactScriptsErr = await expectStudyError(() =>
    readSingleServedBundle(
      origin,
      AbortSignal.timeout(10_000),
      reactScriptsCache,
      REACT_SCRIPTS_SINGLE_BUNDLE_PROFILE,
    ),
  )
  assert.equal(reactScriptsCache.mapReads, 1)
  assert.equal(reactScriptsErr.code, 'REACT_SCRIPTS_SEAL_FAILED')
  assert.equal(reactScriptsErr.details?.reason, 'map-unreadable')
  assert.equal(
    reactScriptsErr.details?.problem,
    'the source map is not a flat version 3 map',
  )
})

// Value: protects=OCR 1 regressions: out-of-order columns rejected, trailing/empty-semicolon overlaps rejected, early section/table byte bounds enforced before amplification, closing unmapped ';' charges segment limit cleanly, offset.column shifts only local line 0, VLQ 32-bit/field-count boundaries, and createBundleVerifier.isInAnotherOriginal ignores unmapped lines; fails_when=any of these invariants regresses; seam=pure flattener + createBundleVerifier
test('enforces column ordering, semicolon-span overlaps, pre-amplification limits, closing unmapped segment count, multi-line column offsets, VLQ bounds, and isInAnotherOriginal line checks', () => {
  const refusals = EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals

  // 1. Out-of-order generated columns on the same line (negative fields[0]) are rejected
  const unsortedErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/a.ts'],
              sourcesContent: ['a\n'],
              names: [],
              mappings: 'KAAA,J',
            },
          },
        ],
      },
      EXPO_WEB_SOURCE_MAP_LIMITS,
      refusals,
    ),
  )
  assert.equal(unsortedErr.details?.reason, 'map-unreadable')
  assert.match(String(unsortedErr.details?.problem), /out-of-order/)

  // 2. All four semicolon-span overlap forms are rejected while normal Metro trailing ';' followed by next line passes
  const overlapCases = [
    [
      {
        offset: { line: 0, column: 0 },
        map: { version: 3, sources: ['/a.ts'], mappings: 'AAAA;' },
      },
      {
        offset: { line: 0, column: 5 },
        map: { version: 3, sources: ['/b.ts'], mappings: 'AAAA' },
      },
    ],
    [
      {
        offset: { line: 0, column: 0 },
        map: { version: 3, sources: ['/a.ts'], mappings: 'AAAA;;;' },
      },
      {
        offset: { line: 1, column: 0 },
        map: { version: 3, sources: ['/b.ts'], mappings: 'AAAA' },
      },
    ],
    [
      {
        offset: { line: 0, column: 0 },
        map: { version: 3, sources: [], mappings: ';;;' },
      },
      {
        offset: { line: 0, column: 0 },
        map: { version: 3, sources: ['/b.ts'], mappings: 'AAAA' },
      },
    ],
    [
      {
        offset: { line: 0, column: 0 },
        map: { version: 3, sources: ['/a.ts'], mappings: 'AAAA' },
      },
      {
        offset: { line: 0, column: 5 },
        map: { version: 3, sources: [], mappings: ';' },
      },
      {
        offset: { line: 0, column: 8 },
        map: { version: 3, sources: ['/b.ts'], mappings: 'AAAA' },
      },
    ],
  ]
  for (const sections of overlapCases) {
    const err = expectStudyErrorSync(() =>
      flattenIndexedSourceMap(
        { version: 3, sections },
        EXPO_WEB_SOURCE_MAP_LIMITS,
        refusals,
      ),
    )
    assert.equal(err.details?.reason, 'map-unreadable')
    assert.match(String(err.details?.problem), /overlapping/)
  }

  // 3. Oversized sections array rejected before schema parse; null-padded sourcesContent refused by running byte bound
  const manySectionsLimits: SourceMapLimits = {
    bundleBytes: 4096,
    mapBytes: 4096,
    mappedGeneratedLines: 50,
    mappedSegments: 3,
    mappedScannedChars: 500,
  }
  const tooManySectionsErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [{}, {}, {}, {}],
      },
      manySectionsLimits,
      refusals,
    ),
  )
  assert.equal(tooManySectionsErr.details?.reason, 'map-limit')
  assert.equal(tooManySectionsErr.details?.limit, 'mapped-position-segments')

  const tinyBytesLimits: SourceMapLimits = {
    bundleBytes: 4096,
    mapBytes: 64,
    mappedGeneratedLines: 50,
    mappedSegments: 50,
    mappedScannedChars: 500,
  }
  const nullPadErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: Array.from({ length: 20 }, () => ''),
              mappings: 'AAAA',
            },
          },
        ],
      },
      tinyBytesLimits,
      refusals,
    ),
  )
  assert.equal(nullPadErr.details?.reason, 'map-limit')
  assert.equal(nullPadErr.details?.limit, 'map-bytes')

  // 4. Closing ';' for Node 24 trailing unmapped segment counts toward mappedSegments so walkSourceMapSegments agrees
  const exactTwoSegLimits: SourceMapLimits = {
    bundleBytes: 4096,
    mapBytes: 4096,
    mappedGeneratedLines: 10,
    mappedSegments: 2,
    mappedScannedChars: 200,
  }
  const trailingSegErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: { version: 3, sources: ['/a.ts'], mappings: 'AAAA,I' },
          },
        ],
      },
      exactTwoSegLimits,
      refusals,
    ),
  )
  assert.equal(trailingSegErr.details?.reason, 'map-limit')
  assert.equal(trailingSegErr.details?.limit, 'mapped-position-segments')

  // 5. Multi-line section with non-zero offset.column shifts ONLY local line 0; same-line section starting with ';AAAA' emits boundary guard at offset then col 0 on next line
  const multiLineFlat = flattenIndexedSourceMap(
    {
      version: 3,
      sections: [
        {
          offset: { line: 0, column: 0 },
          map: {
            version: 3,
            sources: ['/a.ts'],
            sourcesContent: ['a\n'],
            mappings: 'AAAA',
          },
        },
        {
          offset: { line: 0, column: 6 },
          map: {
            version: 3,
            sources: ['/b.ts'],
            sourcesContent: ['b0\nb1\n'],
            mappings: ';AAAA;AACA',
          },
        },
      ],
    },
    EXPO_WEB_SOURCE_MAP_LIMITS,
    refusals,
  )
  const walkedMulti: Array<{ line: number; col: number; src?: number }> = []
  assert.equal(
    walkSourceMapSegments(
      multiLineFlat.mappings,
      (s) =>
        walkedMulti.push({
          line: s.generatedLine,
          col: s.generatedColumn,
          ...(s.original ? { src: s.original.sourceIndex } : {}),
        }),
      EXPO_WEB_SOURCE_MAP_LIMITS,
    ),
    true,
  )
  assert.deepEqual(walkedMulti, [
    { line: 0, col: 0, src: 0 },
    { line: 0, col: 6 },
    { line: 1, col: 0, src: 1 },
    { line: 2, col: 0, src: 1 },
  ])

  // 6. Malformed VLQ field counts (2, 3, 6), truncated continuation ('g'), and 32-bit overflow ('ggggggE', 'gggggggA') are refused
  for (const badMapping of [
    'AA',
    'AAA',
    'AAAAAA',
    'g',
    'ggggggE',
    'gggggggA',
  ]) {
    const err = expectStudyErrorSync(() =>
      flattenIndexedSourceMap(
        {
          version: 3,
          sections: [
            {
              offset: { line: 0, column: 0 },
              map: {
                version: 3,
                sources: ['/a.ts'],
                names: ['n'],
                mappings: badMapping,
              },
            },
          ],
        },
        EXPO_WEB_SOURCE_MAP_LIMITS,
        refusals,
      ),
    )
    assert.equal(err.details?.reason, 'map-unreadable', badMapping)
  }

  // 7. createBundleVerifier.isInAnotherOriginal returns false on an unmapped generated line following another source
  const js = 'const other = 1\nconst unmapped = 2\nconst target = 3\n'
  const verifierTarget = createBundleVerifier({
    sourcePath: '/repo/target.ts',
    mapSource: '/repo/target.ts',
    scriptUrl: 'http://example.invalid/entry.bundle',
    source: 'const target = 3\n',
    javascript: js,
    sourceMap: JSON.stringify({
      version: 3,
      file: '',
      sourceRoot: '',
      sources: ['/repo/other.ts', '/repo/target.ts'],
      sourcesContent: ['const other = 1\n', 'const target = 3\n'],
      names: [],
      mappings: 'AAAA;;ACAA',
    }),
    chunkPath: '',
    chunkHash: sha256(js),
  })
  assert.equal(
    verifierTarget.isInAnotherOriginal({ lineNumber: 0, columnNumber: 0 }),
    true,
  )
  assert.equal(
    verifierTarget.isInAnotherOriginal({ lineNumber: 1, columnNumber: 0 }),
    false,
  )
  assert.equal(
    verifierTarget.isInAnotherOriginal({ lineNumber: 2, columnNumber: 0 }),
    false,
  )
})

// Value: protects=Expo SDK 57 and 58 readiness, supportedMajors public status contract (including fallback), refusal details, and API 1.61 alignment; fails_when=SDK 58 reports expo-sdk gap, SDK 56/59 pass, or supportedMajors is omitted from status or refusal; seam=real temp packages
test('accepts Expo SDK 57 and 58 in readiness and exposes supportedMajors in status, fallback, and refusals', async (context) => {
  // Arrange
  const makeExpoApp = async (version: string) => {
    const dir = await makeTempDir(context, `codebook-expo-${version}-`)
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'demo-expo',
        dependencies: { expo: version },
        scripts: { web: 'expo start --web --port 8081' },
      }),
    )
    await writeFile(
      join(dir, 'app.json'),
      JSON.stringify({
        expo: {
          platforms: ['web'],
          web: { bundler: 'metro', output: 'single' },
        },
      }),
    )
    for (const pkg of [
      ['expo', version],
      ['react-dom', '19.3.0'],
      ['react-native-web', '0.21.0'],
    ] as const) {
      await mkdir(join(dir, 'node_modules', pkg[0]), { recursive: true })
      await writeFile(
        join(dir, 'node_modules', pkg[0], 'package.json'),
        JSON.stringify({ name: pkg[0], version: pkg[1] }),
      )
    }
    return dir
  }
  const sdk57 = await makeExpoApp('57.0.25')
  const sdk58 = await makeExpoApp('58.0.26')
  const sdk56 = await makeExpoApp('56.0.3')
  const sdk59 = await makeExpoApp('59.0.0')

  // Act
  const [r57, r58, r56, r59, status58, statusFallback] = await Promise.all([
    readExpoWebPackageReadiness(sdk57, undefined),
    readExpoWebPackageReadiness(sdk58, undefined),
    readExpoWebPackageReadiness(sdk56, undefined),
    readExpoWebPackageReadiness(sdk59, undefined),
    readRepositoryAdapterReadiness(
      sdk58,
      process.execPath,
      AbortSignal.timeout(10_000),
    ),
    readRepositoryAdapterReadiness(
      join(sdk58, 'does-not-exist'),
      process.execPath,
      AbortSignal.timeout(10_000),
    ),
  ])
  const refusal = expoWebVersionRefusal('59.0.0')
  const help = expoWebHelp().expoWebQuickStart

  // Assert
  assert.equal(API_VERSION, '1.61')
  assert.equal(EXPO_WEB_58_MINIMUM_API, '1.61')
  assert.equal(EXPO_WEB_SUPPORTED_MAJOR, 57)
  assert.deepEqual([...EXPO_WEB_SUPPORTED_MAJORS], [57, 58])
  assert.equal(r57.readiness.ready, true)
  assert.deepEqual(r57.readiness.missing, [])
  assert.equal(r58.readiness.ready, true)
  assert.deepEqual(r58.readiness.missing, [])
  assert.equal(r56.readiness.ready, false)
  assert.deepEqual(r56.readiness.missing, ['expo-sdk'])
  assert.equal(r59.readiness.ready, false)
  assert.deepEqual(r59.readiness.missing, ['expo-sdk'])
  assert.equal(status58['expo-web-dev'].ready, true)
  assert.deepEqual(status58['expo-web-dev'].supportedMajors, [57, 58])
  assert.equal(statusFallback['expo-web-dev'].ready, false)
  assert.deepEqual(statusFallback['expo-web-dev'].supportedMajors, [57, 58])
  assert.deepEqual(refusal.details, {
    reason: 'expo-version',
    installedVersion: '59.0.0',
    supportedMajor: 57,
    supportedMajors: [57, 58],
    sideEffects: 'none',
  })
  assert.ok(help.status.supportedMajors.includes('[57, 58]'))
})

// Value: protects=empty zero-width section at same offset as a following mapped section on an already-mapped generated line, prototype-safe own-property checks, and early map-bytes enforcement during streaming; fails_when=empty boundary guard rejects same-offset following section or inherited prototype keys misclassify maps; seam=pure flattener + Node 24 SourceMap
test('handles zero-width empty section before same-offset mapped section, own-property checks, and early streaming map-bytes cap', () => {
  // Arrange
  const refusals = EXPO_WEB_SINGLE_BUNDLE_PROFILE.refusals
  const indexed = {
    version: 3,
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: {
          version: 3,
          sources: ['/repo/a.ts'],
          sourcesContent: ['const a = 1\n'],
          names: [],
          mappings: 'AAAA',
        },
      },
      {
        offset: { line: 0, column: 5 },
        map: {
          version: 3,
          sources: [],
          sourcesContent: [],
          names: [],
          mappings: '',
        },
      },
      {
        offset: { line: 0, column: 5 },
        map: {
          version: 3,
          sources: ['/repo/b.ts'],
          sourcesContent: ['const b = 2\n'],
          names: [],
          mappings: 'AAAA',
        },
      },
    ],
  }

  // Act
  const flat = flattenIndexedSourceMap(
    indexed,
    EXPO_WEB_SOURCE_MAP_LIMITS,
    refusals,
  )
  const sm = new SourceMap({
    version: 3,
    file: flat.file ?? '',
    sourceRoot: '',
    sources: flat.sources,
    sourcesContent: flat.sourcesContent ?? [],
    names: flat.names,
    mappings: flat.mappings,
  })
  const entryAt0 = sm.findEntry(0, 0) as SourceMapping
  const entryAt5 = sm.findEntry(0, 5) as SourceMapping

  // Assert: col 0 belongs to a.ts, col 5 belongs to b.ts without false overlap refusal
  assert.equal(entryAt0.originalSource, '/repo/a.ts')
  assert.equal(entryAt5.originalSource, '/repo/b.ts')

  // Prototype-inherited properties are ignored by isIndexedSourceMapObject and FLAT_ONLY_KEYS
  const inheritedSections = Object.create({ sections: [] }) as Record<
    string,
    unknown
  >
  assert.equal(isIndexedSourceMapObject(inheritedSections), false)
  const withInheritedMappings = Object.assign(
    Object.create({ mappings: 'AAAA' }),
    indexed,
  ) as Record<string, unknown>
  assert.equal(isIndexedSourceMapObject(withInheritedMappings), true)
  const flatInherited = flattenIndexedSourceMap(
    withInheritedMappings,
    EXPO_WEB_SOURCE_MAP_LIMITS,
    refusals,
  )
  assert.equal(flatInherited.sources.length, 2)

  // Early streaming map-bytes check triggers when limits.mapBytes < limits.mappedScannedChars
  const earlyBytesErr = expectStudyErrorSync(() =>
    flattenIndexedSourceMap(
      {
        version: 3,
        sections: [
          {
            offset: { line: 0, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/a.ts'],
              sourcesContent: ['a\n'],
              names: [],
              mappings: 'AAAA',
            },
          },
          {
            offset: { line: 200, column: 0 },
            map: {
              version: 3,
              sources: ['/repo/b.ts'],
              sourcesContent: ['b\n'],
              names: [],
              mappings: 'AAAA',
            },
          },
        ],
      },
      {
        ...EXPO_WEB_SOURCE_MAP_LIMITS,
        mapBytes: 120,
        mappedGeneratedLines: 500,
        mappedSegments: 500,
        mappedScannedChars: 500,
      },
      refusals,
    ),
  )
  assert.equal(earlyBytesErr.code, 'EXPO_WEB_SEAL_FAILED')
  assert.equal(earlyBytesErr.details?.reason, 'map-limit')
  assert.equal(earlyBytesErr.details?.limit, 'map-bytes')
})
