import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { test } from 'node:test'

import ts from 'typescript'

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

/** Says whether a call expression invokes `startDebugging(...)` (either via property access or a destructured identifier). */
function isStartDebuggingCall(node: ts.CallExpression): boolean {
  if (ts.isPropertyAccessExpression(node.expression))
    return node.expression.name.text === 'startDebugging'
  if (ts.isIdentifier(node.expression))
    return node.expression.text === 'startDebugging'
  return false
}

/** Verifies that an object literal argument sets `internalConsoleOptions: 'neverOpen'` after any spread that could override it. */
function setsFinalInternalConsoleNeverOpen(arg: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(arg)) return false
  let setsNeverOpen = false
  for (const prop of arg.properties) {
    if (ts.isSpreadAssignment(prop)) {
      // A trailing spread after internalConsoleOptions could overwrite it.
      setsNeverOpen = false
      continue
    }
    if (
      ts.isPropertyAssignment(prop) &&
      ((ts.isIdentifier(prop.name) &&
        prop.name.text === 'internalConsoleOptions') ||
        (ts.isStringLiteral(prop.name) &&
          prop.name.text === 'internalConsoleOptions'))
    ) {
      setsNeverOpen =
        ts.isStringLiteralLike(prop.initializer) &&
        prop.initializer.text === 'neverOpen'
    }
  }
  return setsNeverOpen
}

/** Inspects a TypeScript AST for every `startDebugging(...)` call and whether its second argument guarantees `internalConsoleOptions: 'neverOpen'`. */
function findStartDebuggingCalls(
  fileName: string,
  sourceText: string,
): { file: string; line: number; hasNeverOpen: boolean }[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const found: { file: string; line: number; hasNeverOpen: boolean }[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isStartDebuggingCall(node)) {
      const configArg = node.arguments[1]
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart())
      found.push({
        file: fileName,
        line: line + 1,
        hasNeverOpen: Boolean(
          configArg && setsFinalInternalConsoleNeverOpen(configArg),
        ),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return found
}

// Value: protects=bottom panel staying closed across every Codebook debug attach (all 7 `startDebugging` call sites in `extension/src/` pass `internalConsoleOptions: 'neverOpen'` as a final object-literal property via TypeScript AST verification); fails_when=any existing or newly added `startDebugging` call omits `internalConsoleOptions: 'neverOpen'`, comments it out, or overrides it via a trailing spread; no_claim=runtime debugger adapter behavior in the real editor host (verified by Native QA in Space)
test('every vscode.debug.startDebugging call in extension/src/ sets internalConsoleOptions to neverOpen', async () => {
  // Arrange
  const files = await listProductionSources(srcRoot)
  const foundCalls: { file: string; line: number; hasNeverOpen: boolean }[] = []

  // Act
  for (const file of files) {
    const relPath = relative(srcRoot, file).replaceAll('\\', '/')
    const text = await readFile(file, 'utf8')
    foundCalls.push(...findStartDebuggingCalls(relPath, text))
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
      'vscodeRustLldbDebugger.ts',
    ],
  )
  assert.deepEqual(
    foundCalls.filter((entry) => !entry.hasNeverOpen),
    [],
  )
})
