import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import {
  VITE_SERVER_STOP_CONFIGURATION,
  viteServerStopsHelp,
} from '../viteServerHelp'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

// Protects from: a chat that reads one page before a run and never learns that the server half of a click can be paused.
test('the first page of a browser run names the section on server code of a Vite app in one line and still fits one answer', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  // Act
  const page = await readResource(
    harness.service,
    'codebook://help/repository-browser',
  )
  const section = await readResource(
    harness.service,
    'codebook://help/repository-browser/viteServerStops',
  )
  // Assert
  assert.ok('text' in page && 'text' in section)
  assert.ok(Buffer.byteLength(page.text) <= 8_192)
  assert.ok(Buffer.byteLength(section.text) <= 8_192)
  assert.equal(page.text.split('viteServerStops').length - 1, 1)
  assert.match(section.text, /server-code-outside-vite/)
})

// Protects from: a help example that the start itself refuses.
test('the example with a page stop and a server stop of one click is a configuration the start accepts', () => {
  // Arrange
  const configuration = JSON.parse(
    JSON.stringify(VITE_SERVER_STOP_CONFIGURATION),
  )
  // Act
  const result = liveRepositoryConfigSchema.safeParse(configuration)
  // Assert
  assert.equal(result.success, true)
})

// Protects from: a chat that promises a stop in the entry page's render, in a worker or beside a library, and a learner who hears the wrong reason.
test('the help says which server code is not paused and what the chat does instead', () => {
  // Arrange / Act
  const help = viteServerStopsHelp()
  const text = JSON.stringify(help)
  // Assert
  assert.equal(help.minimumApi, '1.67')
  for (const sentence of [
    'The server render of the entry page is not paused: to observe a load function, start on another page and declare a click on the link that leads to it.',
    'Nitro (SolidStart 2 and TanStack Start with nitro/vite) in a worker thread, the Cloudflare plugin in workerd',
    'Not together with library or apiServer in one run.',
    'One that loads a new document (a form without JavaScript, for example) has to be the last operation: its server stops pause, and so do its page stops in the document it opens.',
    'The Vite dev server answers nothing while its code is paused',
    'saved as study format 30 (.study.v30.json)',
    'adds a one-time header (x-codebook-request)',
    'never say that the click caused it',
    'server-stop-path-with-space',
    'names the one that started it, so do not say that it served no other',
  ])
    assert.ok(text.includes(sentence), sentence)
})

// Protects from: a release whose README and skill still say that a Vite run pauses page code only.
test('the README and the bundled skill tell a learner and a chat about server code of a Vite app', async () => {
  // Arrange
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')
  // Act
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // Assert
  assert.ok(
    readme.includes('**Pause the server code of a Vite app (MCP API 1.67).**'),
  )
  assert.ok(readme.includes('is saved as format 30 (`.study.v30.json`)'))
  assert.ok(
    readme.includes(
      "adds a one-time header (`x-codebook-request`) to the page's",
    ),
  )
  assert.ok(
    readme.includes(
      "The values of the `.env` files in the app's folder and in the repository's root",
    ),
  )
  assert.ok(
    readme.includes(
      'A link or form that loads a new document has to be the last operation: its server stops pause, and so do its page stops in the document it opens',
    ),
  )
  assert.ok(
    readme.includes(
      'A server stop in a file whose path has a space in it, for example below a folder `My Projects`, is refused before anything starts',
    ),
  )
  assert.doesNotMatch(readme, /no server participant unless `apiServer`/)
  assert.ok(
    skill.includes(
      'with `participant: "server"` and without `apiServer` (read `viteServerStops` in the help)',
    ),
  )
})
