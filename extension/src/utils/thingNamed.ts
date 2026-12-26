import { isComponentSourcePath } from './componentScriptLines'
import { createRunCheck } from './createRunCheck'
import { followedImport, type IndexedModules } from './followedImport'
import { isHandedThrough, isPassingLibraryCall } from './passingCalls'
import { canBeAllOf, scriptLinksOf, type HeldCode } from './scriptLinksOf'
import type {
  ScriptBinding,
  ScriptDeclaration,
  ScriptHolder,
  ScriptReference,
  ScriptSyntax,
  ScriptUse,
  ScriptWrite,
} from './scriptSyntaxOf'

/** The code of a project, as names are followed in it from file to file. */
export type ProjectCode = {
  /** The facts of an indexed file; `undefined` for one that is no script, cannot be read, or was not asked for yet. */
  syntaxOf: (path: string) => ScriptSyntax | undefined
  indexed: IndexedModules
}
/** A declaration a name leads to; `name` tells which part it is of one that gives several. */
export type DeclaredThing = {
  kind: 'declared'
  path: string
  declaration: ScriptDeclaration
  name: string | undefined
}
/**
 * What a name stands for. `via` lists the declarations that are only other names of it, the one the code writes last: `const Dialog = Primitive.Root` is the Dialog of its file and the Root of a package.
 * `maybe` lists what it can be where the code does not tell: the values of a name that is given several, and what was handed to the call that made it.
 */
export type NamedThing = (
  | DeclaredThing
  /** Something that has a type or is made of a class, and is not the class itself. */
  | { kind: 'made'; of: NamedThing }
  /** A whole `.vue`, `.svelte` or `.astro` file. */
  | { kind: 'component'; path: string }
  /** All that a file exports, under one name. */
  | { kind: 'module'; path: string }
  /** Something of a package outside the project. */
  | { kind: 'outside'; specifier: string }
  /** What the code does not tell: a global, what a function gave back. */
  | { kind: 'unknown' }
) & { via?: readonly DeclaredThing[]; maybe?: readonly NamedThing[] }

/** The most files a name is followed through; one that is handed on in a circle ends there. */
const MOST_STEPS = 40
const UNKNOWN: NamedThing = { kind: 'unknown' }

/** Whether a declaration stands in another one, however deep. Called by {@link NameFollower}. @example standsIn(call.within, open) // => true */
function standsIn(
  inner: ScriptDeclaration | undefined,
  outer: ScriptDeclaration,
): boolean {
  for (let at = inner; at !== undefined; at = at.within)
    if (at === outer) return true
  return false
}

/** Follows names of one project. Called by {@link thingNamed}. */
class NameFollower {
  private steps = 0
  /** The declarations whose values are being compared: `this.load = this.load.bind(this)` names itself. */
  private readonly compared = new Set<ScriptDeclaration>()

  constructor(private readonly project: ProjectCode) {}

  /** What a written name stands for, word by word from its first one. */
  reference({ name, binding }: ScriptReference, path: string): NamedThing {
    const [first = '', ...members] = name.split('.')
    let thing = given(this.binding(binding, path, plainWord(first)), first)
    for (const member of members)
      thing = given(this.member(thing, plainWord(member)), member)
    return thing
  }

  /** What a name is bound to. */
  private binding(
    binding: ScriptBinding | undefined,
    path: string,
    name: string,
  ): NamedThing {
    if (this.isTired() || !binding) return UNKNOWN
    if (binding.kind === 'import')
      return this.imported(binding.specifier, binding.imported, path)
    if (binding.kind === 'parameter') return this.made(binding.origin, path)
    if (binding.kind === 'self') return this.self(binding, path, name)
    return this.local(binding.declaration, path, name)
  }

  /** What `this` and `super` mean: a class in its static members, and what it makes in all others. */
  private self(
    { declaration, isStatic }: Extract<ScriptBinding, { kind: 'self' }>,
    path: string,
    name: string,
  ): NamedThing {
    if (!declaration) return UNKNOWN
    const own: DeclaredThing = { kind: 'declared', path, declaration, name }
    const thing = name === 'super' ? this.origin(declaration, path) : own
    return isStatic || thing.kind === 'outside'
      ? thing
      : { kind: 'made', of: thing }
  }

  /** Whether the way is longer than any real one. */
  private isTired(): boolean {
    this.steps += 1
    return this.steps > MOST_STEPS
  }

  /** What stands behind a declaration: its type, its class, the class it extends. */
  private origin({ origin }: ScriptDeclaration, path: string): NamedThing {
    return origin && origin.how !== 'call'
      ? this.reference(origin, path)
      : UNKNOWN
  }

  private made(origin: ScriptDeclaration['origin'], path: string): NamedThing {
    return origin ? { kind: 'made', of: this.reference(origin, path) } : UNKNOWN
  }

  /** A declaration of the file, or what it is only another name of: `const save = store.save`, `const Row = lazy(() => import('./row'))`. */
  private local(
    declaration: ScriptDeclaration,
    path: string,
    name: string,
  ): NamedThing {
    const own: DeclaredThing = { kind: 'declared', path, declaration, name }
    const writes = this.writesTo(declaration, path).filter(
      (write) => write.name === name,
    )
    return this.settled(own, writes, () =>
      declaration.kind === 'value' ? this.valueOf(own) : UNKNOWN,
    )
  }

  /** The names a declaration binds, and its members, that are given another value. */
  private writesTo(
    declaration: ScriptDeclaration,
    path: string,
  ): readonly ScriptWrite[] {
    const syntax = this.project.syntaxOf(path)
    return syntax ? scriptLinksOf(syntax).writesTo(declaration) : []
  }

  /** What a declaration stands for, as long as every value it is given is the same thing. A type holds for all of them. */
  private settled(
    own: DeclaredThing,
    writes: readonly ScriptWrite[],
    meantOf: () => NamedThing,
  ): NamedThing {
    const { declaration, path } = own
    if (!writes.length || this.compared.has(declaration))
      return passedOn(own, meantOf())
    if (declaration.origin?.how === 'type')
      return passedOn(own, this.made(declaration.origin, path))
    this.compared.add(declaration)
    const things = writes.map((write) => this.written(write, path))
    if (!declaration.isEmpty) things.unshift(this.firstValueOf(own, meantOf))
    this.compared.delete(declaration)
    const [first = own, ...others] = things
    if (others.every((other) => isOneThing(other, first)))
      return first === own ? own : passedOn(own, first)
    // The name of a value stays what it is called; a function that is replaced is no longer that function.
    const via = declaration.kind === 'value' ? [own] : []
    return { kind: 'unknown', maybe: things, via }
  }

  /** What a declaration gives its name before anything else does. */
  private firstValueOf(
    own: DeclaredThing,
    meantOf: () => NamedThing,
  ): NamedThing {
    const { origin } = own.declaration
    if (origin?.how === 'new') return this.made(origin, own.path)
    return passedOn(own, meantOf())
  }

  /** What a name is given after its declaration. */
  private written(write: ScriptWrite, path: string): NamedThing {
    const { value, origin, name } = write
    if (value) return { kind: 'declared', path, declaration: value, name }
    if (origin?.how === 'value') return this.reference(origin, path)
    return !origin || origin.how === 'call'
      ? this.handedThrough(write, path)
      : this.made(origin, path)
  }

  /** What a value is only another name of. */
  private valueOf(own: DeclaredThing): NamedThing {
    const { declaration, path } = own
    const { origin, isPattern } = declaration
    if (isPattern) return this.taken(own)
    if (origin?.how === 'value') return this.reference(origin, path)
    if (origin && origin.how !== 'call') return UNKNOWN
    return (
      this.loadedIn(declaration, path) ?? this.handedThrough(declaration, path)
    )
  }

  /** What a function gave back that was handed something: the same thing for `memo(Row)`, and else perhaps one of the things it got. One of two that a condition chooses is also only perhaps the thing. */
  private handedThrough(holder: ScriptHolder, path: string): NamedThing {
    const syntax = this.project.syntaxOf(path)
    const held = syntax ? scriptLinksOf(syntax).heldBy(holder) : []
    const same = held.find(({ way }) =>
      isHandedThrough(way, holder, (callee) => this.isPassing(callee, path)),
    )
    if (same) return this.heldThing(same, path)
    const maybe = held.filter(({ way }) => canBeAllOf(way))
    return maybe.length
      ? {
          kind: 'unknown',
          maybe: maybe.map((code) => this.heldThing(code, path)),
        }
      : UNKNOWN
  }

  private heldThing(code: HeldCode, path: string): NamedThing {
    return code.kind === 'use'
      ? this.reference(code.use, path)
      : {
          kind: 'declared',
          path,
          declaration: code.declaration,
          name: code.declaration.name,
        }
  }

  /** Whether a call gives back its first argument: one of a library that is known for it, or a function of the project whose code shows it. */
  isPassing(callee: ScriptReference, path: string): boolean {
    if (this.isPassingOfLibrary(callee, path)) return true
    // What a call gave back can be anything.
    if (this.isTired() || callee.name.includes('(')) return false
    const thing = this.reference(callee, path)
    const syntax =
      thing.kind === 'declared' ? this.project.syntaxOf(thing.path) : undefined
    return (
      thing.kind === 'declared' &&
      syntax !== undefined &&
      givesBackItsArgument(thing.declaration, syntax, (inner) =>
        this.isPassingOfLibrary(inner, thing.path),
      )
    )
  }

  private isPassingOfLibrary(callee: ScriptReference, path: string): boolean {
    const { binding } = callee
    const target =
      binding?.kind === 'import'
        ? followedImport(binding.specifier, path, this.project.indexed)
        : undefined
    return (
      target?.kind !== 'file' &&
      isPassingLibraryCall(callee, target?.kind === 'package')
    )
  }

  /** What `const { load } = store` takes out of the store. */
  private taken({
    declaration: { names, origin },
    path,
    name,
  }: DeclaredThing): NamedThing {
    const words = names.find((given) => given.name === name)?.taken
    if (!words || origin?.how !== 'value') return UNKNOWN
    return words.reduce(
      (thing, word) => this.member(thing, word),
      this.reference(origin, path),
    )
  }

  /** What a value loads by itself with `import()`, which is how a component is loaded late. */
  private loadedIn(
    declaration: ScriptDeclaration,
    path: string,
  ): NamedThing | undefined {
    const syntax = this.project.syntaxOf(path)
    if (declaration.origin?.how !== 'call' || !syntax) return undefined
    const [load, second] = syntax.imports.filter(
      ({ how, within }) => how === 'dynamic' && standsIn(within, declaration),
    )
    return load && !second
      ? this.imported(load.specifier, takenIn(syntax, declaration), path)
      : undefined
  }

  /** What a file takes from another module. */
  private imported(
    specifier: string,
    imported: string,
    path: string,
  ): NamedThing {
    const target = followedImport(specifier, path, this.project.indexed)
    if (target.kind === 'package') return { kind: 'outside', specifier }
    if (target.kind === 'lost') return UNKNOWN
    if (isComponentSourcePath(target.path) && imported === 'default')
      return { kind: 'component', path: target.path }
    return this.exported(target.path, imported)
  }

  /** What a file exports under a name; `*` is all of it. */
  private exported(path: string, name: string): NamedThing {
    const syntax = this.project.syntaxOf(path)
    if (this.isTired() || !syntax) return UNKNOWN
    const entry = entryOf(syntax, name)
    if (!entry) {
      if (name === '*') return { kind: 'module', path }
      return this.handedOnAll(syntax, name, path)
    }
    if (entry.from)
      return this.imported(entry.from.specifier, entry.from.imported, path)
    if (entry.local?.binding) return this.reference(entry.local, path)
    return entry.declaration
      ? this.local(entry.declaration, path, name)
      : UNKNOWN
  }

  /** Looks for a name in the modules a file hands on whole (`export * from './a'`). */
  private handedOnAll(
    { exports }: ScriptSyntax,
    name: string,
    path: string,
  ): NamedThing {
    for (const { exported, from } of exports) {
      // `export *` leaves the default out.
      if (exported !== '*' || !from || name === 'default') continue
      const thing = this.imported(from.specifier, name, path)
      if (thing.kind === 'declared') return thing
    }
    return UNKNOWN
  }

  /** What stands behind the dot: an export of a module, a member of a class or an object, also of what is made of a class. */
  private member(thing: NamedThing, word: string): NamedThing {
    if (thing.kind === 'outside') return thing
    if (this.isTired()) return UNKNOWN
    if (thing.kind === 'module') return this.exported(thing.path, word)
    if (thing.kind === 'made') return this.memberOfMade(thing.of, word)
    return thing.kind === 'declared'
      ? this.memberOf(thing, word, false)
      : UNKNOWN
  }

  /** What a class of a package makes can hold members of this project, so nothing is known of them. */
  private memberOfMade(maker: NamedThing, word: string): NamedThing {
    return maker.kind === 'declared'
      ? this.memberOf(maker, word, true)
      : UNKNOWN
  }

  /** A member of a declaration, or of what it comes from. @param isMade - Whether the member is one of what a class makes, and not of the class itself. */
  private memberOf(
    thing: DeclaredThing,
    word: string,
    isMade: boolean,
  ): NamedThing {
    const { declaration, path } = thing
    const writes = this.memberWrites(declaration, word, { path, isMade })
    const own = this.memberIn(declaration, word, { path, isMade, writes })
    if (own || this.isTired()) return own ?? UNKNOWN
    const behind = this.originOfWhole(thing)
    if (behind.kind !== 'declared') return UNKNOWN
    // A class has the static members of the one it extends.
    const isMadeBehind = isMade || declaration.kind !== 'class'
    return this.overwritten(this.memberOf(behind, word, isMadeBehind), writes)
  }

  /** Where a member of a declaration is given another value in its file: `store.load = …`, in a class `this.load = …`. */
  private memberWrites(
    holder: ScriptDeclaration,
    word: string,
    { path, isMade }: { path: string; isMade: boolean },
  ): readonly ScriptWrite[] {
    return this.writesTo(holder, path).filter(
      ({ name, binding }) =>
        isMemberNamed(name, word) &&
        (binding?.kind !== 'self' || binding.isStatic !== isMade),
    )
  }

  /** A member of a class that something made of it, or a class that extends it, gives another value. */
  private overwritten(
    thing: NamedThing,
    writes: readonly ScriptWrite[],
  ): NamedThing {
    const [last] = thing.via?.slice(-1) ?? []
    const isTyped = last?.declaration.origin?.how === 'type'
    if (!writes.length || isTyped) return thing
    return thing.kind === 'declared'
      ? this.settled(thing, writes, () => UNKNOWN)
      : { kind: 'unknown', maybe: [thing] }
  }

  /** The origin of a declaration, which says nothing of the parts a pattern takes out of it. */
  private originOfWhole({ declaration, path }: DeclaredThing): NamedThing {
    return declaration.isPattern ? UNKNOWN : this.origin(declaration, path)
  }

  private memberIn(
    holder: ScriptDeclaration,
    word: string,
    {
      path,
      isMade,
      writes,
    }: { path: string; isMade: boolean; writes: readonly ScriptWrite[] },
  ): NamedThing | undefined {
    if (!holdsMembers(holder)) return undefined
    const syntax = this.project.syntaxOf(path)
    const members = (syntax?.declarations ?? [])
      .filter((declared) => isMemberOf(declared, holder))
      .filter(({ name }) => name === word)
      .filter(({ isStatic }) => holder.kind !== 'class' || isStatic !== isMade)
      .map((member) => this.property(member, { path, name: word, writes }))
    // `{ load }` holds the function of that name.
    const short = (syntax?.uses ?? [])
      .filter((use) => isShortMemberOf(use, holder) && use.name === word)
      .map(({ binding }) => this.binding(binding, path, word))
      .map((thing) => this.overwritten(thing, writes))
    const [found, another] = [...members, ...short]
    // A class can have a getter and a setter of one name; of two objects a condition chooses one.
    return another && holder.kind !== 'class'
      ? { kind: 'unknown', maybe: [...members, ...short] }
      : found
  }

  /** A member, or what it only holds: `{ save: store.save }`. */
  private property(
    declaration: ScriptDeclaration,
    {
      path,
      name,
      writes,
    }: { path: string; name: string; writes: readonly ScriptWrite[] },
  ): NamedThing {
    const { kind, origin } = declaration
    return this.settled(
      { kind: 'declared', path, declaration, name },
      writes,
      () =>
        kind === 'property' && origin?.how === 'value'
          ? this.reference(origin, path)
          : UNKNOWN,
    )
  }
}

/** Whether a written name is that of a member: `store.load` for `load`. Called by {@link NameFollower}. @example isMemberNamed('store.load', 'load') // => true */
const isMemberNamed = (written: string, word: string): boolean => {
  const [, member, ...more] = written.split('.')
  return member === word && !more.length
}
/** Whether a declaration is a member of a holder; a head without a body and a member of an object that is only handed to a call there are none. Called by {@link NameFollower}. */
const isMemberOf = (
  { within, kind, way }: ScriptDeclaration,
  holder: ScriptDeclaration,
): boolean => within === holder && kind !== 'signature' && way?.to !== 'call'
/** Whether a use is a member of a holder under its own name: `{ load }`. Called by {@link NameFollower}. */
const isShortMemberOf = (
  { within, isMember, way }: ScriptUse,
  holder: ScriptDeclaration,
): boolean => isMember && within === holder && way?.to !== 'call'
/** Whether two things are one. What a package gives is told by the package alone. Called by {@link NameFollower}. @example isOneThing(thing, thing) // => true */
function isOneThing(one: NamedThing, other: NamedThing): boolean {
  if (one.kind === 'declared' && other.kind === 'declared')
    return one.declaration === other.declaration
  if (one.kind === 'made' && other.kind === 'made')
    return isOneThing(one.of, other.of)
  const address = addressOf(one)
  return address !== undefined && address === addressOf(other)
}
/** Where a thing stands that is a whole file or comes from a package; `undefined` for any other. Called by {@link isOneThing}. @example addressOf({ kind: 'outside', specifier: 'yaml' }) // => 'outside yaml' */
function addressOf(thing: NamedThing): string | undefined {
  if (thing.kind === 'outside') return `outside ${thing.specifier}`
  return thing.kind === 'component' || thing.kind === 'module'
    ? `${thing.kind} ${thing.path}`
    : undefined
}
/** Whether a function of the project gives back a function that calls or draws its first argument: `(Row) => (props) => <Row {...props} />`. Called by {@link NameFollower}. */
function givesBackItsArgument(
  declaration: ScriptDeclaration,
  syntax: ScriptSyntax,
  isPassing: (callee: ScriptReference) => boolean,
): boolean {
  const runs = createRunCheck(
    { declaration, isWholeFile: false },
    syntax,
    isPassing,
  )
  return [...syntax.calls, ...syntax.elements]
    .filter((place) => isFirstParameterOf(declaration, place))
    .map(({ within }) => runs.at(within))
    .some((run) => run.by === 'unknown' && run.isGivenBack)
}
/** Whether a name is the first parameter of a function, and not a member of it. Called by {@link givesBackItsArgument}. */
const isFirstParameterOf = (
  declaration: ScriptDeclaration,
  { name, binding }: ScriptReference,
): boolean =>
  binding?.kind === 'parameter' &&
  binding.of === declaration &&
  binding.index === 0 &&
  !name.includes('.')

/** Whether a use hands on something of a function's own parameter: `module.Row`. Called by {@link takenIn}. */
const isTakenOfParameter = ({
  name,
  isHandedOn,
  binding,
}: ScriptSyntax['uses'][number]): boolean =>
  isHandedOn && binding?.kind === 'parameter' && name.includes('.')

/** The name a value takes of a module it loads late: `Row` of `.then((module) => module.Row)`, and else the default. Called by {@link NameFollower}. */
function takenIn(
  { uses }: ScriptSyntax,
  declaration: ScriptDeclaration,
): string {
  const taken = uses.find(
    (use) => isTakenOfParameter(use) && standsIn(use.within, declaration),
  )
  return taken?.name.split('.')[1] ?? 'default'
}
/** Whether what stands right in a declaration are its members: in a class or an object, not in a function and not in what is given to one (`new Store({ load })`). Called by {@link NameFollower}. */
const holdsMembers = ({ kind, origin }: ScriptDeclaration): boolean =>
  kind !== 'function' &&
  kind !== 'method' &&
  (origin === undefined || origin.how === 'type' || origin.how === 'extends')
/** What a declaration stands for that may only be another name: itself where the code does not tell more. Called by {@link NameFollower}. */
const passedOn = (own: DeclaredThing, meant: NamedThing): NamedThing => {
  if (meant.kind === 'unknown')
    return meant.maybe ? { ...own, maybe: meant.maybe } : own
  return { ...meant, via: [...(meant.via ?? []), own] }
}
/** A word of a written name without the call or the place behind it. Called by {@link NameFollower}. @example plainWord('select()') // => 'select' */
const plainWord = (word: string): string => word.replace(/(?:\(\)|\[\])+$/, '')
/** What is known of a value once it is called or taken out of a list by a place: nothing of the project any more. Called by {@link NameFollower}. */
const given = (thing: NamedThing, word: string): NamedThing =>
  /[)\]]$/.test(word) && thing.kind !== 'outside' ? UNKNOWN : thing

/** The entry a file exports a name by. A function stands for the heads before it, and `module.exports = load` is both the whole and the default. Called by {@link NameFollower}. */
function entryOf(
  { exports }: ScriptSyntax,
  name: string,
): ScriptSyntax['exports'][number] | undefined {
  const entries = exports.filter(
    ({ exported }) => exported === name && name !== '*',
  )
  const found =
    entries.find(({ declaration }) => declaration?.kind !== 'signature') ??
    entries[0]
  if (found || (name !== '*' && name !== 'default')) return found
  return exports.find(({ exported }) => exported === '=')
}

/**
 * Follows a name a script writes to what it stands for: through imports, files that hand on what others declare, other names for one thing, and the members of classes and objects.
 *
 * Why: two files of a project often declare a function of one name, and a package has one as well; a figure may say that a line calls a function only when the name leads to it.
 * It answers `unknown` where the code does not tell, and never the likeliest thing of that name.
 * Called by {@link scriptUseOf}.
 *
 * @param reference - The name with what its first word means.
 * @param path - The file it stands in.
 * @param project - The files of the project.
 * @returns What it stands for.
 * @example
 * thingNamed(callOf('films.load()'), 'src/page.ts', project)
 * // => { kind: 'declared', path: 'src/films.ts', declaration: <load> }
 */
export const thingNamed = (
  reference: ScriptReference,
  path: string,
  project: ProjectCode,
): NamedThing => new NameFollower(project).reference(reference, path)

/**
 * Whether a call gives back its first argument with only something around it, so what is written there is still the thing: `cache(() => load())`.
 * Called by {@link scriptUseOf} for a function a declaration keeps behind such a call.
 * @param callee - What is called.
 * @param path - The file it stands in.
 * @param project - The files of the project, for a function that is one of them.
 * @example isPassingCall(calleeOf('memo(Row)'), 'src/a.tsx', project) // => true
 */
export const isPassingCall = (
  callee: ScriptReference,
  path: string,
  project: ProjectCode,
): boolean => new NameFollower(project).isPassing(callee, path)
