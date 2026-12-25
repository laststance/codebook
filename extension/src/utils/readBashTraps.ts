/** One row of `trap -p`: the handler in single quotes, then its signal. */
const TRAP_ROW = /^trap -- '((?:[^']|'\\'')*)' (?:SIG)?(\S+)$/gm

/** The debugger's own handlers name one of its functions or variables. */
const OWN_HANDLER = /__codebook_/

/** How a script's own shell is ended from outside: `term` by `SIGTERM`; `cpu` by `SIGXCPU`, because it ignores `SIGTERM`; `both` by `SIGXCPU` too, because it handles `SIGTERM` and has an `EXIT` trap, which then cleans up; `handler` when its handler for `SIGTERM` is all it has. */
export type BashEndingWay = 'term' | 'cpu' | 'both' | 'handler'

/** The script's own handlers by signal, as it wrote them; an ignored signal has an empty one. */
export type BashTraps = ReadonlyMap<string, string>

/**
 * Reads what `trap -p` prints, without the debugger's own handlers.
 * Called by {@link readBashStopReport} for a pause and by {@link BashDebugServer} when the script has set a trap.
 * @param list - The printed list.
 * @returns The handlers by signal, named without `SIG`.
 * @example readBashTraps("trap -- 'rm -r x' EXIT\n").get('EXIT') // => 'rm -r x'
 */
export function readBashTraps(list: string): BashTraps {
  return new Map(
    [...list.matchAll(TRAP_ROW)].flatMap(
      ([, handler = '', signal = '']): Array<[string, string]> =>
        signal === 'DEBUG' || OWN_HANDLER.test(handler)
          ? []
          : [[signal, handler.replaceAll(String.raw`'\''`, "'")]],
    ),
  )
}

/**
 * Says how the script's own shell is ended so that it runs no other command and still cleans up.
 *
 * Why it exists: Bash runs a handler for `SIGTERM` only behind the command it is in, whose `$( … )` the stop may just have cut, and then goes on. A signal the script does not handle ends it at once and still runs its `EXIT` trap.
 * Called by {@link BashDebugServer} whenever the script has set a trap.
 *
 * @param traps - The script's handlers.
 * @returns The way.
 * @example bashEndingWay(new Map([['TERM', 'clean; exit 1']])) // => 'handler'
 */
export function bashEndingWay(traps: BashTraps): BashEndingWay {
  const term = traps.get('TERM')
  if (term === undefined) return 'term'
  if (term === '') return 'cpu'
  // Its own handler for the signal the debugger would use leaves only the prompt way.
  return traps.get('EXIT') || traps.has('VTALRM') ? 'both' : 'handler'
}
