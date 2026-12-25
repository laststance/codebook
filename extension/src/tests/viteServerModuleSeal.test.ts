import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { sha256 } from '../runtimeSupport/utils/sha256'
import { bundleOfViteServerModule } from '../utils/bundleOfViteServerModule'
import { createBundleVerifier } from '../utils/createBundleVerifier'

import { removeTestFolder } from './utils/removeTestFolder'

/** A module of a small app and the text Vite 8.4.5 ran for it in Codebook's launcher, read from the process's own inspector (Cycle 0203). */
const FIXTURE = join(__dirname, '../../src/tests/fixtures/vite-server-module/')

/**
 * Writes the recorded module into a repository of its own and gives what the seal is asked with, as a pause in it does.
 * @returns The seal's input; a test replaces the field it is about.
 * @example (await recordedModule(context)).scriptUrl.endsWith('/src/notes.server.ts') // => true
 */
async function recordedModule(context: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-vite-server-module-')),
  )
  context.after(() => removeTestFolder(root))
  const sourceText = await readFile(
    join(FIXTURE, 'notes.server.ts.txt'),
    'utf8',
  )
  const stopPath = join(root, 'src/notes.server.ts')
  await mkdir(join(root, 'src'))
  await writeFile(stopPath, sourceText)
  return {
    scriptSource: await readFile(join(FIXTURE, 'executed.js.txt'), 'utf8'),
    scriptUrl: stopPath,
    stopPath,
    sourceText,
    declaredHash: sha256(sourceText),
    // `const note: Note = {` stands on line 14 of the file and on line 18 of what ran.
    pausedLine: 17,
  }
}

/** Rewrites the inline map of an executed script. @example withMap(script, (map) => ({ ...map, sources: [] })) */
function withMap(
  script: string,
  change: (map: Record<string, unknown>) => Record<string, unknown>,
): string {
  return script.replace(
    /(base64,)([\w+/=]+)/,
    (_match, prefix: string, encoded: string) =>
      prefix +
      Buffer.from(
        JSON.stringify(
          change(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))),
        ),
      ).toString('base64'),
  )
}

/** The reason and detail of a seal that refused, or `bundle`. */
function outcomeOf(seal: ReturnType<typeof bundleOfViteServerModule>): string {
  return seal.kind === 'bundle' ? 'bundle' : `${seal.reason}: ${seal.detail}`
}

// Protects from: a pause in real Vite server code that Codebook cannot tie to its file, or ties to another line.
test('the text Vite ran for a server module is sealed, and the stop line leads to the line that ran', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  // Act
  const seal = bundleOfViteServerModule(module)
  // Assert
  assert.equal(outcomeOf(seal), 'bundle')
  assert.ok(seal.kind === 'bundle')
  assert.equal(seal.bundle.source, module.sourceText)
  const verifier = createBundleVerifier(seal.bundle)
  const ran = { lineNumber: 17, columnNumber: 1 }
  assert.deepEqual(
    [verifier.originalLine(ran), verifier.originalColumn(ran)],
    [14, 3],
  )
})

// Protects from: a framework that splits one route file into several server modules, told apart by a query, being refused.
test('a server module announced with a query is sealed as its file', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  // Act
  const seal = bundleOfViteServerModule({
    ...module,
    scriptUrl: `${module.scriptUrl}?tss-serverfn-split`,
  })
  // Assert
  assert.equal(outcomeOf(seal), 'bundle')
})

// Protects from: a file edited after the server loaded it, shown beside values of the older code.
test('a server module whose map holds another text than the cited file is refused as source-drift', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  const edited = module.sourceText.replace('.trim()', '.trimEnd()')
  // Act
  const seal = bundleOfViteServerModule({
    ...module,
    sourceText: edited,
    declaredHash: sha256(edited),
  })
  // Assert
  assert.equal(
    outcomeOf(seal),
    'source-drift: Executed source differs from the declared source',
  )
})

// Protects from: solidjs/solid's plugin, which adds one export after the last line of a server module, making every such module unreadable, or any other added code passing as the cited file.
test('the export Solid adds after the end of the file is accepted, other code after or before the file is not', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  const { sourceText } = module
  const retained = [
    `${sourceText}\nexport const $$moduleUrl = "src/notes.server.ts";\n`,
    `${sourceText}\nexport const $$moduleUrl = "src/notes.server.ts";\nsendMail()\n`,
    `${sourceText}\nexport async function removeNote() {}\n`,
    `import "./setup";\n${sourceText}`,
  ]
  // Act
  const seals = retained.map((text) =>
    outcomeOf(
      bundleOfViteServerModule({
        ...module,
        scriptSource: withMap(module.scriptSource, (map) => ({
          ...map,
          sourcesContent: [text],
        })),
      }),
    ),
  )
  // Assert
  assert.deepEqual(seals, [
    'bundle',
    'source-drift: Executed source differs from the declared source',
    'source-drift: Executed source differs from the declared source',
    'source-drift: Executed source differs from the declared source',
  ])
})

// Protects from: the map three lines off that a plugin leaves when it fetches a module before Vite's own runner: the file's text is right, and in a file of alike lines the line shown would be another one than the one that ran.
test('a map that is not shifted by the lines before the module, or that nothing proves, is refused as source-unverifiable', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  const scripts = [
    withMap(module.scriptSource, (map) => ({
      ...map,
      mappings: String(map.mappings).slice(3),
    })),
    withMap(module.scriptSource, (map) => ({
      ...map,
      mappings: String(map.mappings).slice(3),
      x_codebook: { ...Object(map.x_codebook), addedLines: 0 },
    })),
    withMap(module.scriptSource, ({ x_codebook: _proof, ...map }) => map),
    module.scriptSource.replace('"use strict";', '"use strict";\n'),
  ]
  // Act
  const outcomes = scripts.map((scriptSource) =>
    outcomeOf(bundleOfViteServerModule({ ...module, scriptSource })),
  )
  // Assert
  const refusal =
    'source-unverifiable: Nothing proves that the map belongs to the lines that ran'
  assert.deepEqual(outcomes, [refusal, refusal, refusal, refusal])
})

// Protects from: a plugin that adds a line to a module and leaves its map as it was: every later line is shown as its neighbour.
test('a pause whose line holds other words than the source line its map names is refused as source-unverifiable', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  const lines = module.scriptSource.split('\n')
  // The plugin's line goes in before `notes.push(note)`; the launcher counts the module's lines anew.
  const pushedLine = lines.findIndex((line) =>
    line.includes('notes.push(note)'),
  )
  lines.splice(pushedLine, 0, "\tconsole.log('saving')")
  const withAddedLine = withMap(lines.join('\n'), (map) => ({
    ...map,
    x_codebook: { addedLines: 3, moduleLines: 23 },
  }))
  // Act
  const outcomes = [
    bundleOfViteServerModule({ ...module, pausedLine: pushedLine }),
    bundleOfViteServerModule({
      ...module,
      scriptSource: withAddedLine,
      pausedLine: pushedLine + 1,
    }),
  ].map(outcomeOf)
  // Assert
  assert.deepEqual(outcomes, [
    'bundle',
    'source-unverifiable: The line that ran does not hold the words of its source line',
  ])
})

// Protects from: a script with no map, or a map of another file, being shown as the cited file.
test('a server script without an inline map, or with the map of another file, is refused as source-unverifiable', async (context) => {
  // Arrange
  const module = await recordedModule(context)
  const withoutMap = module.scriptSource.replace(
    /\/\/# sourceMappingURL=.*/,
    '',
  )
  const otherFile = withMap(module.scriptSource, (map) => ({
    ...map,
    sources: ['users.server.ts'],
  }))
  // Act
  const outcomes = [withoutMap, otherFile].map((scriptSource) =>
    outcomeOf(bundleOfViteServerModule({ ...module, scriptSource })),
  )
  // Assert
  assert.deepEqual(outcomes, [
    'source-unverifiable: Module has missing or ambiguous inline maps',
    'source-unverifiable: Map does not name the stop file exactly once',
  ])
})
