/** A TypeScript program whose values a test can tell apart. */
type SecretProgram = {
  lines: string[]
  /** The values the program gives to a name of a secret, each a word that stands nowhere else. */
  secretValues: string[]
  /** The lines of statements that hold no name of a secret. */
  plainLines: string[]
}

const SECRET_NAMES = ['token', 'password', 'apiKey', 'sessionId', 'authToken']
const PLAIN_NAMES = ['user', 'retries', 'label', 'count', 'region']
/** How deep patterns and expressions nest. */
const DEPTH_LIMIT = 3

/** A pattern or a parameter, and whether a value given to all of it reaches a name of a secret. */
type Target = { text: string; holdsSecret: boolean }

/** Makes a source of numbers from 0 to 1 that a seed decides (mulberry32). @example seededRandom(1)() // the same at every run */
function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

/**
 * Writes a TypeScript program of patterns, tuples, parameters, loops, calls and objects nested at random, and tells which of its values it gives to a name of a secret.
 *
 * Why the writer tells it and no parser: what the masking must hide is known while the program is written, so the test needs no second reading of it.
 * Called by the property test of {@link maskSecretSourceValues}.
 *
 * @param seed - Decides the program.
 * @returns The program with its values.
 * @example writeSecretProgram(1).lines.join('\n') // => 'const { token, retries = 'v0x' } = …'
 */
export function writeSecretProgram(seed: number): SecretProgram {
  const random = seededRandom(seed)
  const secretValues: string[] = []
  let valueCount = 0
  const chance = (share: number): boolean => random() < share
  const oneOf = <Choice>(choices: readonly Choice[]): Choice =>
    choices[Math.floor(random() * choices.length)]!
  const listOf = <Item>(make: () => Item): Item[] =>
    Array.from({ length: 1 + Math.floor(random() * 3) }, make)
  /** Joins the items of a list on one line or each on its own. */
  const joined = (items: readonly string[], indentation: string): string =>
    chance(0.25)
      ? `\n${items.map((item) => `${indentation}  ${item}`).join(',\n')},\n${indentation}`
      : ` ${items.join(', ')} `
  const isSecret = (name: string): boolean => SECRET_NAMES.includes(name)
  const writeName = (): string =>
    oneOf(chance(0.5) ? SECRET_NAMES : PLAIN_NAMES)
  /** Writes a value; one that is given to a name of a secret is noted. */
  const writeValue = (isGivenToSecret: boolean): string => {
    const word = `v${valueCount++}x`
    if (isGivenToSecret) secretValues.push(word)
    return oneOf([`'${word}'`, `"${word}"`, `\`${word}\``])
  }
  const writeProperty = (
    isGivenToSecret: boolean,
    depth: number,
    indentation: string,
  ): string => {
    const name = writeName()
    const value = writeExpression(
      isGivenToSecret || isSecret(name),
      depth + 1,
      `${indentation}  `,
    )
    return `${oneOf([name, `'${name}'`])}: ${value}`
  }
  const writeExpression = (
    isGivenToSecret: boolean,
    depth: number,
    indentation: string,
  ): string => {
    const inner = (): string =>
      writeExpression(isGivenToSecret, depth + 1, `${indentation}  `)
    const simple = [
      (): string => writeValue(isGivenToSecret),
      (): string => oneOf(['props', 'read()', 'user.name', 'undefined']),
    ]
    const nested = [
      (): string => `[${joined(listOf(inner), indentation)}]`,
      (): string =>
        `{${joined(
          listOf(() => writeProperty(isGivenToSecret, depth, indentation)),
          indentation,
        )}}`,
      (): string => `read(${listOf(inner).join(', ')})`,
      (): string => `(isTest ? ${inner()} : ${inner()})`,
      (): string => `isTest ? ${inner()} : ${inner()}`,
      (): string => `props.name ?? ${inner()}`,
      (): string => `() => ${writeValue(isGivenToSecret)}`,
      // What stands in the body of a function is no value of the name.
      (): string => `(${writeParameter(depth + 1).text}) => { return 1 }`,
    ]
    return oneOf(depth < DEPTH_LIMIT && chance(0.6) ? nested : simple)()
  }
  /** Writes a default, whose value goes to the names of its target alone. */
  const withDefault = ({ text, holdsSecret }: Target, depth: number): Target =>
    chance(0.4)
      ? {
          text: `${text} = ${writeExpression(holdsSecret, depth + 1, '')}`,
          holdsSecret,
        }
      : { text, holdsSecret }
  const writeTarget = (depth: number): Target => {
    if (depth < DEPTH_LIMIT && chance(0.35)) return writePattern(depth + 1)
    const name = writeName()
    return { text: name, holdsSecret: isSecret(name) }
  }
  const writeArrayPattern = (depth: number): Target => {
    const targets = listOf(() => withDefault(writeTarget(depth), depth))
    return {
      text: `[${joined(
        targets.map(({ text }) => text),
        '',
      )}]`,
      holdsSecret: targets.some(({ holdsSecret }) => holdsSecret),
    }
  }
  const writeObjectPattern = (depth: number): Target => {
    const targets = listOf((): Target => {
      const name = writeName()
      const isNamed = isSecret(name)
      if (chance(0.5))
        return withDefault({ text: name, holdsSecret: isNamed }, depth)
      // `{ token: alias = … }`: the value belongs to the property as well.
      const { text, holdsSecret } = writeTarget(depth)
      const target = withDefault(
        { text, holdsSecret: holdsSecret || isNamed },
        depth,
      )
      return { ...target, text: `${name}: ${target.text}` }
    })
    return {
      text: `{${joined(
        targets.map(({ text }) => text),
        '',
      )}}`,
      holdsSecret: targets.some(({ holdsSecret }) => holdsSecret),
    }
  }
  const writePattern = (depth: number): Target =>
    chance(0.5) ? writeArrayPattern(depth) : writeObjectPattern(depth)
  const writeParameter = (depth: number): Target =>
    withDefault(writeTarget(depth), depth)
  const writeParameters = (): string =>
    listOf(() => writeParameter(0).text).join(', ')
  /** Writes a statement that gives a target its value. */
  const writeAssignment = (
    { text, holdsSecret }: Target,
    before: string,
  ): string => `${before}${text} = ${writeExpression(holdsSecret, 0, '')}`

  const statements = [
    (): string => writeAssignment(writePattern(0), 'const '),
    (): string => writeAssignment(writeTarget(DEPTH_LIMIT), 'const '),
    (): string => writeAssignment(writeArrayPattern(0), ';'),
    (): string => {
      const target = writeTarget(DEPTH_LIMIT)
      return writeAssignment(
        { ...target, text: `${target.text}: string` },
        'let ',
      )
    },
    (): string => {
      const target = writeTarget(DEPTH_LIMIT)
      return writeAssignment(target, 'user.')
    },
    (): string => {
      const { text, holdsSecret } = writePattern(1)
      return `for (const ${text} of ${writeExpression(holdsSecret, 0, '')}) run()`
    },
    (): string => `function run(${writeParameters()}) {}`,
    (): string => `const run = (${writeParameters()}) => { return 1 }`,
    (): string => `run(${writeExpression(false, 0, '')})`,
  ]
  const lines: string[] = []
  const plainLines: string[] = []
  for (let count = 0; count < 4; count++) {
    const statement = `${oneOf(statements)()};`
    const written = statement.split('\n')
    lines.push(...written)
    if (!SECRET_NAMES.some((name) => statement.includes(name)))
      plainLines.push(...written)
  }
  return { lines, secretValues, plainLines }
}
