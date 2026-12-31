import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'

import type { Protocol } from 'devtools-protocol'

import { configuredDefinitionSchema } from '../configuredStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { assertConfiguredSourceDocuments } from '../utils/assertConfiguredSourceDocuments'
import { assertDevelopmentWorkspace } from '../utils/assertDevelopmentWorkspace'
import type * as AssertDevelopmentWorkspaceModule from '../utils/assertDevelopmentWorkspace'
import { configuredDomExpression } from '../utils/configuredDomExpression'
import { configuredScrollExpression } from '../utils/configuredScrollExpression'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { inspectConfiguredValues } from '../utils/inspectConfiguredValues'
import { readAppClientChunks } from '../utils/readAppClientChunks'
import { readDevelopmentBundle } from '../utils/readDevelopmentBundle'
import { readRepositoryBuildText } from '../utils/readRepositoryBuildText'
import { resolveNextClientManifest } from '../utils/resolveNextClientManifest'
import { sameScriptUrl } from '../utils/sameScriptUrl'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { fileSystemWithLargeFileIds } from './utils/fileSystemWithLargeFileIds'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { repositoryHarness } from './utils/repositoryHarness'

test('unchanged native BOM and mixed-EOL source buffers pass identity guards while actual edits still reject', () => {
  // Arrange
  const study = createConfiguredStudy(
    '\uFEFFconst nextTheme = "dark";\r\n// Retained second line.\r',
  )
  const definition = configuredDefinitionSchema.parse({
      configuration: study.configuration,
      configurationHash: study.configurationHash,
      descriptor: study.descriptor,
    }),
    document = {
      uri: { scheme: 'file', fsPath: '/repository/src/theme.ts' },
      getText: () => 'const nextTheme = "dark";\n// Retained second line.\n',
    }
  // Act / Assert
  assert.doesNotThrow(() =>
    assertConfiguredSourceDocuments(
      '/repository',
      definition.descriptor.sources,
      [document],
    ),
  )
  assert.throws(
    () =>
      assertConfiguredSourceDocuments(
        '/repository',
        definition.descriptor.sources,
        [
          {
            ...document,
            getText: () =>
              'const nextTheme = "light";\n// Retained second line.\n',
          },
        ],
      ),
    { code: 'SOURCE_CHANGED' },
  )
  assert.equal(
    definition.descriptor.sources[0]!.text,
    '\uFEFFconst nextTheme = "dark";\r\n// Retained second line.\r',
  )
})

for (const path of ['src/ordinary.tsx', 'components/deep/another.ts'])
  test(`configured discovery finds ${path} in a root client chunk without any fixed parent module name`, async (context) => {
    // Arrange
    const { directory, track } = await repositoryHarness(context),
      source = 'const answer = 42;\n'
    await track(path, source)
    const build = join(directory, '.next/dev'),
      manifestPath = join(
        build,
        'server/app/page_client-reference-manifest.js',
      ),
      sourcePath = join(await realpath(directory), path)
    await mkdir(dirname(manifestPath), { recursive: true })
    const map = JSON.stringify({
      version: 3,
      sources: [sourcePath],
      sourcesContent: [source],
      names: [],
      mappings: 'AAAA',
    })
    const script = `${source}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${path}\n`
    await writeFile(
      join(build, 'unrelated.js'),
      'throw new Error("This chunk must only be read, never executed");',
    )
    await writeFile(
      join(build, 'selected.js'),
      `eval(__webpack_require__.ts(${JSON.stringify(script)}));`,
    )
    const manifest = {
      clientModules: {
        [join(directory, 'a-completely-different-entry.tsx')]: {
          chunks: ['unrelated.js', 'selected.js'],
        },
        [join(directory, 'second-entry.tsx')]: { chunks: ['selected.js'] },
      },
    }
    await writeFile(
      manifestPath,
      `globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify(manifest)};`,
    )
    await writeFile(
      join(build, 'server/app-paths-manifest.json'),
      '{"/page":"app/page.js"}',
    )
    // Act
    const acquired = await readDevelopmentBundle(directory, {
        path,
        hash: sha256(source),
        line: 1,
        column: 1,
      }),
      verifier = createBundleVerifier(acquired.bundle)
    const receipt = verifier.verify(
      script,
      source,
      { scriptId: 'bound', lineNumber: 0, columnNumber: 0 },
      'bound',
      1,
      1,
    )
    // Assert
    assert.equal(acquired.bundle.source, 'const answer = 42;\n')
    assert.equal(acquired.bundle.sourceMap, map)
    assert.deepEqual(acquired.discovery.candidates, [
      'unrelated.js',
      'selected.js',
    ])
    assert.equal(receipt.mapping.originalSource, sourcePath)
    assert.equal(
      sameScriptUrl(
        acquired.bundle.scriptUrl,
        `webpack-internal:///(app-pages-browser)/${path}`,
      ),
      true,
    )
  })

/** Writes the client build of a page that two scripts of the route's own make up, as Next does for a layout and its page, and gives the read of a stop's module in it. */
async function pageOfTwoScripts(
  context: TestContext,
  javascriptOf: { layout: string; page: string },
) {
  const { directory, track } = await repositoryHarness(context)
  const path = 'lib/use-theme.ts'
  const source = 'export const theme = "dark";\n'
  await track(path, source)
  const build = join(directory, '.next/dev')
  const sourcePath = join(await realpath(directory), path)
  await mkdir(join(build, 'server/app'), { recursive: true })
  const map = JSON.stringify({
    version: 3,
    sources: [sourcePath],
    sourcesContent: [source],
    names: [],
    mappings: 'AAAA',
  })
  for (const [name, javascript] of Object.entries(javascriptOf))
    await writeFile(
      join(build, `${name}.js`),
      `eval(__webpack_require__.ts(${JSON.stringify(`${javascript}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${path}\n`)}));`,
    )
  await writeFile(
    join(build, 'server/app/page_client-reference-manifest.js'),
    `globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { entry: { chunks: ['layout.js', 'page.js'] } } })};`,
  )
  await writeFile(
    join(build, 'server/app-paths-manifest.json'),
    '{"/page":"app/page.js"}',
  )
  return {
    build,
    read: () =>
      readDevelopmentBundle(directory, {
        path,
        hash: sha256(source),
        line: 1,
        column: 1,
      }),
  }
}

// Value: protects=a hook that a layout and its page both import, which every ordinary application has, takes a stop; fails_when=its equal copies in the two scripts of the route are refused as ambiguous; seam=seen with Next 16.0.10 on webpack
test('a file that the layout and the page both load is one module', async (context) => {
  // Arrange
  const { build, read } = await pageOfTwoScripts(context, {
    layout: 'const theme = "dark";\n',
    page: 'const theme = "dark";\n',
  })

  // Act
  const { bundle } = await read()

  // Assert
  assert.match(bundle.javascript, /^const theme = "dark";\n/)
  assert.equal(bundle.chunkPath, join(await realpath(build), 'layout.js'))
})

// Value: protects=a stop never stands in a version of the file that the page does not run; fails_when=the first of two differing copies is taken
test('a file that two scripts of the page hold in different versions is refused in the words of the learner', async (context) => {
  // Arrange
  const { read } = await pageOfTwoScripts(context, {
    layout: 'const theme = "dark";\n',
    page: 'const theme = "light";\n',
  })

  // Act / Assert
  await assert.rejects(read(), {
    message:
      'Two of the scripts that Next built for this page hold the file of the stop in different versions, so nothing proves which of them the page runs. Start the run once more, which has Next build them anew; when that says the same, put the stop in another file of the page.',
  })
})

// Value: protects=the learner of an application that works reads which file is too large, how large it is and what to do; fails_when=the run ends with a name of Codebook's own for a limit; no_claim=the time and the memory a file below the limit takes (measured on 2027-01-01, see the constant)
test('a page whose script is above the limit is refused with the file, its size and what to do', async (context) => {
  // Arrange
  const { build, read } = await pageOfTwoScripts(context, {
    layout: 'const theme = "dark";\n',
    page: 'const theme = "dark";\n',
  })
  await truncate(join(build, 'page.js'), 140_000_000)

  // Act / Assert
  await assert.rejects(read(), {
    message:
      'The file .next/dev/page.js has 134 MiB, and Codebook reads such a file up to 128 MiB. Put the stop in code that a smaller file holds, such as a page that loads less, or explain the code from its source and say that it was not observed.',
  })
})

// Value: protects=a stop in another page's component is refused before browser input with a sentence that names the stop's file, the launched page and where a stop can go (the launched page's own code, or a run started at the stop's page), so the agent does not retry blind; fails_when=the refusal names neither the file nor the page and only says to verify the page, as N51's Cursor run retried three times (Cycle 0052 task 7b); why_new=the boundary stays (a browser stop is armed before input in the code the launched page loads) and its sentence now says so; seam=a development build whose root page loads another component; no_claim=a stop armed after a client-side navigation, which the profile does not support
// Value: protects=an app whose first page stands in a route group, and an app with localized routes, where a middleware answers `/` with the page of a locale: a stop in that page is found; fails_when=the page of `/` is taken to be app/page, whose files do not exist; seam=a development build with the files Next writes; no_claim=that Next lists only the page that answered (measured with Next 13.5 to 16)
for (const [route, file] of [
  ['/(site)/page', 'app/(site)/page'],
  ['/[locale]/(site)/page', 'app/[locale]/(site)/page'],
] as const)
  test(`a stop of the page that answers / is found when Next lists it as ${route}`, async (context) => {
    // Arrange
    const { directory, track } = await repositoryHarness(context)
    const path = 'src/components/Greeting.tsx',
      source = 'export const greeting = "Hello";\n'
    await track(path, source)
    const build = join(directory, '.next/dev')
    const map = JSON.stringify({
      version: 3,
      sources: [join(await realpath(directory), path)],
      sourcesContent: [source],
      names: [],
      mappings: 'AAAA',
    })
    const script = `${source}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${path}\n`
    await mkdir(dirname(join(build, 'server', file)), { recursive: true })
    await writeFile(join(build, 'page.js'), `eval(${JSON.stringify(script)});`)
    await writeFile(
      join(build, `server/${file}_client-reference-manifest.js`),
      `globalThis.__RSC_MANIFEST[${JSON.stringify(route)}]=${JSON.stringify({ clientModules: { [path]: { chunks: ['page.js'] } } })};`,
    )
    await writeFile(
      join(build, 'server/app-paths-manifest.json'),
      JSON.stringify({ [route]: `${file}.js` }),
    )
    // Act
    const { bundle } = await readDevelopmentBundle(directory, {
      path,
      hash: sha256(source),
      line: 1,
      column: 1,
    })
    // Assert
    assert.equal(
      bundle.scriptUrl,
      'webpack-internal:///(app-pages-browser)/./src/components/Greeting.tsx',
    )
  })

test('a source from another route reports the root-page mismatch before browser input', async (context) => {
  // Arrange
  const { directory, track } = await repositoryHarness(context)
  const selectedPath = 'src/reception/Header.tsx',
    selectedSource = 'export const reception = true;\n'
  const rootPath = 'src/home/HeaderNav.tsx',
    rootSource = 'export const home = true;\n'
  await track(selectedPath, selectedSource)
  await track(rootPath, rootSource)
  const build = join(directory, '.next/dev'),
    manifestPath = join(build, 'server/app/page_client-reference-manifest.js')
  await mkdir(dirname(manifestPath), { recursive: true })
  const map = JSON.stringify({
    version: 3,
    sources: [join(await realpath(directory), rootPath)],
    sourcesContent: [rootSource],
    names: [],
    mappings: 'AAAA',
  })
  const script = `${rootSource}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${rootPath}\n`
  await writeFile(join(build, 'root.js'), `eval(${JSON.stringify(script)});`)
  await writeFile(
    manifestPath,
    `globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { [rootPath]: { chunks: ['root.js'] } } })};`,
  )
  await writeFile(
    join(build, 'server/app-paths-manifest.json'),
    '{"/page":"app/page.js"}',
  )
  // Act / Assert
  await assert.rejects(
    readDevelopmentBundle(directory, {
      path: selectedPath,
      hash: sha256(selectedSource),
      line: 1,
      column: 1,
    }),
    {
      message:
        'Selected source src/reception/Header.tsx is not in the client code that the launched page (entryPath "/") loads, where a stop without page has to stand. When an operation leads to the page that runs this code, keep the path in one run and name that page: page on the stop, with afterOperation 1 or more, in configuration version 3 (API 1.76; codebook://help/repository-browser/operationsSeveralPages). Otherwise start the run at the page whose component holds the stop (set entryPath to it), or choose a stop in the launched page\'s own components',
    },
  )
})

// Value: protects=a browser stop in a client component of a dynamic App route is sealed from the chunk Next writes under the route folder's own name ([id]); fails_when=the chunk is read under the client reference manifest's encoded name (%5Bid%5D) and the seal fails with ENOENT, as Devin Desktop's run on the booking edit page did (Cycle 0158 Task 23); why_new=Next 16 writes each chunk entry of that manifest URI-encoded (encodeURIPath); seam=a development build whose dynamic route's manifest names its chunk encoded; no_claim=a real Next dev server, or a chunk Next serves only from memory
test('a browser stop on a dynamic App route is sealed from the chunk Next writes under [id]', async (context) => {
  // Arrange
  const { directory, track } = await repositoryHarness(context),
    path = 'app/view/bookings/edit-form.tsx',
    source = 'export const editForm = true;\n'
  await track(path, source)
  const build = join(directory, '.next/dev'),
    manifestPath = join(
      build,
      'server/app/bookings/[id]/edit/page_client-reference-manifest.js',
    ),
    chunkPath = join(build, 'static/chunks/app/bookings/[id]/edit/page.js')
  await mkdir(dirname(manifestPath), { recursive: true })
  await mkdir(dirname(chunkPath), { recursive: true })
  const map = JSON.stringify({
    version: 3,
    sources: [join(await realpath(directory), path)],
    sourcesContent: [source],
    names: [],
    mappings: 'AAAA',
  })
  const script = `${source}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${path}\n`
  await writeFile(chunkPath, `eval(${JSON.stringify(script)});`)
  await writeFile(
    join(build, 'server/app-paths-manifest.json'),
    JSON.stringify({
      '/bookings/[id]/edit/page': 'app/bookings/[id]/edit/page.js',
    }),
  )
  await writeFile(
    manifestPath,
    `globalThis.__RSC_MANIFEST["/bookings/[id]/edit/page"]=${JSON.stringify({ clientModules: { [path]: { chunks: ['app/bookings/[id]/edit/page', 'static/chunks/app/bookings/%5Bid%5D/edit/page.js'] } } })};`,
  )
  // Act
  const acquired = await readDevelopmentBundle(
    directory,
    { path, hash: sha256(source), line: 1, column: 1 },
    undefined,
    '/bookings/05294344/edit',
  )
  // Assert
  assert.equal(acquired.bundle.javascript, script)
  assert.deepEqual(acquired.discovery.candidates, [
    'static/chunks/app/bookings/[id]/edit/page.js',
  ])
})

// Value: protects=every chunk file a client reference manifest names is read under its name on disk: a deployment id's query is dropped and a name an older Next wrote unencoded is kept; fails_when=an entry with ?dpl= is skipped as no .js file, so the stop's chunk is never searched, or a folder name with a lone % is decoded into another name; why_new=Cycle 0158 Task 23 (the manifest's entries are the paths Next serves the chunks at); seam=a build reader that returns the manifest text; no_claim=a real Next build run with a deployment id
test('client manifest chunks are read under their names on disk, without a deployment query, an unencoded name kept', async () => {
  // Arrange
  const manifest = `globalThis.__RSC_MANIFEST["/a/[slug]/page"]=${JSON.stringify({ clientModules: { 'app/a/[slug]/view.tsx': { chunks: ['app/a/[slug]/page', 'static/chunks/app/a/%5Bslug%5D/page.js?dpl=dpl_1', 'static/chunks/app/100%/page.js', 'static/css/app/a/%5Bslug%5D/page.css'] } } })};`
  const read = async () => manifest
  const route = resolveNextClientManifest(
    { '/a/[slug]/page': 'app/a/[slug]/page.js' },
    '/a/first',
  )
  // Act
  const { candidates } = await readAppClientChunks(read, route)
  // Assert
  assert.deepEqual(candidates, [
    'static/chunks/app/a/[slug]/page.js',
    'static/chunks/app/100%/page.js',
  ])
})

// Value: protects=a browser stop is refused when the client reference manifest names a chunk through encoded .. segments (%2E%2E) that decode to a file outside .next/dev, so a module held beside the build is never sealed; fails_when=the decoded entry is read as a build file and the stop is sealed from .next/outside.js; why_new=Cycle 0158 Task 23 decodes every segment of a manifest entry, which turns an encoded .. into a path step the build containment check must still refuse; seam=a development build whose root page manifest names that entry and whose .next/outside.js holds a valid module of the stop; no_claim=a manifest Next itself wrote (this one is built by hand), or the same refusal for a workspace library's stop
test('a client manifest chunk entry whose encoded .. segments leave .next/dev is refused and the module beside the build is not sealed', async (context) => {
  // Arrange
  const { directory, track } = await repositoryHarness(context),
    path = 'src/selected.tsx',
    source = 'const answer = 42;\n'
  await track(path, source)
  const build = join(directory, '.next/dev'),
    manifestPath = join(build, 'server/app/page_client-reference-manifest.js'),
    outsidePath = join(directory, '.next/outside.js')
  await mkdir(dirname(manifestPath), { recursive: true })
  const map = JSON.stringify({
    version: 3,
    sources: [join(await realpath(directory), path)],
    sourcesContent: [source],
    names: [],
    mappings: 'AAAA',
  })
  const script = `${source}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${path}\n`
  // The decoded entry static/chunks/../../../outside.js resolves one folder above the build; the file holds the stop's module, so reading it would seal the stop.
  await writeFile(outsidePath, `eval(${JSON.stringify(script)});`)
  await writeFile(
    manifestPath,
    `globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { [path]: { chunks: ['static/chunks/%2E%2E/%2E%2E/%2E%2E/outside.js'] } } })};`,
  )
  await writeFile(
    join(build, 'server/app-paths-manifest.json'),
    '{"/page":"app/page.js"}',
  )
  // Act
  const acquisition = readDevelopmentBundle(directory, {
    path,
    hash: sha256(source),
    line: 1,
    column: 1,
  })
  // Assert
  await assert.rejects(acquisition, {
    message: 'Declared chunk escapes the selected build',
  })
})

test('a large root chunk yields its bounded selected module without executing unrelated bytes', async (context) => {
  // Arrange
  const { directory, track } = await repositoryHarness(context),
    path = 'src/selected.tsx',
    source = 'const answer = 42;\n'
  await track(path, source)
  const build = join(directory, '.next/dev'),
    manifestPath = join(build, 'server/app/page_client-reference-manifest.js')
  await mkdir(dirname(manifestPath), { recursive: true })
  const map = JSON.stringify({
    version: 3,
    sources: [join(await realpath(directory), path)],
    sourcesContent: [source],
    names: [],
    mappings: 'AAAA',
  })
  const script = `${source}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}\n//# sourceURL=webpack-internal:///(app-pages-browser)/./${path}\n`
  const chunk = `/*${'x'.repeat(9_000_000)}*/\neval(${JSON.stringify(script)});`
  await writeFile(join(build, 'large.js'), chunk)
  await writeFile(
    manifestPath,
    `globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { [path]: { chunks: ['large.js'] } } })};`,
  )
  await writeFile(
    join(build, 'server/app-paths-manifest.json'),
    '{"/page":"app/page.js"}',
  )
  // Act
  const acquired = await readDevelopmentBundle(directory, {
    path,
    hash: sha256(source),
    line: 1,
    column: 1,
  })
  // Assert
  assert.equal(acquired.bundle.javascript, script)
  assert.equal(acquired.bundle.chunkHash, sha256(chunk))
})

test('configured build reads reject linked files linked ancestors directory targets oversized bytes and invalid UTF-8 without following outside data', async (context) => {
  // Arrange
  const { directory, track } = await repositoryHarness(context),
    external = await mkdtemp(join(tmpdir(), 'codebook-outside-build-'))
  context.after(() => removeTestFolder(external))
  await track('source.ts', 'abc')
  await writeFile(join(external, 'outside.js'), 'outside')
  await symlink(join(external, 'outside.js'), join(directory, 'linked.js'))
  await symlink(external, join(directory, 'linked-directory'))
  await writeFile(join(directory, 'invalid.js'), Buffer.from([0xff]))
  // Act / Assert
  assert.equal(await readRepositoryBuildText(directory, 'source.ts', 3), 'abc')
  await assert.rejects(
    readRepositoryBuildText(directory, 'source.ts', 2),
    / and Codebook reads such a file up to /,
  )
  await assert.rejects(
    readRepositoryBuildText(directory, 'linked.js', 100),
    /Linked build paths/,
  )
  await assert.rejects(
    readRepositoryBuildText(directory, 'linked-directory/outside.js', 100),
    /Linked build paths/,
  )
  await assert.rejects(
    readRepositoryBuildText(directory, join(external, 'outside.js'), 100),
    /escapes/,
  )
  await assert.rejects(
    readRepositoryBuildText(directory, '.git', 100),
    /regular file/,
  )
  await assert.rejects(readRepositoryBuildText(directory, 'invalid.js', 100), {
    name: 'TypeError',
    code: 'ERR_ENCODING_INVALID_ENCODED_DATA',
  })
  await assert.rejects(
    readRepositoryBuildText(directory, 'source.ts', 100, AbortSignal.abort()),
    /abort/i,
  )
})

test('a foreign Next lock is preserved and prevents readiness before any application is launched', async (context) => {
  // Arrange
  const { directory } = await repositoryHarness(context),
    executable = join(directory, 'node_modules/next/dist/bin/next'),
    lock = join(directory, '.next/dev/lock')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'not executed')
  await mkdir(dirname(lock), { recursive: true })
  await writeFile(lock, 'another running app owns this')
  // Act / Assert
  await assert.rejects(
    assertDevelopmentWorkspace(directory, new AbortController().signal),
    { code: 'PREREQUISITE_MISSING' },
  )
  assert.equal(await readFile(lock, 'utf8'), 'another running app owns this')
})

/** The refusal of a Next development lock that is not the run's own, as {@link assertDevelopmentWorkspace} words it. */
const FOREIGN_LOCK_REFUSAL =
  'The selected Next development build lock is missing or belongs to another process. Stop its owner explicitly; Codebook does not reuse or remove another lock.'

/**
 * Prepares a workspace with an installed Next and a development lock on a file system whose file ids lie above 2^53, as on an NTFS volume, for the two tests of the lock's identity.
 * @returns The workspace, the lock's path, the file system with large ids and {@link assertDevelopmentWorkspace} loaded on it.
 * @example
 * const { directory, lock, largeIds, assertOnLargeIds } = await workspaceWithLargeFileIds(context)
 */
async function workspaceWithLargeFileIds(context: TestContext) {
  const { directory } = await repositoryHarness(context),
    executable = join(directory, 'node_modules/next/dist/bin/next'),
    lock = join(directory, '.next/dev/lock')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'not executed')
  await mkdir(dirname(lock), { recursive: true })
  await writeFile(lock, 'the lock of the run')
  const largeIds = fileSystemWithLargeFileIds()
  const { assertDevelopmentWorkspace: assertOnLargeIds } = await loadModule<
    typeof AssertDevelopmentWorkspaceModule
  >(resolve(__dirname, '../utils/assertDevelopmentWorkspace.js'), {
    'node:fs/promises': largeIds,
  })
  return { directory, lock, largeIds, assertOnLargeIds }
}

// Cycle 0046 (row 141): red while the lock a run owns was named by its device and inode as JavaScript numbers: on NTFS a file id passes 2^53, two ids that differ only below the rounding are one number, and a lock another `next dev` created anew was taken for Codebook's own.
test('a Next development lock created anew under a file id that differs from the owned one only below a number’s precision is refused as another process’s', async (context) => {
  // Arrange: the run's lock has the id 210824757556437109. Another `next dev` then replaces it by a new file, whose id 210824757556437110 is the same JavaScript number.
  const { directory, lock, largeIds, assertOnLargeIds } =
    await workspaceWithLargeFileIds(context)
  const owned = await largeIds.lstat(lock, { bigint: true })
  await writeFile(`${lock}.new`, 'the lock of another next dev')
  await rename(`${lock}.new`, lock)
  const createdAnew = await largeIds.lstat(lock, { bigint: true })
  // Act
  const answer = await assertOnLargeIds(
    directory,
    new AbortController().signal,
    { path: lock, dev: owned.dev, ino: owned.ino },
  ).then(
    () => 'taken for the owned lock',
    (error: unknown) => (error instanceof Error ? error.message : error),
  )
  // Assert
  assert.deepEqual(
    [owned.ino, createdAnew.ino, Number(owned.ino) === Number(createdAnew.ino)],
    [210_824_757_556_437_109n, 210_824_757_556_437_110n, true],
  )
  assert.equal(answer, FOREIGN_LOCK_REFUSAL)
  assert.equal(await readFile(lock, 'utf8'), 'the lock of another next dev')
})

// Cycle 0046 (row 141): the exact identity still names the run's own lock; red if only one side of the comparison were read exactly, so that the owned lock itself were refused.
test('the Next development lock a run owns is still taken for its own when its file id lies above a number’s precision', async (context) => {
  // Arrange: the run's lock has the id 210824757556437109 and nothing replaces it.
  const { directory, lock, largeIds, assertOnLargeIds } =
    await workspaceWithLargeFileIds(context)
  const owned = await largeIds.lstat(lock, { bigint: true })
  // Act
  const answer = await assertOnLargeIds(
    directory,
    new AbortController().signal,
    { path: lock, dev: owned.dev, ino: owned.ino },
  ).then(
    () => 'taken for the owned lock',
    (error: unknown) => (error instanceof Error ? error.message : error),
  )
  // Assert
  assert.equal(owned.ino, 210_824_757_556_437_109n)
  assert.equal(answer, 'taken for the owned lock')
})

test('configured inspection reads actual finite zero false null string and type values with side-effect checks on the exact frame', async () => {
  // Arrange
  const requests: Protocol.Debugger.EvaluateOnCallFrameRequest[] = []
  const environment = {
    count: 0,
    enabled: false,
    selection: null,
    title: 'observed',
    handler(): void {},
  }
  const inspections = [
    { path: 'count', mode: 'value' as const, required: true },
    { path: 'enabled', mode: 'value' as const, required: false },
    { path: 'selection', mode: 'value' as const, required: false },
    { path: 'title', mode: 'value' as const, required: false },
    { path: 'handler', mode: 'type' as const, required: true },
  ]
  // Act
  const result = await inspectConfiguredValues(
    async (parameters) => {
      requests.push(parameters)
      const value = runInNewContext(parameters.expression, environment)
      return { result: { type: typeof value, value } }
    },
    'exact-frame',
    inspections,
    () => {},
  )
  // Assert
  assert.deepEqual(result, {
    values: {
      'value:count': 0,
      'value:enabled': false,
      'value:selection': null,
      'value:title': 'observed',
      'type:handler': 'function',
    },
    unavailableValues: [],
  })
  assert.equal(requests.length, 5)
  assert.equal(
    requests.every(
      (request) =>
        request.callFrameId === 'exact-frame' &&
        request.throwOnSideEffect === true &&
        request.returnByValue === true &&
        request.timeout === 1000,
    ),
    true,
  )
})

test('unavailable optional inspections stay labeled and required objects getters nonfinite missing responses or oversized values cannot certify a pause', async () => {
  // Arrange
  const results: Protocol.Debugger.EvaluateOnCallFrameResponse[] = [
    { result: { type: 'undefined' } },
    { result: { type: 'object', value: { data: 1 } } },
    { result: { type: 'object', objectId: 'remote-object' } },
    { result: { type: 'number', unserializableValue: 'NaN' } },
    { result: { type: 'string', value: 'x'.repeat(1025) } },
    {
      result: { type: 'undefined' },
      exceptionDetails: {
        exceptionId: 1,
        text: 'Possible side effect',
        lineNumber: 0,
        columnNumber: 0,
      },
    },
  ]
  // Act / Assert
  for (const response of results) {
    const optional = await inspectConfiguredValues(
      async () => response,
      'frame',
      [{ path: 'local', mode: 'value', required: false }],
      () => {},
    )
    assert.deepEqual(optional.values, {})
    assert.equal(optional.unavailableValues[0]?.path, 'value:local')
    assert.equal(optional.unavailableValues.length, 1)
    const required = await inspectConfiguredValues(
      async () => response,
      'frame',
      [{ path: 'local', mode: 'value', required: true }],
      () => {},
    )
    assert.deepEqual(required.values, {})
    assert.equal(required.unavailableValues[0]?.path, 'value:local')
  }
})

test('large optional application objects and strings become unavailable before any payload is serialized for the debugger transport', async () => {
  // Arrange: evaluate the actual generated expression, then model the protocol serialization boundary.
  const payloadSizes: number[] = []
  const environment = {
    huge: Array(10_000).fill('private application data'),
    long: 'x'.repeat(20_000),
    useful: 0,
  }
  const evaluate = async (
    parameters: Protocol.Debugger.EvaluateOnCallFrameRequest,
  ): Promise<Protocol.Debugger.EvaluateOnCallFrameResponse> => {
    const value = runInNewContext(parameters.expression, environment)
    const result = { type: typeof value, value }
    payloadSizes.push(Buffer.byteLength(JSON.stringify(result)))
    return { result }
  }
  // Act
  const facts = await inspectConfiguredValues(
    evaluate,
    'exact-frame',
    [
      { path: 'huge', mode: 'value', required: false },
      { path: 'long', mode: 'value', required: false },
      { path: 'useful', mode: 'value', required: true },
    ],
    () => {},
  )
  // Assert: the array crosses the transport only as its object marker.
  assert.deepEqual(facts.values, {
    'value:huge': { type: 'object' },
    'value:useful': 0,
  })
  assert.deepEqual(
    facts.unavailableValues.map((value) => value.path),
    ['value:long'],
  )
  assert.deepEqual(payloadSizes, [43, 20, 27])
})

test('a required value inspection of an object or a function is captured as its type marker instead of ending the stop as unavailable', async () => {
  // Arrange: evaluate the actual generated expression, as the debugger would at the pause.
  const environment = {
    credentials: { email: 'learner@example.com', password: 'secret' },
    authorize(): void {},
    lookalike: { type: 'undefined' },
  }
  const evaluate = async (
    parameters: Protocol.Debugger.EvaluateOnCallFrameRequest,
  ): Promise<Protocol.Debugger.EvaluateOnCallFrameResponse> => {
    const value = runInNewContext(parameters.expression, environment)
    return { result: { type: typeof value, value } }
  }
  // Act
  const facts = await inspectConfiguredValues(
    evaluate,
    'exact-frame',
    [
      { path: 'credentials', mode: 'value', required: true },
      { path: 'authorize', mode: 'value', required: true },
      { path: 'lookalike', mode: 'value', required: false },
    ],
    () => {},
  )
  // Assert
  assert.deepEqual(facts.values, {
    'value:credentials': { type: 'object' },
    'value:authorize': { type: 'function' },
    'value:lookalike': { type: 'object' },
  })
  assert.deepEqual(facts.unavailableValues, [])
})

test('a pause invalidated while an evaluation response is delayed cannot publish that response as captured facts', async () => {
  // Arrange
  let current = true
  // Act / Assert
  await assert.rejects(
    inspectConfiguredValues(
      async () => {
        current = false
        return { result: { type: 'number', value: 42 } }
      },
      'frame',
      [{ path: 'value', mode: 'value', required: true }],
      () => {
        if (!current) throw new Error('Pause changed')
      },
    ),
    /Pause changed/,
  )
})

test('DOM configuration compares literal text and attributes and refuses duplicate disabled hidden or obscured click targets', () => {
  // Arrange: a pure DOM-boundary model, not browser layout or native UI evidence.
  let visible = true,
    disabled = false,
    duplicates = false,
    obscured = false,
    attributeValue = 'idle'
  const element = {
    isConnected: true,
    textContent: 'Ready',
    getAttribute: (name: string) =>
      name === 'data-state' ? attributeValue : null,
    matches: () => disabled,
    contains: () => false,
    getBoundingClientRect: () => ({ x: 10, y: 20, width: 40, height: 30 }),
    getClientRects: () => [{ x: 10, y: 20, width: 40, height: 30 }],
  }
  const selector = 'button[title="literal; globalThis.injected = true"]'
  const environment = {
    innerWidth: 1280,
    innerHeight: 720,
    document: {
      querySelectorAll: (input: string) =>
        input === selector ? (duplicates ? [element, element] : [element]) : [],
      // What covers the target is no label of it.
      elementFromPoint: () => (obscured ? { closest: () => null } : element),
    },
    getComputedStyle: () => ({
      display: 'block',
      visibility: visible ? 'visible' : 'hidden',
      opacity: '1',
    }),
  }
  const expression = configuredDomExpression(
    [
      { kind: 'visible', selector },
      { kind: 'text', selector, equals: 'Ready' },
      { kind: 'attribute', selector, attribute: 'data-state', equals: 'idle' },
    ],
    selector,
  )
  const read = () =>
    JSON.parse(JSON.stringify(runInNewContext(expression, environment)))
  // Act / Assert
  assert.deepEqual(read(), { ready: true, x: 30, y: 35 })
  assert.equal('injected' in environment, false)
  duplicates = true
  assert.deepEqual(read(), {
    ready: false,
    failure: { conditionIndex: 0, reason: 'selector-not-unique' },
  })
  duplicates = false
  disabled = true
  assert.deepEqual(read(), {
    ready: false,
    failure: { reason: 'click-target-disabled' },
  })
  disabled = false
  visible = false
  assert.deepEqual(read(), {
    ready: false,
    failure: { conditionIndex: 0, reason: 'not-visible' },
  })
  visible = true
  obscured = true
  assert.deepEqual(read(), {
    ready: false,
    failure: { reason: 'click-target-obscured' },
  })
  obscured = false
  element.textContent = 'Different'
  assert.deepEqual(read(), {
    ready: false,
    failure: { conditionIndex: 1, reason: 'text-mismatch' },
  })
  element.textContent = 'Ready'
  attributeValue = 'other'
  assert.deepEqual(read(), {
    ready: false,
    failure: { conditionIndex: 2, reason: 'attribute-mismatch' },
  })
})

// Value: protects=a declared click on a button below the fold (a "Load Newer" button under a long list) being sent at the button's scrolled centre; fails_when=the click target is hit-tested where it lies before scrolling, so every target below the viewport reads click-target-obscured; seam=none
// Cycle 0066 task 13: the click step runs the scroll expression once and then reads the point, so this test runs the two in that order.
test('a click target below the visible page is scrolled to the middle of the viewport and clicked there instead of being refused as obscured', () => {
  // Arrange: a 1280 × 720 viewport and a button whose centre starts 1,500 px down; the page answers a point only inside the viewport, as a browser does.
  const viewport = { width: 1280, height: 720 }
  let buttonTop = 1500
  const scrollRequests: unknown[] = []
  const button = {
    isConnected: true,
    textContent: 'Load Newer',
    getAttribute: () => null,
    matches: () => false,
    contains: () => false,
    getBoundingClientRect: () => ({
      x: 100,
      y: buttonTop,
      width: 120,
      height: 30,
    }),
    scrollIntoView: (options: unknown): void => {
      scrollRequests.push(options)
      buttonTop = 345
    },
  }
  const environment = {
    innerWidth: viewport.width,
    innerHeight: viewport.height,
    document: {
      querySelectorAll: (input: string) =>
        input === '#load-newer' ? [button] : [],
      elementFromPoint: (x: number, y: number) =>
        x >= 0 && y >= 0 && x < viewport.width && y < viewport.height
          ? button
          : null,
    },
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  }
  const expression = configuredDomExpression(
    [{ kind: 'text', selector: '#load-newer', equals: 'Load Newer' }],
    '#load-newer',
  )

  // Act
  const scroll = JSON.parse(
    JSON.stringify(
      runInNewContext(configuredScrollExpression('#load-newer'), environment),
    ),
  )
  const result = JSON.parse(
    JSON.stringify(runInNewContext(expression, environment)),
  )

  // Assert
  assert.deepEqual(scroll, { scrolled: true })
  assert.deepEqual(result, { ready: true, x: 160, y: 360 })
  // The options object comes from the page's realm, so it is compared as plain data.
  assert.deepEqual(JSON.parse(JSON.stringify(scrollRequests)), [
    { block: 'center', inline: 'center', behavior: 'instant' },
  ])
})

// Value: protects=reading the before and after conditions only reads the page, so a target below the fold is never scrolled while the run waits for its before conditions or reads its after conditions; fails_when=a condition read scrolls the page (and fires its scroll or visibility handlers) on every read; why_new=Cycle 0066 task 13 (the scroll leaves the read-only DOM expression); seam=none; no_claim=a real browser's layout
test('reading the before and after conditions never scrolls the page, and a click target below the visible page holds without a click point', () => {
  // Arrange: a 1280 × 720 viewport and a button whose centre lies 1,500 px down.
  const scrollRequests: unknown[] = []
  const button = {
    isConnected: true,
    textContent: 'Load Newer',
    getAttribute: () => null,
    matches: () => false,
    contains: () => false,
    getBoundingClientRect: () => ({ x: 100, y: 1500, width: 120, height: 30 }),
    scrollIntoView: (options: unknown) => scrollRequests.push(options),
  }
  const environment = {
    innerWidth: 1280,
    innerHeight: 720,
    document: {
      querySelectorAll: (input: string) =>
        input === '#load-newer' ? [button] : [],
      elementFromPoint: () => null,
    },
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  }
  const beforeRead = configuredDomExpression(
    [{ kind: 'visible', selector: '#load-newer' }],
    '#load-newer',
  )
  const afterRead = configuredDomExpression([
    { kind: 'text', selector: '#load-newer', equals: 'Load Newer' },
  ])

  // Act
  const before = JSON.parse(
    JSON.stringify(runInNewContext(beforeRead, environment)),
  )
  const after = JSON.parse(
    JSON.stringify(runInNewContext(afterRead, environment)),
  )

  // Assert
  assert.deepEqual(before, { ready: true })
  assert.deepEqual(after, { ready: true })
  assert.deepEqual(scrollRequests, [])
})

// Value: protects=a click target already inside the viewport being clicked where it is, with no scroll that could fire the page's own scroll or visibility handlers; fails_when=every click target is scrolled before the click; why_new=the below-the-fold fix scrolls only targets outside the viewport (Cycle 0065, N65); seam=none
// Cycle 0066 task 13: the click step's scroll expression runs before the read, as in a run.
test('a click target already inside the viewport is clicked where it is, without scrolling the page', () => {
  // Arrange: a 1280 × 720 viewport and a button fully inside it.
  const scrollRequests: unknown[] = []
  const button = {
    isConnected: true,
    textContent: 'Load Older',
    getAttribute: () => null,
    matches: () => false,
    contains: () => false,
    getBoundingClientRect: () => ({ x: 20, y: 80, width: 100, height: 30 }),
    scrollIntoView: (options: unknown) => scrollRequests.push(options),
  }
  const environment = {
    innerWidth: 1280,
    innerHeight: 720,
    document: {
      querySelectorAll: (input: string) =>
        input === '#load-older' ? [button] : [],
      elementFromPoint: () => button,
    },
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  }
  const expression = configuredDomExpression(
    [{ kind: 'visible', selector: '#load-older' }],
    '#load-older',
  )

  // Act
  const scroll = JSON.parse(
    JSON.stringify(
      runInNewContext(configuredScrollExpression('#load-older'), environment),
    ),
  )
  const result = JSON.parse(
    JSON.stringify(runInNewContext(expression, environment)),
  )

  // Assert
  assert.deepEqual(scroll, { scrolled: false })
  assert.deepEqual(result, { ready: true, x: 70, y: 95 })
  assert.deepEqual(scrollRequests, [])
})

// Value: protects=a text condition an agent derives from JSX holding on the first run although the element's text carries the whitespace JSX keeps beside a child element; fails_when=the comparison goes back to exact textContent, or collapses only one side; why_new=the exact comparison ended a run on a button whose text is "Log in "; seam=none
// Extended by the Cycle 0041 /ship coverage audit with the non-breaking space and tab row.
// Value: protects=a label written with a non-breaking space or a tab holding against the literal an agent types with plain spaces; fails_when=the collapse is narrowed to spaces and line breaks; why_new=the other rows hold only spaces and one line break; seam=none
test('a text condition holds when the element’s text and the declared text differ only in whitespace', () => {
  // Arrange: a button whose JSX text is followed by an icon, a result paragraph with line breaks, a literal declared with a doubled space, and a label written with a non-breaking space and a tab.
  const textBySelector: Record<string, string> = {
    '#login': 'Log in ',
    '#result': '  Invalid\n credentials. ',
    '#plain': 'Log in',
    '#nonBreaking': 'Log\u00a0in\tnow',
  }
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector in textBySelector
          ? [{ textContent: textBySelector[selector] }]
          : [],
    },
  }
  const read = (selector: string, equals: string) =>
    JSON.parse(
      JSON.stringify(
        runInNewContext(
          configuredDomExpression([{ kind: 'text', selector, equals }]),
          environment,
        ),
      ),
    )
  // Act
  const trailingSpace = read('#login', 'Log in')
  const lineBreaks = read('#result', 'Invalid credentials.')
  const doubledSpaceInLiteral = read('#plain', 'Log  in')
  const nonBreakingSpaceAndTab = read('#nonBreaking', 'Log in now')
  // Assert
  assert.deepEqual(trailingSpace, { ready: true })
  assert.deepEqual(lineBreaks, { ready: true })
  assert.deepEqual(doubledSpaceInLiteral, { ready: true })
  assert.deepEqual(nonBreakingSpaceAndTab, { ready: true })
})

// Value: protects=the agent learning that its text is there beside other text, which it can fix with another selector, without the page's text reaching it; fails_when=the relation is not reported, is reported for unrelated text, or the result carries page text; why_new=a text mismatch was reported with no relation; seam=none
// Extended by the Cycle 0041 /ship coverage audit with the row whose text spans several lines.
// Value: protects=the beside-other-text fix reaching an agent whose element spreads its text over several JSX lines; fails_when=the relation is judged on the raw text while equality uses the collapsed text; why_new=the first row has single spaces, where raw and collapsed text agree; seam=none
test('a text condition whose element holds the declared text beside other text reports that relation and no page text', () => {
  // Arrange
  const textBySelector: Record<string, string> = {
    '#beside': 'Log in to Acme',
    '#besideAcrossLines': 'Welcome.\n  Log   in\n to Acme',
    '#unrelated': 'Sign up',
  }
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector in textBySelector
          ? [{ textContent: textBySelector[selector] }]
          : [],
    },
  }
  const readSerialized = (selector: string) =>
    JSON.stringify(
      runInNewContext(
        configuredDomExpression([{ kind: 'text', selector, equals: 'Log in' }]),
        environment,
      ),
    )
  // Act
  const besideOtherText = readSerialized('#beside')
  const besideOtherTextAcrossLines = readSerialized('#besideAcrossLines')
  const unrelatedText = readSerialized('#unrelated')
  // Assert
  assert.deepEqual(JSON.parse(besideOtherText), {
    ready: false,
    failure: {
      conditionIndex: 0,
      reason: 'text-mismatch',
      textDifference: 'surrounding-text',
    },
  })
  assert.equal(besideOtherText.includes('Acme'), false)
  assert.deepEqual(JSON.parse(besideOtherTextAcrossLines), {
    ready: false,
    failure: {
      conditionIndex: 0,
      reason: 'text-mismatch',
      textDifference: 'surrounding-text',
    },
  })
  assert.equal(besideOtherTextAcrossLines.includes('Welcome'), false)
  assert.deepEqual(JSON.parse(unrelatedText), {
    ready: false,
    failure: { conditionIndex: 0, reason: 'text-mismatch' },
  })
})

// Added by the Cycle 0041 /ship coverage audit.
// Value: protects=a declaration without text meaning "the element is empty" and never earning the beside-other-text fix; fails_when=the relation loses its non-empty guard, since every text contains the empty text; why_new=no test declared an empty or whitespace-only literal; seam=none
test('a text condition that declares no text holds for an element without text and is never reported as text beside other text', () => {
  // Arrange: an error paragraph rendered empty except for its JSX line break, and a button that has a label.
  const textBySelector: Record<string, string> = {
    '#error': '\n  ',
    '#login': 'Log in',
  }
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector in textBySelector
          ? [{ textContent: textBySelector[selector] }]
          : [],
    },
  }
  const read = (selector: string, equals: string) =>
    JSON.parse(
      JSON.stringify(
        runInNewContext(
          configuredDomExpression([{ kind: 'text', selector, equals }]),
          environment,
        ),
      ),
    )
  // Act
  const emptyLiteralOnEmptyElement = read('#error', '')
  const emptyLiteralOnLabel = read('#login', '')
  const whitespaceLiteralOnLabel = read('#login', '  ')
  // Assert
  assert.deepEqual(emptyLiteralOnEmptyElement, { ready: true })
  assert.deepEqual(emptyLiteralOnLabel, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'text-mismatch' },
  })
  assert.deepEqual(whitespaceLiteralOnLabel, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'text-mismatch' },
  })
})

test('configured browser checks identify absent condition and click elements separately from duplicates', () => {
  // Arrange
  const environment = {
    document: { querySelectorAll: () => [], elementFromPoint: () => null },
  }
  const condition = configuredDomExpression(
    [{ kind: 'visible', selector: '#missing-condition' }],
    '#button',
  )
  const click = configuredDomExpression([], '#missing-button')
  // Act
  const conditionResult = JSON.parse(
    JSON.stringify(runInNewContext(condition, environment)),
  )
  const clickResult = JSON.parse(
    JSON.stringify(runInNewContext(click, environment)),
  )
  // Assert
  assert.deepEqual(conditionResult, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'selector-missing' },
  })
  assert.deepEqual(clickResult, {
    ready: false,
    failure: {
      reason: 'click-target-missing',
      candidates: { button: 0, link: 0, field: 0 },
    },
  })
})

test('invalid browser-native CSS fails a declared condition or click target before application input', () => {
  // Arrange
  const environment = {
    document: {
      querySelectorAll: () => {
        throw new SyntaxError('unsupported pseudo selector')
      },
      elementFromPoint: () => null,
    },
  }
  const condition = configuredDomExpression(
    [{ kind: 'visible', selector: 'button:has-text("Log in")' }],
    'button',
  )
  const click = configuredDomExpression([], 'button:has-text("Log in")')
  // Act
  const conditionResult = JSON.parse(
    JSON.stringify(runInNewContext(condition, environment)),
  )
  const clickResult = JSON.parse(
    JSON.stringify(runInNewContext(click, environment)),
  )
  // Assert
  assert.deepEqual(conditionResult, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'invalid-selector' },
  })
  assert.deepEqual(clickResult, {
    ready: false,
    failure: { reason: 'invalid-selector' },
  })
})

test('required undefined remains an observed value distinct from null strings and from application objects, which keep only their object marker', async () => {
  // Arrange
  const environment = {
    missing: undefined,
    text: 'undefined',
    empty: null,
    fake: { type: 'undefined' },
    huge: 'x'.repeat(1025),
    invalid: NaN,
    handler(): void {},
  }
  const paths = [
    'missing',
    'text',
    'empty',
    'fake',
    'huge',
    'invalid',
    'handler',
  ]
  // Act: execute the actual expression and cross the JSON transport boundary.
  const result = await inspectConfiguredValues(
    async (parameters) => {
      const value = runInNewContext(parameters.expression, environment)
      return JSON.parse(
        JSON.stringify({ result: { type: typeof value, value } }),
      )
    },
    'exact-frame',
    paths.map((path) => ({ path, mode: 'value', required: true })),
    () => {},
  )
  // Assert
  assert.deepEqual(result.values, {
    'value:missing': { type: 'undefined' },
    'value:text': 'undefined',
    'value:empty': null,
    'value:fake': { type: 'object' },
    'value:handler': { type: 'function' },
  })
  assert.deepEqual(
    result.unavailableValues.map((value) => value.path),
    ['value:huge', 'value:invalid'],
  )
})

// Value: protects=a captured text that fits the bound but grows past it when a short env value is masked is reported unavailable, so the study's saved observation still parses; fails_when=the masked text is stored without checking the bound, and the save throws on the schema; why_new=Cycle 0064 ship pass 2 (Codex structured review, P2); seam=none; no_claim=the shape redaction of secret-looking text
test('a captured text that grows past the stored bound once an env value is masked is reported unavailable', async () => {
  // Arrange
  const environment = { nearLimit: 'x'.repeat(1018) + 'abcdef' }
  // Act
  const result = await inspectConfiguredValues(
    async (parameters) => {
      const value = runInNewContext(parameters.expression, environment)
      return JSON.parse(
        JSON.stringify({ result: { type: typeof value, value } }),
      )
    },
    'exact-frame',
    [{ path: 'nearLimit', mode: 'value', required: true }],
    () => {},
    (text) => text.replaceAll('abcdef', '[masked]'),
  )
  // Assert
  assert.deepEqual(result.values, {})
  assert.deepEqual(result.unavailableValues, [
    {
      path: 'value:nearLimit',
      reason: 'The value exceeds the stored bound once its secrets are masked.',
    },
  ])
})

/**
 * Reads what the owned page answers for one declared text condition against an element holding the given text.
 * @param elementText - The element's textContent.
 * @param equals - The declared literal.
 * @returns The page's serialized answer.
 * @example
 * readTextCondition('Log in', 'Log in') // => { ready: true }
 */
function readTextCondition(elementText: string, equals: string): unknown {
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector === '#target' ? [{ textContent: elementText }] : [],
    },
  }
  return JSON.parse(
    JSON.stringify(
      runInNewContext(
        configuredDomExpression([
          { kind: 'text', selector: '#target', equals },
        ]),
        environment,
      ),
    ),
  )
}

// Cycle 0044 (0041-F5 / 0041-CR2 / 0041-OCR2): red while the relation was a plain substring test, so a hint sent the agent to another selector although only the word differed.
test('a declared text that is only part of a word of the element’s text is a plain text mismatch, not text beside other text', () => {
  // Arrange
  const cases = [
    { elementText: 'Login failed', equals: 'Log' },
    { elementText: 'Log into Acme', equals: 'Log in' },
    { elementText: '10', equals: '1' },
    { elementText: 'Online', equals: 'On' },
  ]
  // Act
  const answers = cases.map(({ elementText, equals }) =>
    readTextCondition(elementText, equals),
  )
  // Assert
  for (const answer of answers)
    assert.deepEqual(answer, {
      ready: false,
      failure: { conditionIndex: 0, reason: 'text-mismatch' },
    })
})

// Cycle 0044 (0041-F5): the relation still holds for whole words beside punctuation or other words.
test('a declared text that stands as whole words beside other text or punctuation still reports that relation', () => {
  // Arrange
  const besideWords = { elementText: 'Log in to Acme', equals: 'Log in' }
  const besidePunctuation = { elementText: 'Total: 10 items', equals: '10' }
  // Act
  const wordsAnswer = readTextCondition(
    besideWords.elementText,
    besideWords.equals,
  )
  const punctuationAnswer = readTextCondition(
    besidePunctuation.elementText,
    besidePunctuation.equals,
  )
  // Assert
  const relation = {
    ready: false,
    failure: {
      conditionIndex: 0,
      reason: 'text-mismatch',
      textDifference: 'surrounding-text',
    },
  }
  assert.deepEqual(wordsAnswer, relation)
  assert.deepEqual(punctuationAnswer, relation)
})

// Cycle 0044 (0041-F7): red under a comparison that strips every whitespace character instead of collapsing runs.
test('a text condition whose declared words are run together in the element is a text mismatch', () => {
  // Arrange
  const elementText = 'Login'
  // Act
  const answer = readTextCondition(elementText, 'Log in')
  // Assert
  assert.deepEqual(answer, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'text-mismatch' },
  })
})

// Cycle 0044 (0041-F7): red under an attribute comparison that collapses whitespace like the text comparison.
test('an attribute condition is compared exactly, so a value that differs only in a doubled space is a mismatch', () => {
  // Arrange
  const element = {
    getAttribute: (name: string) => (name === 'data-state' ? 'a  b' : null),
  }
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector === '#target' ? [element] : [],
    },
  }
  const expression = configuredDomExpression([
    {
      kind: 'attribute',
      selector: '#target',
      attribute: 'data-state',
      equals: 'a b',
    },
  ])
  // Act
  const answer = JSON.parse(
    JSON.stringify(runInNewContext(expression, environment)),
  )
  // Assert
  assert.deepEqual(answer, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'attribute-mismatch' },
  })
})

// Cycle 0044 (0042-N11-2): red while a missing click target was reported with no word about the page.
test('a click target that matches no element is reported with counts of the page’s buttons, links and form fields, never their text', () => {
  // Arrange: the page has two buttons, one link and three form fields; the action selector matches none of them.
  const countBySelector: Record<string, number> = {
    'button,[role="button"],input[type="submit"],input[type="button"]': 2,
    'a[href]': 1,
    'input,select,textarea': 3,
  }
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        Array.from({ length: countBySelector[selector] ?? 0 }, () => ({
          textContent: 'Secret label',
        })),
    },
  }
  // Act
  const serialized = JSON.stringify(
    runInNewContext(configuredDomExpression([], '#missing'), environment),
  )
  // Assert
  assert.deepEqual(JSON.parse(serialized), {
    ready: false,
    failure: {
      reason: 'click-target-missing',
      candidates: { button: 2, link: 1, field: 3 },
    },
  })
  assert.equal(serialized.includes('Secret'), false)
})

/**
 * Reads what the owned page answers for one declared text condition whose selector `p` matches elements holding the given texts.
 * @param elementTexts - The textContent of each element the selector matches, in document order.
 * @param equals - The declared literal.
 * @returns The page's serialized answer.
 * @example
 * readTextConditionOnElements(['Email', 'Invalid credentials'], 'Invalid credentials') // => { ready: true, textReadings: [...] }
 */
function readTextConditionOnElements(
  elementTexts: string[],
  equals: string,
): unknown {
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector === 'p'
          ? elementTexts.map((textContent) => ({ textContent }))
          : [],
    },
  }
  return JSON.parse(
    JSON.stringify(
      runInNewContext(
        configuredDomExpression([{ kind: 'text', selector: 'p', equals }]),
        environment,
      ),
    ),
  )
}

// Value: protects=an after condition an agent declares on a selector that matches several elements holding when the element it means reads the text; fails_when=a text condition still needs a unique element, or holds on an element that does not read the text, or the answer carries page text; why_new=Cycle 0045 N14c-14 (DX-1 a): the VS Code agent's first admitted run reached its five stops and failed "Timed out waiting for configured after conditions: condition 1 (text) selector-not-unique." although one paragraph read the expected text; seam=none
test('a text condition whose selector matches several elements holds when one of them reads the expected text, and says how many matched and how many read it', () => {
  // Arrange: three paragraphs, of which the second, written with JSX whitespace, reads the text.
  const oneReads = ['Email', '\n  Invalid credentials\n', 'Password']
  const twoRead = ['Invalid credentials', 'Email', 'Invalid  credentials']
  // Act
  const oneReading = readTextConditionOnElements(
    oneReads,
    'Invalid credentials',
  )
  const twoReading = readTextConditionOnElements(twoRead, 'Invalid credentials')
  // Assert: counts only, never page text.
  assert.deepEqual(oneReading, {
    ready: true,
    textReadings: [
      { conditionIndex: 0, matchedElements: 3, readingElements: 1 },
    ],
  })
  assert.deepEqual(twoReading, {
    ready: true,
    textReadings: [
      { conditionIndex: 0, matchedElements: 3, readingElements: 2 },
    ],
  })
  assert.equal(JSON.stringify(oneReading).includes('Email'), false)
})

// Value: protects=the timeout of a text condition on several elements naming how many matched instead of a uniqueness the rule no longer asks; fails_when=it is reported as selector-not-unique, or without the count; why_new=Cycle 0045 N14c-14 (DX-1 c); seam=none
test('a text condition whose selector matches several elements, none of which reads the expected text, fails as a text mismatch with the number of matched elements', () => {
  // Arrange
  const noneReads = ['Email', 'Password']
  // Act
  const answer = readTextConditionOnElements(noneReads, 'Invalid credentials')
  // Assert
  assert.deepEqual(answer, {
    ready: false,
    failure: {
      conditionIndex: 0,
      reason: 'text-mismatch',
      matchedElements: 2,
    },
  })
})

// Value: protects=a text condition on one element staying exactly as before the rule for several elements; fails_when=one element answers counts, or loses its beside-other-text relation; why_new=Cycle 0045 N14c-14 (the guard of its tolerance); seam=none
test('a text condition whose selector matches one element is judged on that element alone, with no counts in the answer', () => {
  // Arrange
  const onlyElement = ['Invalid credentials']
  const onlyElementBesideOtherText = ['Invalid credentials, try again']
  // Act
  const holds = readTextConditionOnElements(onlyElement, 'Invalid credentials')
  const besideOtherText = readTextConditionOnElements(
    onlyElementBesideOtherText,
    'Invalid credentials',
  )
  // Assert
  assert.deepEqual(holds, { ready: true })
  assert.deepEqual(besideOtherText, {
    ready: false,
    failure: {
      conditionIndex: 0,
      reason: 'text-mismatch',
      textDifference: 'surrounding-text',
    },
  })
})

// Value: protects=visible and attribute conditions and the click target keeping their uniqueness rule beside the new rule for text conditions; fails_when=either condition or the click target accepts one of several elements; why_new=Cycle 0045 N14c-14 (the rule is for text conditions only); seam=none
test('a visible condition, an attribute condition and the click target still refuse a selector that matches several elements', () => {
  // Arrange: two equal visible buttons.
  const button = {
    isConnected: true,
    textContent: 'Log in',
    getAttribute: () => 'submit',
    matches: () => false,
    contains: () => false,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 40, height: 20 }),
  }
  const environment = {
    document: {
      querySelectorAll: (selector: string) =>
        selector === 'button' ? [button, button] : [],
      elementFromPoint: () => button,
    },
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  }
  const read = (expression: string) =>
    JSON.parse(JSON.stringify(runInNewContext(expression, environment)))
  // Act
  const visible = read(
    configuredDomExpression([{ kind: 'visible', selector: 'button' }]),
  )
  const attribute = read(
    configuredDomExpression([
      {
        kind: 'attribute',
        selector: 'button',
        attribute: 'type',
        equals: 'submit',
      },
    ]),
  )
  const clickTarget = read(configuredDomExpression([], 'button'))
  // Assert
  assert.deepEqual(visible, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'selector-not-unique' },
  })
  assert.deepEqual(attribute, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'selector-not-unique' },
  })
  assert.deepEqual(clickTarget, {
    ready: false,
    failure: { reason: 'click-target-not-unique' },
  })
})
