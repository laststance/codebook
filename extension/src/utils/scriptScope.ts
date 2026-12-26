/** The names one stretch of a script binds: a file, a function, a block. */
export type Scope<Binding> = {
  names: Map<string, Binding>
  /** The stretch around it. */
  outer: Scope<Binding> | undefined
  /** Whether a `var` in it is bound here and not further out. */
  holdsVars: boolean
}

/** Makes the scope of a stretch of code. Called by {@link scriptSyntaxOf}. @example scopeIn(fileScope, true) */
export const scopeIn = <Binding>(
  outer: Scope<Binding> | undefined,
  holdsVars = false,
): Scope<Binding> => ({ names: new Map(), outer, holdsVars })

/** The scope a `var` is bound in: that of the function or the file around it. Called by {@link scriptSyntaxOf}. @example varScopeOf(blockScope) // => the function's */
export function varScopeOf<Binding>(scope: Scope<Binding>): Scope<Binding> {
  let at = scope
  while (!at.holdsVars && at.outer) at = at.outer
  return at
}

/** What a name means in a scope: what the nearest stretch around it binds it to. Called by {@link scriptSyntaxOf} once the whole file is read, because a function may be called above its declaration. @example boundIn(scope, 'load') // => { kind: 'import', … } */
export function boundIn<Binding>(
  scope: Scope<Binding>,
  name: string,
): Binding | undefined {
  for (
    let at: Scope<Binding> | undefined = scope;
    at !== undefined;
    at = at.outer
  ) {
    const binding = at.names.get(name)
    if (binding !== undefined) return binding
  }
  return undefined
}
