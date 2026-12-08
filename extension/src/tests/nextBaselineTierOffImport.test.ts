import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BASELINE_TIER_OFF_IMPORT_URL } from '../constants'
import { nextLaunchArguments } from '../utils/nextLaunchArguments'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'

/**
 * Reads the baseline switch the Next adapter handed to the launch of the development server (`launchDevelopmentServer`'s ninth argument, its `NextLaunchOptions`).
 * @param launchArguments - The arguments the run harness recorded for the launch.
 * @returns The option's value; `undefined` when the launch got none.
 * @example baselineTierOffImportOf(harness.developmentServerLaunchArguments[0]!) // => 'data:text/javascript,…'
 */
function baselineTierOffImportOf(launchArguments: unknown[]): unknown {
  return Reflect.get(Object(launchArguments[8]), 'baselineTierOffImport')
}

// Value: protects=a Next launch names the baseline switch with --import before every --require preload, so it never becomes a second --require (next 16.1.4 joins repeated --require options into one path and its forked server then fails to start: Issue 423); fails_when=the switch is passed with --require, comes after a preload, or appears in a launch that has none; seam=the pure argument builder; no_claim=that Next hands --import to its forked server (observed natively) and that the switch pauses the stop (baselineTierBreakpoint.test.ts)
test('a Next launch imports the baseline switch first, before the identity and the library preload', () => {
  // Arrange
  const nextExecutable = '/app/node_modules/next/dist/bin/next'
  // Act
  const withEveryOption = nextLaunchArguments(nextExecutable, 3000, {
    baselineTierOffImport: 'data:text/javascript,probe',
    identity: { preloadPath: '/tmp/run/identity.cjs', secret: 'aa' },
    preloadPath: '/tmp/run/preload.cjs',
  })
  const withTheIdentityOnly = nextLaunchArguments(nextExecutable, 3000, {
    baselineTierOffImport: 'data:text/javascript,probe',
    identity: { preloadPath: '/tmp/run/identity.cjs', secret: 'aa' },
  })
  const withTheLibraryOnly = nextLaunchArguments(nextExecutable, 3000, {
    baselineTierOffImport: 'data:text/javascript,probe',
    preloadPath: '/tmp/run/preload.cjs',
  })
  const withoutTheSwitch = nextLaunchArguments(nextExecutable, 3000, {
    baselineTierOffImport: undefined,
  })
  // Assert
  assert.deepEqual(withEveryOption, [
    '--import',
    'data:text/javascript,probe',
    '--require',
    '/tmp/run/identity.cjs',
    '--require',
    '/tmp/run/preload.cjs',
    '/app/node_modules/next/dist/bin/next',
    'dev',
    '--webpack',
    '--hostname',
    '127.0.0.1',
    '--port',
    '3000',
  ])
  assert.deepEqual(withTheIdentityOnly.slice(0, 5), [
    '--import',
    'data:text/javascript,probe',
    '--require',
    '/tmp/run/identity.cjs',
    '/app/node_modules/next/dist/bin/next',
  ])
  assert.deepEqual(withTheLibraryOnly.slice(0, 5), [
    '--import',
    'data:text/javascript,probe',
    '--require',
    '/tmp/run/preload.cjs',
    '/app/node_modules/next/dist/bin/next',
  ])
  assert.deepEqual(withoutTheSwitch, [
    '/app/node_modules/next/dist/bin/next',
    'dev',
    '--webpack',
    '--hostname',
    '127.0.0.1',
    '--port',
    '3000',
  ])
})

// Value: protects=the baseline switch's text survives the ways it travels: Next writes each option into NODE_OPTIONS for its forked server, which Node splits at spaces and reads quotes in, and a learner's tool may join process.execArgv into one shell line, where a parenthesis is a syntax error and a semicolon ends the command; fails_when=the switch's text gains whitespace or a shell metacharacter (the parentheses of setFlagsFromString(...) left unencoded, or the ;base64 of a base64 URL), stops being a data URL of JavaScript, or decodes to another module (the module also erases its own --import in a process whose inspector is open, Cycle 0168 ship fixing cycle 3); no_claim=that the module turns the compiler off or erases itself (baselineTierBreakpoint.test.ts runs it)
test('the baseline switch is a data URL with no character a shell or NODE_OPTIONS would read', () => {
  // Arrange
  const switchText = BASELINE_TIER_OFF_IMPORT_URL
  // Act
  const unsafeCharacters = switchText.match(/[\s()'"$`\\;&|<>*?!]/g) ?? []
  // Assert
  assert.equal(switchText.startsWith('data:text/javascript,'), true)
  assert.deepEqual(unsafeCharacters, [])
  assert.equal(
    decodeURIComponent(switchText.slice('data:text/javascript,'.length)),
    [
      'import{setFlagsFromString}from"node:v8";',
      'import{url}from"node:inspector";',
      'setFlagsFromString("--no-sparkplug");',
      'if(url()!==undefined){',
      'const own=import.meta.url;',
      String.raw`const ownOption=new RegExp("(?<=^|\\s)--import(?:=|\\s+)(\"?)"+own.replace(/\W/g,"\\$&")+"\\1(?:\\s+|$)","g");`,
      'const options=process.env.NODE_OPTIONS;',
      'const kept=options?.replace(ownOption,"");',
      'if(kept!==options){',
      'if(kept.trim()==="")delete process.env.NODE_OPTIONS;',
      'else process.env.NODE_OPTIONS=kept.trim()',
      '}',
      'const argv=process.execArgv;',
      'for(let index=argv.length-1;index>=0;index-=1){',
      'if(argv[index]==="--import="+own)argv.splice(index,1);',
      'else if(argv[index]===own&&argv[index-1]==="--import"){argv.splice(index-1,2);index-=1}',
      '}',
      '}',
    ].join(''),
  )
})

// Value: protects=a Next run with a server stop starts its development server with the baseline switch, so the stop inside a callback pauses (the carried defect of Cycle 0167); fails_when=the adapter no longer passes the switch to the launch (the stop is skipped again); seam=the run harness records the real adapter's call of launchDevelopmentServer; no_claim=that the launched Next keeps the option (observed natively, Issue 423)
test('a Next run with a server stop starts its development server with the baseline switch', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    serverRuntime: { route: '/' },
    participant: 'server',
  })
  // Act
  await harness.run.prepare()
  await harness.run.stop()
  // Assert
  const launch = harness.developmentServerLaunchArguments[0]!
  assert.equal(launch[3], true)
  assert.equal(baselineTierOffImportOf(launch), BASELINE_TIER_OFF_IMPORT_URL)
})

// Value: protects=a Next run that attaches no debugger to the server (browser stops only, no library) starts Next exactly as before, with no baseline switch and its server at full speed; fails_when=the switch is passed to a server nobody debugs; seam=the run harness records the real adapter's call of launchDevelopmentServer; no_claim=a library run, which always attaches the server debugger (nextLibraryRun.test.ts)
test('a Next run with browser stops only starts its development server without the baseline switch', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context)
  // Act
  await harness.run.prepare()
  await harness.run.stop()
  // Assert
  const launch = harness.developmentServerLaunchArguments[0]!
  assert.equal(launch[3], false)
  assert.equal(baselineTierOffImportOf(launch), undefined)
})
