import { REDACTION_MASK } from '../constants'

import { secretStartBoundary } from './secretStartBoundary'

/** Private-key PEM blocks, whole; an unterminated block is masked to the end of the text. Public keys and certificates are not secrets and stay. The label words are bounded so a crafted run of labels cannot backtrack quadratically. */
const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z0-9 ]{0,40}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z0-9 ]{0,40}-----|$)/g

/** A slash as text or as JSON writes it: `json_encode` of PHP writes `\/`, and JSON inside JSON doubles the backslash. A regular-expression source; {@link createOutputRedactor} waits for the same URLs. */
export const JSON_OR_PLAIN_SLASH = String.raw`\\*\/`

/** A URL's userinfo password: `scheme://user:password@host`; the user name stays. */
const URL_USERINFO_PASSWORD = new RegExp(
  `(${secretStartBoundary('[a-z0-9+.-]')}[a-z][a-z0-9+.-]*:(?:${JSON_OR_PLAIN_SLASH}){2}[^\\s:/?#@]*:)[^\\s/?#]*(@)`,
  'gi',
)

/** Three base64url segments, the first two starting `eyJ` (a JSON header and payload). */
const JSON_WEB_TOKEN = new RegExp(
  `${secretStartBoundary('[A-Za-z0-9_-]')}eyJ[A-Za-z0-9_-]{5,}\\.eyJ[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]*`,
  'g',
)

/** `Bearer <token>`; the word stays. A token of fewer than 8 characters is not taken for one. */
const BEARER_TOKEN = new RegExp(
  `(${secretStartBoundary('\\w')}Bearer[ \\t]+)(?:[A-Za-z0-9._~+=-]|${JSON_OR_PLAIN_SLASH}){8,}`,
  'gi',
)

/** The left boundary of a provider key: no letter or digit right before it, or the end of a terminal escape sequence ({@link secretStartBoundary}). */
const KEY_START = secretStartBoundary('[A-Za-z0-9]')

/** Provider keys by prefix: OpenAI-style `sk-`, Stripe `sk_`/`rk_` live and test keys, GitHub `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` and `github_pat_`, Slack `xox?-`, Google `AIza`, npm `npm_`, AWS access and session keys `AKIA`/`ASIA`. */
const PREFIXED_KEYS = [
  `${KEY_START}sk-[A-Za-z0-9_-]{16,}`,
  `${KEY_START}[sr]k_(?:live|test)_[A-Za-z0-9]{16,}`,
  `${KEY_START}gh[pousr]_[A-Za-z0-9]{20,}`,
  `${KEY_START}github_pat_[A-Za-z0-9_]{20,}`,
  `${KEY_START}xox[abprs]-[A-Za-z0-9-]{10,}`,
  `${KEY_START}AIza[0-9A-Za-z_-]{35}`,
  `${KEY_START}npm_[A-Za-z0-9]{36}`,
  `${secretStartBoundary('[A-Z0-9]')}A(?:KI|SI)A[0-9A-Z]{16}(?![A-Z0-9])`,
].map((source) => new RegExp(source, 'g'))

/** Every known shape of a secret with what replaces it. The first group of a pattern is what stays before the mask, the second what stays behind it; a pattern without groups is hidden whole. Read by {@link knownSecretRangesOf} too, so both hide the same. */
export const KNOWN_SECRET_SHAPES: readonly {
  pattern: RegExp
  replacement: string
}[] = [
  { pattern: PRIVATE_KEY_BLOCK, replacement: REDACTION_MASK },
  { pattern: URL_USERINFO_PASSWORD, replacement: `$1${REDACTION_MASK}$2` },
  { pattern: JSON_WEB_TOKEN, replacement: REDACTION_MASK },
  { pattern: BEARER_TOKEN, replacement: `$1${REDACTION_MASK}` },
  ...PREFIXED_KEYS.map((pattern) => ({ pattern, replacement: REDACTION_MASK })),
]

/**
 * Replaces secret-looking values in text with {@link REDACTION_MASK}: URL userinfo passwords, JWTs, Bearer tokens, the provider keys of {@link PREFIXED_KEYS}, and private-key PEM blocks; a value right after a terminal escape sequence (a color code) counts as starting a word ({@link secretStartBoundary}), and the sequence itself stays.
 * Why: the redaction contract keeps credentials out of chat, history and logs; called by {@link createOutputRedactor}, {@link redactInspectedValue}, {@link sanitizeCause} and {@link formatCodebookDiagnostic}. It detects these shapes only, never a secret in plain text.
 * @param text - Any captured text.
 * @returns The text with every match replaced; unchanged when nothing matches.
 * @example
 * redactSecretText('smtps://mailer:pw@smtp:465') // => 'smtps://mailer:[masked]@smtp:465'
 * redactSecretText('mysql:\\/\\/root:pw@db') // => 'mysql:\\/\\/root:[masked]@db'
 * redactSecretText('Authorization: Bearer abcdefgh12345') // => 'Authorization: Bearer [masked]'
 * redactSecretText('token: \u001b[32mghp_' + 'x'.repeat(24) + '\u001b[0m') // => 'token: \u001b[32m[masked]\u001b[0m'
 */
export function redactSecretText(text: string): string {
  let redacted = text
  for (const { pattern, replacement } of KNOWN_SECRET_SHAPES)
    redacted = redacted.replace(pattern, replacement)
  return redacted
}
