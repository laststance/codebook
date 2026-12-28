import assert from 'node:assert/strict'
import { test } from 'node:test'

import { webpackImportPathOf } from '../utils/webpackImportPathOf'

/** What Next 16.3.4's development server compiled the imports of a page to, in an application made up for this. `reading-store` has a build of its own for the server layer. */
const COMPILED_PAGE = [
  '__webpack_require__.r(__webpack_exports__);',
  '/* harmony import */ var next_image__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! next/image */ "(rsc)/./node_modules/next/dist/api/image.js");',
  '/* harmony import */ var react__WEBPACK_IMPORTED_MODULE_2__ = __webpack_require__(/*! react */ "(rsc)/./node_modules/next/dist/server/route-modules/app-page/vendored/rsc/react.js");',
  '/* harmony import */ var react__WEBPACK_IMPORTED_MODULE_2___default = /*#__PURE__*/__webpack_require__.n(react__WEBPACK_IMPORTED_MODULE_2__);',
  '/* harmony import */ var reading_store__WEBPACK_IMPORTED_MODULE_3__ = __webpack_require__(/*! reading-store */ "(rsc)/./node_modules/reading-store/dist/rsc.mjs");',
  'console.log(reading_store__WEBPACK_IMPORTED_MODULE_3__.useShelf);',
].join('\n')

/** What Next 16.1.4's development server compiled the module that opens the shelves to, in the same application; `open-shelf` is an ES module with a default export. */
const COMPILED_OPENING = [
  '/* harmony import */ var open_shelf__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! open-shelf */ "(rsc)/./node_modules/.pnpm/open-shelf@file+libs+open-shelf/node_modules/open-shelf/index.js");',
  '/* harmony import */ var _shelves__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! ./shelves */ "(rsc)/./lib/shelves.ts");',
  'const shelfAddress = process.env.SHELF_ADDRESS;',
].join('\n')

// Value: protects=a named import is read through the module object webpack bound it to, keeping the rest of the declared path; fails_when=the source name is evaluated as written and throws ReferenceError, so the RSC stub of useShelf stays unobserved; no_claim=whether the pause holds the module object, which the inspection's probe decides
test('a named import of the stopped page is read through the module object webpack compiled it to', () => {
  // Arrange
  const source =
    "import Image from 'next/image'\nimport { useShelf } from 'reading-store'\nconsole.log(useShelf)"

  // Act
  const rewritten = webpackImportPathOf('useShelf.name', source, COMPILED_PAGE)

  // Assert
  assert.deepEqual(rewritten, {
    name: 'useShelf',
    compiledPath: 'reading_store__WEBPACK_IMPORTED_MODULE_3__.useShelf.name',
  })
})

// Value: protects=an aliased named import reads the export it names, not its local alias; fails_when=`useShelf as select` is read as `.select`, a member the module does not have; no_claim=quoted export names, which take the bracket form
test('an aliased import is read through the export it names', () => {
  // Arrange
  const source = "import { useShelf as select } from 'reading-store'"

  // Act
  const rewritten = webpackImportPathOf('select', source, COMPILED_PAGE)

  // Assert
  assert.deepEqual(rewritten, {
    name: 'select',
    compiledPath: 'reading_store__WEBPACK_IMPORTED_MODULE_3__.useShelf',
  })
})

// Value: protects=a namespace import is the module object itself; fails_when=`* as ReadingStore` is read as a member named ReadingStore; no_claim=re-exports, which bind no local name
test('a namespace import is read as the compiled module object itself', () => {
  // Arrange
  const source = "import * as ReadingStore from 'reading-store'"

  // Act
  const rewritten = webpackImportPathOf(
    'ReadingStore.useShelf',
    source,
    COMPILED_PAGE,
  )

  // Assert
  assert.deepEqual(rewritten, {
    name: 'ReadingStore',
    compiledPath: 'reading_store__WEBPACK_IMPORTED_MODULE_3__.useShelf',
  })
})

// Value: protects=the default import of an ES module is read as its `default` member, as webpack compiles `openShelf(...)`; fails_when=the default import is read as a member named after the local; no_claim=CommonJS modules, read through webpack's default getter (next test)
test('the default import of an ES module is read as its default member', () => {
  // Arrange
  const source =
    "import openShelf from 'open-shelf'\nconst shelfAddress = process.env.SHELF_ADDRESS"

  // Act
  const rewritten = webpackImportPathOf('openShelf', source, COMPILED_OPENING)

  // Assert
  assert.deepEqual(rewritten, {
    name: 'openShelf',
    compiledPath: 'open_shelf__WEBPACK_IMPORTED_MODULE_0__["default"]',
  })
})

// Value: protects=the default import of a CommonJS module (React in the RSC layer) is read through the getter webpack binds for it, as the compiled page does; fails_when=`React.version` is read as `react…__["default"].version`, which a CommonJS module object does not have; no_claim=whether V8 runs the getter under its side-effect check, which the inspection reports
test('the default import of a CommonJS module is read through the default getter webpack binds', () => {
  // Arrange
  const source = "import React from 'react'"

  // Act
  const rewritten = webpackImportPathOf('React.version', source, COMPILED_PAGE)

  // Assert
  assert.deepEqual(rewritten, {
    name: 'React',
    compiledPath: 'react__WEBPACK_IMPORTED_MODULE_2___default().version',
  })
})

// Value: protects=a module-level binding of the stopped module is never rewritten: only imports are renamed by webpack; fails_when=`shelfAddress` is rewritten to an import's member; no_claim=bindings webpack renames for other reasons
test('a binding the module declares itself is not rewritten', () => {
  // Arrange
  const source =
    "import openShelf from 'open-shelf'\nconst shelfAddress = process.env.SHELF_ADDRESS"

  // Act
  const rewritten = webpackImportPathOf(
    'shelfAddress',
    source,
    COMPILED_OPENING,
  )

  // Assert
  assert.equal(rewritten, undefined)
})

// Value: protects=a type-only import binds nothing at run time, so it is never rewritten to a module member; fails_when=`import type { Shelf }` sends the inspection to a member that does not exist; no_claim=inline type specifiers, which sourceImportBindings drops the same way
test('a type-only import is not rewritten', () => {
  // Arrange
  const source = "import type { Shelf } from 'reading-store'"

  // Act
  const rewritten = webpackImportPathOf('Shelf', source, COMPILED_PAGE)

  // Assert
  assert.equal(rewritten, undefined)
})

// Value: protects=an import whose request the executed text does not import (another layer, a Vite or Turbopack module) is left as declared; fails_when=a guessed variable is evaluated; no_claim=production builds without path comments, which Codebook does not run
test('an import the compiled text does not bind is left as declared', () => {
  // Arrange
  const source = "import { sortShelf } from 'shelf-tools'"

  // Act
  const rewritten = webpackImportPathOf('sortShelf', source, COMPILED_PAGE)

  // Assert
  assert.equal(rewritten, undefined)
})
