import type { DebugProtocol } from '@vscode/debugprotocol'

import type { BashStopValues, ShownBashVariable } from './bashStopValues'
import { DebugVariableTree } from './debugVariableTree'
import type { DebugFrameId } from './domainTypes'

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
export class BashVariableTree extends DebugVariableTree<ShownBashVariable> {
  constructor(private readonly values: BashStopValues) {
    super(({ children, ...variable }) => ({
      ...variable,
      ...(children.length > 0 ? { open: () => children } : {}),
    }))
  }

  /** The scopes of a frame, 1 being the one that is paused. The editor opens the first one by itself, and an expensive one only on demand. */
  async scopesOf(frameId: DebugFrameId): Promise<DebugProtocol.Scope[]> {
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
}
