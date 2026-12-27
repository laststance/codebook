import { isGivenBackBy, isHandedThrough } from './passingCalls'
import {
  canBeAllOf,
  holderOf,
  scriptLinksOf,
  type NamingPlace,
} from './scriptLinksOf'
import type {
  ScriptDeclaration,
  ScriptHolder,
  ScriptReference,
  ScriptSyntax,
  ScriptWay,
  TakenFrom,
} from './scriptSyntaxOf'

/** Who runs code that stands in a piece of code. */
export type CodeRun =
  /** The piece itself: its own lines, a function in it that it calls, a member of the class or the object it is. */
  | { by: 'itself' }
  /** Something the piece hands the function around the code to: `rows.map(…)`, `onClick={…}`. */
  | { by: 'other'; to: 'call' | 'property'; name: string | undefined }
  /** Nobody the code shows: the function around it is given back to whoever calls the piece, or goes nowhere. */
  | { by: 'unknown'; isGivenBack: boolean }
/** A piece of code whose inside is asked about. */
type Piece = {
  declaration: ScriptDeclaration | undefined
  isWholeFile: boolean
}
/** Names behind which something stands in a value, the outer one first; `undefined` where nobody can tell them. */
type PathInside = TakenFrom

/** The most names a function is followed through; a bundle can hold thousands of functions that call each other. */
const MOST_NAMES_THROUGH = 200
const ITSELF: CodeRun = { by: 'itself' }
const UNKNOWN: CodeRun = { by: 'unknown', isGivenBack: false }
const GIVEN_BACK: CodeRun = { by: 'unknown', isGivenBack: true }

const isFunction = ({ kind }: ScriptDeclaration): boolean =>
  kind === 'function' || kind === 'method'
/** How much is known of who runs something, the most first. Called by {@link RunCheck}. */
const rankOf = (run: CodeRun): number => {
  if (run.by === 'itself') return 0
  if (run.by === 'other') return 1
  return run.isGivenBack ? 2 : 3
}
/** The run of which the most is known. Called by {@link RunCheck}. @example bestOf([{ by: 'unknown', isGivenBack: false }, { by: 'itself' }]) // => { by: 'itself' } */
const bestOf = (runs: readonly CodeRun[]): CodeRun =>
  runs.reduce((best, run) => (rankOf(run) < rankOf(best) ? run : best), UNKNOWN)

/** Asks who runs the code in one piece of a script. Called by {@link createRunCheck}. */
class RunCheck {
  /** What is known of each function; one that is still being asked about is unknown, so functions that call each other come to an end. */
  private readonly known = new Map<ScriptDeclaration, CodeRun>()
  /** The declarations whose names are being looked for right now; two that are given each other's value would never come to an end. */
  private readonly asked = new Set<ScriptDeclaration>()
  private readonly links: ReturnType<typeof scriptLinksOf>

  constructor(
    private readonly piece: Piece,
    syntax: ScriptSyntax,
    private readonly isPassing: (callee: ScriptReference) => boolean,
  ) {
    this.links = scriptLinksOf(syntax)
  }

  /** Who runs the code of a place in the piece. */
  at(within: ScriptDeclaration | undefined): CodeRun {
    const around = this.functionAround(within)
    return around ? this.ofFunction(around) : ITSELF
  }

  /** Who runs what goes a way from a place. */
  ofWay(way: ScriptWay, from: ScriptDeclaration | undefined): CodeRun {
    return this.along(way, from, undefined)
  }

  /** The nearest function around a place that stands inside the piece. */
  private functionAround(
    within: ScriptDeclaration | undefined,
  ): ScriptDeclaration | undefined {
    for (let at = within; at && at !== this.piece.declaration; at = at.within)
      if (isFunction(at)) return at
    return undefined
  }

  /** The name of the nearest function around a place, also the one it is kept under: `const load = useCallback(() => …)`. */
  nameAround(within: ScriptDeclaration | undefined): string | undefined {
    const { name, way } = this.functionAround(within) ?? {}
    if (name !== undefined || !way) return name
    return canBeAllOf(way) ? holderOf(way)?.name : undefined
  }

  private ofFunction(inner: ScriptDeclaration): CodeRun {
    const known = this.known.get(inner)
    if (known) return known
    this.known.set(inner, UNKNOWN)
    const run = this.isOfPiece(inner)
      ? ITSELF
      : bestOf([
          this.along(inner.way, inner.within, pathOf(inner)),
          this.byNames(inner, []),
        ])
    this.known.set(inner, run)
    return run
  }

  /** Whether a function is the piece, or a member of it, and not something the piece makes: a method of the class, `const open = memo(() => …)`. */
  private isOfPiece(inner: ScriptDeclaration): boolean {
    const { declaration, isWholeFile } = this.piece
    const isKept = !inner.way || inner.way.to === 'name'
    if (this.functionAround(inner.within)) return false
    if (isWholeFile) return isKept
    if (!declaration || isFunction(declaration)) return false
    return isKept || isHandedThrough(inner.way, declaration, this.isPassing)
  }

  /** Who runs a function that goes a way from a place. @param path - The names it has in what goes that way. */
  private along(
    way: ScriptWay | undefined,
    from: ScriptDeclaration | undefined,
    path: PathInside,
  ): CodeRun {
    if (!way) return UNKNOWN
    if (way.to === 'called') return this.at(from)
    if (way.to === 'result') return this.ofResult(from)
    if (way.to === 'name') return this.under(way.holder, path)
    // `useCallback(save)` only gives it back, so its result says who gets it.
    const isGivenOn =
      way.to === 'call' &&
      way.as !== 'part' &&
      isGivenBackBy(way, this.isPassing)
    return isGivenOn
      ? this.along(way.then, from, path)
      : this.handedTo(way.to, way.name, from)
  }

  /** Who runs what is handed to something from a place. */
  private handedTo(
    to: 'call' | 'property',
    name: string | undefined,
    from: ScriptDeclaration | undefined,
  ): CodeRun {
    const around = this.at(from)
    return around.by === 'itself' ? { by: 'other', to, name } : around
  }

  /** Who runs what the function around a place gives back: whoever that one is handed to gets it, `useEffect(() => () => stop())`. */
  private ofResult(from: ScriptDeclaration | undefined): CodeRun {
    const around = this.functionAround(from)
    if (!around) return GIVEN_BACK
    const run = this.ofFunction(around)
    return run.by === 'other' ? run : UNKNOWN
  }

  /** Who runs a function that is kept under a name; one that is put into another thing (`button.onclick = …`) is handed on to it. */
  private under(holder: ScriptHolder, path: PathInside): CodeRun {
    if ('kind' in holder) return this.byNames(holder, path)
    const { name, within, binding } = holder
    if (name.includes('.'))
      return this.handedTo('property', name.split('.').at(-1), within)
    return binding?.kind === 'local'
      ? this.byNames(binding.declaration, path)
      : UNKNOWN
  }

  /** Who runs a function by the places that name what it is kept under. */
  private byNames(holder: ScriptDeclaration, path: PathInside): CodeRun {
    if (this.asked.has(holder) || this.asked.size >= MOST_NAMES_THROUGH)
      return UNKNOWN
    this.asked.add(holder)
    const runs = this.links
      .namesOf(holder)
      .map((place) => this.byName(place, wordsBehind(place, holder), path))
    this.asked.delete(holder)
    return bestOf(runs)
  }

  private byName(
    place: NamingPlace,
    words: PathInside,
    path: PathInside,
  ): CodeRun {
    const left = pathBehind(path, words)
    if (!left) {
      // Nobody knows its name there, but all of what holds it goes on.
      return words?.length === 0 && !place.isCall
        ? this.along(place.way, place.within, undefined)
        : UNKNOWN
    }
    if (!place.isCall)
      return this.along(
        place.way,
        place.within,
        place.way?.as === 'part' ? undefined : left,
      )
    return left.length ? UNKNOWN : this.at(place.within)
  }
}

/** The names a function has in what holds it: `['save']` in `{ save: () => {…} }`, none for one that is the whole of it. Called by {@link RunCheck}. */
function pathOf(inner: ScriptDeclaration): string[] {
  const { way } = inner
  // `later = () => {…}` is the value itself, and so is what a declaration keeps.
  if (way?.as !== 'part' || way.to !== 'name') return []
  const { holder } = way
  const end = 'kind' in holder ? holder : holder.within
  const path: string[] = []
  for (let at: typeof end = inner; at && at !== end; at = at.within)
    if (/^(?:method|property)$/.test(at.kind)) path.unshift(at.name ?? '')
  return path
}
/** The names that are left of a path behind others; `undefined` where these lead elsewhere. Called by {@link RunCheck}. @example pathBehind(['store', 'load'], ['store']) // => ['load'] */
const pathBehind = (path: PathInside, words: PathInside): PathInside =>
  path && words?.every((word, index) => word === path[index])
    ? path.slice(words.length)
    : undefined
/** The names behind the one a declaration binds, as a place writes them; `undefined` where it takes something nobody can name. Called by {@link RunCheck}. @example wordsBehind({ name: 'store.load', … }, store) // => ['load'] */
function wordsBehind(
  { name }: NamingPlace,
  { names, isPattern }: ScriptDeclaration,
): PathInside {
  const [first = '', ...members] = name.split('.')
  if (!isPattern) return members
  const taken = names.find((given) => given.name === first)?.taken
  return taken && [...taken, ...members]
}

/**
 * Makes the check of who runs the code inside one piece of a script.
 *
 * Why: a figure says “open calls load”, and a call inside `open` can stand in a function that `open` only makes. It counts for `open` when `open` runs that function or hands it to something right there; one that is given back, or goes nowhere, is run by somebody else or by nobody.
 * Called by {@link scriptUseOf} for each piece a row cites, and by {@link NameFollower} for a function of the project that gives another one back.
 *
 * @param piece - The piece of code: a declaration, or a whole component file.
 * @param syntax - The facts of its file.
 * @param isPassing - Whether a call gives back its first argument, so `const open = cache(() => load())` is the function in it.
 * @returns The check for the code of a place (`at`) and for a value that goes on from one (`ofWay`), and the name of the function that stands nearest around a place.
 * @example
 * createRunCheck(open, syntax, isPassing).at(callOf('load').within)
 * // => { by: 'itself' }                                  for `function open() { load() }`
 * // => { by: 'other', to: 'call', name: 'map' }          for `function open() { rows.map((row) => load(row)) }`
 * // => { by: 'unknown', isGivenBack: true }              for `function open() { return () => load() }`
 */
export const createRunCheck = (
  piece: Piece,
  syntax: ScriptSyntax,
  isPassing: (callee: ScriptReference) => boolean,
): Pick<RunCheck, 'at' | 'ofWay' | 'nameAround'> =>
  new RunCheck(piece, syntax, isPassing)
