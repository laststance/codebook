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
 * Spells a secret as the URL parser does inside a request path: a space, a non-ASCII character and `"`, `#`, `<`, `>`, `?`, `^`, `` ` ``, `{`, `}` are percent-encoded, while `@`, `&` and `+` stay as they are.
 * @param secret - A well-formed learner secret.
 * @returns The path form; `undefined` when the parser shortened it (a `.` or `..` segment it removed), since such a remainder would mask unrelated text.
 * @example pathFormOf('Tokyo @ night') // => 'Tokyo%20@%20night'
 */
function pathFormOf(secret: string): string | undefined {
  const url = new URL('http://path.invalid/')
  url.pathname = `/${secret}`
  const form = url.pathname.slice(1)
  return form.length < secret.length ? undefined : form
}

/**
 * Adds to a set of learner secrets the encoded forms a page, URL or server may carry them in.
 *
 * Why it exists: a GET form submit puts the typed value percent-encoded in the page URL and location facts, a page that puts it into a request path sends it in the URL parser's path encoding, and a server or page may echo it HTML-escaped; an exact match of the raw value would miss each of them (ENG-4). Called by {@link maskLearnerSecretText} and {@link maskLearnerSecretData} before they mask.
 * @param secrets - The learner's raw secrets.
 * @param includeJsonEscapes - Also add the JSON-string-escaped form, for text that is serialized JSON.
 * @returns A set of the raw secrets and every form that differs from its raw secret; empty strings are dropped.
 * @example
 * [...expandLearnerSecretForms(new Set(['a b&c']), false)] // => ['a b&c', 'a%20b%26c', 'a+b%26c', 'a%20b&c', 'a b&amp;c']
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
          pathFormOf(secret),
        ]
      : []
    const candidates = [
      ...urlForms,
      html,
      ...(includeJsonEscapes ? [JSON.stringify(secret).slice(1, -1)] : []),
    ]
    // A form equal to the raw secret adds nothing, and a path form the parser shortened is left out.
    for (const form of candidates)
      if (form !== undefined && form !== secret) forms.add(form)
  }
  return forms
}
