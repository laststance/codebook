import {
  BASH_VALUE_MAX_CHARS,
  BASH_VALUE_NOT_SHOWN_START,
  PHP_COMPUTED_NOT_READ,
  PHP_HOOK_NOT_RUN,
  REDACTION_MASK,
} from '../constants'
import type { ShownPhpVariable } from '../phpDebugTypes'
import type { PhpValue } from '../phpReaderSchemas'
import type { PhpRunMask } from '../phpTestRuntimeTypes'

import { decodePhpBytes } from './decodePhpBytes'
import { isSecretPhpName } from './isSecretPhpName'
import { saysNoValue } from './saysNoValue'
import { shownPhpNumber } from './shownPhpNumber'
import { writtenPhpText } from './writtenPhpText'
import { writtenWithoutCredentials } from './writtenWithoutCredentials'

type Hide = PhpRunMask['hide']
type Shown = Pick<ShownPhpVariable, 'value' | 'type'>
type ValueOf<Kind extends PhpValue['kind']> = Extract<PhpValue, { kind: Kind }>

/** A text as PHP writes it, or its size when it is too long to be shown whole, since a part could hold half a secret. Called by {@link describedValue}. */
function describedText({ size, bytes }: ValueOf<'string'>, hide: Hide): Shown {
  const written =
    bytes === undefined
      ? undefined
      : writtenWithoutCredentials(
          hide(decodePhpBytes(bytes)),
          writtenPhpText,
          isSecretPhpName,
        )
  return {
    value:
      written !== undefined && written.length <= BASH_VALUE_MAX_CHARS
        ? written
        : `${BASH_VALUE_NOT_SHOWN_START}${size.toLocaleString('en-US')} bytes]`,
    type: 'string',
  }
}

/** An object by its class. Called by {@link describedValue}. */
function describedObject(
  { className, isLazy }: ValueOf<'object'>,
  hide: Hide,
): Shown {
  const type = hide(decodePhpBytes(className))
  return { value: isLazy ? `${type} [lazy, not initialized]` : type, type }
}

/** Gives a value and its type as PHP writes them. Called by {@link shownPhpValue}. */
function describedValue(value: PhpValue, hide: Hide): Shown {
  switch (value.kind) {
    case 'string':
      return describedText(value, hide)
    case 'object':
      return describedObject(value, hide)
    case 'array':
      return { value: `array(${value.count})`, type: 'array' }
    case 'enum': {
      const type = hide(decodePhpBytes(value.className))
      return { value: `${type}::${hide(value.caseName)}`, type }
    }
    case 'int':
    case 'float':
      return { value: shownPhpNumber(value.text, hide), type: value.kind }
    case 'withheld':
      return { value: REDACTION_MASK, type: hide(decodePhpBytes(value.type)) }
    default:
      return describedPlain(value)
  }
}

/** The same for a value that holds nothing a secret could be. Called by {@link describedValue}. */
function describedPlain(
  value: Exclude<
    PhpValue,
    {
      kind:
        'string' | 'object' | 'array' | 'enum' | 'int' | 'float' | 'withheld'
    }
  >,
): Shown {
  switch (value.kind) {
    case 'bool':
      return { value: String(value.value), type: 'bool' }
    case 'resource':
      return { value: value.type, type: 'resource' }
    case 'property-hook':
      return { value: PHP_HOOK_NOT_RUN, type: 'property hook' }
    case 'computed':
      return { value: PHP_COMPUTED_NOT_READ, type: 'computed' }
    default:
      return { value: value.kind, type: value.kind }
  }
}

/** Tells whether a value has members Codebook can list, by what it is and never by its shown text: a class can be named as a secret is. Called by {@link shownPhpValue}. */
function hasMembers(value: PhpValue): boolean {
  if (value.kind === 'array') return value.count > 0
  return value.kind === 'object' && !value.isLazy
}

/**
 * Gives a value the text Codebook shows for it, the same in the editor, the chat and the replay.
 * Called by {@link PhpValueReader} for each value that no name beside it calls secret.
 * @param name - The name it is shown under.
 * @param value - What the reader sent.
 * @param context - `mask` hides the secrets of the run; `open` lists the members from one on.
 * @returns The variable; without `open` for a value that has no members, or none that can be looked at.
 * @example shownPhpValue('$sum', { kind: 'int', text: '480' }, context) // => { name: '$sum', value: '480', type: 'int' }
 */
export function shownPhpValue(
  name: string,
  value: PhpValue,
  {
    mask,
    open,
  }: { mask: PhpRunMask; open(offset: number): Promise<ShownPhpVariable[]> },
): ShownPhpVariable {
  return {
    name,
    ...describedValue(value, (text) => mask.hide(text)),
    ...(hasMembers(value) ? { open: () => open(0) } : {}),
  }
}

/**
 * Stands for a value that a name calls secret: nothing of it is told but its type, and that it is missing where nothing stands there ({@link saysNoValue}).
 * Called by {@link PhpValueReader} for each such value.
 * @example maskedPhpValue('$token', { kind: 'string', size: 7 }, mask) // => { name: '$token', value: '[masked]', type: 'string' }
 */
export function maskedPhpValue(
  name: string,
  value: PhpValue,
  mask: PhpRunMask,
): ShownPhpVariable {
  const shown = describedValue(value, (text) => mask.hide(text))
  return {
    name,
    ...shown,
    ...(saysNoValue(shown.value) ? {} : { value: REDACTION_MASK }),
  }
}
