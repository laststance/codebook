import { escapeRustText } from './formatRustTextForChat'

/** The HTML text escapes a page or server may echo a value with; `&` first so the other entities keep their own ampersand. */
const HTML_ESCAPES: ReadonlyArray<readonly [string, string]> = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]

/** Matches a lone UTF-16 surrogate (a high one not followed by a low one, or a low one not preceded by a high one); the compiler's library lacks `String.prototype.isWellFormed`. */
const LONE_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

/**
 * Adds to a set of learner secrets the encoded forms a page, URL or server may carry them in.
 *
 * Why it exists: a GET form submit puts the typed value percent-encoded in the page URL and location facts, and a server or page may echo it HTML-escaped; an exact match of the raw value would miss both (ENG-4). A Rust run's output tail and captured values reach the chat with backslashes and control characters written as Rust escapes them ({@link escapeRustText}), so that form is added too. Called by {@link maskLearnerSecretText} and {@link maskLearnerSecretData} before they mask.
 * @param secrets - The learner's raw secrets.
 * @param includeJsonEscapes - Also add the JSON-string-escaped forms of the raw and the Rust-escaped secret, for text that is serialized JSON.
 * @returns A set of the raw secrets and every form that differs from its raw secret; empty strings are dropped.
 * @example
 * [...expandLearnerSecretForms(new Set(['a b&c']), false)] // => ['a b&c', 'a%20b%26c', 'a+b%26c', 'a b&amp;c']
 * [...expandLearnerSecretForms(new Set(['p\\w']), false)] // => ['p\\w', 'p%5Cw', 'p\\\\w']
 */
export function expandLearnerSecretForms(
  secrets: ReadonlySet<string>,
  includeJsonEscapes: boolean,
): Set<string> {
  const forms = new Set<string>()
  for (const secret of secrets) {
    if (secret.length === 0) continue
    forms.add(secret)
    let html = secret
    for (const [raw, escaped] of HTML_ESCAPES)
      html = html.split(raw).join(escaped)
    // A lone surrogate cannot be percent-encoded (encodeURIComponent throws), so a secret that is not well-formed keeps only its other forms.
    const urlForms = !LONE_SURROGATE.test(secret)
      ? [
          encodeURIComponent(secret),
          new URLSearchParams({ s: secret }).toString().slice(2),
        ]
      : []
    // A Rust run's output line or value reads with its backslashes and control characters escaped as Rust writes them.
    const rustEscaped = escapeRustText(secret)
    const candidates = [
      ...urlForms,
      html,
      rustEscaped,
      ...(includeJsonEscapes
        ? [
            JSON.stringify(secret).slice(1, -1),
            JSON.stringify(rustEscaped).slice(1, -1),
          ]
        : []),
    ]
    // A form equal to the raw secret adds nothing.
    for (const form of candidates) if (form !== secret) forms.add(form)
  }
  return forms
}
