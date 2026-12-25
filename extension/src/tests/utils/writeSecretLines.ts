import { seededRandom } from './seededRandom'

/** A source of one language whose values a test can tell apart. */
type SecretSource = {
  path: string
  lines: string[]
  /** The values that stand on a line with a name of a secret, or in what begins on one; each a word that stands nowhere else. */
  secretValues: string[]
  /** The lines of statements without a name of a secret. */
  plainLines: string[]
}

/** What a statement is written with. */
type Pen = {
  /** A name of a secret as the language writes one. */
  name(): string
  /** A key in quotes that names a secret. */
  key(): string
  /** A literal of the language: a text or a number. */
  value(): string
  /** A word that is a value of its own. */
  word(): string
  /** A number that is a value of its own. */
  number(): string
  /** A text or a number as a comment can hold it. */
  short(): string
  /** A text that runs over several lines, for a statement that ends with it. */
  long(): string
}
type Statement = (pen: Pen) => string

/** How a language writes names, texts and statements. */
type Language = {
  path: string
  names: readonly string[]
  keys: readonly string[]
  /** The forms of a text on one line around a word that is a value. */
  texts: readonly ((word: string) => string)[]
  /** Those over several lines. */
  longTexts?: readonly ((word: string) => string)[]
  /** Statements that name a secret. */
  naming: readonly Statement[]
  /** Statements that name none. */
  plain: readonly Statement[]
}

const DOUBLE_QUOTED = [
  (word: string): string => `"${word}"`,
  (word: string): string => `"it's ${word}"`,
  (word: string): string => `"a \\" ${word} // # ("`,
]
const SINGLE_QUOTED = [
  (word: string): string => `'${word}'`,
  (word: string): string => `'say "${word}" {'`,
  (word: string): string => `'it\\'s ${word}'`,
]
const CAMEL_NAMES = ['token', 'password', 'apiKey', 'sessionId', 'user.token']
const SNAKE_NAMES = ['token', 'password', 'api_key', 'session_id']
const UPPER_NAMES = ['TOKEN', 'DB_PASSWORD', 'API_KEY', 'SESSION_SECRET']
const KEYS = ['"x-api-key"', '"api.key"', '"signing key"', '"password"']

const SCRIPT_STATEMENTS: readonly Statement[] = [
  (pen) => `${pen.name()} = ${pen.value()};`,
  (pen) => `${pen.name()} /* old */ = ${pen.value()};`,
  (pen) => `${pen.name()}=await lookup(${pen.value()});`,
  (pen) => `if (params[${pen.key()}] === ${pen.value()}) run(${pen.value()});`,
  (pen) => `if (${pen.value()} === ${pen.name()}) run(${pen.value()});`,
  (pen) =>
    `login(${pen.value()}, ${pen.name()}, { a: ${pen.value()}, b: [${pen.value()}] });`,
  (pen) => `run({ ${pen.key()}: ${pen.value()}, user: ${pen.value()} });`,
  (pen) =>
    `switch (${pen.name()}) { case ${pen.value()}: run(${pen.value()}); }`,
  (pen) => `run(${pen.value()}); // the ${pen.name()} is ${pen.short()}`,
  (pen) => `run(${pen.value()}) /* ${pen.name()} */;`,
  (pen) => `run(\`${pen.word()} \${${pen.name()}} ${pen.word()}\`);`,
  (pen) => `run(/${pen.word()}/.test(${pen.name()}));`,
  (pen) =>
    `login(${pen.name()}, {\n  user: ${pen.value()},\n  list: [${pen.value()}],\n});`,
  (pen) => `${pen.name()} = [\n  ${pen.value()},\n  { a: ${pen.value()} },\n];`,
  (pen) => `save(${pen.name()},\n  ${pen.value()},\n  ${pen.value()});`,
  (pen) => `${pen.name()} =\n  ${pen.value()};`,
  (pen) =>
    `${pen.name()} = read()\n  .or(${pen.value()})\n  .or(${pen.value()});`,
  (pen) => `run(\`${pen.name()}\n  ${pen.word()}\n\`);`,
  (pen) => `run(${pen.name()} ||\n  ${pen.value()});`,
]
const SCRIPT_PLAIN: readonly Statement[] = [
  (pen) => `const label = ${pen.value()};`,
  (pen) => `run(${pen.value()}, { a: ${pen.value()} });`,
  (pen) => `if (label === ${pen.value()}) {\n  run(${pen.value()});\n}`,
  () => `// Don't count "these`,
]
const script = (path: string): Language => ({
  path,
  names: CAMEL_NAMES,
  keys: [...KEYS, `'x-token'`],
  texts: [...DOUBLE_QUOTED, ...SINGLE_QUOTED, (word) => `\`${word} \${a}\``],
  naming: SCRIPT_STATEMENTS,
  plain: SCRIPT_PLAIN,
})
const TYPED_STATEMENTS: readonly Statement[] = [
  (pen) => `run(${pen.name()} as string, <T>(${pen.value()}));`,
  (pen) => `run<Map<string, string>>(${pen.name()}, ${pen.value()});`,
  (pen) => `enum token { A = ${pen.value()}, B = ${pen.value()} }`,
]
const MARKUP_STATEMENTS: readonly Statement[] = [
  (pen) =>
    `run(<Login password="${pen.word()}" title="${pen.word()}" count={${pen.number()}} />);`,
  (pen) => `run(<p>Don't say the ${pen.name()}: '${pen.word()}'</p>);`,
  (pen) => `run(<input type="password" value={${pen.value()}} />);`,
  (pen) => `run(<Login token={{\n  a: ${pen.value()},\n}} />);`,
]

const LANGUAGES: readonly Language[] = [
  {
    ...script('src/a.ts'),
    naming: [...SCRIPT_STATEMENTS, ...TYPED_STATEMENTS],
  },
  script('src/a.js'),
  {
    ...script('src/a.jsx'),
    naming: [...SCRIPT_STATEMENTS, ...MARKUP_STATEMENTS],
  },
  {
    ...script('src/a.tsx'),
    naming: [...SCRIPT_STATEMENTS, ...MARKUP_STATEMENTS],
  },
  {
    path: 'src/a.py',
    names: SNAKE_NAMES,
    keys: KEYS,
    texts: [
      ...DOUBLE_QUOTED,
      ...SINGLE_QUOTED,
      (word) => `b"${word}"`,
      (word) => `f'${word} {a}'`,
      (word) => `"""${word}"""`,
    ],
    naming: [
      (pen) => `${pen.name()} = ${pen.value()}`,
      (pen) => `${pen.name()}: str = ${pen.value()}`,
      (pen) => `client(${pen.name()}=${pen.value()}, retries=${pen.value()})`,
      (pen) => `if params[${pen.key()}] == ${pen.value()}: run(${pen.value()})`,
      (pen) => `config = {${pen.key()}: ${pen.value()}, "b": ${pen.value()}}`,
      (pen) => `${pen.name()} = (${pen.value()},\n    ${pen.value()})`,
      (pen) =>
        `${pen.name()} = {\n    "a": ${pen.value()},\n    "b": [${pen.value()}],\n}`,
      (pen) => `${pen.name()} = """${pen.word()}\n${pen.word()}\n"""`,
      (pen) => `${pen.name()} = ${pen.value()} + \\\n    ${pen.value()}`,
      (pen) => `run(${pen.value()})  # the ${pen.name()} is ${pen.short()}`,
      (pen) =>
        `def get(${pen.name()}, retries=${pen.value()}): return ${pen.value()}`,
    ],
    plain: [
      (pen) => `label = ${pen.value()}`,
      (pen) => `if label:\n    run(${pen.value()})`,
      () => `# Don't count "these`,
    ],
  },
  {
    path: 'src/a.go',
    names: CAMEL_NAMES,
    keys: KEYS,
    texts: [...DOUBLE_QUOTED, (word) => `\`${word} "\``],
    naming: [
      (pen) => `${pen.name()} := ${pen.value()}`,
      (pen) => `var ${pen.name()} string = ${pen.value()}`,
      (pen) => `${pen.name()}, err := read(${pen.value()}, ${pen.value()})`,
      (pen) => `if ${pen.name()} == ${pen.value()} { run(${pen.value()}) }`,
      (pen) => `cfg := Config{Token: ${pen.value()}, User: ${pen.value()}}`,
      (pen) =>
        `cfg := map[string]string{${pen.key()}: ${pen.value()}, "b": ${pen.value()}}`,
      (pen) =>
        `${pen.name()} := []string{\n\t${pen.value()},\n\t${pen.value()},\n}`,
      (pen) => `for _, token := range []string{\n\t${pen.value()},\n} {\n}`,
      (pen) => `${pen.name()} := \`${pen.word()}\n${pen.word()}\``,
      (pen) => `run(${pen.value()}) // ${pen.name()} is ${pen.short()}`,
      (pen) => `save(${pen.name()},\n\t${pen.value()})`,
    ],
    plain: [
      (pen) => `label := ${pen.value()}`,
      (pen) => `if label {\n\trun(${pen.value()})\n}`,
      () => `// Don't count "these`,
    ],
  },
  {
    path: 'src/a.rs',
    names: SNAKE_NAMES,
    keys: KEYS,
    texts: [
      ...DOUBLE_QUOTED,
      (word) => `b"${word}"`,
      (word) => `r#"${word} " "#`,
    ],
    longTexts: [(word) => `"a\n    ${word}"`, (word) => `r"a\n${word}"`],
    naming: [
      (pen) => `let ${pen.name()} = ${pen.value()};`,
      (pen) => `let ${pen.name()} = ${pen.long()};`,
      (pen) => `const API_KEY: &'static str = ${pen.value()};`,
      (pen) => `run(&${pen.name()}, ${pen.value()}, 'x');`,
      (pen) => `if ${pen.name()} == ${pen.value()} { run(${pen.value()}); }`,
      (pen) =>
        `match ${pen.name()} { ${pen.value()} => run(${pen.value()}), _ => {} }`,
      (pen) => `fn read<'a>(token: &'a str) { run(${pen.value()}) }`,
      (pen) =>
        `let ${pen.name()} = Login {\n    user: ${pen.value()},\n    pin: Some(${pen.value()}),\n};`,
      (pen) => `let ${pen.name()} = vec![\n    ${pen.value()},\n];`,
      (pen) => `headers.insert(${pen.key()}, ${pen.value()});`,
      (pen) => `run(${pen.value()}); // ${pen.name()} is ${pen.short()}`,
      (pen) => `let ${pen.name()} = read()\n    .unwrap_or(${pen.value()});`,
    ],
    plain: [
      (pen) => `let label = ${pen.value()};`,
      (pen) => `if label {\n    run(${pen.value()});\n}`,
      () => `// Don't count "these`,
    ],
  },
  {
    path: 'src/a.swift',
    names: CAMEL_NAMES,
    keys: KEYS,
    texts: [...DOUBLE_QUOTED, (word) => `#"${word} " "#`],
    longTexts: [(word) => `"""\n  ${word}\n  """`],
    naming: [
      (pen) => `let ${pen.name()} = ${pen.value()}`,
      (pen) => `let ${pen.name()}: String = ${pen.value()}`,
      (pen) => `let ${pen.name()} = ${pen.long()}`,
      (pen) => `login(token: ${pen.value()}, retries: ${pen.value()})`,
      (pen) => `if ${pen.name()} == ${pen.value()} { run(${pen.value()}) }`,
      (pen) => `guard let token else { return ${pen.value()} }`,
      (pen) => `let (user, token) = (${pen.value()}, ${pen.value()})`,
      (pen) => `headers[${pen.key()}] = ${pen.value()}`,
      (pen) =>
        `let ${pen.name()} = [\n  ${pen.value()},\n  "a": ${pen.value()},\n]`,
      (pen) => `run(${pen.value()}) // ${pen.name()} is ${pen.short()}`,
      (pen) => `let ${pen.name()} = read()\n  ?? ${pen.value()}`,
    ],
    plain: [
      (pen) => `let label = ${pen.value()}`,
      (pen) => `if label {\n  run(${pen.value()})\n}`,
      () => `// Don't count "these`,
    ],
  },
  {
    path: 'scripts/run.sh',
    names: UPPER_NAMES,
    keys: KEYS,
    texts: [
      (word) => word,
      (word) => `a\\ ${word}`,
      (word) => `'$${word}'`,
      (word) => `"it's ${word}"`,
      (word) => `$(print '${word}')`,
    ],
    longTexts: [
      (word) => `"a\n${word}"`,
      (word) => `$(\n  print ${word}\n)`,
      (word) => `'a\n${word}'`,
    ],
    naming: [
      (pen) => `${pen.name()}=${pen.value()}`,
      (pen) => `export ${pen.name()}=${pen.value()} MODE=${pen.value()}`,
      (pen) => `export ${pen.name()}=${pen.long()}`,
      (pen) => `${pen.name()}=${pen.value()} run ${pen.value()}`,
      (pen) => `run --token ${pen.value()} --retries ${pen.value()}`,
      (pen) => `curl -H "Authorization: Bearer ${pen.word()}" ${pen.value()}`,
      (pen) =>
        `if [ "$${pen.name()}" = ${pen.value()} ]; then run ${pen.value()}; fi`,
      (pen) => `login "$${pen.name()}" \\\n  ${pen.value()}`,
      (pen) => `login "$${pen.name()}" |\n  run ${pen.value()}`,
      (pen) => `echo "${pen.word()}" | login "$${pen.name()}"`,
      (pen) => `MODE=${pen.word()} login "$${pen.name()}"`,
      (pen) => `${pen.name()}=(\n  ${pen.value()}\n  "${pen.word()}"\n)`,
      (pen) =>
        `${pen.name()}=$(cat <<EOF\nit's ${pen.word()}\n${pen.word()}\nEOF\n)`,
      (pen) => `cat <<'END' > "$${pen.name()}"\n${pen.word()}\nEND`,
      (pen) => `read -r token <<< "${pen.word()}"`,
    ],
    plain: [
      (pen) => `LABEL=${pen.word()}`,
      (pen) => `if [ -n "$LABEL" ]; then\n  run ${pen.word()}\nfi`,
      () => `# Don't count "these`,
    ],
  },
  {
    path: 'config/a.json',
    names: ['"token"', '"db_password"', ...KEYS],
    keys: KEYS,
    texts: DOUBLE_QUOTED,
    naming: [
      (pen) => `  ${pen.name()}: ${pen.value()},`,
      (pen) => `  "user": ${pen.value()}, ${pen.name()}: ${pen.value()},`,
      (pen) =>
        `  ${pen.name()}: { "a": ${pen.value()}, "b": [${pen.value()}] },`,
      (pen) =>
        `  ${pen.name()}: {\n    "a": ${pen.value()},\n    "b": [\n      ${pen.value()}\n    ]\n  },`,
      (pen) => `  ${pen.name()}:\n    ${pen.value()},`,
      (pen) => `  "a": "the token ${pen.word()}", "b": ${pen.value()},`,
    ],
    plain: [
      (pen) => `  "label": ${pen.value()},`,
      (pen) => `  "list": [\n    ${pen.value()}\n  ],`,
    ],
  },
  {
    path: 'config/a.yaml',
    names: ['token', 'db_password', 'API_KEY', ...KEYS],
    keys: KEYS,
    texts: [
      (word) => word,
      (word) => `it's ${word}`,
      (word) => `"a: ${word}"`,
      (word) => `'${word} # a'`,
      (word) => `[${word}, b]`,
      (word) => `{ a: ${word} }`,
    ],
    naming: [
      (pen) => `${pen.name()}: ${pen.value()}`,
      (pen) => `${pen.name()}: |\n  it's ${pen.word()}\n\n  ${pen.word()}`,
      (pen) =>
        `${pen.name()}:\n  user: ${pen.value()}\n  deep:\n    pin: ${pen.value()}`,
      (pen) => `${pen.name()}:\n- ${pen.value()}\n- ${pen.value()}`,
      (pen) => `- name: API_KEY\n  value: ${pen.value()}`,
      (pen) => `user: ${pen.word()} # the token`,
      (pen) => `${pen.name()}: [\n  ${pen.word()},\n  ${pen.word()}\n]`,
      (pen) => `env: { API_KEY: ${pen.word()}, B: ${pen.word()} }`,
    ],
    plain: [
      (pen) => `label: ${pen.word()}`,
      (pen) => `list:\n  - ${pen.word()}`,
      () => `# Don't count "these`,
    ],
  },
  {
    path: 'config/a.toml',
    names: ['token', 'api.key', 'db_password', ...KEYS],
    keys: KEYS,
    texts: [...DOUBLE_QUOTED, (word) => `'${word}'`],
    longTexts: [(word) => `"""\na ${word}\n"""`, (word) => `'''${word}\n'''`],
    naming: [
      (pen) => `${pen.name()} = ${pen.value()}`,
      (pen) => `${pen.name()} = ${pen.long()}`,
      (pen) => `${pen.name()} = [\n  ${pen.value()},\n  ${pen.value()},\n]`,
      (pen) => `login = { token = ${pen.value()}, user = ${pen.value()} }`,
      (pen) => `login = { user = "${pen.word()}", token = ${pen.value()} }`,
      (pen) => `user = "${pen.word()}" # the token`,
    ],
    plain: [
      (pen) => `label = ${pen.value()}`,
      (pen) => `list = [\n  ${pen.value()},\n]`,
      () => `# Don't count "these`,
    ],
  },
  {
    path: 'config/a.env',
    names: UPPER_NAMES,
    keys: KEYS,
    texts: [
      (word) => word,
      (word) => `a ${word}`,
      (word) => `it's ${word}`,
      (word) => `"${word} # a"`,
      (word) => `'${word}'`,
    ],
    longTexts: [(word) => `"a\n${word}"`],
    naming: [
      (pen) => `${pen.name()}=${pen.value()}`,
      (pen) => `export ${pen.name()}=${pen.value()}`,
      (pen) => `${pen.name()}=${pen.long()}`,
      (pen) => `${pen.name()} = ${pen.value()}`,
      (pen) => `LABEL=${pen.word()} # the ${pen.name()}`,
    ],
    plain: [(pen) => `LABEL=${pen.word()}`, () => `# Don't count "these`],
  },
]

/** The languages {@link writeSecretLines} writes, by the path of each. */
export const SECRET_LINE_PATHS: readonly string[] = LANGUAGES.map(
  ({ path }) => path,
)

/**
 * Writes a source of one language from statements that name a secret in every way the language has, on one line or over several, and from plain ones between them.
 *
 * Why the writer tells the values and no parser: what must be hidden is known while the source is written, so the test needs no second reading of it.
 * Called by the property test of {@link maskSecretSourceValues}.
 *
 * @param path - One of {@link SECRET_LINE_PATHS}.
 * @param seed - Decides the source.
 * @returns The source with its values.
 * @example writeSecretLines('src/a.py', 1).lines.join('\n') // => 'token = "v0x"\n…'
 */
export function writeSecretLines(path: string, seed: number): SecretSource {
  const language = LANGUAGES.find((candidate) => candidate.path === path)
  if (!language) throw new Error(`No language is written for ${path}.`)
  const random = seededRandom(seed)
  const oneOf = <Choice>(choices: readonly Choice[]): Choice =>
    choices[Math.floor(random() * choices.length)]!
  const secretValues: string[] = []
  let valueCount = 0
  /** The pen of one statement; the values of a statement with a name of a secret are noted. */
  const penOf = (isSecret: boolean): Pen => {
    const noted = (value: string): string => {
      if (isSecret) secretValues.push(value)
      return value
    }
    const word = (): string => noted(`v${valueCount++}x`)
    const number = (): string => noted(`${7_000_001 + valueCount++}`)
    return {
      name: () => oneOf(language.names),
      key: () => oneOf(language.keys),
      word,
      number,
      value: () => (random() < 0.25 ? number() : oneOf(language.texts)(word())),
      long: () => oneOf(language.longTexts ?? language.texts)(word()),
      short: () => (random() < 0.25 ? number() : oneOf(DOUBLE_QUOTED)(word())),
    }
  }
  const lines: string[] = []
  const plainLines: string[] = []
  for (let count = 0; count < 6; count++) {
    const isSecret = random() < 0.6
    const statement = oneOf(isSecret ? language.naming : language.plain)
    const written = statement(penOf(isSecret)).split('\n')
    lines.push(...written)
    if (!isSecret) plainLines.push(...written)
  }
  return { path, lines, secretValues, plainLines }
}
