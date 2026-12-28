import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  firstBareImport,
  judgeStaticPage,
  readStaticPageReadiness,
  staticPageEntryFile,
} from '../utils/readStaticPageReadiness'
import { resolveStaticPageScriptPath } from '../utils/resolveStaticPageScriptPath'

import { createStaticPageRepository } from './utils/staticPageFixture'

/**
 * Builds `count` same-origin script tags `s1.js` … and their files, the last one carrying `lastText`.
 * @param count - How many scripts the page names.
 * @param lastText - The text of the last script.
 * @returns The fixture files for {@link createStaticPageRepository}.
 * @example manyScripts(2, 'x') // => { 'index.html': '…', 's1.js': 'export {}', 's2.js': 'x' }
 */
function manyScripts(count: number, lastText: string): Record<string, string> {
  const files: Record<string, string> = {}
  const tags: string[] = []
  for (let index = 1; index <= count; index += 1) {
    tags.push(`<script type="module" src="s${index}.js"></script>`)
    files[`s${index}.js`] = index === count ? lastText : 'export {}'
  }
  files['index.html'] =
    `<!doctype html><html><body>${tags.join('')}</body></html>`
  return files
}

// Value: protects=a page with many scripts of its own is served, and the last of them is checked like the first; fails_when=a number of scripts refuses the page, or a later script's import goes unseen; no_claim=the bound in bytes
test('a page with 80 scripts is ready, and a bare import in the last one still needs a bundler', async (context) => {
  // Arrange
  const clean = await createStaticPageRepository(
    context,
    manyScripts(80, 'export {}'),
  )
  const bundled = await createStaticPageRepository(
    context,
    manyScripts(80, "import 'lib'"),
  )
  // Act
  const cleanReadiness = await readStaticPageReadiness(clean.pageFolder)
  const bundledReadiness = await readStaticPageReadiness(bundled.pageFolder)
  // Assert
  assert.deepEqual(cleanReadiness, {
    ready: true,
    missing: [],
    entry: 'index.html',
  })
  assert.deepEqual(bundledReadiness.missing, ['needs-bundler: lib'])
})

// Value: protects=an import written inside a comment or string leaves a valid page ready, while a real dynamic import of a bare specifier still needs a bundler; fails_when=a commented or quoted import('lib') refuses the page, or a real one passes; no_claim=regex literals are skipped
test('import calls in comments and strings leave a page ready, a real one needs a bundler', () => {
  // Arrange
  const ignored = [
    "// import('lib')",
    "/* import('lib') */",
    `const text = 'import("lib")'`,
    'const text = `import("lib")`',
  ]
  // Act
  const results = ignored.map((text) => firstBareImport(text))
  const real = firstBareImport("await import('lib')")
  const afterComment = firstBareImport("/* x */ import('lib')")
  // Assert
  assert.deepEqual(results, [undefined, undefined, undefined, undefined])
  assert.equal(real, 'lib')
  assert.equal(afterComment, 'lib')
})

// Value: protects=a script file named with leading dots (..app.js) is judged present, while a path that really leaves the folder is still refused; fails_when=a file named ..app.js is called missing, or ../x.js stops leaving; no_claim=windows separators
test('a file named ..app.js is present and ../x.js leaves the folder', async (context) => {
  // Arrange
  const dotted = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><html><body><script src="..app.js"></script></body></html>',
    '..app.js': 'export {}',
  })
  const leaving = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><html><body><script src="../x.js"></script></body></html>',
  })
  // Act
  const dottedReadiness = await readStaticPageReadiness(dotted.pageFolder)
  const { problem: leavingProblem } = await judgeStaticPage(
    leaving.pageFolder,
    '/',
  )
  const entry = staticPageEntryFile('/..page.html')
  const escaping = staticPageEntryFile('/../page.html')
  const scriptPath = resolveStaticPageScriptPath('..app.js', '.')
  const scriptLeaving = resolveStaticPageScriptPath('../x.js', '.')
  // Assert
  assert.equal(dottedReadiness.ready, true)
  assert.deepEqual(leavingProblem, {
    gap: 'needs-bundler',
    reference: '../x.js',
    kind: 'missing-file',
  })
  assert.equal(entry, '..page.html')
  assert.equal(escaping, undefined)
  assert.equal(scriptPath, '..app.js')
  assert.equal(scriptLeaving, undefined)
})

// Value: protects=a page with a script too large to check starts, and says which script was not checked; fails_when=the page is refused for the size of a script, or the script is left out without a word; no_claim=that the script runs in a browser
test('a page whose script is too large to check is ready and names that script', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><html><body><script src="vendor/big.js"></script><script src="main.js"></script></body></html>',
    'vendor/big.js': ' '.repeat(33 * 1_048_576),
    'main.js': 'window.started = true',
  })
  // Act
  const readiness = await readStaticPageReadiness(repository.pageFolder)
  // Assert
  assert.deepEqual(readiness, {
    ready: true,
    missing: [],
    entry: 'index.html',
    notChecked: ['vendor/big.js'],
  })
})

// Value: protects=a script named after many references to a CDN is checked too; fails_when=references past a number are not looked at; no_claim=remote scripts themselves
test('a bare import in a script after 64 remote scripts needs a bundler', async (context) => {
  // Arrange
  const remote = Array.from(
    { length: 64 },
    (_, index) =>
      `<script src="https://cdn.example.test/r${index}.js"></script>`,
  ).join('')
  const repository = await createStaticPageRepository(context, {
    'index.html': `<!doctype html><html><body>${remote}<script type="module" src="late.js"></script></body></html>`,
    'late.js': "import 'lib'",
  })
  // Act
  const readiness = await readStaticPageReadiness(repository.pageFolder)
  // Assert
  assert.deepEqual(readiness.missing, ['needs-bundler: lib'])
})
