/** The words that name a secret when a name ends with them. */
const SECRET_NOUNS: ReadonlySet<string> = new Set([
  'secret',
  'secrets',
  'credential',
  'credentials',
])
/** A shell file named for an environment (`env.sh`, `prod.env.sh`, `env.prod.sh`), which sets what an `.env` file does. */
const ENVIRONMENT_SHELL_FILE = /(?:^|\.)env(?:\.[^/]*)?\.(?:sh|bash)$/i
/** An environment file of direnv without its dot, and the names OpenSSH gives a private key, whatever stands after them. */
const ENVIRONMENT_OR_KEY_FILE =
  /^(?:envrc(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-]|$))/i

/** What every name below holds somewhere. A path without it needs no taking apart, which a list of a million names would wait seconds for. */
const PART_OF_A_SECRET_NAME = /secret|credential|private|env|id_/i

/**
 * Tells whether a file or one of its folders is named for the secrets it holds, in the ways the languages of a Wiki write names.
 *
 * Why: {@link sourceExclusion} knows `api-secrets.ts` by its separators; an app in Swift, Kotlin or Java keeps its keys in `AppSecrets.swift`, and the Finder calls a copy `Secrets 2.swift`. The last word decides, so `SecretsManager.swift` and `CredentialFields.kt`, which only handle secrets, stay readable.
 * Called by {@link sourceExclusion} for every file but those of the languages that it judges by their separators alone; the bundled renderer has the same rules (`isNamedForSecrets`), which a test compares.
 *
 * @param path - Project-relative path with `/` separators.
 * @returns `true` for a name that can hold secrets.
 * @example
 * isNamedForSecrets('App/AppSecrets.swift')     // => true
 * isNamedForSecrets('App/Secrets (1).swift')    // => true
 * isNamedForSecrets('App/SecretsManager.swift') // => false
 */
export function isNamedForSecrets(path: string): boolean {
  if (!PART_OF_A_SECRET_NAME.test(path)) return false
  const segments = path.split('/')
  const name = segments.at(-1) ?? ''
  return (
    ENVIRONMENT_SHELL_FILE.test(name) ||
    ENVIRONMENT_OR_KEY_FILE.test(name) ||
    segments.some((segment) => segment.split('.').some(endsWithSecretNoun))
  )
}

/** Tells whether the last word of a name part is one of {@link SECRET_NOUNS} or `private key`; digits, signs and the Finder's `copy` after it do not count. Called by {@link isNamedForSecrets}. @example endsWithSecretNoun('awsCredentials2') // => true */
function endsWithSecretNoun(part: string): boolean {
  const words = part
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word !== '' && word !== 'copy')
  const last = words.at(-1) ?? ''
  return (
    SECRET_NOUNS.has(last) ||
    last === 'privatekey' ||
    (last === 'key' && words.at(-2) === 'private')
  )
}
