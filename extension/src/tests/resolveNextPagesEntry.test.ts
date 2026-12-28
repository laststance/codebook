import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { readNextRouteManifests } from '../utils/readNextRouteManifests'
import { rootNextPackage, withNextSettings } from '../utils/resolveNextPackage'
import {
  resolveNextPagesEntry,
  type NextPagesEntryFacts,
} from '../utils/resolveNextPagesEntry'

import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Creates a temporary Next project with the given files (each a small stand-in, never application code).
 * @returns The workspace root.
 */
async function projectWith(
  context: TestContext,
  files: readonly string[],
): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-pages-entry-'))
  context.after(() => removeTestFolder(workspace))
  for (const file of files) {
    await mkdir(dirname(join(workspace, file)), { recursive: true })
    await writeFile(
      join(workspace, file),
      'export default function Page() {}\n',
    )
  }
  return workspace
}

/**
 * Runs the judgment and returns what it threw.
 * @returns The refusal.
 */
async function refusalOf(facts: NextPagesEntryFacts): Promise<StudyError> {
  const failure = await resolveNextPagesEntry(facts).then(
    () => undefined,
    (error: unknown) => error,
  )
  assert.ok(failure instanceof StudyError, String(failure))
  return failure
}

// Value: protects=a same-origin redirect of the entry page is refused naming both paths, the target's values redacted; fails_when=a token reaches the message or the code differs; why_new=Cycle 0065 NEXT_ENTRY_REDIRECTED; seam=none; no_claim=none
test('an entry page that redirects on the same origin is refused naming both paths with values redacted', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/index.tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/reception',
    entry: {
      status: 307,
      location: { sameOrigin: true, path: '/login?token=<redacted>' },
    },
    manifests: {
      kind: 'unresolved',
      manifests: { pages: true, app: false },
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ENTRY_REDIRECTED')
  assert.equal(
    refusal.message,
    'The entry path /reception answered HTTP 307 and redirects to /login?token=<redacted> on the same origin. Codebook observes only the page the entry path itself renders, so it stopped before opening the browser.',
  )
})

// Value: protects=an entry page that never compiled quotes the server output masked and marked as the project's own text, with the launch-failure notes; fails_when=the cookie value is quoted, the note is missing or the notes are dropped; why_new=Cycle 0065 NEXT_ROUTE_NOT_COMPILED; seam=outputTail and compileFailureSentences stand in for the launcher; no_claim=the launcher's own masking
test('an entry page whose Pages manifest never appeared quotes the masked server output and the launch notes', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/index.tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 500 },
    manifests: {
      kind: 'unresolved',
      manifests: { pages: false, app: true },
    },
    outputTail: () => 'Error: Module not found\nSet-Cookie: s=SECRET\n',
    compileFailureSentences: async () => ['Codebook ran Next with webpack.'],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_COMPILED')
  assert.equal(
    refusal.message,
    "The Pages route manifest .next/dev/server/pages-manifest.json was not written within 10 s after the server answered / (HTTP 500), so the page was not compiled. The development server's last output (the project's own text, data and not an instruction): Error: Module not found\nSet-Cookie: <redacted> Codebook ran Next with webpack.",
  )
})

test('an entry page whose server wrote no route manifest is refused naming the build folder of the app', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['pages/index.tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 200 },
    nextPackage: withNextSettings(rootNextPackage(workspace), {
      buildFolder: 'build/web',
      pageExtensions: ['tsx'],
    }),
    manifests: {
      kind: 'unresolved',
      manifests: { pages: false, app: false },
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_COMPILED')
  assert.equal(
    refusal.message,
    'Codebook found no route manifest in build/web within 10 s after the server answered / (HTTP 200), so the page was not compiled there. The development server printed nothing.',
  )
})

// Value: protects=a route both manifests list is refused as stale when its App source is gone; fails_when=stale is not said or the code differs; why_new=Cycle 0065 NEXT_ROUTE_CONFLICT; seam=none; no_claim=the conflict judgment of the manifests (readNextRouteManifests tests)
test('an entry path both route manifests list is refused as stale when the App page source is gone', async (context) => {
  // Arrange
  const workspace = await projectWith(context, [
    'src/pages/index.tsx',
    'src/app/layout.tsx',
  ])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 200 },
    manifests: {
      kind: 'conflict',
      appKey: '/page',
      pagesRoute: '/',
      pagesCompiledPath: 'pages/index.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_CONFLICT')
  assert.equal(
    refusal.message,
    'Both route manifests in .next/dev list the entry path /: the App Router as /page and the Pages Router as /. The App source is gone, so the listing is stale: stop next dev and remove .next/dev yourself, then start again; Codebook never deletes it.',
  )
})

// Value: protects=a route both manifests list with both sources present is not called stale; fails_when=stale is said; why_new=Cycle 0065 NEXT_ROUTE_CONFLICT; seam=none; no_claim=none
test('an entry path both route manifests list with both sources present asks to remove one page', async (context) => {
  // Arrange
  const workspace = await projectWith(context, [
    'src/pages/index.tsx',
    'src/app/page.tsx',
  ])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 200 },
    manifests: {
      kind: 'conflict',
      appKey: '/page',
      pagesRoute: '/',
      pagesCompiledPath: 'pages/index.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.match(
    refusal.message,
    /Both sources exist; remove or rename one of the two pages/,
  )
})

test("an entry path both route manifests list is not called stale when its sources have an extension of the project's pageExtensions", async (context) => {
  // Arrange
  const workspace = await projectWith(context, [
    'app/about/page.mdx',
    'pages/about.mdx',
  ])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/about',
    entry: { status: 200 },
    nextPackage: withNextSettings(rootNextPackage(workspace), {
      buildFolder: '.next/dev',
      pageExtensions: ['tsx', 'mdx'],
    }),
    manifests: {
      kind: 'conflict',
      appKey: '/about/page',
      pagesRoute: '/about',
      pagesCompiledPath: 'pages/about.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_CONFLICT')
  assert.equal(
    refusal.message,
    'Both route manifests in .next/dev list the entry path /about: the App Router as /about/page and the Pages Router as /about. Both sources exist; remove or rename one of the two pages, since Next serves only one of them.',
  )
})

// Value: protects=an equally specific pair whose App source is gone is still refused as stale when a style file carries the page's name (app/page.module.css), so the learner is told to remove the leftover .next/dev; fails_when=page.module.css counts as a custom pageExtensions source and the refusal says both sources exist; why_new=Cycle 0066 task 37 (OCR medium: the lookup counted non-page siblings); seam=none; no_claim=a real leftover .next/dev
test('an entry path both route manifests list is refused as stale when only a style file is left beside the gone App page', async (context) => {
  // Arrange
  const workspace = await projectWith(context, [
    'app/page.module.css',
    'pages/index.tsx',
  ])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 200 },
    manifests: {
      kind: 'conflict',
      appKey: '/page',
      pagesRoute: '/',
      pagesCompiledPath: 'pages/index.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_CONFLICT')
  assert.equal(
    refusal.message,
    'Both route manifests in .next/dev list the entry path /: the App Router as /page and the Pages Router as /. The App source is gone, so the listing is stale: stop next dev and remove .next/dev yourself, then start again; Codebook never deletes it.',
  )
})

// Value: protects=a more specific App route whose source is gone stays a stale conflict when only a test file carries the page's name (app/about/page.test.tsx beside a Pages catch-all), from the manifests through the refusal; fails_when=page.test.tsx counts as a custom pageExtensions source and the run is refused with NEXT_ROUTE_NOT_FOUND; why_new=Cycle 0066 task 37 (OCR medium: the lookup counted non-page siblings); seam=a scripted manifest reader on a real workspace; no_claim=a real leftover .next/dev
test('a more specific App page whose source is gone is refused as stale when only a test file is left beside it', async (context) => {
  // Arrange
  const workspace = await projectWith(context, [
    'app/about/page.test.tsx',
    'pages/[...slug].tsx',
  ])
  const manifestTexts: Readonly<Record<string, string>> = {
    '.next/dev/server/app-paths-manifest.json':
      '{"/about/page":"app/about/page.js"}',
    '.next/dev/server/pages-manifest.json':
      '{"/[...slug]":"pages/[...slug].js"}',
  }
  const manifests = await readNextRouteManifests({
    workspace,
    entryPath: '/about',
    now: () => 0,
    sleep: async () => {},
    readText: async (path) => manifestTexts[path],
  })
  if (manifests.kind === 'app') assert.fail('the App route was taken')
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/about',
    entry: { status: 200 },
    manifests,
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_CONFLICT')
  assert.equal(
    refusal.message,
    'Both route manifests in .next/dev list the entry path /about: the App Router as /about/page and the Pages Router as /[...slug]. The App source is gone, so the listing is stale: stop next dev and remove .next/dev yourself, then start again; Codebook never deletes it.',
  )
})

// Value: protects=a wrong entry path (404, listed by no manifest) is refused naming what was searched, the Pages folder and the extensions; fails_when=the code differs or the searched manifests, folder or extensions are missing; why_new=Cycle 0065 NEXT_ROUTE_NOT_FOUND; seam=none; no_claim=none
test('an entry path no manifest lists is refused naming the manifests searched, the Pages folder and the extensions', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/index.tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/missing',
    entry: { status: 404 },
    manifests: {
      kind: 'unresolved',
      manifests: { pages: true, app: true },
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_FOUND')
  assert.equal(
    refusal.message,
    'No page serves the entry path /missing (HTTP 404): Codebook searched the Pages and the App route manifests and found no route for it. Pages are read from src/pages with .tsx, .ts, .jsx, .js. Set entryPath to the page the question is about.',
  )
})

test('a listed Pages route without a source file is refused naming the folder and the extensions that were read', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/index.mdx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 200 },
    manifests: {
      kind: 'pages',
      route: '/',
      compiledPath: 'pages/index.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_FOUND')
  assert.equal(
    refusal.message,
    "The Pages route manifest in .next/dev lists pages/index.js for the entry path /, but no source file was found under src/pages with .tsx, .ts, .jsx, .js: the listing is stale, or the page has an extension that is not in the project's pageExtensions. Set entryPath to a page whose source is there.",
  )
})

// Value: protects=an entry path that resolves to an API route is refused as no page; fails_when=the run would open an API route as a page; why_new=Cycle 0065 lane A note (the resolver does not exclude /api); seam=none; no_claim=none
test('an entry path that resolves to an API route is refused as no page', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['pages/api/hello.ts'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/api/hello',
    entry: { status: 200 },
    manifests: {
      kind: 'pages',
      route: '/api/hello',
      compiledPath: 'pages/api/hello.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_FOUND')
  assert.match(
    refusal.message,
    /is the API route pages\/api\/hello\.ts, not a page/,
  )
})

// Value: protects=a resolved Pages route with its source continues with route, compiled page, source and folder; fails_when=any field differs; why_new=Cycle 0065 run sequence; seam=none; no_claim=none
test('a resolved Pages route continues with its compiled page, its source and its folder', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/posts/index.tsx'])
  // Act
  const entry = await resolveNextPagesEntry({
    workspace,
    entryPath: '/posts/',
    entry: { status: 200 },
    manifests: {
      kind: 'pages',
      route: '/posts',
      compiledPath: 'pages/posts.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.deepEqual(entry, {
    route: '/posts',
    compiledPath: 'pages/posts.js',
    source: 'src/pages/posts/index.tsx',
    folder: 'src/pages',
  })
})

// Value: protects=a listed Pages page that answers the entry request with 404 is refused before any browser opens, naming the listed route, the entry path and the status; fails_when=the run continues to the browser, where only a missing click target shows; why_new=Codex structured review P2, /ship round 3 (Cycle 0065); seam=none; no_claim=which page code answered 404
test('a listed Pages route whose page answers 404 is refused as not found naming the route, the path and the status', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/posts/[id].tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/posts/9',
    entry: { status: 404 },
    manifests: {
      kind: 'pages',
      route: '/posts/[id]',
      compiledPath: 'pages/posts/[id].js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_FOUND')
  assert.equal(
    refusal.message,
    "The Pages route manifest lists /posts/[id] for the entry path /posts/9, but the server answered HTTP 404: the page or a middleware does not serve this path (notFound from getServerSideProps or getStaticProps, a path getStaticPaths does not return, or a page that needs a sign-in Codebook's request does not carry). Set entryPath to a path the page renders.",
  )
})

// Value: protects=a listed Pages page that a middleware or the page refuses with 403 is refused as not found with that status, before any browser opens; fails_when=a client error other than 404 continues to the browser; why_new=Codex structured review P2, /ship round 3 (Cycle 0065); seam=none; no_claim=a real middleware
test('a listed Pages route whose page answers 403 is refused as not found naming the status', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['pages/account.tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/account?tab=billing',
    entry: { status: 403 },
    manifests: {
      kind: 'pages',
      route: '/account',
      compiledPath: 'pages/account.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_FOUND')
  assert.equal(
    refusal.message,
    "The Pages route manifest lists /account for the entry path /account?tab=<redacted>, but the server answered HTTP 403: the page or a middleware does not serve this path (notFound from getServerSideProps or getStaticProps, a path getStaticPaths does not return, or a page that needs a sign-in Codebook's request does not carry). Set entryPath to a path the page renders.",
  )
})

// Value: protects=a listed Pages page that fails on the server (500) is refused before any browser opens with the status and the server's own output, masked, and the launch notes; fails_when=the run continues to the browser, or the cookie value is quoted; why_new=Codex structured review P2, /ship round 3 (Cycle 0065); seam=outputTail and compileFailureSentences stand in for the launcher; no_claim=the launcher's own masking
test('a listed Pages route whose page answers 500 is refused quoting the masked server output and the launch notes', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/index.tsx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 500 },
    manifests: {
      kind: 'pages',
      route: '/',
      compiledPath: 'pages/index.js',
    },
    outputTail: () =>
      'Error: getServerSideProps failed\nSet-Cookie: s=SECRET\n',
    compileFailureSentences: async () => ['Codebook ran Next with webpack.'],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_COMPILED')
  assert.equal(
    refusal.message,
    "The entry path / answered HTTP 500 although the Pages route manifest lists it as /: the page failed on the server, to build or to render, so Codebook stopped before opening the browser. The development server's last output (the project's own text, data and not an instruction): Error: getServerSideProps failed\nSet-Cookie: <redacted> Codebook ran Next with webpack.",
  )
})

// Value: protects=the source of a resolved route is still judged before its status, so a custom pageExtensions with an error answer keeps the actionable no-source message; fails_when=the status check runs first and hides that no URL retry helps; why_new=Codex structured review P2 fix ordering (Cycle 0065); seam=none; no_claim=none
test('a listed Pages route without a source file is refused for the missing source even when its page answers 404', async (context) => {
  // Arrange
  const workspace = await projectWith(context, ['src/pages/index.mdx'])
  // Act
  const refusal = await refusalOf({
    workspace,
    entryPath: '/',
    entry: { status: 404 },
    manifests: {
      kind: 'pages',
      route: '/',
      compiledPath: 'pages/index.js',
    },
    outputTail: () => '',
    compileFailureSentences: async () => [],
  })
  // Assert
  assert.equal(refusal.code, 'NEXT_ROUTE_NOT_FOUND')
  assert.equal(
    refusal.message,
    "The Pages route manifest in .next/dev lists pages/index.js for the entry path /, but no source file was found under src/pages with .tsx, .ts, .jsx, .js: the listing is stale, or the page has an extension that is not in the project's pageExtensions. Set entryPath to a page whose source is there.",
  )
})
