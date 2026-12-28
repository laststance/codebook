import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { STATIC_PAGE_CDN_FILE_LIMIT_BYTES } from '../constants'
import { ERROR_RECOVERY } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import {
  staticPageLibraryPathAbsentFailureText,
  staticPageLibraryPathAbsentRefusal,
  staticPageLibrarySealRefusal,
} from '../staticPageRefusals'
import { CdnImportRedirect } from '../utils/cdnImportRedirect'
import { findCdnPackageAddresses } from '../utils/findCdnAddresses'
import { followPackedRelativeImports } from '../utils/followPackedRelativeImports'
import { SingleBundleCache } from '../utils/readSingleServedBundle'
import { readStaticPageScriptTexts } from '../utils/readStaticPageScriptTexts'
import { refusalFailureOf } from '../utils/refusalFailureOf'
import { sealStaticPageLibraryStop } from '../utils/sealStaticPageLibraryStop'
import type {
  PackedLibraryFiles,
  ServedPackedFile,
} from '../utils/servePackedLibraryFile'

import { FakePageSession } from './utils/fakePageSession'
import {
  createPackedLibrary,
  LIBRARY_BUILD,
  LIBRARY_MAP,
  LIBRARY_SOURCE,
} from './utils/packedLibraryFixture'
import { createStaticPageRepository } from './utils/staticPageFixture'

const CHUNK_SOURCE = 'export const b = 1\n'

// Value: protects=a library stop on a page whose app.js imports the library from a CDN is not refused library-not-in-build because the CDN address sits in a same-origin script, not in the entry page; fails_when=findCdnPackageImports or the script reader ignores same-origin script files; no_claim=scripts deeper than one level
test('a CDN import of the library written in a same-origin script file is found', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  await writeFile(
    join(repository.pageFolder, 'main.js'),
    'import { double } from "https://unpkg.com/lib@latest/dist/lib.mjs"\n',
  )
  const html =
    '<script src="main.js"></script><script src="https://other.example.test/x.js"></script><script src="//other.example.test/y.js"></script><script src="%E0%A4%A.js"></script><script src="missing.js"></script>'
  // Act
  const { texts } = await readStaticPageScriptTexts(
    repository.pageFolder,
    'index.html',
    html,
  )
  const addresses = findCdnPackageAddresses(html, 'lib', texts)
  // Assert
  assert.deepEqual(addresses, ['https://unpkg.com/lib@latest/dist/lib.mjs'])
  assert.deepEqual(findCdnPackageAddresses(html, 'lib'), [])
})

// Value: protects=a same-origin app.js that imports the library from a CDN is still read when many remote script references precede it; fails_when=the script read budget is spent on remote references before they are filtered out; why_new=Cycle 0105 hosted review (budget counted remote scripts); seam=none; no_claim=more same-origin scripts than the budget
test('a same-origin script after many remote script references is still read', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  await writeFile(
    join(repository.pageFolder, 'app.js'),
    'import { double } from "https://unpkg.com/lib@latest/dist/lib.mjs"\n',
  )
  const remoteScripts = Array.from(
    { length: 16 },
    (_, index) =>
      `<script src="https://cdn.example.test/s${index}.js"></script>`,
  ).join('')
  const html = `${remoteScripts}<script src="app.js"></script>`
  // Act
  const { texts } = await readStaticPageScriptTexts(
    repository.pageFolder,
    'index.html',
    html,
  )
  // Assert
  assert.deepEqual(texts, [
    'import { double } from "https://unpkg.com/lib@latest/dist/lib.mjs"\n',
  ])
})

/** Writes a two-file packed build: `dist/lib.mjs` imports `./chunk.mjs`, whose map names `src/b.ts`; the checked-out library holds the same `src/b.ts`. */
async function twoFileLibrary(
  context: Parameters<typeof createPackedLibrary>[0],
) {
  const library = await createPackedLibrary(context)
  await writeFile(
    join(library.packedRoot, 'dist', 'lib.mjs'),
    `import './chunk.mjs'\n${LIBRARY_BUILD}`,
  )
  await writeFile(
    join(library.packedRoot, 'dist', 'chunk.mjs'),
    `${CHUNK_SOURCE}//# sourceMappingURL=chunk.mjs.map\n`,
  )
  await writeFile(
    join(library.packedRoot, 'dist', 'chunk.mjs.map'),
    JSON.stringify({
      version: 3,
      file: 'chunk.mjs',
      sources: ['../src/b.ts'],
      sourcesContent: [CHUNK_SOURCE],
      names: [],
      mappings: 'AAAA',
    }),
  )
  await writeFile(join(library.packedRoot, 'src', 'b.ts'), CHUNK_SOURCE)
  await writeFile(join(library.libraryRoot, 'src', 'b.ts'), CHUNK_SOURCE)
  return library
}

// Value: protects=a stop in a code-split chunk of the library (the entry imports ./chunk.mjs) is sealed against the chunk the redirect serves; fails_when=the seal reads only the CDN files the page names and refuses the chunk's source library-not-in-build; no_claim=that js-debug binds the stop
test('a stop in a chunk the packed entry file imports is sealed', async (context) => {
  // Arrange
  const library = await twoFileLibrary(context)
  // Act
  const { bundle } = await sealStaticPageLibraryStop(
    {
      appRoot: library.libraryRoot,
      packageRootRelative: '.',
      packageRelativePath: 'src/b.ts',
      source: {
        path: 'src/b.ts',
        hash: sha256(CHUNK_SOURCE),
        line: 1,
        column: 1,
      },
      citationEndLine: 1,
      ownedOrigin: 'http://127.0.0.1:4310',
      signal: new AbortController().signal,
      cache: new SingleBundleCache(),
    },
    {
      packageName: 'lib',
      examplePackageRoot: 'examples/page',
      packedRoot: library.packedRoot,
      files: library.files,
      addresses: ['https://unpkg.com/lib@latest/dist/lib.mjs'],
      unreadScripts: [],
    },
  )
  // Assert
  assert.equal(bundle.scriptUrl, 'https://unpkg.com/lib@latest/dist/chunk.mjs')
  assert.equal(bundle.sourcePath, join(library.libraryRoot, 'src', 'b.ts'))
})

/** Builds packed files whose every path holds the given import lines. */
function textFiles(texts: Record<string, string>): PackedLibraryFiles {
  return {
    read: async (path) => {
      const text = texts[path]
      return text === undefined
        ? undefined
        : ({
            path,
            contentType: 'text/javascript',
            body: Buffer.from(text),
            text,
          } satisfies ServedPackedFile)
    },
    absenceCause: async () => 'absent',
  }
}

// Value: protects=a stop in a file that the library reaches through many others is found: every file is followed, each once, also when two import each other; fails_when=the search ends at a level or a number of files, or never ends; no_claim=the bound in bytes
test('relative imports are followed to the end, each file once', async () => {
  // Arrange
  const chain = Array.from({ length: 40 }, (_, index) => [
    `f${index}.mjs`,
    `import './f${index + 1}.mjs'\nimport './f0.mjs'`,
  ])
  const files = textFiles({
    ...Object.fromEntries(chain),
    'f40.mjs': 'export const last = 1',
  })
  // Act
  const { files: found, isWhole } = await followPackedRelativeImports(
    files,
    'lib',
    ['https://unpkg.com/lib@1/f0.mjs'],
  )
  // Assert
  assert.equal(found.length, 41)
  assert.equal(found.at(-1)?.url, 'https://unpkg.com/lib@1/f40.mjs')
  assert.equal(isWhole, true)
})

// Value: protects=a stop that was not found in a search that left something out says what was not looked at, so nobody reads it as "the page does not load this file"; fails_when=the refusal names no script or no limit; no_claim=the search itself
test('a stop that a cut search did not find is refused with what was not looked at', () => {
  // Arrange
  const identity = {
    reason: 'library-not-in-build' as const,
    packageRoot: 'examples/page',
    library: 'lib',
    file: 'src/a.ts',
  }
  // Act
  const whole = staticPageLibrarySealRefusal({ ...identity, unreadScripts: [] })
  const cut = staticPageLibrarySealRefusal({
    ...identity,
    unreadScripts: ['vendor/big.js'],
    isLibraryCut: true,
  })
  // Assert
  assert.equal(whole.details?.notLookedAt, undefined)
  assert.deepEqual(cut.details?.notLookedAt, [
    "the page's script vendor/big.js",
    "the library's files past 128 MiB",
  ])
  assert.match(cut.message, /Not looked at: the page's script vendor\/big\.js/)
})

// Value: protects=a malformed percent-encoding in a sourceMappingURL serves the script unchanged instead of throwing, and a map source written as file:// is named by its path while webpack:// stays as written; fails_when=decodeURI throws out of read, or a URL source is resolved into a bogus path below the packed folder; no_claim=maps with sourceRoot
test('a malformed sourceMappingURL serves the script and URL sources keep their meaning', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  await writeFile(
    join(library.packedRoot, 'dist', 'bad.mjs'),
    'export const x = 1\n//# sourceMappingURL=%E0%A4%A.map\n',
  )
  await writeFile(
    join(library.packedRoot, 'dist', 'urls.mjs'),
    'export const x = 1\n//# sourceMappingURL=urls.mjs.map\n',
  )
  await writeFile(
    join(library.packedRoot, 'dist', 'urls.mjs.map'),
    JSON.stringify({
      ...JSON.parse(LIBRARY_MAP),
      sources: ['webpack://lib/src/a.ts', 'file:///work/lib/src/b.ts'],
      sourcesContent: ['a', 'b'],
    }),
  )
  // Act
  const bad = await library.files.read('dist/bad.mjs')
  const urls = await library.files.read('dist/urls.mjs')
  // Assert
  assert.equal(
    bad?.text,
    'export const x = 1\n//# sourceMappingURL=%E0%A4%A.map\n',
  )
  assert.equal(bad?.map, undefined)
  assert.deepEqual(urls?.map?.sources, [
    'webpack://lib/src/a.ts',
    '/work/lib/src/b.ts',
  ])
})

// Value: protects=a script whose map file or inline map is the JSON value null is served unchanged with no map, like any other unreadable map; fails_when=reading the map throws, so the CDN request for a valid script fails; no_claim=maps that are other non-object JSON values
test('a script whose map is JSON null is served unchanged without a map', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  const nullInline = Buffer.from('null').toString('base64')
  await writeFile(
    join(library.packedRoot, 'dist', 'external.mjs'),
    'export const x = 1\n//# sourceMappingURL=external.mjs.map\n',
  )
  await writeFile(join(library.packedRoot, 'dist', 'external.mjs.map'), 'null')
  await writeFile(
    join(library.packedRoot, 'dist', 'inline.mjs'),
    `export const y = 2\n//# sourceMappingURL=data:application/json;base64,${nullInline}\n`,
  )
  // Act
  const external = await library.files.read('dist/external.mjs')
  const inline = await library.files.read('dist/inline.mjs')
  // Assert
  assert.deepEqual(
    [external?.text, external?.map, inline?.text, inline?.map],
    [
      'export const x = 1\n//# sourceMappingURL=external.mjs.map\n',
      undefined,
      `export const y = 2\n//# sourceMappingURL=data:application/json;base64,${nullInline}\n`,
      undefined,
    ],
  )
})

// Value: protects=a serving error never leaves a paused CDN request hanging: the request is failed with reason Failed; fails_when=answer lets the error escape without Fetch.failRequest; no_claim=the run's own ending
test('a packed file that fails to serve fails the paused request instead of hanging it', async () => {
  // Arrange
  const session = new FakePageSession()
  const redirect = new CdnImportRedirect({
    cdp: session.cdp,
    packageName: 'lib',
    files: {
      read: async () => {
        throw new Error('boom')
      },
      absenceCause: async () => 'absent',
    },
    record: () => undefined,
    importMapKeys: [],
    onPathAbsent: () => undefined,
  })
  await redirect.enable()
  // Act
  session.pause('https://unpkg.com/lib@1/dist/lib.mjs', 'r1')
  await session.until((commands) =>
    commands.some((command) => command.method === 'Fetch.failRequest'),
  )
  // Assert
  assert.deepEqual(
    session.commands.find((command) => command.method === 'Fetch.failRequest')
      ?.params,
    { requestId: 'r1', errorReason: 'Failed' },
  )
})

// Value: protects=the refusal tells an absent path, a file over the size limit and a directory apart through details.cause while the reason stays library-path-absent, and the cause survives the failure text; fails_when=all three are reported as absent; no_claim=the wording of the recovery
test('an oversized file and a directory are told apart from an absent path', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  await mkdir(join(library.packedRoot, 'dist', 'folder'))
  await writeFile(
    join(library.packedRoot, 'dist', 'big.mjs'),
    Buffer.alloc(STATIC_PAGE_CDN_FILE_LIMIT_BYTES + 1),
  )
  const session = new FakePageSession()
  const causes: string[] = []
  const redirect = new CdnImportRedirect({
    cdp: session.cdp,
    packageName: 'lib',
    files: library.files,
    record: () => undefined,
    importMapKeys: [],
    onPathAbsent: (path, cause) => causes.push(`${path}:${cause}`),
  })
  await redirect.enable()
  // Act
  session.pause('https://unpkg.com/lib@1/dist/missing.mjs', 'r1')
  session.pause('https://unpkg.com/lib@1/dist/big.mjs', 'r2')
  session.pause('https://unpkg.com/lib@1/dist/folder', 'r3')
  await session.until(
    (commands) =>
      commands.filter((command) => command.method === 'Fetch.failRequest')
        .length === 3,
  )
  const restored = refusalFailureOf(
    staticPageLibraryPathAbsentFailureText({
      path: 'dist/big.mjs',
      library: 'lib',
      packageRoot: 'examples/page',
      cause: 'too-large',
    }),
  )
  // Assert
  assert.deepEqual([...causes].sort(), [
    'dist/big.mjs:too-large',
    'dist/folder:unreadable',
    'dist/missing.mjs:absent',
  ])
  assert.deepEqual(restored?.libraryDetails, {
    reason: 'library-path-absent',
    cause: 'too-large',
    path: 'dist/big.mjs',
    library: 'lib',
    packageRoot: 'examples/page',
    sideEffects: 'partial',
  })
})

// Value: protects=the generic REPOSITORY_BROWSER_LIBRARY_REFUSED recovery and the builder's recovery both say the owned server and browser were stopped, no stop was sealed and no input was sent; fails_when=one of the two texts drops a fact the other states; no_claim=other wording
test('the generic library refusal text and the path refusal state the same facts', () => {
  // Arrange
  const generic = ERROR_RECOVERY.REPOSITORY_BROWSER_LIBRARY_REFUSED
  // Act
  const specific = staticPageLibraryPathAbsentRefusal({
    path: 'dist/x.mjs',
    library: 'lib',
    packageRoot: 'examples/page',
  }).recoveryOverride
  // Assert
  for (const text of [generic, specific ?? '']) {
    assert.match(text, /owned server and browser were stopped/)
    assert.match(text, /no stop was sealed/)
    assert.match(text, /no input was sent/)
  }
})

/** Rewrites the packed `dist/lib.mjs` so its map is carried inline, as a build that inlines its map writes it. */
async function writeInlineMapBuild(
  packedRoot: string,
  mapText: string,
): Promise<void> {
  const base64 = Buffer.from(mapText).toString('base64')
  await writeFile(
    join(packedRoot, 'dist', 'lib.mjs'),
    LIBRARY_BUILD.replace(
      'sourceMappingURL=lib.mjs.map',
      `sourceMappingURL=data:application/json;base64,${base64}`,
    ),
  )
}

// Value: protects=a packed file that already carries its map inline is served with that map renamed to the checked-out source and returned as map; fails_when=an inline map is served as written with map undefined; no_claim=maps with sourceRoot
test('a packed file with an inline map serves a renamed inline map', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  await writeInlineMapBuild(library.packedRoot, LIBRARY_MAP)
  // Act
  const served = await library.files.read('dist/lib.mjs')
  const inlined = /base64,([A-Za-z0-9+/=]+)\s*$/.exec(served?.text ?? '')?.[1]
  const servedMap = JSON.parse(Buffer.from(inlined ?? '', 'base64').toString())
  // Assert
  assert.deepEqual(served?.map?.sources, [
    join(library.libraryRoot, 'src', 'a.ts'),
  ])
  assert.deepEqual(servedMap.sources, [
    join(library.libraryRoot, 'src', 'a.ts'),
  ])
  assert.equal(served?.body.toString('utf8'), served?.text)
})

// Value: protects=a library stop in a build that inlines its map is sealed instead of refused library-not-in-build; fails_when=the seal sees no map for an inline-map file; no_claim=that js-debug binds the stop
test('a library stop in a build with an inline map is sealed', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  await writeInlineMapBuild(library.packedRoot, LIBRARY_MAP)
  // Act
  const { bundle } = await sealStaticPageLibraryStop(
    {
      appRoot: library.libraryRoot,
      packageRootRelative: '.',
      packageRelativePath: 'src/a.ts',
      source: {
        path: 'src/a.ts',
        hash: sha256(LIBRARY_SOURCE),
        line: 1,
        column: 1,
      },
      citationEndLine: 1,
      ownedOrigin: 'http://127.0.0.1:4310',
      signal: new AbortController().signal,
      cache: new SingleBundleCache(),
    },
    {
      packageName: 'lib',
      examplePackageRoot: 'examples/page',
      packedRoot: library.packedRoot,
      files: library.files,
      addresses: ['https://unpkg.com/lib@latest/dist/lib.mjs'],
      unreadScripts: [],
    },
  )
  // Assert
  assert.equal(bundle.sourcePath, join(library.libraryRoot, 'src', 'a.ts'))
})

// Value: protects=a malformed inline map serves the script as written with no map, like a malformed external reference; fails_when=the decode throws out of read or invents a map; no_claim=which refusal the seal then gives
test('a malformed inline map serves the script with no map', async (context) => {
  // Arrange
  const library = await createPackedLibrary(context)
  await writeInlineMapBuild(library.packedRoot, '{not json')
  // Act
  const served = await library.files.read('dist/lib.mjs')
  // Assert
  assert.equal(served?.map, undefined)
  assert.match(served?.text ?? '', /base64,[A-Za-z0-9+/=]+\n$/)
})
