import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { GeneratedPlace } from '../utils/placedText'
import { turbopackChunkOf, turbopackModuleAt } from '../utils/turbopackModuleAt'

import { madeTurbopackChunk, placeOf } from './utils/madeTurbopackChunk'

/** Reads a script and asks for the module at one of its places. */
function moduleAt(
  scriptText: string,
  place: GeneratedPlace,
): ReturnType<typeof turbopackModuleAt> {
  const read = turbopackChunkOf(scriptText)
  return read.kind === 'chunk' ? turbopackModuleAt(read.chunk, place) : read
}

/** Says what a place of a script is: its module's path and layer, or the reason why none is known. */
function answerAt(scriptText: string, words: string, behind?: string): string {
  const found = moduleAt(scriptText, placeOf(scriptText, words, behind))
  return found.kind === 'module'
    ? `${found.module.path} in ${found.module.layer}`
    : found.reason
}

// Value: protects=the module of a pause is found in every form in which Next 15 and 16 write a chunk; fails_when=one form is read as no chunk, so no stop in it ever counts; no_claim=what a module without a readable name is
test('a paused place is led to its module in each form of a chunk', () => {
  // Arrange
  const modules = [
    {
      name: '[project]/app/orders/page.tsx [app-rsc] (ecmascript)',
      code: 'const orders = 1',
    },
    { name: '[project]/lib/total.ts [app-rsc] (ecmascript)', code: 'total()' },
    { name: '[project]/lib/count.ts [app-rsc] (ecmascript)', code: 'count()' },
  ]
  const forms = [
    'server',
    'page',
    'strict-in-front',
    'plain',
    'object',
  ] as const
  // Act
  const answers = forms.map((form) => {
    const { scriptText } = madeTurbopackChunk(modules, form)
    return [
      answerAt(scriptText, 'const orders'),
      answerAt(scriptText, 'total()'),
      answerAt(scriptText, 'count()'),
    ]
  })
  // Assert
  const expected = [
    'app/orders/page.tsx in rsc',
    'lib/total.ts in rsc',
    'lib/count.ts in rsc',
  ]
  assert.deepEqual(answers, [expected, expected, expected, expected, expected])
})

// Value: protects=a page chunk of Next 15.4 and before, whose modules stand in an object behind the script's address; fails_when=the object is taken for the settings of a runtime chunk; no_claim=stops of Next 15, which come with their own part
test('the modules of an older page chunk stand in an object behind its address', () => {
  // Arrange
  const scriptText = [
    '(globalThis.TURBOPACK = globalThis.TURBOPACK || []).push(["static/chunks/_a1._.js", {',
    '"[project]/components/menu.tsx [app-client] (ecmascript)": ((__turbopack_context__) => {',
    'openMenu()',
    '}),',
    '}]);',
  ].join('\n')
  // Act
  const answer = answerAt(scriptText, 'openMenu()')
  // Assert
  assert.equal(answer, 'components/menu.tsx in app-pages-browser')
})

// Value: protects=two copies of one file in one chunk are two modules, each with its own layer and range; fails_when=the first name of the file answers for both, and a pause in the server's HTML reads as one of the data; no_claim=which copy the learner asked about
test('two copies of a file in one chunk are told apart by the code that paused', () => {
  // Arrange
  const { scriptText } = madeTurbopackChunk([
    {
      name: '[project]/lib/total.ts [app-rsc] (ecmascript)',
      code: 'total("data")',
    },
    {
      name: '[project]/lib/total.ts [app-ssr] (ecmascript)',
      code: 'total("html")',
    },
  ])
  // Act
  const first = moduleAt(scriptText, placeOf(scriptText, 'total("d'))
  const second = moduleAt(scriptText, placeOf(scriptText, 'total("h'))
  // Assert
  assert.ok(first.kind === 'module' && second.kind === 'module')
  assert.equal(first.module.layer, 'rsc')
  assert.equal(second.module.layer, 'ssr')
  assert.ok(first.module.range.end < second.module.range.start)
})

// Value: protects=only the chunk's own list names modules; fails_when=a text or a list in the learner's code is taken for a name, so a pause behind it is placed in another file; no_claim=names inside comments, which no parser reads as code
test('a text in the code that looks like a module name names no module', () => {
  // Arrange
  const { scriptText } = madeTurbopackChunk([
    {
      name: '[project]/lib/names.ts [app-rsc] (ecmascript)',
      code: [
        'const shown = "[project]/lib/other.ts [app-ssr] (ecmascript)"',
        'const module = {}',
        'module.exports = ["[project]/lib/third.ts [app-client] (ecmascript)", (() => {',
        '  insideTheList()',
        '})]',
        'behindTheText()',
      ].join('\n'),
    },
  ])
  // Act
  const answers = [
    answerAt(scriptText, 'insideTheList()'),
    answerAt(scriptText, 'behindTheText()'),
  ]
  // Assert
  assert.deepEqual(answers, ['lib/names.ts in rsc', 'lib/names.ts in rsc'])
})

// Value: protects=every layer of Turbopack's development build is translated into Codebook's word, and `ssr` into the one of the Pages Router; fails_when=a name is passed on as it stands, so a Pages Router page reads as the HTML of a Client Component; no_claim=layers of the Edge runtime
test('each layer has the name that Codebook uses, and an unknown one has none', () => {
  // Arrange
  const layers = [
    'app-client',
    'app-rsc',
    'app-route',
    'app-ssr',
    'middleware',
    'middleware-edge',
    'client',
    'ssr',
    'api',
    'app-edge-rsc',
  ]
  // Act
  const answers = layers.map((layer) => {
    const name = `[project]/lib/a.ts [${layer}] (ecmascript)`
    const { scriptText } = madeTurbopackChunk([{ name, code: 'run()' }])
    return answerAt(scriptText, 'run()')
  })
  // Assert
  assert.deepEqual(answers, [
    'lib/a.ts in app-pages-browser',
    'lib/a.ts in rsc',
    'lib/a.ts in rsc',
    'lib/a.ts in ssr',
    'lib/a.ts in middleware',
    'lib/a.ts in middleware',
    'lib/a.ts in pages-dir-browser',
    'lib/a.ts in pages-dir-node',
    'lib/a.ts in api-node',
    'layer-unknown',
  ])
})

// Value: protects=a path is read from the name as it is written, whatever signs it holds; fails_when=a space, a bracket, a quote or a percent sign cuts the path or is decoded, so the file is not found; no_claim=how the map writes the same path
test('a module name gives its path with every sign that a file name can hold', () => {
  // Arrange
  const paths = [
    'app/[id]/page.tsx',
    'app/(shop)/my orders/page.tsx',
    'lib/a [b] (c).ts',
    'lib/say "hi".ts',
    'lib/50%25.ts',
    'lib/café #1.ts',
  ]
  // Act
  const answers = paths.map((path) => {
    const name = `[project]/${path} [app-rsc] (ecmascript) <locals>`
    const { scriptText } = madeTurbopackChunk([{ name, code: 'run()' }])
    return answerAt(scriptText, 'run()')
  })
  // Assert
  assert.deepEqual(answers, [
    'app/[id]/page.tsx in rsc',
    'app/(shop)/my orders/page.tsx in rsc',
    'lib/a [b] (c).ts in rsc',
    'lib/say "hi".ts in rsc',
    'lib/50%25.ts in rsc',
    'lib/café #1.ts in rsc',
  ])
})

// Value: protects=the module is known behind a line that ends with a sign V8 counts as a line break; fails_when=lines are counted by `\n` alone, so every place behind it is taken for one further up; no_claim=how an editor counts such lines
test('a line separator in a text of the chunk does not shift the places behind it', () => {
  // Arrange
  const { scriptText } = madeTurbopackChunk([
    {
      name: '[project]/lib/a.ts [app-rsc] (ecmascript)',
      code: 'show("one\u2028two\u2028three\u2028four\u2028five")',
    },
    { name: '[project]/lib/b.ts [app-rsc] (ecmascript)', code: 'run()' },
  ])
  // Act
  const found = moduleAt(scriptText, placeOf(scriptText, 'run()'))
  // Assert
  assert.equal(found.kind === 'module' && found.module.path, 'lib/b.ts')
})

// Value: protects=a script that is not known to be a chunk proves nothing, and the reason names what it is; fails_when=a module that Next sent after an edit, a runtime chunk or a merged module is counted as some file; no_claim=what the learner reads
test('a script or a place that names no module is refused with its reason', () => {
  // Arrange
  const code = 'run()'
  const { scriptText: chunk } = madeTurbopackChunk([
    { name: '[project]/lib/a.ts [app-rsc] (ecmascript)', code },
  ])
  const { scriptText: external } = madeTurbopackChunk([
    { name: '[externals]/node:fs [external] (node:fs, cjs)', code },
  ])
  const { scriptText: numbered } = madeTurbopackChunk([
    { name: 'a name', code },
  ])
  const merged = chunk.replace(
    '((__turbopack',
    '"[project]/lib/b.ts [app-rsc] (ecmascript)",((__turbopack',
  )
  // Act
  const answers = {
    sentToThePage: answerAt('((__turbopack_context__) => {\nrun()\n})', code),
    sentToTheServer: answerAt(
      '(require) => ((__turbopack_context__) => {\nrun()\n})',
      code,
    ),
    runtime: answerAt(
      '(globalThis["TURBOPACK"]||(globalThis["TURBOPACK"]=[])).push([0,{otherChunks:[run()]}])',
      code,
    ),
    otherScript: answerAt('start();\nrun()', code),
    aroundTheModules: answerAt(chunk, 'module.exports'),
    merged: answerAt(merged, code),
    external: answerAt(external, code),
    numbered: answerAt(numbered.replace('"a name"', '4711'), code),
    broken: answerAt('module.exports=[run(', 'run('),
    // Nothing says which of two lists the runtime took.
    twoLists: answerAt(`${chunk}\n;${external}`, code),
  }
  // Assert
  assert.deepEqual(answers, {
    sentToThePage: 'hot-update',
    sentToTheServer: 'hot-update',
    runtime: 'not-a-chunk',
    otherScript: 'not-a-chunk',
    aroundTheModules: 'no-module',
    merged: 'merged-module',
    external: 'module-name-unreadable',
    numbered: 'module-name-unreadable',
    broken: 'script-unreadable',
    twoLists: 'not-a-chunk',
  })
})

// Value: protects=a pause is judged in time, also in a very large script; fails_when=the editor stands still while a script of any size is parsed; no_claim=how long parsing takes
test('a script that is too large is refused', () => {
  // Arrange
  const { scriptText } = madeTurbopackChunk([
    { name: '[project]/lib/a.ts [app-rsc] (ecmascript)', code: 'run("é")' },
  ])
  const bytes = Buffer.byteLength(scriptText)
  // Act
  const read = [
    turbopackChunkOf(scriptText, bytes),
    turbopackChunkOf(scriptText, bytes - 1),
  ]
  // Assert
  assert.deepEqual(
    read.map((answer) =>
      answer.kind === 'chunk' ? answer.chunk.modules.length : answer.reason,
    ),
    [1, 'script-too-large'],
  )
})
