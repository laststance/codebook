import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test } from 'node:test'

import { bundleOfTurbopackChunk } from '../utils/bundleOfTurbopackChunk'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { turbopackScriptOf } from '../utils/turbopackScriptOf'
import { walkSourceMapSegments } from '../utils/walkSourceMapSegments'

import { vlq } from './utils/libraryBuildHarness'
import {
  madeMap,
  madeTurbopackChunk,
  placeOf,
  type MadeModule,
} from './utils/madeTurbopackChunk'

/** A file of a made-up shop, and the code that Turbopack makes of it. */
const TOTAL_SOURCE = [
  "import { rate } from './rate'",
  '',
  'export function total(price: number) {',
  '  const count = 2',
  '  const sum = price * count',
  '  return sum + rate(sum)',
  '}',
].join('\n')
const TOTAL_CODE = [
  '__turbopack_context__.s(["total", ()=>total]);',
  'var __TURBOPACK__imported__module__rate__ = __turbopack_context__.i("[project]/lib/rate.ts [app-rsc] (ecmascript)");',
  'function total(price) {',
  '    const count = 2;',
  '    const sum = price * count;',
  '    return sum + (0, __TURBOPACK__imported__module__rate__["rate"])(sum);',
  '}',
].join('\n')

/** The module of the file above. */
const totalModule = (change: Partial<MadeModule> = {}): MadeModule => ({
  name: '[project]/lib/total.ts [app-rsc] (ecmascript)',
  code: TOTAL_CODE,
  source: { address: 'file:///work/shop/lib/total.ts', text: TOTAL_SOURCE },
  ...change,
})

/** A pause in the shop, at the words of a chunk; no file of it stands on the disk. */
function pauseAt(
  { scriptText, mapText }: { scriptText: string; mapText: string },
  words: string,
  change: Partial<Parameters<typeof bundleOfTurbopackChunk>[0]> = {},
  otherFiles: Readonly<Record<string, string>> = {},
): ReturnType<typeof bundleOfTurbopackChunk> {
  const read = turbopackScriptOf({
    scriptText,
    mapText,
    scriptUrl: 'file:///work/shop/.next/dev/server/chunks/ssr/made._.js',
    chunkPath: '/work/shop/.next/dev/server/chunks/ssr/made._.js',
  })
  if (read.kind === 'refused') return read
  return bundleOfTurbopackChunk(
    {
      script: read.script,
      place: placeOf(scriptText, words),
      buildFolder: '/work/shop/.next/dev',
      sourcePath: '/work/shop/lib/total.ts',
      sourceText: TOTAL_SOURCE,
      ...change,
    },
    {
      platform: 'linux',
      realPathOf: (path) => path,
      textOf: (path) => otherFiles[path],
    },
  )
}

/** Says which module a pause is proven to be in, or why it is not. */
const answerOf = (proof: ReturnType<typeof bundleOfTurbopackChunk>): string =>
  proof.kind === 'bundle' ? proof.module.name : proof.reason

// Value: protects=a proven pause gives the bundle that the run's verifier takes, and the verifier leads the paused place to the line of the file; fails_when=the module's part of the map is cut wrongly, so the learner is shown another line; no_claim=what the debugger calls the place
test("a pause in a module of a chunk is proven to be at its line of the learner's file", () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    { name: '[project]/lib/first.ts [app-rsc] (ecmascript)', code: 'first()' },
    totalModule(),
  ])
  // Act
  const proof = pauseAt(chunk, 'const sum')
  // Assert
  assert.ok(proof.kind === 'bundle', answerOf(proof))
  assert.equal(proof.module.path, 'lib/total.ts')
  const place = placeOf(chunk.scriptText, 'const sum')
  const verified = createBundleVerifier(proof.bundle).verify(
    chunk.scriptText,
    TOTAL_SOURCE,
    { scriptId: '7', lineNumber: place.line, columnNumber: place.column },
    '7',
    5,
    3,
  )
  assert.equal(verified.mapping.originalSource, '/work/shop/lib/total.ts')
})

// Value: protects=what Next 16.5.3 and 15.5.9 wrote for made-up applications is proven: a Server Action, a middleware and what they call; fails_when=the real form of a chunk, its names or its map differ from the made-up ones of the other tests; no_claim=other versions
test('a chunk that Next wrote is proven at the lines of its files', async () => {
  // Arrange
  const chunks = [
    {
      folder: 'next-16.5.3',
      root: '/Users/lume/trials/turbo/app16',
      buildFolder: '.next/dev',
      stops: {
        'app/orders/new/actions.ts': 'const order =',
        'lib/orders.ts': 'orders.push(order)',
      },
    },
    {
      folder: 'next-15.5.9',
      root: '/Users/lume/trials/turbo/guarded-node15',
      buildFolder: '.next',
      stops: {
        'middleware.ts': 'const visitor',
        'lib/session.ts': 'const isKnown',
      },
    },
  ]
  const read = (folder: string, file: string) =>
    readFile(
      join(__dirname, '../../src/tests/fixtures/turbopack-chunk', folder, file),
      'utf8',
    )
  // Act
  const answers: string[] = []
  for (const { folder, root, buildFolder, stops } of chunks) {
    const scriptText = await read(folder, 'chunk.js.txt')
    const mapText = await read(folder, 'chunk.js.map.txt')
    for (const [file, words] of Object.entries(stops))
      answers.push(
        answerOf(
          pauseAt({ scriptText, mapText }, words, {
            buildFolder: `${root}/${buildFolder}`,
            sourcePath: `${root}/${file}`,
            sourceText: await read(folder, `${basename(file)}.txt`),
          }),
        ),
      )
  }
  // Assert
  assert.deepEqual(answers, [
    '[project]/app/orders/new/actions.ts [app-rsc] (ecmascript)',
    '[project]/lib/orders.ts [app-rsc] (ecmascript)',
    '[project]/middleware.ts [middleware] (ecmascript)',
    '[project]/lib/session.ts [middleware] (ecmascript)',
  ])
})

/** The chunks that Next 16.5.3 wrote for a made-up shop with another compiler than its own, and places of its files with the line of each. */
const OTHER_COMPILERS = [
  {
    says: 'Babel',
    folder: 'next-16.5.3-babel',
    root: '/private/tmp/tea-shop/babel',
    stops: [
      ['app/page.tsx', 'const heading', 6],
      ['app/page.tsx', 'return /*', 7],
      ['lib/teas.ts', 'const pick', 12],
      ['lib/teas.ts', 'const count', 15],
      ['lib/teas.ts', 'if (tea.price', 18],
    ],
  },
  {
    says: 'the React Compiler',
    folder: 'next-16.5.3-react-compiler',
    root: '/private/tmp/tea-shop/compiler',
    stops: [
      ['components/basket.tsx', 'const before', 10],
      ['components/basket.tsx', 'const amount', 15],
      ['components/basket.tsx', 'const tax', 18],
      ['components/basket.tsx', 't3 = teas.map', 21],
    ],
  },
] as const

for (const { says, folder, root, stops } of OTHER_COMPILERS) {
  const read = (file: string) =>
    readFile(
      join(__dirname, '../../src/tests/fixtures/turbopack-chunk', folder, file),
      'utf8',
    )
  /** Pauses at each of the places, with a map that is moved by some lines. */
  const pausesWithMapMovedBy = async (lines: number) => {
    const scriptText = await read('chunk.js.txt')
    const map = JSON.parse(await read('chunk.js.map.txt'))
    for (const section of map.sections) section.offset.line += lines
    return Promise.all(
      stops.map(async ([file, words]) => ({
        place: placeOf(scriptText, words),
        proof: pauseAt({ scriptText, mapText: JSON.stringify(map) }, words, {
          buildFolder: `${root}/.next/dev`,
          sourcePath: `${root}/${file}`,
          sourceText: await read(`${basename(file)}.txt`),
        }),
      })),
    )
  }

  // Value: protects=an ordinary application whose files Babel or the React Compiler compiles pauses in them; fails_when=places of the map behind the end of a line, or names that the compiler gives, speak against the whole module, and the learner reads that Next built it anew; seam=real chunks of a made-up shop; no_claim=Next 15
  test(`the lines of a file that ${says} compiled are proven`, async () => {
    // Act
    const pauses = await pausesWithMapMovedBy(0)

    // Assert
    assert.deepEqual(
      pauses.map(({ proof, place }) =>
        proof.kind === 'bundle'
          ? createBundleVerifier(proof.bundle).originalLine({
              lineNumber: place.line,
              columnNumber: place.column,
            })
          : proof.reason,
      ),
      stops.map(([, , line]) => line),
    )
  })

  // Value: protects=the learner is never shown a neighbouring line as the one that ran, whatever compiler wrote the module; fails_when=the words of a module of this compiler are taken as proof where they stand elsewhere
  test(`a map that is off by some lines is refused for a file that ${says} compiled`, async () => {
    // Act
    const pauses = (
      await Promise.all([1, 2, 3].map(pausesWithMapMovedBy))
    ).flat()

    // Assert
    assert.deepEqual(
      pauses.filter(({ proof }) => proof.kind === 'bundle'),
      [],
    )
  })
}

// Value: protects=each copy of a file in one chunk is proven with its own part of the map; fails_when=the first copy's part answers for the second, whose lines stand elsewhere; no_claim=which copy counts for a stop
test('two copies of a file in one chunk are proven each as itself', () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    totalModule({ code: `${TOTAL_CODE}\nonlyInData()` }),
    totalModule({
      name: '[project]/lib/total.ts [app-ssr] (ecmascript)',
      code: `onlyInHtml()\n${TOTAL_CODE}`,
    }),
  ])
  const second = placeOf(chunk.scriptText, 'const count', 'onlyInHtml')
  // Act
  const proofs = [
    pauseAt(chunk, 'const count'),
    pauseAt(chunk, '', { place: second }),
  ]
  // Assert
  assert.deepEqual(proofs.map(answerOf), [
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
    '[project]/lib/total.ts [app-ssr] (ecmascript)',
  ])
})

// Value: protects=a file is found whatever signs its path holds, decoded once from the map's address; fails_when=`%2523` is decoded twice or `%23` cuts the address, so the learner's file is never found; no_claim=names that no disk takes
test('a file whose name holds signs of an address is found', () => {
  // Arrange
  const files = {
    'lib/a%20b.ts': 'lib/a b.ts',
    'lib/no%231.ts': 'lib/no#1.ts',
    'lib/50%25.ts': 'lib/50%.ts',
    'lib/a%2523.ts': 'lib/a%23.ts',
    'lib/caf%C3%A9.ts': 'lib/café.ts',
    'lib/say%20%22hi%22.ts': 'lib/say "hi".ts',
    'app/[id]/total.ts': 'app/[id]/total.ts',
  }
  // Act
  const proofs = Object.entries(files).map(([address, path]) => {
    const chunk = madeTurbopackChunk([
      totalModule({
        name: `[project]/${path} [app-rsc] (ecmascript)`,
        source: { address: `file:///work/shop/${address}`, text: TOTAL_SOURCE },
      }),
    ])
    return pauseAt(chunk, 'const sum', { sourcePath: `/work/shop/${path}` })
  })
  // Assert
  assert.deepEqual(
    proofs.map(({ kind }) => kind),
    ['bundle', 'bundle', 'bundle', 'bundle', 'bundle', 'bundle', 'bundle'],
  )
})

// Value: protects=a Windows path is led to its file, and the run's verifier takes its bundle; fails_when=the drive's letter is read as the scheme of an address or the backslashes hide the name; no_claim=a run on Windows
test('a file on a Windows drive is found', () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    totalModule({
      source: {
        address: 'file:///C:/work/shop/lib/total.ts',
        text: TOTAL_SOURCE,
      },
    }),
  ])
  const place = placeOf(chunk.scriptText, 'const sum')
  const read = turbopackScriptOf({
    ...chunk,
    scriptUrl: 'file:///C:/work/shop/.next/dev/server/chunks/made._.js',
    chunkPath: 'C:\\work\\shop\\.next\\dev\\server\\chunks\\made._.js',
  })
  assert.ok(read.kind === 'script')
  // Act
  const proof = bundleOfTurbopackChunk(
    {
      script: read.script,
      place,
      buildFolder: 'c:\\work\\shop\\.next\\dev',
      sourcePath: 'C:\\work\\shop\\lib\\total.ts',
      sourceText: TOTAL_SOURCE,
    },
    {
      platform: 'win32',
      realPathOf: (path) => path,
      textOf: () => undefined,
    },
  )
  // Assert
  assert.ok(proof.kind === 'bundle', answerOf(proof))
  assert.equal(
    createBundleVerifier(proof.bundle).originalLine({
      lineNumber: place.line,
      columnNumber: place.column,
    }),
    5,
  )
})

// Value: protects=a file of the same relative path in another application of the repository is another file; fails_when=the module's name alone decides, so a pause in the second shop counts for the first; no_claim=files that two applications share
test('the same path in another application is not the file of the stop', () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    totalModule({
      name: '[project]/apps/second/lib/total.ts [app-rsc] (ecmascript)',
      source: {
        address: 'file:///work/apps/second/lib/total.ts',
        text: TOTAL_SOURCE,
      },
    }),
  ])
  // Act
  const proofs = ['first', 'second'].map((shop) =>
    pauseAt(chunk, 'const sum', {
      buildFolder: '/work/apps/second/.next/dev',
      sourcePath: `/work/apps/${shop}/lib/total.ts`,
    }),
  )
  // Assert
  assert.deepEqual(proofs.map(answerOf), [
    'other-file',
    '[project]/apps/second/lib/total.ts [app-rsc] (ecmascript)',
  ])
})

// Value: protects=the page's stand-in for a Server Action never counts as the action, though its map names the action's file; fails_when=the map alone decides, so a pause while the page loads reads as the action; no_claim=the action itself, which runs in the server
test("the page's stand-in for a Server Action is not the action", () => {
  // Arrange
  const chunk = madeTurbopackChunk(
    [
      totalModule({
        name: '[project]/lib/data:02993f [app-client] (ecmascript) <text/javascript>',
        code: 'const total = createServerReference("40ea5e88")',
      }),
    ],
    'page',
  )
  // Act
  const proof = pauseAt(chunk, 'const total')
  // Assert
  assert.equal(answerOf(proof), 'server-action-stand-in')
})

// Value: protects=code that Next writes in the place of a file is not the file; fails_when=the server's stand-in for a Client Component counts as the component; no_claim=which kinds of code there are
test('a module that Next writes itself is not the file it stands for', () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    totalModule({
      name: '[project]/lib/total.ts [app-rsc] (client reference proxy)',
    }),
  ])
  // Act
  const proof = pauseAt(chunk, 'const sum')
  // Assert
  assert.equal(answerOf(proof), 'generated-module')
})

// Value: protects=the module's name and its map have to name one file; fails_when=a map that leads into another file of the repository is believed; no_claim=which of the two is right
test('a map that names another file than the module is not believed', () => {
  // Arrange
  const named = (name: string) =>
    madeTurbopackChunk([
      totalModule({ name: `[project]/${name} [app-rsc] (ecmascript)` }),
    ])
  // Act
  const proofs = [
    pauseAt(named('lib/rate.ts'), 'const sum'),
    // The end of the path alone fits; the project would begin inside `lib`, below the application.
    pauseAt(named('total.ts'), 'const sum'),
  ]
  // Assert
  assert.deepEqual(proofs.map(answerOf), [
    'name-and-map-disagree',
    'name-and-map-disagree',
  ])
})

// Value: protects=a library that was built before Next read it is proven through its built file; fails_when=the module's name, which is the built file's, is held against the map, which leads on to the source; no_claim=how the built file of a stop is found
test("a library's source is proven through the file that was built of it", () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    totalModule({ name: '[project]/lib/dist/total.js [app-rsc] (ecmascript)' }),
  ])
  // Act
  const proofs = [
    pauseAt(chunk, 'const sum', {
      builtPath: '/work/shop/lib/dist/total.js',
    }),
    pauseAt(chunk, 'const sum', { builtPath: '/work/shop/lib/dist/rate.js' }),
  ]
  // Assert
  assert.deepEqual(proofs.map(answerOf), [
    '[project]/lib/dist/total.js [app-rsc] (ecmascript)',
    'name-and-map-disagree',
  ])
})

// Value: protects=only the text that the learner sees counts; fails_when=an older text of the file ran and the learner is shown the new one as if it had; no_claim=which edit it was
test('a module compiled from another text of the file is refused', () => {
  // Arrange
  const chunk = madeTurbopackChunk([totalModule()])
  // Act
  const proof = pauseAt(chunk, 'const sum', {
    sourceText: TOTAL_SOURCE.replace('count = 2', 'count = 3'),
  })
  // Assert
  assert.equal(answerOf(proof), 'source-changed')
})

// Value: protects=what the compiler wrote itself is no line of the file; fails_when=a pause in code that Turbopack writes in front of, between or behind the file's own, or in a module without a map, is given to the nearest line or to the module before; no_claim=mapped code
test('a place that the map leads nowhere is refused', () => {
  // Arrange
  const chunk = madeTurbopackChunk([
    totalModule({
      code: `${TOTAL_CODE}\n__turbopack_context__.k.register(total);`,
    }),
    {
      name: '[project]/lib/bare.ts [app-rsc] (ecmascript)',
      code: 'withoutMap()',
    },
  ])
  const { line } = placeOf(chunk.scriptText, 'const sum')
  // Act
  const answers = {
    inFront: answerOf(pauseAt(chunk, '__turbopack_context__.s(')),
    behind: answerOf(pauseAt(chunk, '__turbopack_context__.k.')),
    beforeTheFirstWordOfALine: answerOf(
      pauseAt(chunk, '', { place: { line, column: 0 } }),
    ),
    inAModuleWithoutAMap: answerOf(pauseAt(chunk, 'withoutMap()')),
  }
  // Assert
  assert.deepEqual(answers, {
    inFront: 'place-unmapped',
    behind: 'place-unmapped',
    beforeTheFirstWordOfALine: 'place-unmapped',
    inAModuleWithoutAMap: 'place-unmapped',
  })
})

// Value: protects=the statement that Turbopack writes for an import is named as the compiler's; fails_when=it counts as a line of the file that ran, or reads as a map of another build, which sends the learner after a fault that is none; no_claim=an import that is waited for in the code
test('a pause at an import of the file is refused as a statement of the compiler', () => {
  // Arrange
  const chunk = madeTurbopackChunk([totalModule()])
  const mapText = JSON.stringify({
    version: 3,
    sections: [
      {
        offset: placeOf(chunk.scriptText, 'var __TURBOPACK__'),
        map: {
          version: 3,
          sources: ['file:///work/shop/lib/total.ts'],
          sourcesContent: [TOTAL_SOURCE],
          names: [],
          mappings: 'AAAA',
        },
      },
    ],
  })
  // Act
  const proof = pauseAt({ ...chunk, mapText }, 'var __TURBOPACK__')
  // Assert
  assert.equal(answerOf(proof), 'compiler-statement')
})

// Value: protects=a map that a rebuild wrote beside an older chunk is seen, though both hold the learner's text; fails_when=the module's part of the map is believed because its file fits, and the learner sees a neighbouring line; no_claim=a rebuild that leaves the paused statement and its place as they were
test('a map that is newer than its chunk is refused', () => {
  // Arrange
  const before = {
    name: '[project]/lib/first.ts [app-rsc] (ecmascript)',
    code: 'first()',
  }
  const { scriptText } = madeTurbopackChunk([before, totalModule()])
  const mapWith = (lines: string): string =>
    madeTurbopackChunk([{ ...before, code: `first()${lines}` }, totalModule()])
      .mapText
  const older = TOTAL_CODE.replace('const count = 2', 'const count = 3')
  // Act
  const proofs = {
    unchanged: pauseAt({ scriptText, mapText: mapWith('') }, 'return sum'),
    oneLineFurther: pauseAt(
      { scriptText, mapText: mapWith('\nsecond()') },
      'return sum',
    ),
    farAway: pauseAt(
      { scriptText, mapText: mapWith('\nsecond()'.repeat(8)) },
      'return sum',
    ),
    anotherNumber: pauseAt(
      {
        scriptText: scriptText.replace(TOTAL_CODE, older),
        mapText: mapWith(''),
      },
      'const count = 3',
    ),
  }
  // Assert
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(proofs).map(([name, proof]) => [name, answerOf(proof)]),
    ),
    {
      unchanged: '[project]/lib/total.ts [app-rsc] (ecmascript)',
      oneLineFurther: 'map-of-another-build',
      farAway: 'place-unmapped',
      anotherNumber: 'map-of-another-build',
    },
  )
})

// Value: protects=a map that is off by a line is seen also where the neighbouring line holds the same words; fails_when=only the paused statement is looked at, so the second of two equal lines reads as the first; no_claim=a map that is off within a line
test('a map that is off by a line is refused between two equal lines', () => {
  // Arrange
  const text = ['step(1)', 'step(1)', 'finish(count)'].join('\n')
  const steps = totalModule({
    code: text,
    source: { address: 'file:///work/shop/lib/total.ts', text },
  })
  const first = {
    name: '[project]/lib/first.ts [app-rsc] (ecmascript)',
    code: 'first()',
  }
  const { scriptText } = madeTurbopackChunk([first, steps])
  const { mapText } = madeTurbopackChunk([
    { ...first, code: 'first()\nsecond()' },
    steps,
  ])
  // Act
  const proof = pauseAt({ scriptText, mapText }, '', {
    place: placeOf(scriptText, 'step(1)', 'step(1)'),
    sourceText: text,
  })
  // Assert
  assert.equal(answerOf(proof), 'map-of-another-build')
})

// Value: protects=a statement that holds one word of the line is not enough where the rest of the module stands elsewhere: lines of a table look alike; fails_when=the words that every row has carry the proof, and a neighbouring line reads as the one that ran
test('a map that is off by a row of a table is refused although every row has the same words', () => {
  // Arrange
  const names = ['Assam', 'Oolong', 'Sencha', 'Matcha', 'Earl', 'Rooibos']
  const rows = names.map((name) => `add({ name: ${name}, price: rate })`)
  const text = rows.join('\n')
  const table = totalModule({
    code: text,
    source: { address: 'file:///work/shop/lib/total.ts', text },
  })
  const first = {
    name: '[project]/lib/first.ts [app-rsc] (ecmascript)',
    code: 'first()',
  }
  const { scriptText } = madeTurbopackChunk([first, table])
  const { mapText } = madeTurbopackChunk([
    { ...first, code: 'first()\nsecond()' },
    table,
  ])
  // Act
  const proofs = [
    pauseAt(madeTurbopackChunk([first, table]), rows[3]!, { sourceText: text }),
    pauseAt({ scriptText, mapText }, rows[3]!, { sourceText: text }),
  ]
  // Assert
  assert.deepEqual(proofs.map(answerOf), [
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
    'map-of-another-build',
  ])
})

// Value: protects=a line that computes with another variable than the one the learner reads is not shown as theirs; fails_when=one word of the statement and the rest of the module are enough, or a name that stands on the statement's own line counts against it; seam=the map names the variable at its place, and Babel's leads a parameter to the type beside it
test('a statement with a variable of another line than the map leads to is refused', () => {
  // Arrange
  const text = 'function pick(left, right, more) {\n  return left + right\n}'
  const chunk = madeTurbopackChunk([
    totalModule({
      code: text,
      source: { address: 'file:///work/shop/lib/total.ts', text },
    }),
  ])
  const pauseBeside = (ran: string) =>
    answerOf(
      pauseAt(
        {
          ...chunk,
          scriptText: chunk.scriptText.replace('return left + right', ran),
        },
        ran,
        { sourceText: text },
      ),
    )

  // Act
  const answers = [
    'return more + right',
    // A name of the same line.
    'return right + left',
    // The compiler keeps the value in a variable of its own.
    'return left0 + right',
    'return t9 + right',
  ].map(pauseBeside)

  // Assert
  assert.deepEqual(answers, [
    'map-of-another-build',
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
  ])
})

// Value: protects=the same where one name is a part of the other, as `id` is of `paid`; fails_when=the names of the line are compared letter by letter, so the one that ran seems to stand there
test('a statement with a variable whose name is part of the one the map names is refused', () => {
  // Arrange
  const text = 'function pick(paid, id) {\n  return paid\n}'
  const chunk = madeTurbopackChunk([
    totalModule({
      code: text,
      source: { address: 'file:///work/shop/lib/total.ts', text },
    }),
  ])
  const ran = 'return id  '
  // Act
  const proof = pauseAt(
    { ...chunk, scriptText: chunk.scriptText.replace('return paid', ran) },
    ran,
    { sourceText: text },
  )
  // Assert
  assert.equal(answerOf(proof), 'map-of-another-build')
})

// Value: protects=a stop on a very large table is proven as any other; fails_when=its places are handed to one call, which ends the run with a stack that is too small
test('a statement of two hundred thousand names is proven', () => {
  // Arrange
  const text = `const table = [${'row, '.repeat(200_000)}]`
  const chunk = madeTurbopackChunk([
    totalModule({
      code: text,
      source: { address: 'file:///work/shop/lib/total.ts', text },
    }),
  ])

  // Act
  const proof = pauseAt(chunk, 'const table', { sourceText: text })

  // Assert
  assert.equal(answerOf(proof), '[project]/lib/total.ts [app-rsc] (ecmascript)')
})

// Value: protects=a line that computes with another number than the learner reads is refused, however the number is written; fails_when=a number ends at the sign of its exponent and counts as none
test('a statement with another small number than the source is refused', () => {
  // Arrange
  const text = 'const least = 1e-8\nconst most = 0xe - 1'
  const chunk = madeTurbopackChunk([
    totalModule({
      code: text,
      source: { address: 'file:///work/shop/lib/total.ts', text },
    }),
  ])
  const pauseBeside = (words: string, ran: string) =>
    answerOf(
      pauseAt(
        { ...chunk, scriptText: chunk.scriptText.replace(words, ran) },
        ran,
        { sourceText: text },
      ),
    )

  // Act
  const answers = [
    pauseBeside('const least = 1e-8', 'const least = 1e-9'),
    // The same number, written otherwise.
    pauseBeside('const least = 1e-8', 'const least = 1E-08'),
    pauseBeside('const most = 0xe - 1', 'const most = 0xe - 1'),
  ]

  // Assert
  assert.deepEqual(answers, [
    'map-of-another-build',
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
  ])
})

// Value: protects=the other tests of this file: a made-up map leads each word to its own place; fails_when=the second of two same words on a line is mapped at the first
test('the made-up map leads two same words of a line to two places', () => {
  // Arrange
  const text = 'sum(sum)'
  const { mappings } = madeMap({
    code: text,
    source: { address: 'file:///work/shop/lib/total.ts', text },
  })
  const places: number[][] = []

  // Act
  walkSourceMapSegments(String(mappings), ({ generatedColumn, original }) => {
    places.push([generatedColumn, original!.column])
  })

  // Assert
  assert.deepEqual(places, [
    [0, 0],
    [4, 4],
  ])
})

// Value: protects=code that the compiler added at a line of the file is no run of that line; fails_when=a statement without any word of the source counts because its module is the right one; seam=the React Compiler keeps values in `$[1]`
test('a statement of the compiler inside a proven module is refused as its own', () => {
  // Arrange
  const chunk = madeTurbopackChunk([totalModule()])
  const scriptText = chunk.scriptText.replace(
    'const count = 2',
    'cache[1] = memo0',
  )
  // Act
  const proof = pauseAt({ ...chunk, scriptText }, 'cache[1]')
  // Assert
  assert.equal(answerOf(proof), 'compiler-statement')
})

/** Writes the mappings of code that stands one part behind the other, each part made of a source of its own. */
function mappingsOfParts(
  parts: readonly {
    code: string
    source: { address: string; text: string }
    index: number
  }[],
): string {
  const previous = { source: 0, line: 0, column: 0 }
  return parts
    .flatMap(({ code, source, index }) => {
      const lines = code.split('\n').map(() => ({ column: 0, written: '' }))
      const { mappings } = madeMap({ code, source })
      walkSourceMapSegments(
        String(mappings),
        ({ generatedLine, generatedColumn, original }) => {
          const line = lines[generatedLine]!
          const fields = [
            generatedColumn - line.column,
            index - previous.source,
            original!.line - previous.line,
            original!.column - previous.column,
          ]
          line.written += `${line.written && ','}${fields.map(vlq).join('')}`
          line.column = generatedColumn
          Object.assign(previous, {
            source: index,
            line: original!.line,
            column: original!.column,
          })
        },
      )
      return lines.map(({ written }) => written)
    })
    .join(';')
}

// Value: protects=a file into which a loader wrote code of a template pauses; fails_when=the words of the template are looked for in the learner's file, where they do not stand, and the learner reads that Next built it anew; no_claim=a loader that Next itself brings
test('a module with code from a second file is judged by the words of its own', () => {
  // Arrange
  // Its words stand where the learner's file has others, and it is written twice.
  const template = [
    '',
    '',
    'layout.renderin.again(theme, footer)',
    '  watch(timer,  4)',
    '  close(tab,  panel,  frame)',
    '  leaves(top,  page,end)',
  ].join('\n')
  const chunk = madeTurbopackChunk([
    totalModule({ code: [template, template, TOTAL_CODE].join('\n') }),
  ])
  const sources = [
    { address: 'file:///work/shop/lib/total.ts', text: TOTAL_SOURCE },
    { address: 'file:///work/shop/loader/template.js', text: template },
  ]
  const map = JSON.parse(chunk.mapText)
  map.sections[0].map = {
    version: 3,
    sources: sources.map(({ address }) => address),
    sourcesContent: sources.map(({ text }) => text),
    names: [],
    mappings: mappingsOfParts([
      { code: template, source: sources[1]!, index: 1 },
      { code: template, source: sources[1]!, index: 1 },
      { code: TOTAL_CODE, source: sources[0]!, index: 0 },
    ]),
  }
  // Act
  const proof = pauseAt({ ...chunk, mapText: JSON.stringify(map) }, 'const sum')
  // Assert
  assert.equal(answerOf(proof), '[project]/lib/total.ts [app-rsc] (ecmascript)')
})

// Value: protects=a file that an editor saved with a byte order mark pauses; fails_when=the mark counts as a change of the file, and the learner reads that a new run would show the new code; seam=Next 16.5.3 writes the text without the mark into its map (measured 2027-01-01)
test('a file with a byte order mark at its beginning is proven', () => {
  // Arrange
  const chunk = madeTurbopackChunk([totalModule()])
  // Act
  const proof = pauseAt(chunk, 'const sum', {
    sourceText: `\uFEFF${TOTAL_SOURCE}`,
  })
  // Assert
  assert.equal(answerOf(proof), '[project]/lib/total.ts [app-rsc] (ecmascript)')
})

/** A file that holds a sign which ends a line for V8 and not for the map of the module: text pasted from a word processor. */
const PASTED_SOURCE = [
  'export function early(rate) {',
  '  return rate',
  '}',
  "export const note = 'one\u2028two'",
  'export function late(price) {',
  '  return price',
  '}',
].join('\n')
const pastedModule: MadeModule = {
  name: '[project]/lib/pasted.ts [app-rsc] (ecmascript)',
  code: PASTED_SOURCE.replaceAll('export ', ''),
  source: { address: 'file:///work/shop/lib/pasted.ts', text: PASTED_SOURCE },
}

// Value: protects=a proven stop is sealed although another file of the same script holds a Unicode line separator; fails_when=the verifier counts the lines of the script otherwise than V8, and a place that was judged right is "outside executed source"; seam=Next 16.5.3 counts the sign where it says at which line a module begins (measured 2027-01-01)
test('a stop behind a file with a line separator is sealed at its line', () => {
  // Arrange
  const { scriptText, mapText } = madeTurbopackChunk([
    pastedModule,
    totalModule(),
  ])
  const place = placeOf(scriptText, 'const sum')
  // Act
  const proof = pauseAt({ scriptText, mapText }, 'const sum')
  // Assert
  assert.ok(proof.kind === 'bundle', answerOf(proof))
  const verified = createBundleVerifier(proof.bundle).verify(
    scriptText,
    TOTAL_SOURCE,
    { scriptId: '7', lineNumber: place.line, columnNumber: place.column },
    '7',
    5,
    3,
  )
  assert.equal(verified.mapping.originalLine, 4)
  // The end of a long line, behind which a short one stands.
  const { line, column } = placeOf(scriptText, '(sum)')
  assert.equal(
    createBundleVerifier(proof.bundle).originalLine({
      lineNumber: line,
      columnNumber: column,
    }),
    6,
  )
})

// Value: protects=the learner is told which sign to take out of the file, and is never shown the line above for the one that ran; fails_when=a place behind the sign is judged by a map that is a line off
test('a stop behind a line separator of its own file is refused for that sign', () => {
  // Arrange
  const chunk = madeTurbopackChunk([pastedModule])
  const file = {
    sourcePath: '/work/shop/lib/pasted.ts',
    sourceText: PASTED_SOURCE,
  }
  // Act
  const answers = ['return rate', 'return price'].map((words) =>
    answerOf(pauseAt(chunk, words, file)),
  )
  // Assert
  assert.deepEqual(answers, [
    '[project]/lib/pasted.ts [app-rsc] (ecmascript)',
    'line-separator',
  ])
})

// Value: protects=a stop that is asked for at a line of a comment moves to the code behind it; fails_when=a line inside a block comment, which the compiler keeps and maps, counts as a line that runs
test('a line inside a kept comment is no line of code', () => {
  // Arrange
  const text = ['/*', ' first note', ' */', 'const count = 2'].join('\n')
  const chunk = madeTurbopackChunk([
    totalModule({
      code: text,
      source: { address: 'file:///work/shop/lib/total.ts', text },
    }),
  ])
  // Act
  const proof = pauseAt(chunk, 'const count', { sourceText: text })
  // Assert
  assert.ok(proof.kind === 'bundle', answerOf(proof))
  const verifier = createBundleVerifier(proof.bundle)
  assert.deepEqual(verifier.mappedPositions(2, 2).positions, [])
  assert.equal(verifier.mappedPositions(4, 4).positions[0]?.line, 4)
})

// Value: protects=what the compiler writes in another way does not speak against the map; fails_when=a line with `process.env.NODE_ENV`, an import under another name or a renamed variable is refused as one of another build; no_claim=every rewriting of the compiler
test('a statement that the compiler wrote in other words is still proven', () => {
  // Arrange
  const sourceText = [
    "import { rate as factor } from './rate'",
    'function shown(price) {',
    "  if (process.env.NODE_ENV !== 'production') return price",
    '  return factor(price)',
    '}',
  ].join('\n')
  const mapped = madeTurbopackChunk([
    totalModule({
      code: sourceText.replace(/^.*\n/, ''),
      source: { address: 'file:///work/shop/lib/total.ts', text: sourceText },
    }),
  ])
  // Turbopack writes its own words at the places that the map keeps for the source's.
  const scriptText = mapped.scriptText
    .replace('process.env.NODE_ENV', '("TURBOPACK time",1)')
    .replace('return price', 'return price1')
    .replace('factor(price)', '__TURBOPACK__rate__["rate"](price)')
  // Act
  const proofs = [
    pauseAt({ ...mapped, scriptText }, 'if (', { sourceText }),
    pauseAt({ ...mapped, scriptText }, 'return __TURBOPACK__', { sourceText }),
  ]
  // Assert
  assert.deepEqual(proofs.map(answerOf), [
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
    '[project]/lib/total.ts [app-rsc] (ecmascript)',
  ])
})

for (const { says, otherFiles, answer } of [
  {
    says: 'a second folder above the build holds the same file with the same text',
    otherFiles: { '/work/lib/total.ts': TOTAL_SOURCE },
    answer: 'two-files',
  },
  {
    says: 'a second folder holds another text under that name',
    otherFiles: { '/work/lib/total.ts': 'export const total = 1\n' },
    answer: 'bundle',
  },
])
  // Value: protects=an application in a repository whose root has a file of the same name and text: the learner never sees the run of the other file as this one's; fails_when=the first folder that fits is taken; seam=the map of the Edge runtime's scripts before Next 16.5, which names no folder
  test(`where a map names no folder and ${says}, the pause is ${answer === 'bundle' ? 'proven' : 'not counted'}`, () => {
    // Arrange
    const chunk = madeTurbopackChunk([
      totalModule({
        source: {
          address: 'turbopack:///[project]/lib/total.ts',
          text: TOTAL_SOURCE,
        },
      }),
    ])

    // Act
    const proof = pauseAt(chunk, 'price * count', {}, otherFiles)

    // Assert
    assert.equal(proof.kind === 'refused' ? proof.reason : proof.kind, answer)
  })
