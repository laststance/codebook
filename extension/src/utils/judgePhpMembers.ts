import type {
  PhpMemberName,
  PhpNamingTexts,
  PhpPathStep,
  PhpValue,
} from '../phpReaderSchemas'

import { decodePhpBytes } from './decodePhpBytes'
import { isSecretPhpName } from './isSecretPhpName'
import { phpMemberLabel } from './phpMemberLabel'
import { findSecretSiblingIndexes } from './secretShapes'

/** A member as the rules for siblings read one: its plain name, and its text in quotes. */
type Sibling = { name: string; value: string }

/** The text of a member in quotes, which the rules for siblings expect; an empty value for every other kind. Called by {@link judgePhpMembers}. */
const quoted = (bytes: string | undefined): string =>
  bytes === undefined ? '' : JSON.stringify(decodePhpBytes(bytes))

/** The texts beside a member as the rules for siblings read them, which know the names of every language; one that only PHP calls secret stands as `password`. Called by {@link judgePhpMembers}. */
const namesBeside = ({ names = [] }: PhpNamingTexts): Sibling[] =>
  names.map((bytes) => ({
    name: 'name',
    value: isSecretPhpName(decodePhpBytes(bytes))
      ? JSON.stringify('password')
      : quoted(bytes),
  }))

/** Tells whether the element at an odd place of a list follows the name of a credential header (`['Cookie', 'sid=…']`), wherever the shown part of the list begins. Called by {@link judgePhpMembers}. */
function followsHeaderName(
  previous: Sibling | undefined,
  { name, value }: Sibling,
): boolean {
  const index = Number(name)
  return (
    index % 2 === 1 &&
    previous?.name === String(index - 1) &&
    findSecretSiblingIndexes(
      [
        { name: '0', value: previous.value },
        { name: '1', value },
      ],
      isSecretPhpName,
    ).has(1)
  )
}

/** Tells whether one member is secret. Called by {@link judgePhpMembers}. @param beside - What the container says besides its members. @param previous - The element before it. */
function isSecretMember(
  { name, sibling }: { name: PhpMemberName; sibling: Sibling },
  beside: readonly Sibling[],
  previous: Sibling | undefined,
): boolean {
  return (
    name.kind === 'long-key' ||
    isSecretPhpName(sibling.name) ||
    findSecretSiblingIndexes([...beside, sibling]).has(beside.length) ||
    (name.kind === 'index' && followsHeaderName(previous, sibling))
  )
}

/**
 * Tells which members of one array or object are secret: by their own names, and by the texts that stand beside them.
 *
 * Why it exists: `['name' => 'password', 'value' => 'x']` and `['Cookie', 'sid=x']` keep a secret under a plain name, and only the texts beside it say so. They come with every answer of the reader, so the page that is shown never decides what is hidden.
 * Called by {@link PhpValueReader} for each list it shows, the variables of a function among them, and by {@link isSecretPhpPath}.
 *
 * @param container - The members in PHP's order, and the texts of their container that can name one a secret.
 * @returns The places of the members to mask. One whose name is too long to be sent cannot be judged, so it is among them.
 * @example judgePhpMembers({ members: [{ name: { kind: 'key', name: base64('value') }, value }], naming: { names: [base64('password')] } }) // => Set { 0 }
 */
export function judgePhpMembers({
  members,
  naming,
}: {
  members: ReadonlyArray<{ name: PhpMemberName; value: PhpValue }>
  naming: PhpNamingTexts
}): ReadonlySet<number> {
  const judged = new Set<number>()
  const beside = namesBeside(naming)
  const [first] = members
  let previous: Sibling | undefined =
    first?.name.kind === 'index'
      ? { name: String(first.name.index - 1), value: quoted(naming.before) }
      : undefined
  for (const [place, { name, value }] of members.entries()) {
    const sibling = {
      name: phpMemberLabel(name, '', (text) => text).plainName ?? '',
      value: quoted(value.kind === 'string' ? value.bytes : undefined),
    }
    if (isSecretMember({ name, sibling }, beside, previous)) judged.add(place)
    previous = sibling
  }
  return judged
}

/** The member a step of a path reads, as {@link judgePhpMembers} takes one. Called by {@link isSecretPhpPath}. */
function memberNameOf(step: PhpPathStep): PhpMemberName {
  if (step.kind === 'index') return step
  return {
    kind: step.kind === 'property' || step.kind === 'member' ? 'member' : 'key',
    name: step.name,
  }
}

/**
 * Tells whether what a path names is secret: one of its steps has a secret name, or a text beside a step names it one.
 *
 * Why it exists: `$record['value']['raw']` shows nothing of the `password` that stands two arrays above it.
 * Called by {@link PhpValueReader} for each declared path that has a value.
 *
 * @param path - All steps, the variable first.
 * @param naming - For each step the texts of the container it reads from; for the variable those of the paused function.
 * @returns `true` also when a container's texts are missing: such a path cannot be judged.
 * @example isSecretPhpPath(phpPathSteps("$record['value']"), [{}, { names: [base64('password')] }]) // => true
 */
export function isSecretPhpPath(
  path: readonly PhpPathStep[],
  naming: readonly PhpNamingTexts[],
): boolean {
  return path.some((step, place) => {
    const beside = naming[place]
    return (
      beside === undefined ||
      judgePhpMembers({
        members: [{ name: memberNameOf(step), value: { kind: 'null' } }],
        naming: beside,
      }).size > 0
    )
  })
}
