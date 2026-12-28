import { z } from 'zod'

/** Bytes of a PHP string: PHP does not know its encoding, so they travel in Base64. */
const phpBytesSchema = z.base64()

/**
 * One step of a path into the paused function's values. A step names what it reads; nothing of a path is PHP code.
 * - `variable`: a local, or `this`; always the first step, and never one of {@link PHP_SUPERGLOBALS}
 * - `property`: by its plain name, as a declaration writes it
 * - `member`: by the exact name PHP keeps a property under, which tells a private one of a parent class apart; only from an earlier answer
 * - `key` and `index`: an element of an array
 */
export type PhpPathStep =
  | { kind: 'variable' | 'property' | 'member' | 'key'; name: string }
  | { kind: 'index'; index: number }

/**
 * What Codebook asks its reader, which runs inside the paused PHP; one question at a time, so each one builds only what it needs.
 * - `calls`: PHP's own list of the calls that led to the pause, which can be longer than Xdebug's ({@link placesInPhpTrace})
 * - `test`: which test the process runs; the stack without its arguments
 * - `kept-secrets`: what the objects of Laravel keep as secrets of the request, for whoever has to hide them by their value
 * - `variables`: `$this` and the variables of the paused frame (`level` 0), or `$this` and the arguments of a calling one, for which PHP gives nothing else
 * - `value`: what one path names; `offset` is the first member of it to list
 *
 * `level` counts PHP's own calls, 0 being the paused one. `depth` is how many levels of members come with each value: 0 for the value alone.
 */
export type PhpReadRequest =
  | { kind: 'calls' }
  | { kind: 'test' }
  | { kind: 'kept-secrets' }
  | { kind: 'variables'; level: number; depth: number }
  | {
      kind: 'value'
      level: number
      path: readonly PhpPathStep[]
      depth: number
      offset: number
    }

/** The name of an array's element or an object's property in an answer; `member` holds the exact name PHP keeps it under, `long-key` stands for a key above the reader's bound. */
const phpMemberNameSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('index'), index: z.number().int() }),
  z.strictObject({ kind: z.literal('key'), name: phpBytesSchema }),
  z.strictObject({ kind: z.literal('member'), name: phpBytesSchema }),
  z.strictObject({
    kind: z.literal('long-key'),
    size: z.number().int().positive(),
  }),
])
export type PhpMemberName = z.infer<typeof phpMemberNameSchema>

/**
 * The texts in one array or object that can name a value of it a secret: its members `name` and `key` (`['name' => 'password', 'value' => …]`), of an object those of each of its classes, and the element before the first one that is shown (`['Cookie', 'sid=…']`).
 * They come with every value that is shown, whatever part of its container was asked for, so what is masked never depends on the page.
 */
const phpNamingTextsSchema = z.strictObject({
  names: z.array(phpBytesSchema).optional(),
  before: phpBytesSchema.optional(),
})
export type PhpNamingTexts = z.infer<typeof phpNamingTextsSchema>

/** What an array or an object holds, once its members were asked for. */
type PhpMembers = {
  /** Those from the asked one on, in PHP's order; absent below the asked depth. */
  members?: Array<{ name: PhpMemberName; value: PhpValue }> | undefined
  /** Present with `members`. */
  naming?: PhpNamingTexts | undefined
}

/**
 * Why the members of an object are not told.
 * - `program-code`: a look would run a method of the program
 * - `untold`: an object of PHP's own that PHP tells nothing about, such as a `WeakMap`
 */
const phpUntoldSchema = z.enum(['program-code', 'untold'])
export type PhpUntold = z.infer<typeof phpUntoldSchema>

/** A value as the reader found it; a text of PHP is Base64. */
export type PhpValue =
  /** `uninitialized` is a typed property without a value, `property-hook` one that a hook of the program answers for, whether or not PHP keeps a value behind it, `computed` one that PHP itself computes. */
  | { kind: 'null' | 'uninitialized' | 'property-hook' | 'computed' }
  /** What is never sent: a value the program marks with `#[\SensitiveParameter]`, and an argument in a trace, for which PHP has no name; its type alone, in Base64. */
  | { kind: 'withheld'; type: string }
  | { kind: 'bool'; value: boolean }
  /** The number as `var_export` writes it: `-0.0`, `NAN`, `9223372036854775807`. */
  | { kind: 'int' | 'float'; text: string }
  /** `bytes` is absent for a text above the reader's bound, of which only the size leaves the program. */
  | { kind: 'string'; size: number; bytes?: string | undefined }
  | ({ kind: 'array'; count: number } & PhpMembers)
  /** `count` is known once the members were asked for, and so is `untold`. `isLazy` marks a lazy object that the program has not initialized; it is left so, and shows no members. */
  | ({
      kind: 'object'
      className: string
      count?: number | undefined
      isLazy?: true | undefined
      untold?: PhpUntold | undefined
    } & PhpMembers)
  | { kind: 'enum'; className: string; caseName: string }
  | { kind: 'resource'; type: string }

const phpMembersShape = {
  members: z.lazy(() =>
    z
      .array(
        z.strictObject({ name: phpMemberNameSchema, value: phpValueSchema }),
      )
      .optional(),
  ),
  naming: phpNamingTextsSchema.optional(),
}

const phpValueSchema: z.ZodType<PhpValue> = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.enum(['null', 'uninitialized', 'property-hook', 'computed']),
    }),
    z.strictObject({ kind: z.literal('withheld'), type: phpBytesSchema }),
    z.strictObject({ kind: z.literal('bool'), value: z.boolean() }),
    z.strictObject({ kind: z.enum(['int', 'float']), text: z.string() }),
    z.strictObject({
      kind: z.literal('string'),
      size: z.number().int().nonnegative(),
      bytes: phpBytesSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal('array'),
      count: z.number().int().nonnegative(),
      ...phpMembersShape,
    }),
    z.strictObject({
      kind: z.literal('object'),
      className: phpBytesSchema,
      count: z.number().int().nonnegative().optional(),
      isLazy: z.literal(true).optional(),
      untold: phpUntoldSchema.optional(),
      ...phpMembersShape,
    }),
    z.strictObject({
      kind: z.literal('enum'),
      className: phpBytesSchema,
      caseName: z.string(),
    }),
    z.strictObject({ kind: z.literal('resource'), type: z.string() }),
  ])
  // Members without the texts that can name them a secret could not be judged.
  .refine(
    (value) =>
      !('members' in value) ||
      (value.members === undefined) === (value.naming === undefined),
    'Listed members come with the texts that can name them a secret.',
  )

/** Why a declared path has no value: PHP holds none there, the object has no such property and its class answers for one with a `__get`, a step asks an array for a property, or the value lies behind an object that the program has not initialized or whose members are not told. */
const phpMissingValueSchema = z.enum([
  'not-set',
  'answered-by-code',
  'no-such-member',
  'lazy-object',
  ...phpUntoldSchema.options,
])

/** The PHPUnit test a paused process runs: the outermost test object on its stack, not one that the test itself runs, and not the class a method is written in. */
const phpRunningTestSchema = z.strictObject({
  className: phpBytesSchema,
  methodName: phpBytesSchema,
  /** A name, or the number of a set without one; absent for a test without a data provider. */
  dataSet: z.union([phpBytesSchema, z.number().int()]).optional(),
})

/**
 * What Codebook's reader answers from inside a paused PHP, or why it could not read.
 *
 * Why it exists: Xdebug's own `context_get` and `property_get` run code of the program: a property hook, `__get`, `__debugInfo` of a class that descends from a built-in one (Carbon's), and the factory of a lazy proxy. The reader takes the same values with PHP's reflection and runs none of it. The answer comes out of a program Codebook does not control, so it is parsed before anything of it is used.
 * Parsed by the reader's caller for every answer; {@link PhpReadRequest} is the question, and the answer has its `kind`.
 *
 * @example phpReadAnswerSchema.parse({ kind: 'value', value: { kind: 'int', text: '480' }, naming: [], isCut: false })
 */
export const phpReadAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('calls'),
    /** The paused call first; `where` as PHP names it, `line` the one it was made on, 0 where PHP tells none. */
    calls: z.array(
      z.strictObject({
        where: phpBytesSchema,
        line: z.number().int().nonnegative(),
      }),
    ),
    xdebugVersion: z.string(),
  }),
  z.strictObject({
    kind: z.literal('test'),
    /** Absent outside of a test: in a bootstrap file, a data provider, another program. */
    test: phpRunningTestSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('kept-secrets'),
    texts: z.array(phpBytesSchema),
  }),
  z.strictObject({
    kind: z.literal('variables'),
    /** In PHP's order, `$this` first; PHP's superglobals, `$argv` and `$argc` are left out. */
    variables: z.array(
      z.strictObject({ name: phpBytesSchema, value: phpValueSchema }),
    ),
    /** Whether the answer reached its bound of values or bytes and leaves some out. */
    isCut: z.boolean(),
  }),
  z
    .strictObject({
      kind: z.literal('value'),
      value: phpValueSchema.optional(),
      missing: phpMissingValueSchema.optional(),
      /** For each step behind the variable, the naming texts of the container it steps into; as many as were walked. */
      naming: z.array(phpNamingTextsSchema),
      isCut: z.boolean(),
    })
    .refine(
      ({ value, missing }) => (value === undefined) !== (missing === undefined),
      'A path gives a value or says why there is none.',
    ),
  z.strictObject({ kind: z.literal('failed'), message: z.string() }),
])

export type PhpReadAnswer = z.infer<typeof phpReadAnswerSchema>
