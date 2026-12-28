import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { BashBreakpoints } from '../bashBreakpoints'
import { PhpBreakpoints } from '../phpBreakpoints'
import { LldbSessionGate } from '../utils/lldbSessionGate'

import { folderWith } from './utils/folderWith'

type Asked = DebugProtocol.SourceBreakpoint[]
type SetBreakpoints = (
  address: string,
  asked: Asked,
) => DebugProtocol.Breakpoint[]

/** A file of a package with a declared stop on line 4, which the project knows by a link as well. */
async function linkedPackage(context: TestContext) {
  const { at, dispose } = await folderWith({
    'packages/cart/Cart.php': '<?php\n$a = 1;\n$b = 2;\n$c = 3;\n',
    'packages/cart/cart.sh': '#!/bin/bash\na=1\nb=2\nc=3\n',
  })
  context.after(dispose)
  mkdirSync(at('vendor'))
  symlinkSync('../packages/cart', at('vendor/cart'))
  return at
}

/** The editor in front of a debugger: every request passes the gate that decides whose pause it is, and so does its answer. */
function editorOf(
  stops: ConstructorParameters<typeof LldbSessionGate>[0],
  set: SetBreakpoints,
) {
  const gate = new LldbSessionGate(stops, () => true)
  let seq = 0
  return {
    gate,
    /** Sends the breakpoints of one address and gives their ids. */
    send(address: string, asked: Asked): Array<number | undefined> {
      seq += 1
      gate.admitRequest({
        seq,
        type: 'request',
        command: 'setBreakpoints',
        arguments: { source: { path: address }, breakpoints: asked },
      })
      const breakpoints = set(address, asked)
      gate.observe({
        seq: 0,
        type: 'response',
        request_seq: seq,
        command: 'setBreakpoints',
        success: true,
        body: { breakpoints },
      } as DebugProtocol.SetBreakpointsResponse)
      return breakpoints.map(({ id }) => id)
    },
  }
}

for (const { language, file, breakpointsOf } of [
  {
    language: 'PHP',
    file: 'Cart.php',
    breakpointsOf(real: string) {
      const breakpoints = new PhpBreakpoints({
        stops: [{ index: 0, realPath: real, line: 4 }],
        hasChanged: () => false,
      })
      return {
        set: ((address, asked) =>
          breakpoints.set(address, asked, false)) satisfies SetBreakpoints,
        lines: (): number[] =>
          [1, 2, 3, 4].filter(
            (line) => breakpoints.hitsAt({ path: real, line }).length > 0,
          ),
      }
    },
  },
  {
    language: 'Bash',
    file: 'cart.sh',
    breakpointsOf(real: string) {
      const breakpoints = new BashBreakpoints({
        script: real,
        scriptName: 'cart.sh',
        citedFiles: [],
      })
      return {
        set: ((address, asked) =>
          breakpoints.set(address, asked)) satisfies SetBreakpoints,
        lines: (): number[] =>
          (breakpoints.lineTable().match(/\d+/g) ?? []).map(Number).toSorted(),
      }
    },
  },
]) {
  // Value: protects=a declared stop pauses although the learner has a breakpoint in the same file under another address, as Go to Definition into a linked package leaves one; fails_when=either list takes the other one away, so the run is refused or runs past the stop; no_claim=which editor sends which address.
  for (const [order, addresses] of [
    ['before', ['vendor/cart', 'packages/cart']],
    ['after', ['packages/cart', 'vendor/cart']],
  ] as const)
    test(`${language}: a stop stands when the learner’s breakpoint in the same file, under another address, comes ${order} it`, async (context) => {
      // Arrange
      const at = await linkedPackage(context)
      const real = at(`packages/cart/${file}`)
      const { set, lines } = breakpointsOf(real)
      const editor = editorOf([{ index: 0, realPath: real, line: 4 }], set)

      // Act
      for (const address of addresses)
        editor.send(at(`${address}/${file}`), [
          { line: address === 'packages/cart' ? 4 : 3 },
        ])

      // Assert
      assert.deepEqual(editor.gate.launchVerdict(), { kind: 'released' })
      assert.deepEqual(lines(), [3, 4])
    })

  // Value: protects=what the learner takes out goes, and only that; fails_when=the breakpoint of the other address goes with it, or stays behind; no_claim=when the program hears of it.
  test(`${language}: a breakpoint taken out under one address leaves those of the other one`, async (context) => {
    // Arrange
    const at = await linkedPackage(context)
    const real = at(`packages/cart/${file}`)
    const { set, lines } = breakpointsOf(real)
    set(real, [{ line: 4 }, { line: 3 }])
    set(at(`vendor/cart/${file}`), [{ line: 3 }, { line: 2 }])

    // Act
    set(real, [{ line: 4 }])
    const afterFirst = lines()
    set(at(`vendor/cart/${file}`), [])

    // Assert
    assert.deepEqual(afterFirst, [2, 3, 4])
    assert.deepEqual(lines(), [4])
  })

  // Value: protects=a breakpoint inside the line of a stop is the learner's: when they take the stop out and leave that one, its pause is theirs; fails_when=it takes the stop's number, by which the gate would show it as the declared stop; no_claim=what the run says of the withdrawn stop.
  test(`${language}: a breakpoint inside a stop’s line never counts as the stop`, async (context) => {
    // Arrange
    const at = await linkedPackage(context)
    const real = at(`packages/cart/${file}`)
    const { set } = breakpointsOf(real)
    const editor = editorOf([{ index: 0, realPath: real, line: 4 }], set)
    const [stop, inside] = editor.send(real, [
      { line: 4 },
      { line: 4, column: 3 },
    ])
    const verdict = editor.gate.launchVerdict()

    // Act
    const [left] = editor.send(real, [{ line: 4, column: 3 }])
    const hitOf = (id: number | undefined) =>
      editor.gate
        .observe({
          seq: 0,
          type: 'event',
          event: 'stopped',
          body: { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [id] },
        } as DebugProtocol.StoppedEvent)
        .map((notice) => (notice.kind === 'paused' ? notice.hitStops : []))

    // Assert
    assert.deepEqual(verdict, { kind: 'released' })
    assert.equal(left, inside)
    assert.notEqual(left, stop)
    assert.deepEqual(hitOf(stop), [[0]])
    assert.deepEqual(hitOf(left), [[]])
  })
}
