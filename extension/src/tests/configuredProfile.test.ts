import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONFIGURED_PROFILE } from '../configuredProfile'

// Value: protects=an agent reading codebook_status learns from the public catalog that the repository-browser profile also runs a Vite app; fails_when=the catalog names only next-dev-webpack or a Next-only scope; why_new=no test read the catalog text; seam=none; no_claim=adapter readiness
test('the public repository-browser catalog names the vite-dev adapter and its scope', () => {
  // Arrange
  const expectedAdapters = [
    'next-dev-webpack',
    'vite-dev',
    'react-scripts-dev',
    'expo-web-dev',
    'static-page',
    'laravel-dev',
  ]
  // Act
  const { adapters, scope } = CONFIGURED_PROFILE
  // Assert
  assert.deepEqual(adapters, expectedAdapters)
  assert.match(
    scope,
    /vite-dev \(Vite 4 to 8 and vite-plus, since API 1\.11; standalone appType custom HTML servers and launcher-verified direct plain-JS import-rewrite sealing since API 1\.59; \.svelte and \.vue Single-File Component browser stops since API 1\.60\)/,
  )
  assert.match(
    scope,
    /server stops in code that server runs in its own process \(Vite 6 or later, since API 1\.67, version 3, after an operation: [^)]*; not the server render of the entry page, and nothing in workerd, a worker thread or another process\)/,
  )
  assert.match(scope, /up to eight ordered verified pauses/)
  assert.doesNotMatch(scope, /eight ordered verified browser pauses/)
  assert.match(
    scope,
    /version 2 takes browser stops and uses the owned Next worker for server-action stops/,
  )
})

// Value: protects=an agent reading codebook_status learns which Next routers next-dev-webpack serves, and re-reads the help when the marker differs from what it remembers; fails_when=the marker is absent or lists other routers, or the scope still reads App-only; why_new=Cycle 0065 capability marker for the Pages Router; seam=none; no_claim=the run's own route resolution
test('the public repository-browser catalog names the Next routers next-dev-webpack serves', () => {
  // Arrange
  const expectedRouters = ['app', 'pages']
  // Act
  const { nextRouters, scope } = CONFIGURED_PROFILE
  // Assert
  assert.deepEqual(nextRouters, expectedRouters)
  assert.match(
    scope,
    /next-dev-webpack: the project's installed Next \(13\.5 or later\)[^;]*, serving App Router and Pages Router pages;/,
  )
  assert.match(
    scope,
    /a Pages Router page takes browser stops, and, in version 3 since API 1\.17, server stops in its getServerSideProps or getStaticProps and the code they call\./,
  )
})

// Value: protects=the public scope describes all six adapters, the react-scripts and Expo ones with their API; fails_when=the scope says three runtimes or omits react-scripts-dev or expo-web-dev; no_claim=the adapter readiness
test('the public repository-browser scope describes six adapters including react-scripts-dev, expo-web-dev, static-page and laravel-dev', () => {
  // Arrange
  const { scope } = CONFIGURED_PROFILE
  // Act / Assert
  assert.match(scope, /^Six development runtimes/)
  assert.match(scope, /expo-web-dev \(Expo SDK 51 to 59, since API 1\.30\)/)
  assert.match(
    scope,
    /react-scripts-dev \(react-scripts 3 to 5, since API 1\.25\)/,
  )
  assert.match(scope, /browser stops only \(no server participant\)/)
  assert.match(scope, /static-page \(since API 1\.42\)/)
  assert.equal(scope.split('A fourth adapter').length, 1)
  assert.equal(scope.split('expo-web-dev (Expo SDK 51 to 59').length, 2)
})
