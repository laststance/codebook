import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sha256 } from '../runtimeSupport/utils/sha256'
import { bundleOfExecutedNodeModule } from '../utils/bundleOfExecutedNodeModule'
import { bundleOfViteServerModule } from '../utils/bundleOfViteServerModule'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { bundleOfEvaluatedModule } from '../utils/extractDevelopmentModule'

const PAGE_PATH = '/shop/app/basket/page.tsx'
const PAGE_URL = 'webpack-internal:///(rsc)/./app/basket/page.tsx'
const PAGE_TEXT =
  "import { countOf } from '../../lib/basket'\n\nexport default function Basket() {\n  return countOf()\n}\n"
const TEMPLATE_TEXT =
  "import page from '__TARGET__'\nexport default watch(page)\n"

/** The text webpack evaluates: one line of its own, the two lines of the page, one line of the template. */
const EVALUATED_CODE =
  '__webpack_require__.r(__webpack_exports__);\nfunction Basket() {\n  return countOf()}\nconst watched = watch(Basket);\n'
/** The map of the evaluated text: line 2 is the page's line 3, line 3 its line 4, line 4 the template's line 2. */
const EVALUATED_MAPPINGS = ';AAEA;EACE;ACFF'
/** The map of the step before, without webpack's line: read for the evaluated text, it puts every line one too early. */
const WRAPPING_MAPPINGS = 'AAEA;EACE;ACFF'

/** One inline map comment of the wrapped page. @example mapComment(';AAEA') */
function mapComment(
  mappings: string,
  pageText = PAGE_TEXT,
  templateName = 'wrapper-module',
): string {
  const map = {
    version: 3,
    sources: [PAGE_PATH, templateName],
    sourcesContent: [pageText, TEMPLATE_TEXT],
    names: [],
    mappings,
  }
  return `//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
}

/** The page's module as a run reads it, with the given comment where webpack writes the map of the evaluated text. @example wrappedModule(mapComment(';AAEA')) */
function wrappedModule(lastComment: string): string {
  return `${EVALUATED_CODE}\n${mapComment(WRAPPING_MAPPINGS)}\n//# sourceURL=[module]\n${lastComment}\n//# sourceURL=${PAGE_URL}\n`
}

/** Seals the module as a run does before it trusts a pause in it. @example sealed(wrappedModule(comment)).originalLine({ lineNumber: 1 }) */
function sealed(javascript: string, scriptUrl = PAGE_URL) {
  const bundle = bundleOfEvaluatedModule(
    javascript,
    {
      sourcePath: PAGE_PATH,
      source: PAGE_TEXT,
      chunkPath: '/shop/.next/server/app/basket/page.js',
      chunkHash: 'a'.repeat(64),
    },
    scriptUrl,
  )
  assert.ok(bundle)
  return createBundleVerifier(bundle)
}

// Value: protects=a stop in a page of a Next application with Sentry pauses at the learner's own line; fails_when=the module is refused for its two maps, or the map of the wrapping step is read, which is one line off
test('a line of a page that a loader wrapped is found at its own line of the evaluated text, not at the template', () => {
  // Arrange
  const javascript = wrappedModule(mapComment(EVALUATED_MAPPINGS))

  // Act
  const verifier = sealed(javascript)

  // Assert
  assert.deepEqual(
    [1, 2, 3].map((lineNumber) =>
      verifier.originalLine({ lineNumber, columnNumber: 2 }),
    ),
    [3, 4, undefined],
  )
  assert.equal(
    verifier.isInAnotherOriginal({ lineNumber: 3, columnNumber: 0 }),
    true,
  )
  assert.deepEqual(verifier.generatedRangeOfLine(4).range?.start, {
    lineNumber: 2,
    columnNumber: 2,
  })
})

for (const { says, comment } of [
  {
    says: 'is cut off',
    comment:
      '//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJz…',
  },
  {
    says: 'names a file instead of holding the map',
    comment: '//# sourceMappingURL=page.js.map',
  },
])
  // Value: protects=the learner is told that the page cannot be read instead of being shown another line; fails_when=the map of the wrapping step takes the place of the broken one
  test(`a wrapped page whose last map ${says} is refused, although the map before it can be read`, () => {
    // Act / Assert
    assert.throws(() => sealed(wrappedModule(comment)), {
      message: 'Module has a missing or malformed last inline map',
    })
  })

// Value: protects=a page whose folder is called like the comment is read like every other one; fails_when=any text with that name counts as a map that cannot be read
test('a page whose own address holds the name of the map comment is read', () => {
  // Arrange
  const scriptUrl =
    'webpack-internal:///(rsc)/./app/sourceMappingURL=basket/page.tsx'
  const javascript = wrappedModule(mapComment(EVALUATED_MAPPINGS)).replace(
    PAGE_URL,
    scriptUrl,
  )

  // Act
  const verifier = sealed(javascript, scriptUrl)

  // Assert
  assert.equal(verifier.originalLine({ lineNumber: 1, columnNumber: 2 }), 3)
})

// Value: protects=a replay never shows the present file beside values of an earlier build of it; fails_when=the text that the last map keeps of the file is not compared, or the present text in the map before it is taken for proof
test('a wrapped page whose last map keeps an earlier text of the file is refused as a changed source', () => {
  // Arrange
  const javascript = wrappedModule(
    mapComment(
      EVALUATED_MAPPINGS,
      PAGE_TEXT.replace('countOf()', 'countOf(1)'),
    ),
  )

  // Act / Assert
  assert.throws(() => sealed(javascript), {
    message: 'Map original differs from frozen source',
  })
})

// Value: protects=the learner never gets a line of a map that may name the page twice; fails_when=every relative name in a map counts as another file
test('a map that names a second file by a relative name with the file name of the page is refused', () => {
  // Arrange
  const javascript = wrappedModule(
    mapComment(EVALUATED_MAPPINGS, PAGE_TEXT, './basket/page.tsx?1a2b'),
  )

  // Act / Assert
  assert.throws(() => sealed(javascript), {
    message: 'Unsupported relative map original',
  })
})

// Value: protects=a server module of Vite or Node that something else rewrote is never read by a guess which of its maps is right; fails_when=the last map is taken for these modules too
test('a module of Vite and a module of Node with two maps are still refused', () => {
  // Arrange
  const scriptSource = `work()\n${mapComment(WRAPPING_MAPPINGS)}\n${mapComment(EVALUATED_MAPPINGS)}\n`
  const declaredHash = sha256(PAGE_TEXT)

  // Act
  const seals = [
    bundleOfViteServerModule({
      scriptSource,
      scriptUrl: PAGE_PATH,
      stopPath: PAGE_PATH,
      sourceText: PAGE_TEXT,
      declaredHash,
      pausedLine: 0,
    }),
    bundleOfExecutedNodeModule({
      scriptSource,
      scriptUrl: `file://${PAGE_PATH}`,
      stopPath: PAGE_PATH,
      declaredHash,
    }),
  ]

  // Assert
  assert.deepEqual(seals, [
    {
      kind: 'refused',
      reason: 'source-unverifiable',
      detail: 'Module has missing or ambiguous inline maps',
    },
    {
      kind: 'refused',
      reason: 'source-unverifiable',
      detail: 'Module has missing or ambiguous inline maps',
    },
  ])
})
