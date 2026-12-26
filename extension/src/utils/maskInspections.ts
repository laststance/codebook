import { REDACTION_MASK } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import {
  checkedMembersText,
  hidingVariablesOf,
  isBareClassName,
} from './checkedMembersText'
import type { NodeTestFact } from './inspectNodeTestVariables'
import { isReplayValueStandIn } from './isReplayValueStandIn'
import { maskedStateOf } from './maskSavedDebugSnapshot'
import {
  GETTER_VALUE,
  isFound,
  shownTextOf,
  waysTo,
  type SnapshotVariable,
  type Way,
} from './snapshotPaths'

/** A stop's debugger state, masked ({@link maskedStateOf}), with the variables that hold a hidden one. */
type MaskedState = ReturnType<typeof maskedStateOf> & {
  hiding: ReadonlySet<number>
}
/**
 * Says whether a path leads to a place the debugger's variables hide, or into one: whatever hid it, its members are gone and nothing says that they were not recorded.
 *
 * Why it exists: an inspection is masked by its own path and text, while the variables know the neighbours too: beside `key: 'session'` the whole `value` is secret, also the `id` in it.
 * Called by {@link shownInspection}.
 * @example isHidden({ from, variable: value, isWhole: false }, state) // => true beside `key: 'session'`
 */
const isHidden = (
  { variable, isWhole }: Way,
  { snapshot, hiddenPlaces }: MaskedState,
): boolean =>
  isWhole
    ? variable.value === REDACTION_MASK &&
      hiddenPlaces.has(snapshot.variables.indexOf(variable))
    : variable.value === REDACTION_MASK || isBareClassName(variable)

/**
 * Gives what may be shown of an inspected value that the variables hold as well: the inspected text where nothing of it is hidden, or where the variable reads the same; else the class of one that was never opened, or the members that were each checked. The inspected text of a value with a hidden member is never searched for the secret: what it spells cannot be told.
 * Called by {@link shownInspection}.
 * @example shownVariable("{value: 'opaque-runtime-7', …}", entry, state) // => "{value: [masked], key: 'session'}"
 */
function shownVariable<Value>(
  value: Value,
  variable: SnapshotVariable,
  state: MaskedState,
): Value | string {
  const { variables } = state.snapshot
  const shown = shownTextOf(variable)
  if (String(value) === shown || isReplayValueStandIn(variable)) return value
  if (isBareClassName(variable)) return shown
  if (!state.hiding.has(variables.indexOf(variable))) return value
  // What a getter gives stands below it, under its name.
  const given = variables[variable.children[0] ?? -1]
  const opened = given && variable.value === GETTER_VALUE ? given : variable
  return checkedMembersText(opened, variables, String(value))
}
/**
 * Gives what may be shown of an inspected value beside the debugger's variables of its stop.
 * Called by {@link maskInspections}.
 * @returns `[masked]` in a place the variables hide, what {@link shownVariable} gives for a value they hold, and any other value as it is; `null` and an object's `{ type }` marker hold no value to hide.
 * @example shownInspection("'opaque-runtime-7'", 'entry.value.id', state) // => '[masked]' beside `key: 'session'`
 */
function shownInspection<Value>(
  value: Value,
  path: string,
  state: MaskedState,
): Value | string {
  if (value === null || value === undefined || typeof value === 'object')
    return value
  const ways = waysTo(state.snapshot, path)
  if (ways.some((way) => isHidden(way, state))) return REDACTION_MASK
  // Variables of one name in several scopes: which of them was inspected is not recorded, so what one of them hides is hidden.
  const shown = new Set(
    ways
      .filter(isFound)
      .map(({ variable }) => shownVariable(value, variable, state)),
  )
  const [only = value] = shown
  return shown.size > 1 ? REDACTION_MASK : only
}

/** The key of an inspected value in a record of facts: `value:card.id`. */
const VALUE_KEY = /^value:(.+)$/s

/**
 * Masks the inspected values of a stop by the place they were read from, so none shows more than the debugger's variables of the same stop.
 *
 * Why it exists: an inspection is masked by its own path and text when it is read, while the variables know the neighbours too. This is the one rule for it: the capture calls it once both are read, the journal's writer before an entry is written, and each store when it reads a recording ({@link maskStopInspections}, {@link maskSavedContext}), so recordings that exist already read masked and their files stay as they are.
 *
 * A path that ends where the variables say that they recorded no more keeps its value, and so does one whose scope was not recorded. A type is no value.
 * @param facts - The stop's facts, as a list (`[{ path, mode, display }]`) or by name (`{ 'value:card.id': '7' }`).
 * @param debuggerSnapshot - The debugger state saved with the stop.
 * @returns The facts in the same form.
 * @example
 * maskInspections([{ path: 'entry.value.id', mode: 'value', display: "'opaque-runtime-7'" }], snapshot) // => [{ path: 'entry.value.id', mode: 'value', display: '[masked]' }]
 * maskInspections({ 'value:entry.value.id': 'opaque-runtime-7', 'value:card.id': 7 }, snapshot) // => { 'value:entry.value.id': '[masked]', 'value:card.id': 7 }
 */
export function maskInspections<Fact extends NodeTestFact>(
  facts: readonly Fact[],
  debuggerSnapshot: ReplayDebugSnapshot,
): Fact[]
export function maskInspections<Value>(
  facts: Readonly<Record<string, Value>>,
  debuggerSnapshot: ReplayDebugSnapshot,
): Record<string, Value | string>
export function maskInspections(
  facts: readonly NodeTestFact[] | Readonly<Record<string, unknown>>,
  debuggerSnapshot: ReplayDebugSnapshot,
): NodeTestFact[] | Record<string, unknown>
export function maskInspections(
  facts: readonly NodeTestFact[] | Readonly<Record<string, unknown>>,
  debuggerSnapshot: ReplayDebugSnapshot,
): NodeTestFact[] | Record<string, unknown> {
  const masked = maskedStateOf(debuggerSnapshot)
  const state = {
    ...masked,
    hiding: hidingVariablesOf(masked.snapshot.variables),
  }
  if (isFactList(facts))
    return facts.map((fact) =>
      fact.mode === 'value'
        ? {
            ...fact,
            display: shownInspection(fact.display, fact.path, state),
          }
        : fact,
    )
  return Object.fromEntries(
    Object.entries(facts).map(([key, value]) => {
      const path = VALUE_KEY.exec(key)?.[1]
      return [
        key,
        path === undefined ? value : shownInspection(value, path, state),
      ]
    }),
  )
}
/** Says whether facts are a list, as a test keeps them. Called by {@link maskInspections}. @example isFactList([]) // => true */
const isFactList = (
  facts: readonly NodeTestFact[] | Readonly<Record<string, unknown>>,
): facts is readonly NodeTestFact[] => Array.isArray(facts)
