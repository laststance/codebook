import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readChromeVersion } from '../utils/readChromeVersion'

const BUNDLE_BINARY =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

/** A machine on which Chrome stands and prints its version, unless a test says otherwise. */
function machine(
  changes: Partial<Parameters<typeof readChromeVersion>[1]> = {},
): Parameters<typeof readChromeVersion>[1] {
  return {
    platform: 'linux',
    exists: async () => true,
    isExecutable: async () => true,
    readText: async () => {
      throw new Error('no such file')
    },
    runVersion: async () => 'Google Chrome 156.0.8078.74 \n',
    attempts: 1,
    ...changes,
  }
}

// protects=a macOS status that never starts Chrome only to learn its version, which a loaded machine answers too late; fails_when=the bundle's own version is not read, or Chrome is run beside it; no_claim=a bundle whose property list is binary, which Chrome's is not
test('a macOS Chrome is read from its application bundle without starting it', async () => {
  // Arrange
  const read: string[] = []
  // Act
  const version = await readChromeVersion(
    BUNDLE_BINARY,
    machine({
      platform: 'darwin',
      readText: async (path) => {
        read.push(path)
        return '<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>159.0.8154.113</string>\n</dict>'
      },
      runVersion: async () => {
        throw new Error('Chrome was started.')
      },
    }),
  )
  // Assert
  assert.deepEqual(version, { version: 'Google Chrome 159.0.8154.113' })
  assert.deepEqual(read, [
    '/Applications/Google Chrome.app/Contents/Info.plist',
  ])
})

// protects=a macOS learner whose setting names a wrapper script or a bundle without a readable version; fails_when=such a Chrome reads as missing; no_claim=how the wrapper finds its Chrome
test('a macOS Chrome whose bundle states no version, or that lies outside a bundle, is asked itself', async () => {
  // Act
  const versions = await Promise.all([
    readChromeVersion(
      BUNDLE_BINARY,
      machine({ platform: 'darwin', readText: async () => 'bplist00' }),
    ),
    readChromeVersion('/opt/chrome', machine({ platform: 'darwin' })),
  ])
  // Assert
  assert.deepEqual(versions, [
    { version: 'Google Chrome 156.0.8078.74' },
    { version: 'Google Chrome 156.0.8078.74' },
  ])
})

// protects=a macOS learner whose Chrome lost its execute permission: the status names it instead of a start that fails; fails_when=the version in the bundle is taken although the executable cannot run; no_claim=how the permission was lost
test('a macOS Chrome without the execute permission is a gap although its bundle states a version', async () => {
  // Act
  const read = await readChromeVersion(
    BUNDLE_BINARY,
    machine({
      platform: 'darwin',
      isExecutable: async () => false,
      readText: async () =>
        '<key>CFBundleShortVersionString</key>\n<string>159.0.8154.113</string>',
    }),
  )
  // Assert
  assert.deepEqual(read, {
    missing:
      'codebook.chromeExecutable: configure an installed executable Chrome. /Applications/Google Chrome.app/Contents/MacOS/Google Chrome is not executable: it lacks the execute permission.',
  })
})

// protects=the two real gaps, which the learner mends in the setting, told apart so the chat can say which it is; fails_when=a missing file and a broken one read alike, or either loses the setting's name; no_claim=the editor's own check of the setting
test('a missing Chrome and one that does not run or prints nothing each name the setting and their own reason', async () => {
  // Act
  const reads = await Promise.all([
    readChromeVersion(
      '/opt/gone',
      machine({ exists: async () => false, isExecutable: async () => false }),
    ),
    readChromeVersion(
      '/opt/broken',
      machine({
        runVersion: async () => {
          throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' })
        },
      }),
    ),
    readChromeVersion('/opt/silent', machine({ runVersion: async () => '\n' })),
  ])
  // Assert
  assert.deepEqual(reads, [
    {
      missing:
        'codebook.chromeExecutable: configure an installed executable Chrome. There is no file at /opt/gone.',
    },
    {
      missing:
        'codebook.chromeExecutable: configure an installed executable Chrome. /opt/broken does not run, or prints no version for --version.',
    },
    {
      missing:
        'codebook.chromeExecutable: configure an installed executable Chrome. /opt/silent does not run, or prints no version for --version.',
    },
  ])
})
