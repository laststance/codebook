import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { buildLaravelEnvironment } from '../utils/buildLaravelEnvironment'
import { readLaravelEnvFile } from '../utils/readLaravelEnvFile'

import { folderWith } from './utils/folderWith'

const ORIGIN = 'http://localhost:52011'

/** What PHP gets beside its `PATH`, for an application with these settings. */
function environmentFor(
  project: Record<string, string>,
  declared?: Record<string, string>,
): Record<string, string> {
  const { PATH, ...rest } = buildLaravelEnvironment({
    inherited: { PATH: '/usr/bin' },
    origin: ORIGIN,
    project: new Map(Object.entries(project)),
    declared,
  })
  assert.equal(PATH, '/usr/bin')
  return rest
}

// Value: protects=links, mails and passkeys lead to the page of this run, and a page that polls goes on while one request stands at a stop; fails_when=the address of `.env` reaches PHP, one worker serves everything, or a variable of the coding agent or its database reaches the application; no_claim=what Laravel does with them
test('PHP gets the address of the run, four workers and the short list of variables, and nothing else', () => {
  // Act
  const environment = buildLaravelEnvironment({
    inherited: {
      PATH: '/usr/bin',
      HOME: '/Users/ada',
      PHPRC: '/etc/php',
      DB_PASSWORD: 'hunter2',
      APP_URL: 'http://elsewhere.test',
      XDEBUG_MODE: 'debug',
      AI_AGENT: 'claude',
    },
    origin: ORIGIN,
    project: new Map([['APP_URL', 'http://localhost:8000']]),
  })

  // Assert
  assert.deepEqual(environment, {
    PATH: '/usr/bin',
    HOME: '/Users/ada',
    PHPRC: '/etc/php',
    APP_URL: 'http://localhost:52011',
    PHP_CLI_SERVER_WORKERS: '4',
  })
})

// Value: protects=the page's styles load and its sign-in holds at another port than the learner's; fails_when=assets are asked at the usual address, Sanctum takes the page for a stranger, or the browser drops the session's cookie for its domain or its folder; no_claim=a setting that the application reads under another name
test('settings that name the usual address of the application follow it to the run, and the others stay', () => {
  // Arrange
  const usual = {
    APP_URL: 'http://localhost:8000',
    PHP_CLI_SERVER_WORKERS: '1',
  }
  const ALWAYS = { APP_URL: ORIGIN, PHP_CLI_SERVER_WORKERS: '4' }

  // Act and assert
  for (const [project, moved] of [
    [{ ...usual }, {}],
    [
      { ...usual, ASSET_URL: 'http://localhost:8000/static/' },
      { ASSET_URL: 'http://localhost:52011/static/' },
    ],
    [{ ...usual, ASSET_URL: 'https://cdn.example.test/v1' }, {}],
    [{ ...usual, ASSET_URL: '/static' }, {}],
    // A web server of the learner that serves it from a folder: the run serves it at the root.
    [
      {
        APP_URL: 'http://localhost/shop/',
        ASSET_URL: 'http://localhost/shop',
        SESSION_PATH: '/shop',
      },
      { ASSET_URL: 'http://localhost:52011', SESSION_PATH: '/' },
    ],
    [
      { APP_URL: 'http://localhost/shop', ASSET_URL: '/shop/static' },
      { ASSET_URL: 'http://localhost:52011/static' },
    ],
    [{ APP_URL: 'http://localhost/shop', SESSION_PATH: '/shopping' }, {}],
    [{ ...usual, SESSION_PATH: '/admin' }, {}],
    // An application without an address of its own has Laravel's.
    [
      { ASSET_URL: 'http://localhost' },
      { ASSET_URL: 'http://localhost:52011' },
    ],
    [
      { ...usual, SANCTUM_STATEFUL_DOMAINS: 'localhost:8000,shop.test' },
      {
        SANCTUM_STATEFUL_DOMAINS: 'localhost:8000,shop.test,localhost:52011',
      },
    ],
    [{ ...usual, SESSION_DOMAIN: '.shop.test' }, { SESSION_DOMAIN: 'null' }],
    [{ ...usual, SESSION_DOMAIN: 'null' }, {}],
    [{ ...usual, SESSION_DOMAIN: 'localhost' }, {}],
    [{ ...usual, SESSION_DOMAIN: '' }, {}],
  ] as Array<[Record<string, string>, Record<string, string>]>)
    assert.deepEqual(environmentFor(project), { ...moved, ...ALWAYS })
})

// Value: protects=the learner's own `phpServer.env` is what PHP gets, except for the address the run serves at; fails_when=a declared variable loses against the project's, or moves the page away from where the browser opens it; no_claim=names that the declaration refuses
test('a declared variable wins over the project’s, and not over the address of the run', () => {
  // Act
  const environment = environmentFor(
    { SESSION_DOMAIN: '.shop.test' },
    { QUEUE_CONNECTION: 'sync', SESSION_DOMAIN: 'localhost', APP_URL: 'x' },
  )

  // Assert
  assert.deepEqual(environment, {
    QUEUE_CONNECTION: 'sync',
    SESSION_DOMAIN: 'localhost',
    APP_URL: ORIGIN,
    PHP_CLI_SERVER_WORKERS: '4',
  })
})

// Value: protects=the settings that move are those the application loads: of the one file in force, with references resolved; fails_when=`.env.testing` moves an address the page never has, or `"${APP_URL}/static"` is taken as it is written; no_claim=an `APP_ENV` that the learner's shell sets, which PHP does not get
test('the settings come from the one file that Laravel loads', async (context) => {
  // Arrange
  const project = await folderWith({
    '.env':
      'APP_URL="http://localhost:8000"\nASSET_URL="${APP_URL}/static" # here\n',
    '.env.demo': 'APP_URL=http://demo.test\n',
    '.env.testing': 'APP_URL=http://testing.test\n',
  })
  context.after(() => project.dispose())
  const unreadable = await folderWith({ '.env/inside': '' })
  context.after(() => unreadable.dispose())

  // Act
  const usual = await readLaravelEnvFile(project.folder)
  const demo = await readLaravelEnvFile(project.folder, 'demo')
  const without = await readLaravelEnvFile(project.folder, 'staging')
  const outside = await readLaravelEnvFile(project.folder, '../.env.demo')
  const refusal = await readLaravelEnvFile(unreadable.folder).catch(
    (error: unknown) => error,
  )

  // Assert
  assert.deepEqual(Object.fromEntries(usual), {
    APP_URL: 'http://localhost:8000',
    ASSET_URL: 'http://localhost:8000/static',
  })
  assert.deepEqual(Object.fromEntries(demo), { APP_URL: 'http://demo.test' })
  assert.equal(without.get('APP_URL'), 'http://localhost:8000')
  assert.equal(outside.get('APP_URL'), 'http://localhost:8000')
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.details?.reason, 'settings-unreadable')
  assert.equal(
    refusal.message,
    'Codebook could not read ".env": it is not a regular file. It holds settings of the application, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again. Nothing of the project was run.',
  )
})
