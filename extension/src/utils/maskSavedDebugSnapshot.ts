import { BASH_SHELL_SCOPE_NAME, REDACTION_MASK } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { boundedClassNameOf } from './boundedClassNameOf'
import { CheckedVariables, variableUnder } from './checkedVariables'
import { createSnapshotTextCut, type TextRule } from './formatMaskedBoundedText'
import { isPhpStop } from './isPhpStop'
import { isSecretName, type SecretNameTest } from './isSecretName'
import { isSecretPhpName } from './isSecretPhpName'
import { phpValueRule } from './phpValueRule'
import { plainPhpMemberName } from './plainPhpMemberName'
import {
  previewShowsCredentialShape,
  redactValuePreview,
} from './redactValuePreview'
import { saysNoValue } from './saysNoValue'
import { findSecretSiblingIndexes } from './secretShapes'
import { GETTER_VALUE } from './snapshotPaths'
import {
  isEnvironmentAliasName,
  withheldVariableValue,
} from './withheldVariableValue'

type SavedVariable = ReplayDebugSnapshot['variables'][number]

/**
 * Finds which variables a neighbour names as secret and the name of each variable's parent.
 * @param snapshot - A validated snapshot.
 * @param namesSecret - Which names hide the value beside them.
 * @returns The indices of the masked siblings and each child's parent name.
 */
function readSiblingContext(
  snapshot: ReplayDebugSnapshot,
  namesSecret: SecretNameTest,
): {
  maskedSiblings: Set<number>
  parentNames: Map<number, string>
} {
  const { variables } = snapshot
  const maskedSiblings = new Set<number>()
  const parentNames = new Map<number, string>()
  for (const variable of variables)
    for (const child of variable.children) parentNames.set(child, variable.name)
  // The siblings of one list are the variables of one scope or the children of one variable.
  const lists = [
    ...snapshot.frames.flatMap((frame) =>
      frame.scopes.map((scope) => scope.variables),
    ),
    ...variables.map((variable) => variable.children),
  ]
  for (const list of lists) {
    const siblings = list.flatMap((index) => variables[index] ?? [])
    // A list with a dangling index is not a list this rule can read.
    if (siblings.length !== list.length) continue
    // A member's name says to the rule what the program calls it: `name` for `['name']` and `name:private` of PHP.
    const named = siblings.map((sibling) => ({
      ...sibling,
      name: plainPhpMemberName(sibling.name),
    }))
    for (const position of findSecretSiblingIndexes(named, namesSecret))
      maskedSiblings.add(list[position]!)
  }
  return { maskedSiblings, parentNames }
}

/**
 * Gives a withheld variable its saved form: the withheld value with no children and no unavailable-children note.
 * @param variable - A saved variable that {@link withheldVariableValue} withholds.
 * @param withheldValue - The mask or the class name it reads instead.
 * @returns
 * - the same object when it already reads the withheld value with no children
 * - otherwise a copy with that value and no children
 * @example withheldFormOf({ name: 'sid', value: 'abc', children: [] }, '[masked]').value // => '[masked]'
 */
function withheldFormOf(
  variable: SavedVariable,
  withheldValue: string,
): SavedVariable {
  if (
    withheldValue === variable.value &&
    variable.children.length === 0 &&
    variable.unavailable === undefined
  )
    return variable
  const { unavailable: _unavailable, ...kept } = variable
  return { ...kept, value: withheldValue, children: [] }
}

/**
 * Gives a variable that is not withheld its saved preview: a parent (it has children, or children the capture could not read) keeps a preview that shows a credential shape only as its class name; any other preview is masked in place, and not cut yet: the run's own rules have not seen it ({@link maskedStateOf}).
 * @param variable - A saved variable that {@link withheldVariableValue} does not withhold.
 * @param namesSecret - Which names hide a value inside of the preview.
 * @returns
 * - the same object when its preview needs no masking
 * - otherwise a copy with the masked preview or the class name
 * @example maskedPreviewOf({ name: 'url', value: '/cb?code=x', children: [] }, isSecretName).value // => '/cb?code=[masked]'
 */
function maskedPreviewOf(
  variable: SavedVariable,
  namesSecret: SecretNameTest,
): SavedVariable {
  const isParent =
    variable.children.length > 0 || variable.unavailable !== undefined
  // Children that were masked or never read cannot vouch for the parent's own preview: its text stays only when it shows no credential shape.
  const value =
    isParent && previewShowsCredentialShape(variable.value, namesSecret)
      ? boundedClassNameOf(variable)
      : redactValuePreview(variable.value, namesSecret)
  return value === variable.value ? variable : { ...variable, value }
}

/** The folder a shell works in; in every other place `pwd` ends the name of a password. */
const WORKING_FOLDER_NAME = 'PWD'
/**
 * Finds the working folder among the variables of a paused Bash script, which its shell scope lists.
 *
 * Why it exists: Codebook reads `PWD` from the shell's own report and shows it live as any value, but by its name alone the saved state read `[masked]`, and so would an inspection of it.
 * Called by {@link decideVariables} and {@link maskedStateOf}.
 * @returns The variables' indices; none for a snapshot of another language.
 * @example workingFoldersOf(bashSnapshot).size // => 1
 */
function workingFoldersOf(snapshot: ReplayDebugSnapshot): ReadonlySet<number> {
  return new Set(
    snapshot.frames
      .flatMap(({ scopes }) => scopes)
      .filter(({ name }) => name === BASH_SHELL_SCOPE_NAME)
      .flatMap(({ variables }) => variables)
      .filter(
        (index) => snapshot.variables[index]?.name === WORKING_FOLDER_NAME,
      ),
  )
}

/**
 * Says what one variable is saved as when it is withheld: in a PHP stop only what is called secret, by the names PHP has of its own too, since a `previewData` or a class `Headers` is an ordinary one there; in every other the objects of a JavaScript runtime too.
 * Called by {@link decideVariables} for each variable.
 * @param snapshot - The snapshot that holds it.
 * @param isPhp - Whether the snapshot is of a PHP stop ({@link isPhpStop}).
 * @param variable - The variable, its parent's name and whether a neighbour calls it secret.
 * @returns The value to save, or `undefined` for a variable that is kept.
 * @example withheldIn(phpSnapshot, true, { variable: previewData, isMaskedSibling: false }) // => undefined
 */
function withheldIn(
  snapshot: ReplayDebugSnapshot,
  isPhp: boolean,
  {
    variable,
    parentName,
    isMaskedSibling,
  }: {
    variable: SavedVariable
    parentName: string | undefined
    isMaskedSibling: boolean
  },
): string | undefined {
  if (isPhp)
    return (isMaskedSibling ||
      isSecretPhpName(plainPhpMemberName(variable.name))) &&
      !saysNoValue(variable.value)
      ? REDACTION_MASK
      : undefined
  return withheldVariableValue(
    variable,
    parentName,
    isMaskedSibling,
    // The members an older snapshot saved under `env` say whether it is an alias of process.env.
    isEnvironmentAliasName(variable.name)
      ? variable.children.map((child) => snapshot.variables[child]?.name ?? '')
      : undefined,
  )
}

/**
 * Decides the saved form of every variable: a withheld variable keeps no children and a value that is the mask or its class name ({@link withheldFormOf}); every other variable keeps a masked preview ({@link maskedPreviewOf}).
 * @param snapshot - A validated snapshot.
 * @param workingFolders - The variables that no name hides ({@link workingFoldersOf}).
 * @returns The decided variable for each index (the original object when nothing about it changes) and the variables that are withheld.
 */
function decideVariables(
  snapshot: ReplayDebugSnapshot,
  workingFolders: ReadonlySet<number>,
): {
  decided: SavedVariable[]
  withheld: Set<number>
} {
  const isPhp = isPhpStop(snapshot)
  const namesSecret = isPhp ? isSecretPhpName : isSecretName
  const { maskedSiblings, parentNames } = readSiblingContext(
    snapshot,
    namesSecret,
  )
  const withheld = new Set<number>()
  const decided = snapshot.variables.map((variable, index): SavedVariable => {
    if (workingFolders.has(index)) return maskedPreviewOf(variable, namesSecret)
    const withheldValue = withheldIn(snapshot, isPhp, {
      variable,
      parentName: parentNames.get(index),
      isMaskedSibling: maskedSiblings.has(index),
    })
    if (withheldValue === undefined)
      return maskedPreviewOf(variable, namesSecret)
    withheld.add(index)
    return withheldFormOf(variable, withheldValue)
  })
  return { decided, withheld }
}

/**
 * Lists the variables an older snapshot saved below a variable that is now withheld, which the mask drops.
 * @param snapshot - A validated snapshot as it was saved.
 * @param withheld - The withheld variables ({@link decideVariables}).
 * @returns The indices of every descendant of a withheld variable.
 */
function droppedBelow(
  snapshot: ReplayDebugSnapshot,
  withheld: ReadonlySet<number>,
): Set<number> {
  const dropped = new Set<number>()
  const pending = [...withheld].flatMap(
    (index) => snapshot.variables[index]?.children ?? [],
  )
  for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
    if (dropped.has(index)) continue
    dropped.add(index)
    pending.push(...(snapshot.variables[index]?.children ?? []))
  }
  return dropped
}

/** A snapshot whose variables are judged by name, neighbour and shape, with none left below a withheld one. */
type JudgedState = {
  snapshot: ReplayDebugSnapshot
  /** Each variable's text as it was saved. */
  savedValues: readonly string[]
  /** The variables that are masked for where they stand. */
  hiddenPlaces: ReadonlySet<number>
}
/**
 * Judges every variable of a snapshot and drops what was saved below a withheld one.
 * Called by {@link maskedStateOf}, which goes on with the rules of the run.
 * @param snapshot - A validated debugger snapshot.
 * @returns The state; its texts are neither cut nor seen by the run's own rules yet.
 * @example judgedStateOf(snapshotWithCookieRecord).hiddenPlaces // => Set { 1 }
 */
function judgedStateOf(snapshot: ReplayDebugSnapshot): JudgedState {
  const workingFolders = workingFoldersOf(snapshot)
  const { decided, withheld } = decideVariables(snapshot, workingFolders)
  const dropped = droppedBelow(snapshot, withheld)
  // The kept variables keep their order, so every child still comes after its parent.
  const kept = [...decided.keys()].filter((index) => !dropped.has(index))
  const renumbered = new Map(kept.map((index, position) => [index, position]))
  const renumber = (indices: readonly number[]): number[] =>
    indices.flatMap((index) => renumbered.get(index) ?? [])
  const hiddenPlaces = new Set(
    renumber(
      kept.filter(
        (index) =>
          withheld.has(index) ||
          // A recording from before the mask knew the working folder holds it masked, though no password stood there.
          (snapshot.variables[index]?.value === REDACTION_MASK &&
            !workingFolders.has(index)),
      ),
    ),
  )
  const savedValues = kept.map((index) => snapshot.variables[index]!.value)
  // Nothing was dropped, so every index stands as it stood.
  if (dropped.size === 0)
    return {
      snapshot: { ...snapshot, variables: decided },
      savedValues,
      hiddenPlaces,
    }
  const renumberedSnapshot = {
    ...snapshot,
    frames: snapshot.frames.map((frame) => ({
      ...frame,
      scopes: frame.scopes.map((scope) => ({
        ...scope,
        variables: renumber(scope.variables),
      })),
    })),
    variables: kept.map((index) => ({
      ...decided[index]!,
      children: renumber(decided[index]!.children),
    })),
  }
  return { snapshot: renumberedSnapshot, savedValues, hiddenPlaces }
}

/**
 * Gives the row of a variable: the debugger wrote its preview from the program's values, so the text can spell what is hidden below, also where nothing in it looks like a secret (a preview that is cut off before the `key` that names one).
 * Called by {@link maskedStateOf} for each variable.
 * @param checked - The variables after every rule.
 * @param index - The variable.
 * @param savedValue - Its text as it was saved, after the run's rule.
 * @returns Its value where that shows no more than its members do; else the name of its class, where the preview showed a credential, or a text made of the members ({@link CheckedVariables.textOf}).
 * @example rowOf(checked, 0, "{value: 'opaque-runtime-7', …}") // => "{value: [masked], key: 'session'}"
 */
function rowOf(
  checked: CheckedVariables,
  index: number,
  savedValue: string,
): string {
  const variable = checked.all[index]!
  const { value, type } = variable
  // A getter that was not opened and the size of a Bash array show nothing of a member, and a mask nothing at all.
  if (value === GETTER_VALUE || value === REDACTION_MASK || type === 'array')
    return value
  // A row that an earlier pass wrote stays as it is.
  if (
    checked.canSpellHidden(index, savedValue) &&
    checked.textOf(index, savedValue) === savedValue
  )
    return savedValue
  return value === boundedClassNameOf(variable)
    ? value
    : checked.textOf(index, value)
}

/** The rule of a snapshot that is read: the run that knew its own secrets has ended. */
const NO_MORE_TO_HIDE: TextRule = (text) => text

/**
 * Applies the redaction contract again to a debugger snapshot a history saved, so a study saved before the shape rules (0.2.73.1 and earlier) no longer serves a cookie, session or credential value.
 * Why: the capture masks what it saves, but a history on disk keeps what its version saved; the replay debug session, the chat's detail resources and the rehydration all call this after the history's integrity check and before they serialise, page or show it. The recorded source text (`frame.source.text`, checked by its SHA-256) is never touched.
 *
 * Per variable: a secret-named variable, the `value` beside a secret `name` or `key`, and the element after a secret header name in a flat header array read {@link REDACTION_MASK} with no children; an instance of a cookie or header store, a socket or a response, `process.env` and `previewData` keep only their class name, but not in a PHP stop, where these names mean nothing; every other preview is masked by {@link redactValuePreview}, and a parent keeps a preview that shows a credential shape only as its class name, and none that a hidden member stands below: that one reads by its masked members. The variables an older snapshot saved below a withheld variable are removed and the indices renumbered.
 * @param snapshot - A validated debugger snapshot.
 * @param rule - The rule of a run that is still known: its typed secrets, environment values or private folders ({@link maskedStateOf}).
 * @returns The same object when nothing needs masking; otherwise a copy that passes the snapshot schema.
 * @example
 * maskSavedDebugSnapshot(snapshotWithCookieRecord).variables[1]?.value // => '[masked]'
 */
export const maskSavedDebugSnapshot = (
  snapshot: ReplayDebugSnapshot,
  rule?: TextRule,
): ReplayDebugSnapshot => maskedStateOf(snapshot, rule).snapshot
/**
 * Masks a debugger snapshot in the one order that leaves no half of a secret: names, neighbours and shapes are judged on the program's own names; the run's rule then sees every text whole; objects that hold something hidden are written from their members; and only then a text is cut to what a snapshot may hold.
 * Called by {@link maskSavedDebugSnapshot}, and by whoever masks the inspections of a stop ({@link maskInspections}), which are held to the same places.
 * @param snapshot - A validated debugger snapshot.
 * @param runRule - The run's own rule for the variables, {@link NO_MORE_TO_HIDE} for a recording that is read.
 * @returns The masked snapshot (the same object when nothing changes); its variables before the cut; and the indices of those that are masked for where they stand: by their name, by a neighbour, or by their class, one that a recording holds masked already too. One that is masked for the shape of its own text does not count, since an inspection of it is judged by its shape as well.
 * @example maskedStateOf(snapshotWithCookieRecord).hiddenPlaces // => Set { 1 }
 */
export function maskedStateOf(
  snapshot: ReplayDebugSnapshot,
  runRule: TextRule = NO_MORE_TO_HIDE,
): {
  snapshot: ReplayDebugSnapshot
  checked: CheckedVariables
  hiddenPlaces: ReadonlySet<number>
} {
  // A number of PHP is hidden as a whole or not at all, here as it was live.
  const rule = isPhpStop(snapshot) ? phpValueRule(runRule) : runRule
  const judged = judgedStateOf(snapshot)
  const checked = CheckedVariables.of(judged.snapshot.variables, rule)
  const cut = createSnapshotTextCut(rule)
  const variables = checked.all.map((variable, index): SavedVariable => {
    const row = rowOf(checked, index, rule(judged.savedValues[index]!))
    // The rule sees a written row once more: what stands in two members can read as one secret beside each other.
    const shown =
      row === variable.value ? variable : { ...variable, value: rule(row) }
    return variableUnder(cut, shown)
  })
  const isSame =
    variables.length === snapshot.variables.length &&
    variables.every((variable, index) => variable === snapshot.variables[index])
  return {
    snapshot: isSame ? snapshot : { ...judged.snapshot, variables },
    checked,
    hiddenPlaces: judged.hiddenPlaces,
  }
}
