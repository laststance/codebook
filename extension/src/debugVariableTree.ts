import type { DebugProtocol } from '@vscode/debugprotocol'

/** One value as the editor's Variables view needs it. */
type DescribedVariable<Shown> = {
  name: string
  value: string
  type: string
  /** Reads its members; absent for a value without any. */
  open?: () => Shown[] | Promise<Shown[]>
}

/**
 * The references the editor walks through at one pause of a debugger of Codebook's own.
 *
 * Why it exists: the editor asks for the members of a value by a number, and a number of an earlier pause must name nothing.
 * Made anew for every pause by {@link BashDebugServer} (as {@link BashVariableTree}) and {@link PhpSessionServer}.
 *
 * @example
 * const tree = new DebugVariableTree<ShownPhpVariable>((shown) => shown)
 * await tree.childrenOf(tree.reference(() => scope.read())) // => [{ name: '$sum', value: '480', type: 'int', variablesReference: 0 }]
 */
export class DebugVariableTree<Shown> {
  private readonly readers: Array<() => Shown[] | Promise<Shown[]>> = []

  constructor(
    private readonly describe: (shown: Shown) => DescribedVariable<Shown>,
  ) {}

  /** Gives the number under which the editor asks for what `read` gives. */
  reference(read: () => Shown[] | Promise<Shown[]>): number {
    this.readers.push(read)
    return this.readers.length
  }

  /** @throws For a number no value of this pause has. */
  async childrenOf(reference: number): Promise<DebugProtocol.Variable[]> {
    const read = this.readers[reference - 1]
    if (!read) throw new Error('This value belongs to an earlier pause.')
    return (await read()).map((shown) => {
      const { name, value, type, open } = this.describe(shown)
      return {
        name,
        value,
        type,
        variablesReference: open ? this.reference(open) : 0,
      }
    })
  }
}
