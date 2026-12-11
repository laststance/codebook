import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { test } from 'node:test'

const srcRoot = join(__dirname, '..', '..', 'src')

/** Lists every production TypeScript source file under `extension/src/` excluding `src/tests/`. */
async function listProductionSources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'tests') continue
      files.push(...(await listProductionSources(fullPath)))
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath)
    }
  }
  return files.sort()
}

/** Extracts each `*.debug.startDebugging(...)` call expression body via balanced parentheses. */
function extractStartDebuggingCalls(source: string): string[] {
  const marker = '.debug.startDebugging('
  const calls: string[] = []
  let searchFrom = 0
  while (true) {
    const start = source.indexOf(marker, searchFrom)
    if (start === -1) break
    let depth = 0
    let end = start + marker.length - 1
    for (let index = end; index < source.length; index++) {
      const char = source[index]
      if (char === '(') depth++
      else if (char === ')') {
        depth--
        if (depth === 0) {
          end = index + 1
          break
        }
      }
    }
    calls.push(source.slice(start, end))
    searchFrom = end
  }
  return calls
}

// Value: protects=bottom panel staying closed across every Codebook debug attach (all 6 `vscode.debug.startDebugging` call sites in `extension/src/` pass `internalConsoleOptions: 'neverOpen'`); fails_when=any existing or newly added `vscode.debug.startDebugging` call omits `internalConsoleOptions: 'neverOpen'`, which reopens VS Code/Cursor/Devin's Debug Console panel on attach; no_claim=runtime debugger adapter behavior in the real editor host (verified by Native QA in Space)
test('every vscode.debug.startDebugging call in extension/src/ sets internalConsoleOptions to neverOpen', async () => {
  // Arrange
  const files = await listProductionSources(srcRoot)
  const foundCalls: { file: string; hasNeverOpen: boolean }[] = []

  // Act
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    for (const call of extractStartDebuggingCalls(text)) {
      foundCalls.push({
        file: relative(srcRoot, file).replaceAll('\\', '/'),
        hasNeverOpen: /internalConsoleOptions\s*:\s*['"]neverOpen['"]/.test(
          call,
        ),
      })
    }
  }

  // Assert
  assert.deepEqual(
    foundCalls.map((entry) => entry.file),
    [
      'configuredBrowserRun.ts',
      'ownedNodeTestRun.ts',
      'replayDebugger.ts',
      'runtimeSupport/hostBrowser.ts',
      'vscodeChromeExtensionDebugger.ts',
      'vscodeNodeServerDebugger.ts',
    ],
  )
  assert.deepEqual(
    foundCalls.filter((entry) => !entry.hasNeverOpen),
    [],
  )
})
