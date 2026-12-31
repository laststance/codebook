import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ownedChromeArguments } from '../runtimeSupport/utils/ownedChromeArguments'

// Value: protects=a run on a Linux desktop whose keyring is locked reaches the app (Cycle 0139 Ubuntu E1: every navigation stalled until `CDP Page.navigate timed out`); fails_when=a Chrome Codebook spawns (extension run, address probe or setup browser) is started without `--password-store=basic`; no_claim=Chrome honoring the switch, which the Ubuntu native rerun checks
test('every Chrome Codebook spawns keeps its cookie key out of the OS keyring, whether headless on a port or headed on a pipe', () => {
  // Arrange
  const extensionRun = {
    profile: '/p',
    debugging: 'port',
    headless: true,
    startUrl: 'about:blank',
  } as const
  const setupBrowser = {
    profile: '/s',
    debugging: 'pipe',
    headless: false,
    startUrl: 'about:blank',
  } as const

  // Act
  const extensionRunArguments = ownedChromeArguments(extensionRun)
  const setupBrowserArguments = ownedChromeArguments(setupBrowser)

  // Assert
  assert.equal(extensionRunArguments.includes('--password-store=basic'), true)
  assert.equal(setupBrowserArguments.includes('--password-store=basic'), true)
})

// Value: protects=an extension run on a busy computer opens its popup and does not end with "did not open within 5 s"; fails_when=Chrome gives the page that Codebook opens behind another one a lower priority again; no_claim=Chrome honoring the switch, which the popup tests on a real Chrome under load showed (10 of 10 runs passed with it, 5 of 10 without)
test('a page behind another one runs at full priority in a browser that nobody watches, and the learner’s own setup browser is started as before', () => {
  // Arrange
  const watchedByNobody = {
    profile: '/p',
    debugging: 'port',
    headless: true,
    startUrl: 'about:blank',
  } as const
  const setupBrowser = {
    profile: '/s',
    debugging: 'pipe',
    headless: false,
    startUrl: 'about:blank',
  } as const

  // Act
  const headless = ownedChromeArguments(watchedByNobody)
  const headed = ownedChromeArguments(setupBrowser)

  // Assert
  assert.equal(headless.includes('--disable-renderer-backgrounding'), true)
  assert.equal(headed.includes('--disable-renderer-backgrounding'), false)
})

// Value: protects=the switch never displaces the start page Chrome opens; fails_when=the switch lands after the start URL, where Chrome reads it as a second page to open; no_claim=none beyond protects
test('the keyring switch comes before the profile and the start page, so Chrome reads it as a switch', () => {
  // Arrange
  const options = {
    profile: '/p',
    debugging: 'port',
    headless: true,
    startUrl: 'about:blank',
  } as const

  // Act
  const argumentsOfLaunch = ownedChromeArguments(options)

  // Assert
  assert.deepEqual(argumentsOfLaunch, [
    '--remote-debugging-port=0',
    '--headless=new',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    '--user-data-dir=/p',
    'about:blank',
  ])
})
