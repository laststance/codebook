import type { OneBasedLine } from '../domainTypes'

import { createRunCheck, type CodeRun } from './createRunCheck'
import type { MarkupElement } from './markupElementsOf'
import type {
  ScriptDeclaration,
  ScriptHolder,
  ScriptReference,
  ScriptSyntax,
} from './scriptSyntaxOf'
import {
  isPassingCall,
  thingNamed,
  type DeclaredThing,
  type NamedThing,
  type ProjectCode,
} from './thingNamed'

/** A piece of code a row of a figure cites: a declaration, or a whole component file. */
export type CodePart = {
  path: string
  /** The name the row gives it, without what stands before its last dot. */
  word: string
  line: OneBasedLine
  endLine: OneBasedLine
  /** What a script declares there; `undefined` for a whole file and for another language. */
  declaration: ScriptDeclaration | undefined
  isWholeFile: boolean
}
/** What a row names: a piece of the project's code, or something of a library, by the name the code writes. */
export type SoughtCode = { name: string; part: CodePart | undefined }
/** A function inside a piece of code, in which a use stands that the piece does not run by itself. */
export type InnerFunction = {
  /** Its name, where it has one. */
  name: string | undefined
  /** What the piece hands it to, which runs it: a call (`map`) or a property (`onClick`); `undefined` where the code does not show who does. */
  handedTo: { to: 'call' | 'property'; name: string | undefined } | undefined
}
/** How one piece of code uses another one. */
export type CodeUse = {
  line: OneBasedLine
  how: 'called' | 'drawn' | 'handed on'
  /** Whether the code shows that this very thing is meant; otherwise only its name is the same. */
  isNamed: boolean
  /** Whether it shows as well that the piece runs the line, or hands the function around it to something. */
  isSure: boolean
  /** The function inside the piece the line stands in; `undefined` for a line the piece runs by itself. */
  inner: InnerFunction | undefined
  /** The name the code uses it by. */
  writtenAs: string
  /** What it is given, each name with its line, over every place that draws it. */
  given: { name: string; line: OneBasedLine }[]
  /** Whether it is given more that nobody can list (`{...props}`). */
  hasSpread: boolean
  /** The module a thing of a library comes from, as written. */
  module: string | undefined
  /** Where the name leads when it is another thing; `undefined` for a use that fits. */
  other: string | undefined
}
/** What a figure asks for first: calls for a Call Tree, elements for a Component Tree. */
export type UseOrder = readonly CodeUse['how'][]

/** An element of a script or of a template, as a figure looks for it. */
type DrawnElement = Pick<
  MarkupElement,
  'name' | 'line' | 'given' | 'hasSpread'
> & {
  reference: ScriptReference
  within: ScriptDeclaration | undefined
  around: DrawnElement | undefined
}
/** One place that may use the sought code. */
type Candidate = {
  how: CodeUse['how']
  line: OneBasedLine
  reference: ScriptReference
  within: ScriptDeclaration | undefined
  element?: DrawnElement
  use?: ScriptSyntax['uses'][number]
}

/** Whose lines come first: those the code runs itself, then those it hands to something. */
const RUN_ORDER: readonly CodeRun['by'][] = ['itself', 'other', 'unknown']

/** The last word of a written name: `load` of `store.load()`. Called by {@link scriptUseOf}. @example lastWordOf('db.select().from') // => 'from' */
const lastWordOf = (name: string): string =>
  (name.split('.').at(-1) ?? name).replace(/(?:\(\)|\[\])+$/, '')
/** A written name without the calls inside it, so `db.select().from()` and `db.select.from` compare. Called by {@link isWrittenAs}. @example plainNameOf('new Pool') // => 'Pool' */
const plainNameOf = (name: string): string =>
  name.replace(/^new\s+/, '').replace(/\([^()]*\)|\[\]|[?!]/g, '')
/** Whether the code writes a name of a library as a row does; the row may leave out what stands before a dot, and never names another holder. Called by {@link scriptUseOf} and its parts. @example isWrittenAs('React.useState', 'useState') // => true */
function isWrittenAs(written: string, name: string): boolean {
  const [code, row] = [plainNameOf(written), plainNameOf(name)]
  return code === row || code.endsWith(`.${row}`)
}

/** How many functions stand between a place and the piece of code around it; `undefined` for a place outside it. Called by {@link scriptUseOf}. */
function depthIn(
  { declaration, isWholeFile }: CodePart,
  within: ScriptDeclaration | undefined,
): number | undefined {
  let depth = 0
  for (let at = within; at !== undefined; at = at.within) {
    if (at === declaration) return depth
    if (at.kind === 'function' || at.kind === 'method') depth += 1
  }
  return isWholeFile ? depth : undefined
}

/** The names a tag of a template can mean: in Vue `book-cover` is `BookCover`, and in every other template a tag means only its own name. Called by {@link referenceOfTag}. @example namesOfTag('book-cover', 'Shelf.vue') // => ['book-cover', 'BookCover', 'bookCover'] */
function namesOfTag(tag: string, path: string): string[] {
  if (!/\.vue$/i.test(path)) return [tag]
  const camel = tag.replace(/-(\w)/g, (_whole, letter: string) =>
    letter.toUpperCase(),
  )
  return [tag, camel.charAt(0).toUpperCase() + camel.slice(1), camel]
}

/** What the tag of a template means: what the scripts bind at their top under one of its names. A plain small word is an element of the page, also `<table>` beside an imported `Table`. Called by {@link elementsOf}. */
function referenceOfTag(
  tag: string,
  topBinding: ScriptSyntax['topBinding'],
  path: string,
): ScriptReference {
  if (/^[a-z][a-z\d]*$/.test(tag)) return { name: tag, binding: undefined }
  const [first = '', ...members] = tag.split('.')
  const names = namesOfTag(first, path)
  const name = names.find((word) => topBinding(word)) ?? names[1] ?? first
  return { name: [name, ...members].join('.'), binding: topBinding(name) }
}

/** Lists the elements of a file, of its scripts and of its template. Called by {@link scriptUseOf}. */
function elementsOf(
  { elements, topBinding }: ScriptSyntax,
  markup: readonly MarkupElement[],
  path: string,
): DrawnElement[] {
  const known = new Map<object, DrawnElement>()
  const add = (
    element: ScriptSyntax['elements'][number] | MarkupElement,
    reference: ScriptReference,
    within: ScriptDeclaration | undefined,
  ): DrawnElement => {
    const { name, line, given, hasSpread, around } = element
    // What stands around an element comes before it.
    const drawn = {
      name,
      line,
      given,
      hasSpread,
      reference,
      within,
      around: around && known.get(around),
    }
    known.set(element, drawn)
    return drawn
  }
  return [
    ...elements.map((element) => add(element, element, element.within)),
    ...markup.map((element) =>
      add(element, referenceOfTag(element.name, topBinding, path), undefined),
    ),
  ]
}

/** What the thing behind a name is to the sought code: `maybe` for a name that can hold it, `unknown` where only the name fits. */
type Fit = 'same' | 'maybe' | 'unknown' | 'other'
const FITS: readonly Fit[] = ['same', 'maybe', 'unknown', 'other']

/** Whether a declaration a name leads to is the code a row cites. Called by {@link fitOf}. */
const isSame = (
  { declaration, name, path }: DeclaredThing,
  part: CodePart,
): boolean =>
  path === part.path &&
  declaration === part.declaration &&
  // `const { a, b } = …` declares both in one place.
  (!declaration.isPattern || name === part.word)

/** Whether a value of the caller's file is what some function gave back, which can be anything (`const { load } = useStore()`), or one of two that a condition chooses. Called by {@link fitOf}. */
const isGivenBack = (
  { path, declaration: { kind, origin }, maybe }: DeclaredThing & NamedThing,
  callerPath: string,
): boolean =>
  path === callerPath &&
  kind === 'value' &&
  (origin !== undefined || maybe !== undefined)
/** What a thing is that no line of the project declares. */
const FIT_OF_KIND = {
  unknown: 'unknown',
  made: 'unknown',
  outside: 'other',
  module: 'other',
} as const
/** Compares what a name leads to with the code a row cites. Called by {@link scriptUseOf}. @example fitOf({ kind: 'outside', specifier: 'yaml' }, part, 'a.ts') // => 'other' */
function fitOf(thing: NamedThing, part: CodePart, callerPath: string): Fit {
  const { via = [], maybe = [] } = thing
  const own = thing.kind === 'declared' ? [thing] : []
  if ([...via, ...own].some((passed) => isSame(passed, part))) return 'same'
  if (maybe.some((one) => canBe(one, part, callerPath))) return 'maybe'
  if (thing.kind === 'component')
    return isFileOf(thing, part) ? 'same' : 'other'
  if (thing.kind !== 'declared') return FIT_OF_KIND[thing.kind]
  return isGivenBack(thing, callerPath) ? 'unknown' : 'other'
}
/** Whether a component that is a whole file is the one a row cites. Called by {@link fitOf}. */
const isFileOf = ({ path }: { path: string }, part: CodePart): boolean =>
  part.isWholeFile && path === part.path
/** Whether a thing is the code a row cites, or can be it. Called by {@link fitOf}. */
const canBe = (
  thing: NamedThing,
  part: CodePart,
  callerPath: string,
): boolean => /^(?:same|maybe)$/.test(fitOf(thing, part, callerPath))

/** Says in words what a name leads to, for the refusal of a row that means another thing; in the file of the row its line tells the two apart. Called by {@link scriptUseOf}. @example otherNameOf(thing, part) // => 'the one of src/books.ts' */
function otherNameOf(
  thing: NamedThing,
  part: CodePart | undefined,
): string | undefined {
  // The nearest name of the project says more than the package behind it.
  const own = thing.via?.at(-1)
  if (thing.kind === 'outside')
    return own
      ? `the one of ${own.path}`
      : `the one of the package “${thing.specifier}”`
  if (thing.kind === 'module') return `all of ${thing.path}`
  if (thing.kind === 'component') return `the one of ${thing.path}`
  if (thing.kind !== 'declared') return undefined
  const { path, declaration } = thing
  return `the one of ${path}${path === part?.path ? `:${declaration.firstLine}` : ''}`
}

/** Whether a use hands a thing on. One that only gives it another name in the code does not: the places of that name say what becomes of `const run = load`, and `const all = { load }` counts when `all` goes on. Called by {@link scriptUseOf}. */
function isHandingOn(
  { way, within }: ScriptSyntax['uses'][number],
  caller: CodePart,
  runs: ReturnType<typeof createRunCheck>,
): boolean {
  if (way?.to !== 'name' || !isNameIn(caller, way.holder)) return true
  const run = way.as === 'part' ? runs.ofWay(way, within) : undefined
  return run?.by === 'other' || (run?.by === 'unknown' && run.isGivenBack)
}
/** Whether a value is kept under a name of the caller's own code, and not under that of the caller itself; a name at the top of a component file goes on to its template. Called by {@link isHandingOn}. */
function isNameIn(caller: CodePart, holder: ScriptHolder): boolean {
  const named = namedBy(holder)
  if (named?.kind !== 'value' || named === caller.declaration) return false
  const isForTemplate = caller.isWholeFile && !named.within
  return !isForTemplate && depthIn(caller, named.within) !== undefined
}
/** The declaration whose name keeps a value: itself, or for `run = load` that of `run`; none for a member of something. Called by {@link isNameIn}. */
function namedBy(holder: ScriptHolder): ScriptDeclaration | undefined {
  if ('kind' in holder) return holder
  const { name, binding } = holder
  return binding?.kind === 'local' && !name.includes('.')
    ? binding.declaration
    : undefined
}
/** Lists every place of a piece of code that may use another one. Called by {@link scriptUseOf}. */
const candidatesIn = (
  { calls, uses }: ScriptSyntax,
  elements: readonly DrawnElement[],
): Candidate[] => [
  ...calls.map((call) => ({
    how: 'called' as const,
    line: call.line,
    reference: call,
    within: call.within,
  })),
  ...elements.map((element) => ({
    how: 'drawn' as const,
    line: element.line,
    reference: element.reference,
    within: element.within,
    element,
  })),
  ...uses
    .filter(({ isHandedOn }) => isHandedOn)
    .map((use) => ({
      how: 'handed on' as const,
      line: use.line,
      reference: use,
      within: use.within,
      use,
    })),
]

/** Looks for one row's code in the code of another. Called by {@link scriptUseOf}. */
class UseSearch {
  constructor(
    private readonly caller: CodePart,
    private readonly project: ProjectCode,
  ) {}

  /** Whether a name means what a row names: the same thing, only its name, or another thing. */
  fit(
    { reference, how }: Pick<Candidate, 'reference' | 'how'>,
    { name, part }: SoughtCode,
  ): { fit: Fit; thing: NamedThing | undefined } | undefined {
    if (part) return this.fitOfPart(reference, how, part)
    return isWrittenAs(reference.name, name)
      ? { fit: 'same', thing: undefined }
      : undefined
  }

  private fitOfPart(
    reference: ScriptReference,
    how: CodeUse['how'],
    part: CodePart,
  ): { fit: Fit; thing: NamedThing } | undefined {
    const hasName = lastWordOf(reference.name) === part.word
    // Another name can only come from an import or from a value of this file.
    if (!hasName && !/^(?:import|local)$/.test(reference.binding?.kind ?? ''))
      return undefined
    const thing = thingNamed(reference, this.caller.path, this.project)
    const fit = fitOf(thing, part, this.caller.path)
    // What only can hold it is worth a question where it is called, not where it goes on.
    const isWorthAsking = fit === 'maybe' && how !== 'handed on'
    return hasName || fit === 'same' || isWorthAsking
      ? { fit, thing }
      : undefined
  }

  /** Whether an element stands in one a row names, however deep. */
  standsInside(element: DrawnElement | undefined, holder: SoughtCode): boolean {
    for (let at = element?.around; at !== undefined; at = at.around)
      if (this.fit({ ...at, how: 'drawn' }, holder)?.fit === 'same') return true
    return false
  }
}

/** The function in the caller a use stands in, for one the caller does not run by itself. Called by {@link scriptUseOf}. @example innerOf({ by: 'other', to: 'call', name: 'map' }, undefined) // => { name: undefined, handedTo: { to: 'call', name: 'map' } } */
const innerOf = (
  run: CodeRun,
  name: string | undefined,
): InnerFunction | undefined => {
  if (run.by === 'itself') return undefined
  return {
    name,
    handedTo: run.by === 'other' ? { to: run.to, name: run.name } : undefined,
  }
}
/** The module a name of a library comes from, as its import writes it. Called by {@link scriptUseOf}. @example moduleOf(callOf('useState')) // => 'react' */
const moduleOf = ({ binding }: ScriptReference): string | undefined =>
  binding?.kind === 'import' ? binding.specifier : undefined

/**
 * Finds how one piece of a script uses another one: the line that calls it, draws it, or hands it on.
 *
 * Why: a Call Tree and a Component Tree say by themselves on which line that happens, so a name has to lead to the very thing a row cites, through imports and files that hand it on. Where the code does not tell, the use is found and marked as not sure, and the figure asks its author for a reason.
 * What the code does itself comes before what a function inside it does, and an earlier line before a later one. A line of a function the code only makes is not sure either ({@link createRunCheck}).
 * Called by {@link readFigureSource} for a file the parser reads.
 *
 * @param caller - The piece of code that uses.
 * @param sought - What is used.
 * @param code - The facts of the caller's file, and the elements of its template.
 * @param options.project - The other files.
 * @param options.order - Which kind of use is looked for first.
 * @param options.holder - What the use has to stand inside of, for an element inside the tag of another row.
 * @returns The use; one with `other` when only another thing of that name is used; `undefined` when nothing is.
 * @example
 * scriptUseOf(open, { name: 'load', part: load }, { syntax, markup: [] }, { project, order: ['called'] })
 * // => { line: 4, how: 'called', isSure: true, inner: undefined, … }
 */
export function scriptUseOf(
  caller: CodePart,
  sought: SoughtCode,
  code: { syntax: ScriptSyntax; markup: readonly MarkupElement[] },
  {
    project,
    order,
    holder,
  }: { project: ProjectCode; order: UseOrder; holder?: SoughtCode | undefined },
): CodeUse | undefined {
  const search = new UseSearch(caller, project)
  const runs = createRunCheck(caller, code.syntax, (callee) =>
    isPassingCall(callee, caller.path, project),
  )
  const found = candidatesIn(
    code.syntax,
    elementsOf(code.syntax, code.markup, caller.path),
  )
    .flatMap((candidate) => {
      const depth = depthIn(caller, candidate.within)
      return depth === undefined ? [] : [{ ...candidate, depth }]
    })
    .filter(({ element }) => !holder || search.standsInside(element, holder))
    .flatMap((candidate) => {
      const fitting = search.fit(candidate, sought)
      return fitting ? [{ ...candidate, ...fitting }] : []
    })
    .filter(({ use }) => !use || isHandingOn(use, caller, runs))
    .map((candidate) => {
      const run = runs.at(candidate.within)
      const isNamed = candidate.fit === 'same'
      return {
        ...candidate,
        run,
        isNamed,
        isSure: isNamed && run.by !== 'unknown',
      }
    })
  const rankOf = ({
    fit,
    how,
    run,
    isSure,
    depth,
    line,
  }: (typeof found)[number]): number[] => [
    isSure ? 0 : 1,
    FITS.indexOf(fit),
    order.indexOf(how),
    RUN_ORDER.indexOf(run.by),
    depth,
    line,
  ]
  const [best] = found.sort((one, other) =>
    compared(rankOf(one), rankOf(other)),
  )
  if (!best) return undefined
  const drawn = found.filter(({ fit, element }) => fit === best.fit && element)
  return {
    line: best.line,
    how: best.how,
    isNamed: best.isNamed,
    isSure: best.isSure,
    inner: innerOf(best.run, runs.nameAround(best.within)),
    writtenAs: best.reference.name,
    given: drawn.flatMap(({ element }) => element?.given ?? []),
    hasSpread: drawn.some(({ element }) => element?.hasSpread),
    module: sought.part ? undefined : moduleOf(best.reference),
    other:
      best.fit === 'other' && best.thing
        ? otherNameOf(best.thing, sought.part)
        : undefined,
  }
}

/** Compares two lists of numbers from their first one on. Called by {@link scriptUseOf}. @example compared([1, 5], [1, 2]) // => 3 */
function compared(one: readonly number[], other: readonly number[]): number {
  const at = one.findIndex((value, index) => value !== other[index])
  return at === -1 ? 0 : one[at]! - other[at]!
}
