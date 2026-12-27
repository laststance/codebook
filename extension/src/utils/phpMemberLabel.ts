import type { PhpMemberName } from '../phpReaderSchemas'

import { decodePhpBytes } from './decodePhpBytes'
import { shownPhpNumber } from './shownPhpNumber'
import { writtenPhpName, writtenPhpText } from './writtenPhpText'

/** The digits of a whole number as PHP writes it. PHP keeps no such text as a key: it is a number, up to the size of one. */
const WHOLE_NUMBER = /^(?:0|-?[1-9]\d{0,18})$/
const INTEGER_BITS = 64

/** Tells whether the digits of a key are a number of PHP, one above JavaScript's exact ones. Called by {@link phpMemberLabel}. @example isPhpInteger('9223372036854775807') // => true */
const isPhpInteger = (digits: string): boolean =>
  WHOLE_NUMBER.test(digits) &&
  BigInt.asIntN(INTEGER_BITS, BigInt(digits)) === BigInt(digits)

/** A class name up to the file that PHP writes behind that of an anonymous one. */
const shortClassName = (className: string): string =>
  className.split('\0', 1)[0]!

/** Names a property by the exact name PHP keeps it under. Called by {@link phpMemberLabel}. @example propertyLabel('\0*\0total', 'App\\Cart', hide) // => { label: 'total:protected', plainName: 'total' } */
function propertyLabel(
  kept: string,
  className: string,
  hide: (text: string) => string,
): { label: string; plainName: string } {
  const isPublic = !kept.startsWith('\0')
  const nameStart = isPublic ? 0 : kept.lastIndexOf('\0') + 1
  const plainName = kept.slice(nameStart)
  const written = writtenPhpName(hide(plainName))
  if (isPublic) return { label: written, plainName }
  const owner = kept.slice(1, nameStart - 1)
  if (owner === '*') return { label: `${written}:protected`, plainName }
  const ownerName = shortClassName(owner)
  const isOwn = ownerName === shortClassName(className)
  return {
    label: isOwn
      ? `${written}:private`
      : `${written}:${hide(ownerName)}:private`,
    plainName,
  }
}

/**
 * Names a member of an array or an object as Codebook shows it, and as the rules for secrets read it.
 *
 * Why it exists: PHP keeps a property that is not public under a name with its class in it (`\0App\Base\0total`), and two classes of one object can each have a private one of the same name.
 * Called by {@link PhpValueReader} for each listed member and by {@link judgePhpMembers}.
 *
 * @param name - The member, as the reader names it.
 * @param className - The object's class; an array has none.
 * @param hide - Hides secrets, since a program can keep one as a key; it gets the name before PHP's quotes stand around it.
 * @returns
 * - `label`: `['tea']`, `[0]`, `total`, `total:protected`, `total:private`, `total:App\Base:private` for one of a parent class, `[key of 5,000 bytes]` for a key above the reader's bound
 * - `plainName`: the name without its class; absent when the reader sent none
 * @example phpMemberLabel({ kind: 'member', name: base64('\0*\0total') }, 'App\\Cart', (text) => text) // => { label: 'total:protected', plainName: 'total' }
 */
export function phpMemberLabel(
  name: PhpMemberName,
  className: string,
  hide: (text: string) => string,
): { label: string; plainName?: string } {
  if (name.kind === 'long-key')
    return { label: `[key of ${name.size.toLocaleString('en-US')} bytes]` }
  if (name.kind === 'index') {
    const plainName = String(name.index)
    return { label: `[${shownPhpNumber(plainName, hide)}]`, plainName }
  }
  const kept = decodePhpBytes(name.name)
  if (name.kind === 'key')
    return {
      label: `[${isPhpInteger(kept) ? shownPhpNumber(kept, hide) : writtenPhpText(hide(kept))}]`,
      plainName: kept,
    }
  return propertyLabel(kept, className, hide)
}
