import { SECRET_AUTOCOMPLETE_TOKENS } from '../constants'

import {
  endsInSecretWord,
  isSecretName,
  SECRET_FINAL_WORDS,
  SECRET_KEY_QUALIFIERS,
} from './isSecretName'
import { splitNameIntoWords } from './splitNameIntoWords'

/** What {@link classifySecretControl} reads of a control: the attributes the owned page reports, never its value. */
export type SecretControlAttributes = {
  /** The `type` of an `<input>`; empty for any other element. */
  type: string
  name: string
  id: string
  /** The raw `autocomplete` attribute: space-separated tokens. */
  autocomplete: string
}

/** Why a control reads as secret; `undefined` when it does not. */
type SecretControlReason =
  'type=password' | 'name' | 'id' | 'autocomplete' | undefined

/**
 * Tells whether a control reads as holding a secret, so a chat-supplied text is refused and a typed secret is asked of the learner.
 * Why: the chat must never carry a password, a one-time code or a card number; called by {@link prepareOperation} when it resolves an operation's control and again right before the input is sent.
 * @param attributes - The control's type, name, id and autocomplete.
 * @returns The reason the control reads as secret (`type=password`, `name`, `id` or `autocomplete`), or `undefined` when it does not.
 * @example
 * classifySecretControl({ type: 'password', name: '', id: '', autocomplete: '' }) // => 'type=password'
 * classifySecretControl({ type: 'text', name: 'accessToken', id: '', autocomplete: '' }) // => 'name'
 * classifySecretControl({ type: 'text', name: 'email', id: 'email', autocomplete: 'email' }) // => undefined
 */
export function classifySecretControl(
  attributes: SecretControlAttributes,
): SecretControlReason {
  return secretReasonOf(attributes, isSecretName, SECRET_AUTOCOMPLETE_TOKENS)
}

/**
 * Applies the rule of {@link classifySecretControl}. It uses only its parameters, because {@link secretControlExpression} also sends it into the owned page.
 * @param attributes - The control's type, name, id and autocomplete.
 * @param isSecret - {@link isSecretName}.
 * @param secretTokens - {@link SECRET_AUTOCOMPLETE_TOKENS}.
 * @returns The reason, or `undefined`.
 * @example secretReasonOf({ type: 'text', name: 'otp', id: '', autocomplete: 'one-time-code' }, isSecretName, SECRET_AUTOCOMPLETE_TOKENS) // => 'autocomplete'
 */
function secretReasonOf(
  attributes: SecretControlAttributes,
  isSecret: (name: string) => boolean,
  secretTokens: ReadonlySet<string>,
): SecretControlReason {
  if (attributes.type === 'password') return 'type=password'
  if (attributes.name && isSecret(attributes.name)) return 'name'
  if (attributes.id && isSecret(attributes.id)) return 'id'
  // A token list: `section-a current-password` still names a password.
  const tokens = attributes.autocomplete.toLowerCase().split(/\s+/)
  if (tokens.some((token) => secretTokens.has(token))) return 'autocomplete'
  return undefined
}

/**
 * Writes {@link classifySecretControl} as a JavaScript expression, so that code inside the owned page can ask the one rule before it reads what a control holds.
 * Why it exists: a condition's comparison is made in the page, and a secret must not leave it, not even as the answer of a comparison. Called by {@link configuredDomExpression}.
 * @returns An expression whose value is the function, built from the rule's own functions and words.
 * @example `(${secretControlExpression()})({ type: 'text', name: 'otp', id: '', autocomplete: 'one-time-code' })` // evaluates to 'autocomplete' in the page
 */
export function secretControlExpression(): string {
  const setOf = (words: ReadonlySet<string>): string =>
    `new Set(${JSON.stringify([...words])})`
  return `((finalWords, keyQualifiers, secretTokens) => {
  const isSecret = (name) => (${endsInSecretWord.toString()})((${splitNameIntoWords.toString()})(name), finalWords, keyQualifiers)
  return (attributes) => (${secretReasonOf.toString()})(attributes, isSecret, secretTokens)
})(${[SECRET_FINAL_WORDS, SECRET_KEY_QUALIFIERS, SECRET_AUTOCOMPLETE_TOKENS].map(setOf).join(',')})`
}
