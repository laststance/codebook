import type {
  ScriptCall,
  ScriptDeclaration,
  ScriptHolder,
  ScriptReference,
  ScriptSyntax,
  ScriptUse,
  ScriptWay,
  ScriptWrite,
} from './scriptSyntaxOf'

/** A place of a script that names a declaration: one that calls or draws it, or one where it goes on as a value. */
export type NamingPlace = { name: string; within: ScriptUse['within'] } & (
  { isCall: true } | { isCall: false; way: ScriptWay | undefined }
)
/** What the places of a script have to do with one another. */
type ScriptLinks = {
  /** The places that name a declaration by the name it binds, or by a member of it (`store.load`). */
  namesOf: (declaration: ScriptDeclaration) => readonly NamingPlace[]
  /** Where the name of a declaration, or a member of it, is given another value. */
  writesTo: (declaration: ScriptDeclaration) => readonly ScriptWrite[]
  /** What stands in the value of a holder, however many calls it goes through on the way there. */
  heldBy: (holder: ScriptHolder) => readonly HeldCode[]
}
/** A name, or a function or a class that is written there, on its way into a holder. */
export type HeldCode =
  | { kind: 'use'; use: ScriptUse; way: ScriptWay }
  | { kind: 'declaration'; declaration: ScriptDeclaration; way: ScriptWay }

/** The links of a script that was asked for, so a figure with many rows collects them once. */
const KNOWN_LINKS = new WeakMap<ScriptSyntax, ScriptLinks>()

/** Puts things into lists by what they belong to; one that belongs to nothing is left out. Called by {@link collectedLinks}. @example groupedBy(writes, declarationOf).get(store) // => [write] */
function groupedBy<Item, Key>(
  items: readonly Item[],
  keyOf: (item: Item) => Key | undefined,
): (key: Key) => readonly Item[] {
  const groups = new Map<Key, Item[]>()
  for (const item of items) {
    const key = keyOf(item)
    if (key === undefined) continue
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return (key) => groups.get(key) ?? []
}
/** The declaration a name is bound to in its file, also through `this`. Called by {@link collectedLinks}. @example declarationOf(callOf('store.load')) // => <store> */
const declarationOf = ({
  binding,
}: ScriptReference): ScriptDeclaration | undefined =>
  binding?.kind === 'local' || binding?.kind === 'self'
    ? binding.declaration
    : undefined
/** The way of what a call on a way gives back; `undefined` where the way ends. Called by {@link holderOf} and {@link canBeAllOf}. @example wayBehind(wayOf('Row'))?.to // => 'name' for `const Late = memo(Row)` */
const wayBehind = (way: ScriptWay): ScriptWay | undefined =>
  way.to === 'call' || way.to === 'called' ? way.then : undefined
/** Whether what goes a way can be all that arrives, and not only stand in an object or a list on the way. Called by {@link thingNamed} and {@link createRunCheck}. @example canBeAllOf(wayOf('load')) // => true for `const stop = subscribe(load)`, false for `subscribe({ load })` */
export function canBeAllOf(way: ScriptWay): boolean {
  for (let at: ScriptWay | undefined = way; at; at = wayBehind(at))
    if (at.as === 'part') return false
  return true
}
/** The holder a way ends in, past the calls on it. Called by {@link collectedLinks} and {@link createRunCheck}. @example holderOf(wayOf('Row')) // => <Late> for `const Late = memo(Row)` */
export function holderOf(way: ScriptWay): ScriptHolder | undefined {
  let last = way
  for (let at: ScriptWay | undefined = way; at; at = wayBehind(at)) last = at
  return last.to === 'name' ? last.holder : undefined
}

/** Collects the links of a script. Called by {@link scriptLinksOf}, once for a script. */
function collectedLinks({
  declarations,
  calls,
  elements,
  uses,
  writes,
}: ScriptSyntax): ScriptLinks {
  const runs: readonly (ScriptCall | ScriptSyntax['elements'][number])[] = [
    ...calls,
    ...elements,
  ]
  const places = [
    ...runs.map((run) => ({ ...run, isCall: true as const })),
    ...uses.map((use) => ({ ...use, isCall: false as const })),
  ]
  const held = [
    ...uses.flatMap((use): HeldCode[] =>
      use.way && use.isHandedOn ? [{ kind: 'use', use, way: use.way }] : [],
    ),
    ...declarations.flatMap((declaration): HeldCode[] =>
      declaration.way && /^(?:function|class)$/.test(declaration.kind)
        ? [{ kind: 'declaration', declaration, way: declaration.way }]
        : [],
    ),
  ]
  return {
    namesOf: groupedBy(places, declarationOf),
    writesTo: groupedBy(writes, declarationOf),
    heldBy: groupedBy(held, ({ way }) => holderOf(way)),
  }
}

/**
 * Links the places of a script: who names a declaration, who gives it another value, and what is held under a name.
 *
 * Why: whether a call belongs to a function, and whether a name still means what it was declared as, stand in other places of the file than the call.
 * Called by {@link thingNamed} and {@link createRunCheck}, often for one file, so the links are collected once and kept as long as the facts of the file.
 *
 * @param syntax - The facts of the file.
 * @returns The three look-ups.
 * @example
 * scriptLinksOf(syntax).writesTo(cb).length // => 1 for `let cb = load; cb = save`
 */
export function scriptLinksOf(syntax: ScriptSyntax): ScriptLinks {
  const known = KNOWN_LINKS.get(syntax)
  if (known) return known
  const links = collectedLinks(syntax)
  KNOWN_LINKS.set(syntax, links)
  return links
}
