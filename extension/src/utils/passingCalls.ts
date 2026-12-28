import type { ScriptHolder, ScriptReference, ScriptWay } from './scriptSyntaxOf'

type WayIntoCall = Extract<ScriptWay, { to: 'call' }>

const REACT = /^(?:react|preact\/(?:hooks|compat))$/
const LODASH = /^(?:lodash|lodash-es|underscore|es-toolkit)(?:[./]|$)/
/**
 * The functions of libraries whose result does what their first argument does: who draws or calls the one draws or calls the other. Each with the modules it is known from.
 * One that is called twice, `connect(read)(Row)`, stands here with the brackets of its first call.
 */
const PASSING_CALLS: Readonly<Record<string, RegExp>> = {
  memo: REACT,
  forwardRef: REACT,
  useCallback: REACT,
  useEffectEvent: REACT,
  cache: /^react$/,
  unstable_cache: /^next\/cache$/,
  'connect()': /^react-redux$/,
  observer: /^mobx-react(?:-lite)?$/,
  'inject()': /^mobx-react$/,
  action: /^mobx$/,
  // Many styling libraries name it so, and a project often exports its own: whichever it is, the component comes back with a look.
  styled: /./,
  debounce: LODASH,
  throttle: LODASH,
  memoize: LODASH,
  once: LODASH,
}
/** The name libraries give a function that takes a component or a function and gives back the same with something around it: `withRouter(Row)`, `withStyles(styles)(Row)`. */
const COATING_NAME = /^with\p{Lu}/u

/** The name a called function has in its library, without what stands before a dot. Called by {@link isPassingLibraryCall}. @example libraryNameOf(calleeOf('React.memo(Row)')) // => 'memo' */
function libraryNameOf({ name, binding }: ScriptReference): string {
  const [first = '', ...members] = name.split('.')
  const isRenamed = binding?.kind === 'import' && /^[^*]/.test(binding.imported)
  if (members.length || !isRenamed || binding.imported === 'default')
    return members.at(-1) ?? first
  return first.replace(/^[^()]*/, binding.imported)
}

/**
 * Whether a call of a library gives back what it is given, only with something around it.
 *
 * Why: `const Late = memo(Row)` is still the Row, and `const stop = subscribe(load)` is not `load`; the code of a library is not read here, so only what is known of it counts.
 * A name nothing in the file binds counts as the known one, because some projects import such names by themselves.
 * Called by {@link NameFollower}, which reads the code of a function that belongs to the project.
 *
 * @param callee - What is called.
 * @param isOfPackage - Whether its import is known to lead out of the project.
 * @returns Whether its result stands for its first argument.
 * @example
 * isPassingLibraryCall(calleeOf('memo(Row)'), true)       // => true
 * isPassingLibraryCall(calleeOf('subscribe(load)'), true) // => false
 */
export function isPassingLibraryCall(
  callee: ScriptReference,
  isOfPackage: boolean,
): boolean {
  const { binding } = callee
  if (binding && binding.kind !== 'import') return false
  const name = libraryNameOf(callee)
  if (isOfPackage && COATING_NAME.test(name)) return true
  const modules = Object.hasOwn(PASSING_CALLS, name)
    ? PASSING_CALLS[name]
    : undefined
  return modules !== undefined && (!binding || modules.test(binding.specifier))
}

/**
 * Whether a value reaches the name it is kept under as itself: right there, or through calls that give back what they are given.
 * Called by {@link NameFollower} for what a name stands for, and by {@link createRunCheck} for the function a declaration is.
 * @param way - The way of the value.
 * @param holder - What keeps it.
 * @param isPassing - Whether a call gives back its first argument.
 * @returns False for a part of a value, for any other argument, and for one that a call does something else with.
 * @example isHandedThrough(wayOf('Row'), late, isPassing) // => true for `const Late = memo(Row)`
 */
export function isHandedThrough(
  way: ScriptWay | undefined,
  holder: ScriptHolder,
  isPassing: (callee: ScriptReference) => boolean,
): boolean {
  if (way?.as !== 'whole') return false
  if (way.to === 'name') return way.holder === holder
  const isGivenBack = way.to === 'call' && isGivenBackBy(way, isPassing)
  return isGivenBack && isHandedThrough(wayOfResult(way), holder, isPassing)
}
/** Whether a call gives back what goes this way into it. Called by {@link isHandedThrough} and {@link createRunCheck}. @example isGivenBackBy(wayOf('Row'), isPassing) // => true for `memo(Row)` */
export const isGivenBackBy = (
  { callee, index }: WayIntoCall,
  isPassing: (callee: ScriptReference) => boolean,
): boolean => index === 0 && callee !== undefined && isPassing(callee)
/** The way of what a call gives back; `styled(Row)({ … })` is called once more with what it looks like. Called by {@link isHandedThrough}. */
const wayOfResult = ({ callee, then }: WayIntoCall): ScriptWay | undefined =>
  then?.to === 'called' && callee && libraryNameOf(callee) === 'styled'
    ? then.then
    : then
