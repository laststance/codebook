import assert from 'node:assert/strict'
import { matchesGlob } from 'node:path'
import { test } from 'node:test'

import { turbopackPageDebugFields } from '../utils/turbopackDebugFields'

for (const { says, address, isRead } of [
  {
    says: 'the origin of the server',
    address: 'http://localhost:3000/_next/static/chunks/app_page.js.map',
    isRead: true,
  },
  {
    says: 'the loopback address that the run owns too',
    address: 'http://127.0.0.1:3000/_next/static/chunks/app_page.js.map',
    isRead: true,
  },
  {
    says: 'the declared origin of a reverseProxy',
    address: 'https://app.example.test/_next/static/chunks/app_page.js.map',
    isRead: true,
  },
  {
    says: 'an assetPrefix with a path',
    address:
      'http://localhost:3000/shop-static/_next/static/chunks/app_page.js.map',
    isRead: true,
  },
  {
    says: 'an assetPrefix on another host',
    address: 'https://cdn.example.test/shop/_next/static/chunks/page.js.map',
    isRead: true,
  },
  {
    says: "one of React's copies",
    address:
      'http://localhost:3000/__nextjs_source-map?filename=file%3A%2F%2F%2Fshop%2F.next%2Fdev%2Fserver%2Fchunks%2Fssr%2Fpage.js',
    isRead: false,
  },
])
  // Value: protects=a stop in the page pauses wherever the application has its scripts from; fails_when=the maps are looked for at one origin alone, so the debugger finds no code of the line; no_claim=js-debug's own matcher, picomatch, which gave the same answers when it was asked by hand
  test(`the page's debugger ${isRead ? 'reads' : 'leaves out'} the map at ${says}`, () => {
    // Act
    const { resolveSourceMapLocations } = turbopackPageDebugFields(true)

    // Assert
    assert.equal(
      resolveSourceMapLocations.some((pattern) =>
        matchesGlob(address, pattern),
      ),
      isRead,
    )
  })
