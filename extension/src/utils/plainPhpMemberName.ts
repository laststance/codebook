/** What Codebook writes behind the name of a PHP property that is not public: `:protected`, `:private`, or the parent class it is private to before that. */
const VISIBILITY = /:(?:protected|(?:[\w\\\u0080-\uffff]+:)?private)$/
/** The key of a PHP array as a member is named: `['title']`, with double quotes where it holds a control character. */
const TEXT_KEY = /^\[(['"])(.*)\1\]$/s

/**
 * Gives the name a PHP program itself uses for a member of a recorded snapshot.
 *
 * Why it exists: a recorded member reads `password:private` or `['password']`; a rule about names, and a path a chat writes, know it as `password`.
 * Called by {@link maskSavedDebugSnapshot} before a name is judged, and by the paths of a figure ({@link waysTo}).
 * @param name - The name of a recorded variable, of any language.
 * @returns The plain name; every name of another form as it is.
 * @example plainPhpMemberName('total:App\\Base:private') // => 'total'
 * @example plainPhpMemberName("['title']") // => 'title'
 */
export function plainPhpMemberName(name: string): string {
  return TEXT_KEY.exec(name)?.[2] ?? name.replace(VISIBILITY, '')
}
