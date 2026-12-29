import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { chromeExtensionHelp } from '../chromeExtensionHelp'
import { describeChromeExtensionProfile } from '../chromeExtensionProfile'
import { ERROR_RECOVERY } from '../errors'

import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** The book selection a real start copies from `codebook_publish_book`, replacing the help's placeholders. */
const REAL_BOOK = {
  bookId: 'interface',
  revision: 1,
  nodeId: 'theme',
  anchorIndex: 0,
}

/**
 * Reads a file the extension package ships; tests run from `dist/tests`.
 * @param segments - The path below the package root.
 * @returns The file's text.
 * @example await readPackaged('README.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

// protects=the wxt-build sample of the help is a declaration the live schema accepts (adapter wxt-build, a WXT folder below the repository root, a stop under src/) once its placeholders are filled; fails_when=the sample drifts from chromeExtensionConfigSchema or names a stop path in node_modules; no_claim=that a run with it succeeds or that the placeholder names a real file
test('the wxt-build help sample parses with the live configuration schema', () => {
  // Arrange
  const { wxtBuild } = chromeExtensionHelp()
  const { configuration } = wxtBuild.sample
  // Act
  const parsed = chromeExtensionConfigSchema.parse({
    ...configuration,
    book: REAL_BOOK,
    extensionRoot: 'apps/extension',
    surface: { kind: 'popup' },
    clicks: [
      {
        title: 'Connect',
        selector: 'button[type=submit]',
        inputs: [{ selector: 'input', text: 'test-value' }],
      },
    ],
    stops: [{ path: 'src/lib/storage.ts', line: 12, context: 'page' }],
    observe: { kind: 'storage', key: 'token' },
  })
  // Assert
  assert.equal(parsed.adapter, 'wxt-build')
  assert.equal(parsed.extensionRoot, 'apps/extension')
})

// protects=the project-build sample is a declaration the live schema accepts once its placeholders are filled, and the help, README and skill name the adapter, its fields and its API; fails_when=the sample drifts from the schema or a text stops naming the adapter; no_claim=that a run with it succeeds
test('the project-build help sample parses, and the help, README and skill name the adapter and its API', async () => {
  // Arrange
  const { projectBuild } = chromeExtensionHelp()
  const { configuration } = projectBuild.sample
  const skill = await readBundledSkillFile(
    'references/test-extension-script-runs.md',
  )
  const readme = await readPackaged('README.md')
  // Act
  const parsed = chromeExtensionConfigSchema.parse({
    ...configuration,
    book: REAL_BOOK,
    build: { folder: 'dist', script: 'build', arguments: ['--sourcemap'] },
    clicks: [{ title: 'Send', selector: '#send' }],
    stops: [{ path: 'src/popup.ts', line: 12, context: 'page' }],
  })
  // Assert
  assert.equal(parsed.adapter, 'project-build')
  assert.match(projectBuild.apiGate, /MCP API 1\.74 or later/)
  assert.ok(skill.includes('`adapter: "project-build"` from API 1.74 on'))
  assert.ok(readme.includes('`build: { folder, script?, arguments? }`'))
})

// protects=the help's wxtBuild section says when to use the adapter, what the build writes, the visible building phase, the unchanged stop rules, contextSources and the API 1.32 gate, and the unpacked-only bundled-file rule; fails_when=any of those sentences is dropped or the bundled-file rule loses its adapter; no_claim=the behavior itself, which the build, resolver and run tests cover
test('the help states the wxt-build section and limits the bundled-file rule to unpacked extensions', () => {
  // Arrange
  const help = chromeExtensionHelp()
  const { wxtBuild } = help
  // Act
  const text = JSON.stringify(wxtBuild)
  // Assert
  assert.match(wxtBuild.when, /wxt\.config\.ts/)
  assert.match(text, /private folder beside the test Chrome profile/)
  assert.match(text, /ignored \.wxt folder/)
  assert.match(wxtBuild.phase, /chromeExtension\.phase building/)
  assert.match(wxtBuild.stopRules[0], /apply unchanged to the build folder/)
  assert.match(wxtBuild.contextSources, /details\.contextSources: up to 20/)
  assert.match(wxtBuild.apiGate, /MCP API 1\.32 or later/)
  assert.match(wxtBuild.apiGate, /INVALID_CONFIGURATION/)
  assert.equal(
    help.stopRules.some((rule) =>
      rule.startsWith(
        'For adapter chrome-mv3-unpacked, a bundled file is refused with BUNDLED_EXTENSION_UNSUPPORTED',
      ),
    ),
    true,
  )
})

// protects=the packaged skill is 1.0.82 and tells the chat to declare wxt-build for a WXT project only when codebook_status reports API 1.32 or later, and the README states the wxt-build behaviors the CHANGELOG names (build in the private folder, Node 24, building phase, contextSources, never restored tracked files, the replay of the TypeScript source, no content scripts) with the API 1.32 and skill 1.0.82 lines; fails_when=a sentence, the skill version or the API line is missing; no_claim=that the behavior is implemented, which other tests cover
test('the packaged skill and README state the wxt-build route, its API gate and its limits', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/test-extension-script-runs.md',
  )
  const readme = await readPackaged('README.md')
  // Act
  const bullet =
    readme
      .split('\n')
      .find((line) => line.startsWith('- **WXT projects (MCP API 1.32).**')) ??
    ''
  // Assert
  assert.ok(
    skill.includes(
      'declare `adapter: "wxt-build"` with `extensionRoot` set to that folder and stops in source files relative to `extensionRoot`, never in `node_modules` (for example in `src/`, or in `../shared/src/` for a package of the same repository), only when `codebook_status` reports API 1.32 or later',
    ),
  )
  for (const phrase of [
    '`wxtProjects`',
    "into the run's private folder, which is removed when the run ends",
    'an external Node 24 or later',
    'the `building` phase',
    '`details.contextSources`',
    'never restores one',
    '`tracked-file-changed`',
    'saved as an Extension replay showing the TypeScript source that ran',
  ])
    assert.ok(bullet.includes(phrase), phrase)
  assert.ok(
    readme.includes('API 1.32 is additive: it adds the `wxt-build` adapter'),
  )
})

// protects=the help, README, STOP_FILE_NOT_LOADED recovery and skill give contextSources the base extensionRoot (the form a stop path takes), say the build runs the project's own code, name both adapters, document the discovery skips and the tracked-files-unverified reason; fails_when=contextSources is called repository-relative again or any of those sentences is dropped; no_claim=the behavior itself, which the build, discovery and resolver tests cover
test('the wxt-build docs name the contextSources base, the executed project code, both adapters, the discovery rules and tracked-files-unverified', async () => {
  // Arrange
  const help = chromeExtensionHelp()
  const skill = await readBundledSkillFile(
    'references/test-extension-script-runs.md',
  )
  const readme = await readPackaged('README.md')
  const bullet =
    readme
      .split('\n')
      .find((line) => line.startsWith('- **WXT projects (MCP API 1.32).**')) ??
    ''
  const profile = describeChromeExtensionProfile({ ready: true, missing: [] })
  const buildText = help.wxtBuild.build.join(' ')
  const base = 'relative to extensionRoot, the form a stop path takes'
  // Act
  const adapterTerm = help.vocabulary.find((entry) => entry.term === 'adapter')
  // Assert
  assert.ok(help.wxtBuild.contextSources.includes(base))
  assert.equal(
    help.wxtBuild.contextSources.includes('repository-relative'),
    false,
  )
  assert.ok(ERROR_RECOVERY.STOP_FILE_NOT_LOADED.includes(base))
  assert.ok(
    bullet.includes('relative to `extensionRoot`, the form a stop path takes'),
  )
  assert.ok(
    skill.includes('(relative to `extensionRoot`, the form a stop path takes)'),
  )
  assert.ok(
    buildText.includes(
      "does run the project's own code: WXT loads wxt.config.* and the modules and Vite plugins it imports, in the external Node, before Chrome starts",
    ),
  )
  assert.ok(bullet.includes("the build does run the project's own code"))
  assert.ok(
    skill.includes(
      "the project's own build code runs in the external Node before Chrome starts",
    ),
  )
  // Every adapter is named where a chat looks for them.
  for (const adapter of ['chrome-mv3-unpacked', 'wxt-build', 'project-build']) {
    assert.ok(adapterTerm?.meaning.includes(adapter), adapter)
    assert.ok(profile.description.includes(adapter), adapter)
  }
  assert.equal(profile.adapter, 'chrome-mv3-unpacked')
  assert.ok(buildText.includes('wxtProjectsNote'))
  assert.ok(bullet.includes('`wxtProjectsNote`'))
  assert.ok(
    bullet.includes(
      '`tracked-files-unverified`: do not retry, and check `git status`',
    ),
  )
})
