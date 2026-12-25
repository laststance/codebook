import type { DebugProtocol } from '@vscode/debugprotocol'

import type { BashStopValues, ShownBashVariable } from './bashStopValues'

/** What a calling function's frame says in place of its variables. */
const CALLER_LOCALS_NOTE: ShownBashVariable = {
  name: 'not shown',
  value:
    "Bash does not keep a calling function's variables apart. Globals and Callers of the top frame lists them.",
  type: 'text',
  children: [],
}

/**
 * The scopes and references the editor walks through at one pause.
 * Created by {@link BashDebugServer} for every pause, so a reference of an earlier pause names nothing.
 * @example (await new BashVariableTree(values).scopesOf(1)).map(({ name }) => name) // => ['Locals', 'Arguments', 'Shell', 'Globals and Callers', 'Environment']
 */
export class BashVariableTree {
  private readonly readers: Array<
    () => ShownBashVariable[] | Promise<ShownBashVariable[]>
  > = []

  constructor(private readonly values: BashStopValues) {}

  /** The scopes of a frame, 1 being the one that is paused. The editor opens the first one by itself, and an expensive one only on demand. */
  async scopesOf(frameId: number): Promise<DebugProtocol.Scope[]> {
    if (frameId !== 1)
      return [
        {
          name: 'Locals',
          expensive: false,
          variablesReference: this.reference(() => [CALLER_LOCALS_NOTE]),
        },
      ]
    const scopes = await this.values.scopes()
    return scopes.map(({ name, isFolded, read }) => ({
      name,
      expensive: isFolded,
      variablesReference: this.reference(read),
    }))
  }

  async childrenOf(reference: number): Promise<DebugProtocol.Variable[]> {
    const read = this.readers[reference - 1]
    if (!read) throw new Error('This value belongs to an earlier pause.')
    return (await read()).map(({ name, value, type, children }) => ({
      name,
      value,
      type,
      variablesReference:
        children.length > 0 ? this.reference(() => children) : 0,
    }))
  }

  private reference(
    read: () => ShownBashVariable[] | Promise<ShownBashVariable[]>,
  ): number {
    this.readers.push(read)
    return this.readers.length
  }
}
