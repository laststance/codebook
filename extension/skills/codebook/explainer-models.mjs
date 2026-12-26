/**
 * Codebook's small models: the figures of the Explainer Patterns that calculate. A chat writes a rule of the source as data; Codebook reads its formulas, calculates and draws, and the learner changes the inputs.
 *
 * A formula is text that {@link readTree} turns into a tree and {@link evaluate} walks. Nothing of a record reaches `eval`, `Function`, a module loader or markup, and one counter ({@link spend}) bounds everything a figure does, so no record can freeze the page.
 * The functions up to {@link PAGE_FUNCTIONS} need nothing of another file: the publisher runs them, and a page with a small model carries the same ones as its own script. A figure starts nothing by itself: the one timer is the clock of a Simulation, and the learner starts it.
 *
 * Listed in `explainer-families.mjs`.
 */
import {
  checkCitation,
  checkFields,
  CITED_FIELDS,
  elementWith,
  listForm,
  objectOf,
  optional,
  pageScriptOf,
  placeLink,
  STILL_FIGURE,
  textOf,
  variantForm,
  variantFormOf,
} from './explainer-kit.mjs'

/** Bounds of a model: the characters of a formula and how deep it nests, the items of a list, the characters of a text, the work of one drawing ({@link spend}) and of all trial runs of a record, and the digits a formula may ask for. */
const MODEL_LIMITS = {
  formula: 240,
  depth: 24,
  list: 512,
  text: 2_000,
  work: 300_000,
  trials: 3_000_000,
  digits: 6,
}
/** The names a formula reads for the item it stands at. */
const ITEM_NAMES = ['it', 'row', 'last', 'prev', 'next']
/** What a colour of a drawn part may mean; a text without one is plain. */
const TONES = ['good', 'bad', 'hot', 'dim']
/** The binary signs of a formula, from the one that binds least to the one that binds most, each with its other spellings. The order is that of TypeScript, because a formula repeats a line of the source. */
const SIGN_LEVELS = [
  ['or', '||'],
  ['and', '&&'],
  ['==', '!=', '===', '!=='],
  ['<=', '>=', '<', '>'],
  ['+', '-'],
  ['*', '/', '%'],
]
/** The words among the signs, which therefore name nothing. */
const SIGN_WORDS = ['and', 'or', 'not']
/** The elements a model is drawn with; those of SVG need their own namespace in a page. */
const MODEL_TAGS = [
  'b',
  'button',
  'div',
  'input',
  'label',
  'output',
  'p',
  'span',
]
const DRAWN_TAGS = ['svg', 'circle', 'line', 'rect', 'text']
/** The attributes a drawn element may carry. None holds a style, an address or a script. */
const MODEL_ATTRIBUTES = [
  'aria-atomic',
  'aria-disabled',
  'aria-hidden',
  'aria-label',
  'aria-live',
  'aria-valuetext',
  'class',
  'cx',
  'cy',
  'data-by',
  'data-input',
  'data-reset',
  'data-run',
  'dx',
  'for',
  'height',
  'id',
  'max',
  'min',
  'r',
  'step',
  'tabindex',
  'text-anchor',
  'type',
  'value',
  'width',
  'x',
  'x1',
  'x2',
  'y',
  'y1',
  'y2',
]

// ---- What a figure may not do ----

/** Ends a calculation with a sentence for the author or the learner. @throws Always. @example refuse('A formula divides by zero.') */
function refuse(sentence) {
  throw Object.assign(new Error(sentence), { isSaid: true })
}
/** Counts work: every step of a formula, every item of a list and every character it makes. Called wherever a calculation can grow. @throws When a drawing, or the trial runs of a record, need more than their bound. @example spend({ work: 0, most: 10 }, 11) */
function spend(run, amount = 1) {
  run.work += amount
  if (run.work > run.most)
    refuse(
      'This model does too much work for one figure. Make its lists shorter.',
    )
}
/** Starts a count of work. @example startRun() // => { work: 0, most: 300000 } */
function startRun(most = MODEL_LIMITS.work) {
  return { work: 0, most }
}

// ---- A formula as text becomes a tree ----

/** Gives one found piece of a formula its kind: a value, a name or a sign. Called by {@link tokensOf}. @example tokenOf(['12', '12']) // => { kind: 'value', value: 12 } */
function tokenOf([, number, single, double, name, sign]) {
  if (number !== undefined) return { kind: 'value', value: Number(number) }
  const text = single ?? double
  if (text !== undefined)
    return {
      kind: 'value',
      value: text.replace(/\\(.)/g, (_whole, sign) =>
        sign === 'n' ? '\n' : sign,
      ),
    }
  return name === undefined
    ? { kind: 'sign', value: sign }
    : { kind: 'name', value: name }
}
/** Cuts a formula into numbers, texts, names and signs. Called by {@link readTree}. @throws At a sign no formula has. @example tokensOf('a + 1').length // => 3 */
function tokensOf(formula) {
  const piece =
    /\s*(?:(\d+(?:\.\d+)?)|'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|([A-Za-z_]\w*)|(===|!==|==|!=|<=|>=|&&|\|\||[-+*/%<>!()[\],.?:]))/y
  const tokens = [],
    end = formula.trimEnd().length
  while (piece.lastIndex < end) {
    const start = piece.lastIndex,
      found = piece.exec(formula)
    if (!found)
      refuse(
        `cannot read “${formula.slice(start, start + 12).trim()}” in “${formula}”.`,
      )
    tokens.push(tokenOf(found))
  }
  return tokens
}
/** Takes the next piece when it is one of the given signs or words. Called while a formula is read. @returns The sign, or undefined. @example takeSign(reader, ['+', '-']) // => '+' */
function takeSign(reader, signs) {
  const token = reader.tokens[reader.at]
  if (!token || token.kind === 'value' || !signs.includes(token.value))
    return undefined
  reader.at += 1
  return token.value
}
/** Takes a sign that has to stand here. @throws When it does not. @example needSign(reader, ')') */
function needSign(reader, sign) {
  if (takeSign(reader, [sign]) === undefined)
    refuse(`misses “${sign}” in “${reader.formula}”.`)
}
/** Reads formulas divided by commas up to a closing sign. Called for a list and for what a function gets. @example readItems(reader, ']') // => [['value', 1], ['value', 2]] */
function readItems(reader, end) {
  const items = []
  if (takeSign(reader, [end]) !== undefined) return items
  do items.push(readChoice(reader))
  while (takeSign(reader, [',']) !== undefined)
  needSign(reader, end)
  return items
}
/** Reads what stands behind a name: `true`, `false`, the items a function gets, or nothing. Called by {@link readFirst}. @example readNamed(reader, 'count') // => ['call', 'count', [['name', 'a']]] */
function readNamed(reader, name) {
  if (name === 'true' || name === 'false') return ['value', name === 'true']
  return takeSign(reader, ['(']) === undefined
    ? ['name', name]
    : ['call', name, readItems(reader, ')')]
}
/** Reads a value, a name, a list or a group. Called by {@link readPath}. @throws When the formula ends or another sign stands here. @example readFirst(reader) // => ['value', 1] */
function readFirst(reader) {
  const token = reader.tokens[reader.at]
  if (!token) refuse(`ends too early: “${reader.formula}”.`)
  reader.at += 1
  if (token.kind === 'value') return ['value', token.value]
  if (token.kind === 'name' && !SIGN_WORDS.includes(token.value))
    return readNamed(reader, token.value)
  if (token.value === '[') return ['list', readItems(reader, ']')]
  if (token.value !== '(')
    refuse(`has “${token.value}” where a value belongs: “${reader.formula}”.`)
  const inner = readChoice(reader)
  needSign(reader, ')')
  return inner
}
/** Reads a value with the places and fields behind it, as in `rows[0].name`. Called by {@link readSigned}. @example readPath(reader) // => ['field', ['name', 'keys'], 'calls'] */
function readPath(reader) {
  let node = readFirst(reader)
  for (;;) {
    if (takeSign(reader, ['[']) !== undefined) {
      node = ['at', node, readChoice(reader)]
      needSign(reader, ']')
    } else if (takeSign(reader, ['.']) !== undefined) {
      const name = reader.tokens[reader.at]
      if (name?.kind !== 'name')
        refuse(`needs a name behind “.” in “${reader.formula}”.`)
      reader.at += 1
      node = ['field', node, name.value]
    } else return node
  }
}
/** Reads a value with the signs before it. `-` and `!` bind to the value behind them alone, as in TypeScript: `!a == b` compares `!a`. Called by {@link readLevel}. @example readSigned(reader) // => ['negative', ['value', 1]] */
function readSigned(reader) {
  const sign = takeSign(reader, ['-', '!'])
  if (sign === undefined) return readPath(reader)
  return [
    sign === '-' ? 'negative' : 'not',
    deeper(reader, () => readSigned(reader)),
  ]
}
/** Reads the signs of one level of {@link SIGN_LEVELS} and everything that binds more. The word `not` stands above the comparisons, so `not a == b` turns the comparison round. Called by {@link readChoice} for the first level. @example readLevel(reader, 4) // => ['+', ['value', 1], ['value', 2]] */
function readLevel(reader, level) {
  if (level === SIGN_LEVELS.length) return readSigned(reader)
  if (level === 2 && takeSign(reader, ['not']) !== undefined)
    return ['not', deeper(reader, () => readLevel(reader, level))]
  let left = readLevel(reader, level + 1)
  for (
    let sign = takeSign(reader, SIGN_LEVELS[level]);
    sign !== undefined;
    sign = takeSign(reader, SIGN_LEVELS[level])
  )
    left = [plainSignOf(sign), left, readLevel(reader, level + 1)]
  return left
}
/** The spelling the tree has for a sign. Called by {@link readLevel}. @example plainSignOf('&&') // => 'and' */
function plainSignOf(sign) {
  return { '||': 'or', '&&': 'and', '===': '==', '!==': '!=' }[sign] ?? sign
}
/** Reads one level deeper, so a formula of a thousand brackets is refused instead of filling the stack. Called by {@link readChoice}, {@link readLevel} and {@link readSigned}. @throws Past `MODEL_LIMITS.depth`. @example deeper(reader, () => readLevel(reader, 0)) */
function deeper(reader, read) {
  reader.depth += 1
  if (reader.depth > MODEL_LIMITS.depth)
    refuse(`nests too deep: “${reader.formula.slice(0, 60)}…”.`)
  const node = read()
  reader.depth -= 1
  return node
}
/** Reads a whole formula or a part in brackets, with its `condition ? one : other`. @example readChoice(reader) // => ['if', ['name', 'a'], ['value', 1], ['value', 2]] */
function readChoice(reader) {
  return deeper(reader, () => {
    const test = readLevel(reader, 0)
    if (takeSign(reader, ['?']) === undefined) return test
    const one = readChoice(reader)
    needSign(reader, ':')
    return ['if', test, one, readChoice(reader)]
  })
}
/**
 * Turns a formula into the tree {@link evaluate} walks; a formula that was read before is not read again.
 * Called for every formula of a record, first by the checks and then at every drawing.
 * @param formula - One line of text.
 * @returns The tree: lists that begin with the name of what they do.
 * @throws A sentence that begins with a verb, for a formula that cannot be read.
 * @example readTree('it + wait') // => ['+', ['name', 'it'], ['name', 'wait']]
 */
function readTree(formula) {
  const known = READ_TREES.get(formula)
  if (known) return known
  if (formula.length > MODEL_LIMITS.formula)
    refuse(
      `has ${formula.length} characters; at most ${MODEL_LIMITS.formula} fit. Put a part of it into “values” or a column.`,
    )
  const reader = { formula, tokens: tokensOf(formula), at: 0, depth: 0 },
    tree = readChoice(reader)
  if (reader.at < reader.tokens.length)
    refuse(
      `has “${reader.tokens[reader.at].value}” where it should end: “${formula}”.`,
    )
  READ_TREES.set(formula, tree)
  return tree
}

// ---- The tree becomes a value ----

/** Names a value in a sentence, short. @example inspected([1, 2]) // => 'a list of 2' */
function inspected(value) {
  if (Array.isArray(value)) return `a list of ${value.length}`
  if (typeof value === 'object' && value !== null) return 'a whole row'
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return typeof value === 'string' ? `“${value.slice(0, 40)}”` : String(value)
}
/** Gives a number, or ends the calculation. @example numberIn(3, 'sum') // => 3 */
function numberIn(value, user) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : refuse(`${user} needs a number, not ${inspected(value)}.`)
}
/** Gives a text, or ends the calculation. @example textIn('a', 'chars') // => 'a' */
function textIn(value, user) {
  return typeof value === 'string'
    ? value
    : refuse(`${user} needs a text, not ${inspected(value)}.`)
}
/** Gives a list, or ends the calculation. @example listIn([], 'len') // => [] */
function listIn(value, user) {
  return Array.isArray(value)
    ? value
    : refuse(`${user} needs a list, not ${inspected(value)}.`)
}
/** Gives yes or no, or ends the calculation: a formula never takes another value for one. @example answerIn(true) // => true */
function answerIn(value) {
  return typeof value === 'boolean'
    ? value
    : refuse(`A condition must be yes or no, not ${inspected(value)}.`)
}
/** Counts and bounds what a step made. Called for every result that can be long. @throws For a list or a text above its bound, and a number that is none. @example sized([1, 2], run) // => [1, 2] */
function sized(value, run) {
  if (typeof value === 'number' && !Number.isFinite(value))
    refuse('A result is too large, or no number.')
  if (typeof value !== 'string' && !Array.isArray(value)) return value
  const [most, what] =
    typeof value === 'string'
      ? [MODEL_LIMITS.text, 'text holds at most 2,000 characters']
      : [MODEL_LIMITS.list, 'list holds at most 512 items']
  spend(run, value.length)
  return value.length > most ? refuse(`A ${what}.`) : value
}
/** Writes a number as a reader sees it: whole while it has at most three decimals or six digits, else rounded behind a sign that says so, so it never passes for another number. What a sum of decimals leaves behind its 14th digit is no digit of the result; a larger difference is, and has the sign too. @example shownNumber(1 / 3) // => '≈0.333' */
function shownNumber(value) {
  if (Number.isInteger(value)) return String(value)
  const exact = Number(value.toPrecision(14)),
    [digits, power] = Math.abs(exact).toExponential().split('e')
  const count = digits.replace('.', '').length,
    decimals = Math.max(0, count - 1 - Number(power))
  const sign = Math.abs(exact - value) > Math.abs(value) * 1e-14 ? '≈' : ''
  // `toFixed` writes at most a hundred digits behind the point.
  if (decimals > 100) return `${sign}${exact}`
  if (decimals <= 3 || count <= 6) return `${sign}${exact.toFixed(decimals)}`
  return `≈${exact.toFixed(Math.max(3, 2 - Number(power))).replace(/\.?0+$/, '')}`
}
/** Writes a plain value as a reader sees it. Called by {@link shownValue} for each item. @example shownPlain(true) // => 'yes' */
function shownPlain(value) {
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return typeof value === 'number' ? shownNumber(value) : value
}
/** Writes a value and, for a list, its items with a sign between them. Every item counts as work, because a list can hold itself many times over. Called by {@link shownValue} and {@link textOfValue}. @param write - Writes a plain value. @throws For a whole row, which has no text. @example writtenValue([1, true], run, { write: String, between: ',' }) // => '1,true' */
function writtenValue(value, run, { write, between }) {
  spend(run)
  if (Array.isArray(value))
    return sized(
      value
        .map((item) => writtenValue(item, run, { write, between }))
        .join(between),
      run,
    )
  return typeof value === 'object'
    ? refuse('A whole row cannot be shown; name one of its columns.')
    : write(value)
}
/** Writes a value into a shown text. @example shownValue([1.5, true], run) // => '1.5, yes' */
function shownValue(value, run) {
  return writtenValue(value, run, { write: shownPlain, between: ', ' })
}
/** Turns a value into a text of a formula, as TypeScript does. Called for `+`, `join` and `text`. @example textOfValue([1.23456, true], run) // => '1.23456,true' */
function textOfValue(value, run) {
  return writtenValue(value, run, { write: String, between: ',' })
}
/** Compares two numbers or two texts; anything else cannot be put in order. Called by the comparisons and by `sortBy`. @returns A number below, at or above 0. @example orderOf('a', 'b') // => -1 */
function orderOf(one, other) {
  const isPair =
    typeof one === typeof other && ['number', 'string'].includes(typeof one)
  if (!isPair)
    refuse(`Cannot put ${inspected(one)} and ${inspected(other)} in order.`)
  return one < other ? -1 : Number(one > other)
}
/** Whether two plain values are the same. @throws For lists and rows, which are compared item by item. @example isSame(1, 1) // => true */
function isSame(one, other) {
  if ([one, other].some((value) => typeof value === 'object'))
    refuse('A whole list or row cannot be compared; compare its items.')
  return one === other
}
/** Adds two numbers, or joins two values as text when one is a text. Called for `+`. @example added('a', 1, run) // => 'a1' */
function added(one, other, run) {
  if (typeof one !== 'string' && typeof other !== 'string')
    return numberIn(one, '+') + numberIn(other, '+')
  return textOfValue(one, run) + textOfValue(other, run)
}
/** Gives the second number when one may divide by it. @example divisorIn(2) // => 2 */
function divisorIn(value) {
  return numberIn(value, '/') === 0
    ? refuse('A formula divides by zero.')
    : value
}
/** What each binary sign does with its two values. */
function signTable() {
  return {
    '+': added,
    '-': (one, other) => numberIn(one, '-') - numberIn(other, '-'),
    '*': (one, other) => numberIn(one, '*') * numberIn(other, '*'),
    '/': (one, other) => numberIn(one, '/') / divisorIn(other),
    '%': (one, other) => numberIn(one, '%') % divisorIn(other),
    '==': isSame,
    '!=': (one, other) => !isSame(one, other),
    '<': (one, other) => orderOf(one, other) < 0,
    '>': (one, other) => orderOf(one, other) > 0,
    '<=': (one, other) => orderOf(one, other) <= 0,
    '>=': (one, other) => orderOf(one, other) >= 0,
  }
}
/** The numbers of a function that takes them one by one or as one list. Called for `min` and `max`. @example numbersIn([[1, 2]], 'min') // => [1, 2] */
function numbersIn(values, user) {
  const numbers =
    values.length === 1 && Array.isArray(values[0]) ? values[0] : values
  if (!numbers.length) refuse(`${user} needs at least one number.`)
  return numbers.map((value) => numberIn(value, user))
}
/** The digits behind the point that a formula asks for, or 0. @throws For a number of digits no result has, which would otherwise be rounded in silence to another one. @example digitsIn(2) // => 2 */
function digitsIn(digits = 0) {
  const isCount =
    Number.isInteger(digits) && digits >= 0 && digits <= MODEL_LIMITS.digits
  return isCount
    ? digits
    : refuse(
        `Digits are a whole number from 0 to ${MODEL_LIMITS.digits}, not ${inspected(digits)}.`,
      )
}
/** The numbers from one up to another in steps of 1, both ends included. Called for `range`. @example countedUp(1, 3) // => [1, 2, 3] */
function countedUp(from, to) {
  const count = Math.max(
    0,
    Math.floor(numberIn(to, 'range') - numberIn(from, 'range')) + 1,
  )
  if (count > MODEL_LIMITS.list) refuse('A list holds at most 512 items.')
  return Array.from({ length: count }, (_nothing, index) => from + index)
}
/** The items of a list, or the characters of a text, from one place up to another. Called for `slice`. @example slicedPart('abc', [1]) // => 'bc' */
function slicedPart(value, ends) {
  return typeof value === 'string'
    ? [...value].slice(...ends).join('')
    : listIn(value, 'slice').slice(...ends)
}
/** The functions a formula may call, each with the fewest and the most values it takes. A name that is not here does nothing, so no formula reaches anything else. */
function functionTable() {
  return {
    min: [1, 8, (values) => Math.min(...numbersIn(values, 'min'))],
    max: [1, 8, (values) => Math.max(...numbersIn(values, 'max'))],
    sum: [
      1,
      1,
      ([list]) =>
        listIn(list, 'sum').reduce(
          (total, value) => total + numberIn(value, 'sum'),
          0,
        ),
    ],
    count: [1, 1, ([list]) => listIn(list, 'count').filter(answerIn).length],
    len: [
      1,
      1,
      ([value]) =>
        typeof value === 'string'
          ? [...value].length
          : listIn(value, 'len').length,
    ],
    abs: [1, 1, ([value]) => Math.abs(numberIn(value, 'abs'))],
    floor: [1, 1, ([value]) => Math.floor(numberIn(value, 'floor'))],
    ceil: [1, 1, ([value]) => Math.ceil(numberIn(value, 'ceil'))],
    round: [
      1,
      2,
      ([value, digits]) =>
        Math.round(numberIn(value, 'round') * 10 ** digitsIn(digits)) /
        10 ** digitsIn(digits),
    ],
    fixed: [
      2,
      2,
      ([value, digits]) => numberIn(value, 'fixed').toFixed(digitsIn(digits)),
    ],
    pow: [
      2,
      2,
      ([base, exponent]) => numberIn(base, 'pow') ** numberIn(exponent, 'pow'),
    ],
    range: [2, 2, ([from, to]) => countedUp(from, to)],
    slice: [
      2,
      3,
      ([value, ...ends]) =>
        slicedPart(
          value,
          ends.map((end) => numberIn(end, 'slice')),
        ),
    ],
    join: [
      2,
      2,
      ([list, between], run) =>
        listIn(list, 'join')
          .map((value) => textOfValue(value, run))
          .join(textIn(between, 'join')),
    ],
    text: [1, 1, ([value], run) => textOfValue(value, run)],
  }
}
/** The functions that get a formula instead of a second value: it runs once for each item, which it reads as `it`, with its place as `row`. */
function itemFunctionTable() {
  return {
    each: (list, ask) => list.map(ask),
    pick: (list, ask) =>
      list.filter((item, index) => answerIn(ask(item, index))),
    sortBy: (list, ask) =>
      list
        .map((item, index) => ({ item, by: ask(item, index) }))
        .sort((one, other) => orderOf(one.by, other.by))
        .map(({ item }) => item),
    all: (list, ask) => list.every((item, index) => answerIn(ask(item, index))),
  }
}
/** Reads a field of a row, or that field of every row of a list. Called for `keys.calls`. @throws When a row has no such column. @example fieldOf([{ a: 1 }, { a: 2 }], 'a', run) // => [1, 2] */
function fieldOf(value, name, run) {
  if (Array.isArray(value))
    return sized(
      value.map((item) => fieldOf(item, name, run)),
      run,
    )
  const isThere =
    typeof value === 'object' && value !== null && Object.hasOwn(value, name)
  return isThere
    ? value[name]
    : refuse(`There is no “${name}” in ${inspected(value)}.`)
}
/** Reads one item of a list or one character of a text, counted from 0. Called for `times[row + 1]`. @throws When there is none. @example itemAt([5, 6], 1) // => 6 */
function itemAt(value, index) {
  const items = typeof value === 'string' ? [...value] : listIn(value, '[ ]')
  return Number.isInteger(index) && index in items
    ? items[index]
    : refuse(
        `There is no item ${inspected(index)} in a list of ${items.length}; the first one is 0.`,
      )
}
/** The names a formula for one item reads: the item's own columns, `it`, `row` and `last`, then what the formula around it reads. @example itemScope({ fires: 300 }, 0, 7, outer)('fires') // => 300 */
function itemScope(item, row, count, outer) {
  const own = { it: item, row, last: count - 1 }
  const hasColumns =
    typeof item === 'object' && item !== null && !Array.isArray(item)
  return (name) => {
    if (hasColumns && Object.hasOwn(item, name)) return item[name]
    return Object.hasOwn(own, name) ? own[name] : outer(name)
  }
}
/** Calls a function of a formula. Called by {@link evaluate}. @throws For a name that is not listed, so a formula reaches no function of the page. @example calledFunction(['call', 'min', [['value', 1]]], scope, run) // => 1 */
function calledFunction([, name, parts], scope, run) {
  if (Object.hasOwn(ITEM_FUNCTIONS, name)) {
    const list = listIn(evaluate(parts[0], scope, run), name)
    return ITEM_FUNCTIONS[name](list, (item, row) =>
      evaluate(parts[1], itemScope(item, row, list.length, scope), run),
    )
  }
  if (!Object.hasOwn(FUNCTIONS, name)) refuse(`There is no function “${name}”.`)
  return FUNCTIONS[name][2](
    parts.map((part) => evaluate(part, scope, run)),
    run,
  )
}
/** What each node of a tree gives, by its name; every other name is a sign of {@link signTable}. */
function nodeTable() {
  return {
    value: ([, value]) => value,
    list: ([, items], scope, run) =>
      items.map((item) => evaluate(item, scope, run)),
    name: ([, name], scope) => scope(name),
    if: ([, test, one, other], scope, run) =>
      evaluate(answerIn(evaluate(test, scope, run)) ? one : other, scope, run),
    and: ([, one, other], scope, run) =>
      answerIn(evaluate(one, scope, run)) &&
      answerIn(evaluate(other, scope, run)),
    or: ([, one, other], scope, run) =>
      answerIn(evaluate(one, scope, run)) ||
      answerIn(evaluate(other, scope, run)),
    not: ([, value], scope, run) => !answerIn(evaluate(value, scope, run)),
    negative: ([, value], scope, run) =>
      -numberIn(evaluate(value, scope, run), '-'),
    field: ([, value, name], scope, run) =>
      fieldOf(evaluate(value, scope, run), name, run),
    at: ([, value, index], scope, run) =>
      itemAt(evaluate(value, scope, run), evaluate(index, scope, run)),
    call: calledFunction,
  }
}
/**
 * Walks a tree and gives its value.
 * Called for every formula, at every drawing.
 * @param node - A tree of {@link readTree}.
 * @param scope - Gives the value of a name, or refuses it.
 * @param run - The count of work.
 * @returns A number, a text, yes or no, a list, or a row of a table.
 * @throws A sentence when the formula cannot be calculated.
 * @example evaluate(readTree('it * 2'), () => 4, startRun()) // => 8
 */
function evaluate(node, scope, run) {
  spend(run)
  if (Object.hasOwn(NODES, node[0]))
    return sized(NODES[node[0]](node, scope, run), run)
  return sized(
    SIGNS[node[0]](
      evaluate(node[1], scope, run),
      evaluate(node[2], scope, run),
      run,
    ),
    run,
  )
}

// ---- The names of a record ----

/** The fields of a table's row before its columns: a written row holds plain values, and a text that starts with “=” is a formula. Called by {@link tableOf}. @example writtenCells(view, { at: '=wait' }) // => { at: 300 } */
function writtenCells(view, row) {
  return Object.fromEntries(
    Object.entries(row).map(([name, cell]) => [
      name,
      typeof cell === 'string' && cell.startsWith('=')
        ? askOf(view, cell.slice(1))
        : cell,
    ]),
  )
}
/** What a column reads: its row, the row before it as it came out, and the written cells of the row behind it. Called by {@link tableOf}. @example columnScope(view, { own, row: 1, done, written })('prev') // => { it: 130, fires: 430 } */
function columnScope(view, { own, row, done, written }) {
  const beside = { prev: done[row - 1], next: written[row + 1] }
  const read = itemScope(own, row, written.length, view.scope)
  return (name) => {
    if (!Object.hasOwn(beside, name)) return read(name)
    return (
      beside[name] ??
      refuse(
        name === 'prev'
          ? 'The first row has no prev; ask row > 0 first.'
          : 'The last row has no next; ask row < last first.',
      )
    )
  }
}
/** Calculates a table: one row for each item of a list or each written row, its columns from the first to the last, so a column may read the ones before it. Called by {@link valueNamed} when a formula first reads the table. @example tableOf(view, { from: 'times', columns: { fires: 'it + wait' } })[0].fires // => 300 */
function tableOf(view, { from, rows, columns = {} }) {
  const items = rows ?? listIn(askOf(view, from), 'from')
  const written = items.map((item) =>
    rows ? writtenCells(view, item) : { it: item },
  )
  const done = []
  written.forEach((cells, row) => {
    // A row does not hold its place: `row` is always the place in the list at hand, also in a part of this table.
    const own = { ...cells },
      scope = columnScope(view, { own, row, done, written })
    for (const [name, formula] of Object.entries(columns))
      own[name] = askOf(view, formula, scope)
    done.push(own)
  })
  return done
}
/** Gives the value of a name of the record: an input, a list, or a table or value, which is calculated when it is first read. Every formula reads its names through this. @throws For an unknown name and for one that needs itself. @example valueNamed(view, 'calls') // => 2 */
function valueNamed(view, name) {
  const { record, inputs, done, busy } = view
  const written = [inputs, record.lists ?? {}].find((part) =>
    Object.hasOwn(part, name),
  )
  if (written) return written[name]
  if (done.has(name)) return done.get(name)
  if (busy.has(name))
    refuse(`“${name}” needs itself (${[...busy, name].join(' → ')}).`)
  busy.add(name)
  try {
    const value = calculatedNamed(view, name)
    done.set(name, value)
    return value
  } finally {
    // After a refusal the next formula starts anew, so it is not told that the name needs itself.
    busy.delete(name)
  }
}
/** Calculates a table or a value of the record. Called by {@link valueNamed}. @example calculatedNamed(view, 'calls') // => 2 */
function calculatedNamed(view, name) {
  const { tables = {}, values = {} } = view.record
  if (Object.hasOwn(tables, name)) return tableOf(view, tables[name])
  return Object.hasOwn(values, name)
    ? askOf(view, values[name])
    : refuse(`Nothing is named “${name}”.`)
}
/**
 * Opens a record for one drawing with the inputs as they are now.
 * Called once for each drawing and each trial run, so nothing calculated before is read again.
 * @param record - A record whose form was checked.
 * @param inputs - The value of each input by its id.
 * @param run - The count of work.
 * @returns The view: `scope` gives the value of a name.
 * @example openView(record, { wait: 300 }).scope('calls') // => 2
 */
function openView(record, inputs, run = startRun()) {
  const view = { record, inputs, run, done: new Map(), busy: new Set() }
  view.scope = (name) => valueNamed(view, name)
  return view
}
/** Calculates a formula in a view. @example askOf(view, 'calls + 1') // => 3 */
function askOf(view, formula, scope = view.scope) {
  return evaluate(readTree(formula), scope, view.run)
}
/** The rows a part draws, each with the names its formulas read. A drawn row counts as a hundred steps, because the page builds elements for it. Called by the drawing of each part. @example rowsOf(view, 'keys', view.scope)[0].scope('fires') // => 300 */
function rowsOf(view, rows, outer) {
  const items = listIn(askOf(view, rows, outer), 'rows')
  spend(view.run, items.length * 100)
  return items.map((item, row) => ({
    item,
    row,
    scope: itemScope(item, row, items.length, outer),
  }))
}
/** Cuts a shown text into its words and its `{formulas}`. Called by {@link filledPieces} and by the checks. @example piecesOf('{calls} calls') // => [{ formula: 'calls' }, { words: ' calls' }] */
function piecesOf(template) {
  return template
    .split(/(\{\{|\}\}|\{[^{}]*\})/)
    .filter(Boolean)
    .map((piece) => {
      if (piece === '{{' || piece === '}}')
        return { words: piece[0], isBrace: true }
      return piece.startsWith('{') && piece.endsWith('}')
        ? { formula: piece.slice(1, -1) }
        : { words: piece }
    })
}
/** Fills the formulas of a shown text and keeps apart which piece was a result. @example filledPieces(view, '{calls} calls') // => [{ words: '2', isResult: true, formula: 'calls' }, { words: ' calls' }] */
function filledPieces(view, template, scope = view.scope) {
  return piecesOf(template).map((piece) =>
    piece.formula === undefined
      ? piece
      : {
          words: shownValue(askOf(view, piece.formula, scope), view.run),
          isResult: true,
          formula: piece.formula,
        },
  )
}
/** Fills the formulas of a shown text. @example filled(view, '{calls} calls') // => '2 calls' */
function filled(view, template, scope = view.scope) {
  return filledPieces(view, template, scope)
    .map(({ words }) => words)
    .join('')
}

// ---- Drawing: plain data of a closed list of elements ----

/** Joins neighbouring texts, as a browser reads them from printed markup. Called by {@link drawn}. @example joinedTexts(['a', 'b']) // => ['ab'] */
function joinedTexts(children) {
  const joined = []
  for (const child of children) {
    if (typeof child === 'string' && typeof joined.at(-1) === 'string')
      joined.push(joined.pop() + child)
    else if (child !== '') joined.push(child)
  }
  return joined
}
/**
 * Draws one element as plain data, which the publisher prints and the page script builds.
 * @param tag - One of {@link MODEL_TAGS} or {@link DRAWN_TAGS}.
 * @param attributes - Attributes of {@link MODEL_ATTRIBUTES}; `undefined` gives none.
 * @param children - Elements this function drew, texts and numbers; `undefined` gives none.
 * @throws For an element or an attribute that is not listed, and for a number that is none.
 * @example drawn('p', { class: 'xp-say' }, 'a < b')
 */
function drawn(tag, attributes, ...children) {
  if (!MODEL_TAGS.includes(tag) && !DRAWN_TAGS.includes(tag))
    throw new Error(`A small model is not drawn with <${tag}>.`)
  const kept = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => {
      if (!MODEL_ATTRIBUTES.includes(name) || Number.isNaN(value))
        throw new Error(`A small model is not drawn with ${name}="${value}".`)
      return [name, String(value)]
    })
  const listed = children
    .flat(3)
    .filter((child) => child !== undefined)
    .map((child) => (typeof child === 'object' ? child : String(child)))
  return {
    tag,
    attributes: Object.fromEntries(kept),
    children: joinedTexts(listed),
  }
}
/** The words of a drawn element, as `textContent` gives them for a printed one. Called by {@link operateModel}. @example wordsOf(drawn('p', {}, 'a', drawn('b', {}, 'b'))) // => 'ab' */
function wordsOf(node) {
  return typeof node === 'string' ? node : node.children.map(wordsOf).join('')
}
/** The class of a tone, which is a word of {@link TONES} or a formula that gives one or an empty text. @throws For another word. @example toneClassOf(view, 'hot', scope) // => ' xp-hot' */
function toneClassOf(view, tone, scope) {
  if (tone === undefined) return ''
  const word = TONES.includes(tone) ? tone : askOf(view, tone, scope)
  if (word === '') return ''
  return TONES.includes(word)
    ? ` xp-${word}`
    : refuse(
        `A tone is one of ${TONES.join(', ')} or an empty text, not ${inspected(word)}.`,
      )
}
/** A place in hundredths of a drawing's width, so it follows the column and its words keep their size. @example percent(0.5) // => '50%' */
function percent(share) {
  return `${Number((share * 100).toFixed(3))}%`
}
/** Whether a row of a part is drawn. @example isDrawn(view, 'calls', scope) // => true */
function isDrawn(view, when, scope) {
  return when === undefined || answerIn(askOf(view, when, scope))
}

// ---- The parts of a figure ----

/** The room a line of a drawing has at least, in pixels: over the article's width, in one of two figures side by side, and in one of several small ones. By it a drawing tells whether words fit, because the publisher has no page to measure. */
const LINE_WIDTHS = { whole: 400, half: 290, small: 180 }
/** The width up to which words stand inside a mark, in pixels; wider ones stand beside it. */
const MARK_WIDTH = 27
/** The radius of a mark with words in it and of one without, in pixels. */
const MARK_RADII = { worded: 11, bare: 5 }
/** The room words need in a drawing, in pixels. A Chinese, Japanese or Korean sign takes twice the room of a Latin one. @example widthOf('ab') // => 24.8 */
function widthOf(words) {
  return [...words].reduce(
    (sum, sign) => sum + (sign > '\u2e7f' ? 13.5 : 7.4),
    10,
  )
}
/** Words cut to a room, with a sign that says so; a screen reader gets all of them. Called by {@link drawMarks}. @example cutTo('a long name', 60) // => 'a lon…' */
function cutTo(words, room) {
  if (widthOf(words) <= room) return words
  const kept = [...words].slice(0, 80)
  while (kept.length && widthOf(`${kept.join('')}…`) > room) kept.pop()
  return `${kept.join('')}…`
}
/** A number of a part: written, or a formula that gives one. @example amountOf(view, 'wide / 2') // => 100 */
function amountOf(view, amount) {
  return typeof amount === 'number'
    ? amount
    : numberIn(askOf(view, amount), 'A place')
}
/** The distance between two marks of an axis: 1, 2 or 5 times a power of ten, so that at most `most` fit. Called by {@link axisOf}. @example tickStepOf(1800, 5) // => 500 */
function tickStepOf(span, most) {
  const least = span / most,
    power = 10 ** Math.floor(Math.log10(least))
  return [1, 2, 5, 10]
    .map((factor) => factor * power)
    .find((step) => step >= least * 0.999)
}
/** The ends of a timeline's axis, wide enough for every view, so the same length is the same amount in each case. Called by {@link drawnFor}. @throws When the axis has no length. @example timelineScaleOf({ from: 0, to: 'wait * 2' }, [view]) // => { from: 0, to: 600 } */
function timelineScaleOf(part, views) {
  const from = Math.min(...views.map((view) => amountOf(view, part.from))),
    to = Math.max(...views.map((view) => amountOf(view, part.to)))
  return to > from
    ? { from, to }
    : refuse('A timeline needs “to” above “from”.')
}
/** The axis of a timeline: where a time stands, and the times that are written below. Called by {@link drawTimeline}. @throws When a time lies outside of it. @example axisOf(view, { unit: 'ms' }, { from: 0, to: 1800, width: 400 }).placeOf(900) // => 0.5 */
function axisOf(view, { unit = '' }, { from, to, width }) {
  const step = tickStepOf(to - from, width > LINE_WIDTHS.half ? 5 : 3)
  // A sum such as 0.1 + 0.2 may lie a hair behind the end.
  const slack = (to - from) * 1e-9
  const placeOf = (time) =>
    time < from - slack || time > to + slack
      ? refuse(
          `A time of ${shownValue(time, view.run)} lies outside the timeline, ${shownValue(from, view.run)} to ${shownValue(to, view.run)}.`,
        )
      : (time - from) / (to - from)
  const start = Math.ceil(from / step - 1e-9),
    ticks = Array.from(
      { length: Math.floor(to / step + 1e-9) - start + 1 },
      (_nothing, index) => (start + index) * step,
    )
  const written = (time) => `${shownValue(time, view.run)}${unit && ` ${unit}`}`
  return { placeOf, written, ticks, width }
}
/** One line of a timeline: the marks of the axis behind, and what stands on it. @example lineOf(axis, [drawn('circle', { cx: '50%' })]) */
function lineOf(axis, content) {
  return drawn(
    'svg',
    { class: 'xp-track', 'aria-hidden': 'true' },
    axis.ticks.map((time) =>
      drawn('line', {
        class: 'xp-tick',
        x1: percent(axis.placeOf(time)),
        x2: percent(axis.placeOf(time)),
        y1: 0,
        y2: '100%',
      }),
    ),
    content,
  )
}
/** Puts marks or spans on as few lines as they need, so that none covers another. Called by {@link drawMarks} and {@link drawSpans}. @example stacked([{ start: 0, end: 0.5 }, { start: 0.2, end: 0.3 }]).length // => 2 */
function stacked(spans) {
  const lines = []
  for (const span of spans) {
    const free = lines.find((line) => line.at(-1).end <= span.start)
    if (free) free.push(span)
    else lines.push([span])
  }
  return lines
}
/** The rows of marks or spans that are drawn, with their words and their tone. Called by {@link drawMarks} and {@link drawSpans}. @example standingOf({ rows: 'keys', text: '{row}' }, view)[0].words // => '0' */
function standingOf({ rows, when, text = '', tone }, view) {
  return rowsOf(view, rows, view.scope)
    .filter(({ scope }) => isDrawn(view, when, scope))
    .map(({ scope }) => ({
      scope,
      words: filled(view, text, scope),
      tone: toneClassOf(view, tone, scope),
    }))
}
/** Places a mark: its words inside a circle, or beside a bar on the side with more room and cut to it. Called by {@link drawMarks}. @example placedMark({ place: 0.9, words: 'a long name' }, 400).isBefore // => true */
function placedMark({ place, words, tone }, width) {
  const isInside = widthOf(words) <= MARK_WIDTH,
    isBefore = place > 0.5
  const shown = isInside
    ? words
    : cutTo(words, (isBefore ? place : 1 - place) * width)
  const radius = words ? MARK_RADII.worded : MARK_RADII.bare
  const [before, behind] = isInside
    ? [radius + 1, radius + 1]
    : isBefore
      ? [widthOf(shown), 4]
      : [4, widthOf(shown)]
  return {
    place,
    tone,
    radius,
    isInside,
    isBefore,
    shown,
    start: place - before / width,
    end: place + behind / width,
  }
}
/** Draws one mark of a lane: a circle with one or two signs in it or none, or a bar with its words beside it. Called by {@link drawMarks}. @example drawMark(placedMark({ place: 0.5, words: 'a', tone: '' }, 400)) */
function drawMark({ place, tone, radius, isInside, isBefore, shown }) {
  if (isInside)
    return [
      drawn('circle', {
        class: `xp-shape${tone}`,
        cx: percent(place),
        cy: 14,
        r: radius,
      }),
      shown &&
        drawn(
          'text',
          {
            class: `xp-in${tone}`,
            x: percent(place),
            y: 18.5,
            'text-anchor': 'middle',
          },
          shown,
        ),
    ]
  return [
    drawn('rect', {
      class: `xp-shape${tone}`,
      x: percent(place),
      y: 3,
      width: 4,
      height: 22,
    }),
    drawn(
      'text',
      {
        class: 'xp-out',
        x: percent(place),
        dx: isBefore ? -6 : 10,
        'text-anchor': isBefore ? 'end' : 'start',
        y: 18.5,
      },
      shown,
    ),
  ]
}
/** Draws the marks of a lane, on more lines where their words would meet, and says them for a screen reader. Called by {@link drawLane}. @example drawMarks({ rows: 'keys', at: 'it', text: '{row}' }, axis, view) */
function drawMarks(marks, axis, view) {
  const shown = standingOf(marks, view).map(({ scope, words, tone }) => {
    const time = numberIn(askOf(view, marks.at, scope), 'at')
    return {
      time,
      words,
      ...placedMark({ place: axis.placeOf(time), words, tone }, axis.width),
    }
  })
  return {
    lines: stacked(shown).map((line) => lineOf(axis, line.map(drawMark))),
    said: shown.map(({ words, time }) =>
      `${words} at ${axis.written(time)}`.trim(),
    ),
  }
}
/** Draws one span of a lane with its words in it; a span too short for them stands without, because half a number would be a wrong one. Called by {@link drawSpans}. @example drawSpan({ start: 0, end: 0.5, words: 'a', tone: '' }, 400) */
function drawSpan({ start, end, words, tone }, lineWidth) {
  const width = Math.max(0.003, end - start),
    hasRoom = widthOf(words) <= width * lineWidth
  return [
    drawn('rect', {
      class: `xp-shape${tone}`,
      x: percent(start),
      y: 5,
      width: percent(width),
      height: 18,
    }),
    words && hasRoom
      ? drawn(
          'text',
          { class: `xp-in${tone}`, x: percent(start), dx: 6, y: 18.5 },
          words,
        )
      : undefined,
  ]
}
/** Draws the spans of a lane, on more lines when they overlap, and says them for a screen reader. Called by {@link drawLane}. @example drawSpans({ rows: 'waits', from: 'it', to: 'ends' }, axis, view) */
function drawSpans(spans, axis, view) {
  const shown = standingOf(spans, view).map(({ scope, words, tone }) => {
    const [from, to] = [spans.from, spans.to].map((end) =>
      numberIn(askOf(view, end, scope), 'from and to'),
    )
    if (to < from)
      refuse(
        `A span ends at ${shownValue(to, view.run)}, before it starts at ${shownValue(from, view.run)}.`,
      )
    return {
      from,
      to,
      words,
      tone,
      start: axis.placeOf(from),
      end: axis.placeOf(to),
    }
  })
  return {
    lines: stacked(shown).map((line) =>
      lineOf(
        axis,
        line.map((span) => drawSpan(span, axis.width)),
      ),
    ),
    said: shown.map(({ words, from, to }) =>
      `${words} ${axis.written(from)} to ${axis.written(to)}`.trim(),
    ),
  }
}
/** Draws a lane of a timeline: its name, its marks or spans, and the same as words, `none` for an empty one: a word shorter than any that Codebook hides. Called by {@link drawTimeline}. @example drawLane({ label: 'Key', marks }, axis, view) */
function drawLane({ label, marks, spans }, axis, view) {
  const { lines, said } = marks
    ? drawMarks(marks, axis, view)
    : drawSpans(spans, axis, view)
  return drawn(
    'div',
    { class: 'xp-lane' },
    drawn('span', { class: 'xp-name' }, filled(view, label)),
    drawn('span', { class: 'sr-only' }, `: ${said.join(', ') || 'none'}. `),
    drawn(
      'div',
      { class: 'xp-tracks' },
      lines.length ? lines : lineOf(axis, []),
    ),
  )
}
/** Draws a timeline: lanes one below the other over one axis. Called by {@link drawnFor}. @example drawTimeline(part, view, { from: 0, to: 1800, width: 400 }) */
function drawTimeline(part, view, scale) {
  const axis = axisOf(view, part, scale),
    anchorOf = (place) =>
      place < 0.05 ? 'start' : place > 0.93 ? 'end' : 'middle'
  const times = axis.ticks.map((time) =>
    drawn(
      'text',
      {
        class: 'xp-scale',
        x: percent(axis.placeOf(time)),
        y: 12,
        'text-anchor': anchorOf(axis.placeOf(time)),
      },
      axis.written(time),
    ),
  )
  return drawn(
    'div',
    { class: 'xp-timeline' },
    part.lanes.map((lane) => drawLane(lane, axis, view)),
    drawn(
      'div',
      { class: 'xp-lane' },
      drawn('span', { class: 'xp-name' }),
      drawn(
        'div',
        { class: 'xp-tracks' },
        drawn('svg', { class: 'xp-axis', 'aria-hidden': 'true' }, times),
      ),
    ),
  )
}
/** The length of each bar of a part. Called by {@link barsScaleOf} and {@link drawBars}. @throws For a length below 0. @example sizesOf({ rows: 'waits', size: 'ms' }, view) // => [100, 200] */
function sizesOf({ rows, size }, view) {
  return rowsOf(view, rows, view.scope).map(({ scope }) => {
    const length = numberIn(askOf(view, size, scope), 'size')
    return length < 0 ? refuse('A bar cannot be shorter than nothing.') : length
  })
}
/** The length that fills the width: `to`, or the longest bar over all views. Called by {@link drawnFor}. @throws When a bar is longer than `to`. @example barsScaleOf(part, [view]) // => { longest: 200 } */
function barsScaleOf(part, views) {
  const longest = Math.max(...views.flatMap((view) => sizesOf(part, view)), 0)
  if (part.to === undefined) return { longest: longest || 1 }
  const full = Math.max(...views.map((view) => amountOf(view, part.to)))
  return longest <= full && full > 0
    ? { longest: full }
    : refuse(`A bar of ${longest} is longer than “to”, ${full}.`)
}
/** Draws one bar for each row. Called by {@link drawnFor}. @example drawBars({ rows: 'waits', label: 'After try {it}', size: 'ms', text: '{ms} ms' }, view, { longest: 200 }) */
function drawBars(part, view, { longest }) {
  const sizes = sizesOf(part, view)
  return drawn(
    'div',
    { class: 'xp-bars' },
    rowsOf(view, part.rows, view.scope).map(({ row, scope }) => [
      drawn('span', { class: 'xp-name' }, filled(view, part.label, scope)),
      drawn(
        'svg',
        { class: 'xp-bar-line', 'aria-hidden': 'true' },
        drawn('rect', {
          class: `xp-shape${toneClassOf(view, part.tone, scope)}`,
          x: 0,
          y: 2,
          width: percent(sizes[row] / longest),
          height: 14,
        }),
      ),
      drawn('span', { class: 'xp-amount' }, filled(view, part.text, scope)),
    ]),
  )
}
/** Draws a sentence whose results stand out. An input that a piece names alone is its control there, once the page script runs. Called by {@link drawnFor}. @example drawProse({ text: 'Wait {wait} and try again.' }, view, {}, ui) */
function drawProse(part, view, _scale, ui) {
  return drawn(
    'p',
    { class: 'xp-prose' },
    filledPieces(view, part.text).map(({ words, isResult, formula }) => {
      const input = view.record.inputs.find(({ id }) => id === formula?.trim())
      if (input) return drawStepper(input, ui)
      return isResult ? drawn('b', {}, words) : words
    }),
  )
}
/** How each part of a figure is drawn, by its type: the scale all its drawings share, and one drawing. */
function partTable() {
  return {
    timeline: { scaleOf: timelineScaleOf, draw: drawTimeline },
    bars: { scaleOf: barsScaleOf, draw: drawBars },
    prose: { scaleOf: () => ({}), draw: drawProse },
  }
}
/** Draws a part for each view over one scale. Called by {@link drawModel} and by the checks. @returns One drawing for each view. @example drawnFor(part, [view], ui).length // => 1 */
function drawnFor(part, views, ui) {
  const { scaleOf, draw } = PARTS[part.type]
  const scale = {
    ...scaleOf(part, views),
    width:
      [LINE_WIDTHS.whole, LINE_WIDTHS.half][views.length - 1] ??
      LINE_WIDTHS.small,
  }
  return views.map((view) => draw(part, view, scale, ui))
}

// ---- The inputs ----

/** Writes a value the reader sets: every digit of it, so two steps never read alike. @example shownInput(1000.0001) // => '1000.0001' */
function shownInput(value) {
  return String(Number(value.toPrecision(15)))
}
/** An input's value with its unit. @example withUnit({ unit: 'ms' }, 300) // => '300 ms' */
function withUnit({ unit }, value) {
  return unit ? `${shownInput(value)} ${unit}` : shownInput(value)
}
/** Whether a part of a figure is a sentence that holds one of these inputs, so the reader changes it there. Called by {@link drawModel} and {@link isInProse}. @example holdsInput({ type: 'prose', text: 'Wait {wait} ms.' }, ['wait']) // => true */
function holdsInput({ type, text }, ids) {
  return (
    type === 'prose' &&
    piecesOf(text).some(({ formula }) => ids.includes(formula?.trim()))
  )
}
/** Whether an input stands inside a sentence of the figure, so it needs no control of its own. Called by {@link drawControls}. @example isInProse(record, 'wait') // => true */
function isInProse({ show }, id) {
  return show.some((part) => holdsInput(part, [id]))
}
/** The most signs a value of an input can have, so its field shows all of them. Called by {@link drawStepper}. @example signCountOf({ min: 0, max: 1, step: 0.05 }) // => 4 */
function signCountOf({ min, max, step }) {
  const digits = (String(step).split('.')[1] ?? '').length
  return Math.min(
    12,
    Math.max(
      ...[min, max].map((end) => end.toFixed(Math.min(9, digits)).length),
    ),
  )
}
/** Draws an input inside a sentence: a field with a button on each side, or its value while no script runs. The arrow keys in the field do what the buttons do, so the Tab key passes them. Called by {@link drawProse}. @example drawStepper(input, ui) */
function drawStepper(input, ui) {
  const value = ui.inputs[input.id]
  if (!ui.isLive) return drawn('b', {}, shownInput(value))
  const press = (by, sign, word) =>
    drawn(
      'button',
      {
        type: 'button',
        tabindex: -1,
        'aria-label': `${input.label}, ${word}`,
        'data-by': by,
        'data-input': input.id,
      },
      sign,
    )
  return drawn(
    'span',
    { class: 'xp-stepper' },
    press(-1, '−', 'less'),
    drawn('input', {
      type: 'number',
      class: `xp-wide-${signCountOf(input)}`,
      'aria-label': input.unit ? `${input.label}, ${input.unit}` : input.label,
      min: input.min,
      max: input.max,
      step: input.step,
      value,
      'data-input': input.id,
    }),
    press(1, '+', 'more'),
  )
}
/** Draws a slider with its name before it and its value behind it; the clock of a Simulation has the button that starts it. The slider says its value itself, so the shown one is not said again. Called by {@link drawControls}. @example drawSlider(input, ui) */
function drawSlider(input, ui) {
  const value = ui.inputs[input.id],
    id = `${ui.prefix}-input-${input.id}`
  return drawn(
    'div',
    { class: 'xp-field' },
    drawn('label', { for: id }, input.label),
    drawn('input', {
      type: 'range',
      id,
      min: input.min,
      max: input.max,
      step: input.step,
      value,
      'aria-valuetext': withUnit(input, value),
      'data-input': input.id,
    }),
    drawn('output', { for: id, 'aria-live': 'off' }, withUnit(input, value)),
    input.type === 'clock'
      ? drawn(
          'button',
          { type: 'button', 'data-run': '' },
          ui.isRunning ? 'Pause' : 'Run',
        )
      : undefined,
  )
}
/** Draws the controls of the inputs that stand in no sentence, or says what the first state stands for while no script runs. Called by {@link drawModel}. @example drawControls(record, ui) */
function drawControls(record, ui) {
  const inputs = record.inputs.filter(({ id }) => !isInProse(record, id))
  if (!inputs.length) return undefined
  if (!ui.isLive)
    return drawn(
      'p',
      { class: 'xp-given' },
      inputs
        .map(
          (input) => `${input.label}: ${withUnit(input, ui.inputs[input.id])}`,
        )
        .join(', '),
    )
  return drawn(
    'div',
    { class: 'xp-fields' },
    inputs.map((input) => drawSlider(input, ui)),
  )
}

// ---- The whole figure ----

/** The first line of `say` whose condition holds; a plain text always does. Called by {@link drawSentence} and by the checks. @example sentenceOf(view, 'All of it.') // => { text: 'All of it.' } */
function sentenceOf(view, say) {
  const lines = typeof say === 'string' ? [{ text: say }] : say
  return (
    lines.find(({ when }) => isDrawn(view, when, view.scope)) ??
    refuse('No line of “say” fits; write a last one without “when”.')
  )
}
/** Draws the sentence with the result. A screen reader hears it whole after each change, and once at the end while a Simulation runs. Called by {@link drawModel} and by the checks. @example drawSentence(view, 'All of it.', ui) */
function drawSentence(view, say, ui) {
  const { text, tone } = sentenceOf(view, say)
  return drawn(
    'p',
    {
      class: `xp-say${toneClassOf(view, tone, view.scope)}`,
      'aria-live': ui.isRunning ? 'off' : 'polite',
      'aria-atomic': 'true',
    },
    filledPieces(view, text).map(({ words, isResult }) =>
      isResult ? drawn('b', {}, words) : words,
    ),
  )
}
/** The views the parts of a model are drawn from: its own, or one for each case, in which the name of the cases has that case's value. Called by {@link drawModel} and by the checks. @example viewsOf(record, view).length // => 1 */
function viewsOf({ cases }, view) {
  if (!cases) return [view]
  return cases.values.map(({ is }) =>
    openView(view.record, { ...view.inputs, [cases.id]: is }, view.run),
  )
}
/** Draws the parts of every case in a figure of its own, in the same order and over the same scales. Called by {@link drawModel}. @example drawCases(record.cases, views, [[drawing, drawing]]) */
function drawCases({ values }, views, drawings) {
  return drawn(
    'div',
    { class: values.length === 2 ? 'xp-cases xp-two' : 'xp-cases' },
    values.map(({ label }, index) =>
      drawn(
        'div',
        { class: 'xp-case' },
        drawn('p', { class: 'xp-case-name' }, filled(views[index], label)),
        drawings.map((drawing) => drawing[index]),
      ),
    ),
  )
}
/** Where a model stands before the learner touches it. @example startOf(record).inputs // => { wait: 300 } */
function startOf(record, prefix = 'xp') {
  return {
    inputs: Object.fromEntries(
      record.inputs.map(({ id, start }) => [id, start]),
    ),
    prefix,
    isLive: false,
    isRunning: false,
    note: '',
  }
}
/** Whether every input stands where it began. Called by {@link drawModel} for the Reset button. @example isAtStart(record, ui) // => true */
function isAtStart(record, ui) {
  return record.inputs.every(({ id, start }) => ui.inputs[id] === start)
}
/** Says of every small model what it is not, beside its controls and as long as it is in view. */
const MODEL_LABEL = 'Small model, not real execution'
/**
 * Draws a model as it stands now: its label, its inputs beside the sentence they lead to, and its parts.
 * Called by the publisher for the first state and by the page script after each change.
 * @param record - A record whose form was checked.
 * @param ui - The inputs as they are now, whether the page script runs, and what it has to say.
 * @returns The drawing as plain data.
 * @throws A sentence when a formula cannot be calculated.
 * @example drawModel(record, startOf(record)) // draws the first state
 */
function drawModel(record, ui) {
  const view = openView(record, ui.inputs),
    views = viewsOf(record, view),
    ids = record.inputs.map(({ id }) => id)
  const operated = record.show
    .filter((part) => holdsInput(part, ids))
    .map((part) => drawnFor(part, [view], ui))
  const drawings = record.show
    .filter((part) => !holdsInput(part, ids))
    .map((part) => drawnFor(part, views, ui))
  return drawn(
    'div',
    { class: 'xp-model' },
    drawn(
      'p',
      { class: 'xp-tag' },
      drawn('span', {}, MODEL_LABEL),
      ui.isLive
        ? drawn(
            'button',
            {
              type: 'button',
              'data-reset': '',
              'aria-disabled': String(isAtStart(record, ui)),
            },
            'Reset',
          )
        : undefined,
    ),
    drawn(
      'div',
      { class: 'xp-operate' },
      drawControls(record, ui),
      operated,
      drawSentence(view, record.say, ui),
    ),
    ui.isLive
      ? drawn('p', { class: 'xp-note', 'aria-live': 'polite' }, ui.note)
      : undefined,
    drawn(
      'div',
      { class: 'xp-view' },
      record.cases ? drawCases(record.cases, views, drawings) : drawings,
    ),
  )
}

// ---- In the page ----

/** Builds a drawn element. Every name comes from the closed lists and every text becomes a text node, so nothing of a record is read as markup. Called by {@link patchChildren}. @example builtNode(document, drawn('p', {}, 'a')) */
function builtNode(root, node) {
  if (typeof node === 'string') return root.createTextNode(node)
  const element = DRAWN_TAGS.includes(node.tag)
    ? root.createElementNS('http://www.w3.org/2000/svg', node.tag)
    : root.createElement(node.tag)
  patchElement(element, node)
  return element
}
/** Whether an element of the page can become a drawn one without being replaced. Called by {@link patchChildren}. @example isLike(element, node) // => true */
function isLike(present, node) {
  return typeof node === 'string'
    ? present.nodeType === 3
    : present.localName === node.tag
}
/** Gives an element the attributes of a drawn one and takes every other away. Called by {@link patchElement}. @example patchAttributes(element, { class: 'xp-say' }) */
function patchAttributes(element, attributes) {
  for (const name of element.getAttributeNames())
    if (!Object.hasOwn(attributes, name)) element.removeAttribute(name)
  for (const [name, value] of Object.entries(attributes))
    if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}
/** Gives an element the attributes and the children of a drawn one. A field the learner types into keeps its text; a slider always stands at the value the figure shows. Called by {@link builtNode} and {@link patchChildren}. @example patchElement(element, node) */
function patchElement(element, { attributes, children }) {
  patchAttributes(element, attributes)
  const isTypedInto =
    attributes.type === 'number' &&
    element === element.ownerDocument.activeElement
  if (element.localName === 'input' && !isTypedInto)
    element.value = attributes.value
  patchChildren(element, children)
}
/** Turns the children of an element into the drawn ones and keeps every element that can stay, so the keyboard keeps its place and a slider can be dragged on. Called by {@link redraw}. @example patchChildren(body, drawModel(record, ui).children) */
function patchChildren(parent, children) {
  children.forEach((node, index) => {
    const present = parent.childNodes[index]
    if (!present) parent.append(builtNode(parent.ownerDocument, node))
    else if (!isLike(present, node))
      present.replaceWith(builtNode(parent.ownerDocument, node))
    else if (typeof node !== 'string') patchElement(present, node)
    else if (present.data !== node) present.data = node
  })
  while (parent.childNodes.length > children.length) parent.lastChild.remove()
}
/** Says which numbers an input takes. Called by {@link leftInput} and, for the reader without the script, by {@link takenBy}. @example rangeOf({ min: 0, max: 600, step: 10, unit: 'ms' }) // => '0 to 600 ms in steps of 10' */
function rangeOf({ min, max, step, unit }) {
  return `${shownInput(min)} to ${withUnit({ unit }, max)}${step === 1 ? '' : ` in steps of ${shownInput(step)}`}`
}
/** Whether a value is a number an input takes: inside its ends and on one of its steps. @example isTaken({ min: 0, max: 10, step: 5 }, 7) // => false */
function isTaken({ min, max, step }, value) {
  const steps = (value - min) / step
  return (
    typeof value === 'number' &&
    value >= min &&
    value <= max &&
    Math.abs(steps - Math.round(steps)) < 1e-6
  )
}
/** Takes over what a learner typed or moved, when the input takes it. Called by {@link operateModel}. @returns Whether it did. @example changedInput(record, ui, 'wait', '310') // => true */
function changedInput(record, ui, id, typed) {
  const input = record.inputs.find((candidate) => candidate.id === id),
    value = typed.trim() === '' ? NaN : Number(typed)
  if (!isTaken(input, value)) return false
  // A hand on the clock takes it over.
  if (input.type === 'clock') stopRun(ui)
  ui.note = ''
  ui.inputs = { ...ui.inputs, [id]: value }
  return true
}
/** Ends the typing in a field: a number the input does not take changes nothing, and a note says which ones it takes. Called by {@link operateModel}. @example leftInput(record, ui, field) */
function leftInput(record, ui, { dataset, value }) {
  // A slider that went back from a state nobody can draw ends here too, and the note that says why stays.
  if (
    Number(value) === ui.inputs[dataset.input] ||
    changedInput(record, ui, dataset.input, value)
  )
    return
  const input = record.inputs.find(
    (candidate) => candidate.id === dataset.input,
  )
  ui.note = `${input.label} takes ${rangeOf(input)}.`
}
/** Moves an input by one of its steps and stops at its ends. Called by {@link operateModel} for the buttons of a sentence and by {@link startRunning} for the clock. @example steppedInput(record, ui, 'wait', 1) */
function steppedInput(record, ui, id, by) {
  const { min, max, step } = record.inputs.find(
    (candidate) => candidate.id === id,
  )
  const value = Number((ui.inputs[id] + by * step).toFixed(9))
  ui.note = ''
  ui.inputs = { ...ui.inputs, [id]: Math.min(max, Math.max(min, value)) }
}
/** How long each step of a running clock stays, in milliseconds. */
const RUN_STEP_MS = 250
/** Ends the run of a clock. Called for Pause, Reset, the end of the clock, a hand on it, and a state that cannot be drawn. @example stopRun(ui) */
function stopRun(ui) {
  clearInterval(ui.timer)
  ui.isRunning = false
}
/** Moves the clock of a Simulation step by step to its end, from its beginning when it stands there already. It starts only when the reader presses Run. With reduced motion it shows the end at once. Called by {@link pressedButton}. @example startRunning(record, ui, show) */
function startRunning(record, ui, show) {
  const { id, min, max } = record.inputs.find(({ type }) => type === 'clock')
  const moveTo = (time) => {
    ui.inputs = { ...ui.inputs, [id]: time }
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return moveTo(max)
  if (ui.inputs[id] >= max) moveTo(min)
  ui.isRunning = true
  ui.timer = setInterval(() => {
    steppedInput(record, ui, id, 1)
    if (ui.inputs[id] >= max) stopRun(ui)
    show()
  }, RUN_STEP_MS)
}
/** Does what a pressed button of a model says. Called by {@link operateModel}. @example pressedButton(record, ui, button, show) */
function pressedButton(record, ui, { dataset }, show) {
  if (dataset.by)
    return steppedInput(record, ui, dataset.input, Number(dataset.by))
  ui.note = ''
  const wasRunning = ui.isRunning
  stopRun(ui)
  if (dataset.run === undefined) ui.inputs = startOf(record).inputs
  else if (!wasRunning) startRunning(record, ui, show)
}
/** Draws a model again after a change. When the new state cannot be drawn, the last one stays and a note says why. Called by {@link operateModel}. @example redraw(body, record, ui) */
function redraw(body, record, ui) {
  try {
    patchChildren(body, drawModel(record, ui).children)
    ui.lastInputs = ui.inputs
  } catch (error) {
    stopRun(ui)
    ui.note = error.isSaid ? error.message : 'This figure cannot show that.'
    ui.inputs = ui.lastInputs
    patchChildren(body, drawModel(record, ui).children)
  }
}
/**
 * Makes one printed model operable. It is taken over only when its record draws exactly what is printed; any other figure stays as it is and readable.
 * Called by {@link startModels} for each model of a page.
 * @param body - The printed drawing, which carries its record.
 * @returns Whether the figure was taken over.
 * @example operateModel(document.querySelector('[data-model]')) // => true
 */
function operateModel(body) {
  const figure = body.closest('figure'),
    record = JSON.parse(body.dataset.model),
    ui = startOf(record, figure.id)
  if (wordsOf(drawModel(record, ui)) !== body.textContent) return false
  ui.isLive = true
  redraw(body, record, ui)
  const show = () => redraw(body, record, ui)
  // Half a number says nothing yet: only leaving the field, or Enter in it, complains.
  body.addEventListener('input', ({ target }) => {
    if (changedInput(record, ui, target.dataset.input, target.value)) show()
  })
  body.addEventListener('change', ({ target }) => {
    leftInput(record, ui, target)
    show()
    // Also a field that keeps the keyboard shows the number that counts.
    target.value = ui.inputs[target.dataset.input]
  })
  body.addEventListener('click', ({ target }) => {
    const button = target.closest('button')
    if (!button) return
    pressedButton(record, ui, button, show)
    show()
  })
  figure.dataset.live = ''
  return true
}
/** Makes the small models of a page operable; one that fails to start stops no other. The last line of the script of {@link MODELS}. @example startModels(document) */
function startModels(root) {
  for (const body of root.querySelectorAll(
    'figure[data-explainer] [data-model]',
  )) {
    try {
      operateModel(body)
    } catch {
      /* The printed first state stands. */
    }
  }
}

// ---- What the page script is made of ----

/** The trees read so far, by their formula. */
const READ_TREES = new Map()
/** The tables of small functions, made once: here for the publisher, and by the first lines of the page script. */
const TABLES = {
  SIGNS: signTable,
  FUNCTIONS: functionTable,
  ITEM_FUNCTIONS: itemFunctionTable,
  NODES: nodeTable,
  PARTS: partTable,
}
const [SIGNS, FUNCTIONS, ITEM_FUNCTIONS, NODES, PARTS] = Object.values(
  TABLES,
).map((make) => make())
/** The plain constants the page script needs, by their name. */
const PAGE_CONSTANTS = {
  MODEL_LIMITS,
  TONES,
  SIGN_LEVELS,
  SIGN_WORDS,
  MODEL_TAGS,
  DRAWN_TAGS,
  MODEL_ATTRIBUTES,
  MARK_WIDTH,
  MARK_RADII,
  LINE_WIDTHS,
  MODEL_LABEL,
  RUN_STEP_MS,
}
/** Every function of the page script, each written so that it needs only the others of this list, the constants and the tables. */
const PAGE_FUNCTIONS = [
  refuse,
  spend,
  startRun,
  tokenOf,
  tokensOf,
  takeSign,
  needSign,
  readItems,
  readNamed,
  readFirst,
  readPath,
  readSigned,
  readLevel,
  plainSignOf,
  deeper,
  readChoice,
  readTree,
  inspected,
  numberIn,
  textIn,
  listIn,
  answerIn,
  sized,
  shownNumber,
  shownInput,
  shownPlain,
  writtenValue,
  shownValue,
  textOfValue,
  orderOf,
  isSame,
  added,
  divisorIn,
  numbersIn,
  digitsIn,
  countedUp,
  slicedPart,
  fieldOf,
  itemAt,
  itemScope,
  calledFunction,
  evaluate,
  writtenCells,
  columnScope,
  tableOf,
  valueNamed,
  calculatedNamed,
  openView,
  askOf,
  rowsOf,
  piecesOf,
  filledPieces,
  filled,
  joinedTexts,
  drawn,
  wordsOf,
  toneClassOf,
  percent,
  isDrawn,
  widthOf,
  cutTo,
  amountOf,
  tickStepOf,
  timelineScaleOf,
  axisOf,
  lineOf,
  stacked,
  standingOf,
  placedMark,
  drawMark,
  drawMarks,
  drawSpan,
  drawSpans,
  drawLane,
  drawTimeline,
  sizesOf,
  barsScaleOf,
  drawBars,
  drawProse,
  drawnFor,
  withUnit,
  holdsInput,
  isInProse,
  signCountOf,
  drawStepper,
  drawSlider,
  drawControls,
  sentenceOf,
  drawSentence,
  viewsOf,
  drawCases,
  startOf,
  isAtStart,
  drawModel,
  builtNode,
  isLike,
  patchAttributes,
  patchElement,
  patchChildren,
  rangeOf,
  isTaken,
  changedInput,
  leftInput,
  steppedInput,
  stopRun,
  startRunning,
  pressedButton,
  redraw,
  operateModel,
  startModels,
]
/** The lines of the page script before its functions: the constants and the tables, each written as code. Called by the `script` of {@link MODELS}. @example pageLines()[0] // => 'const MODEL_LIMITS = {…};' */
const pageLines = () => [
  ...Object.entries(PAGE_CONSTANTS).map(
    ([name, value]) => `const ${name} = ${JSON.stringify(value)};`,
  ),
  ...Object.entries(TABLES).map(
    ([name, make]) => `const ${name} = ${make.name}();`,
  ),
  'const READ_TREES = new Map();',
  ...Object.values(TABLES).map(String),
]

// ---- Checks: the publisher's part ----

/** Bounds of a record: its sources, the characters of its texts, the names of a list of constants or columns, the parts of a figure, the results an author worked out, and the steps of an input and of a clock. */
const RECORD_LIMITS = {
  sources: 8,
  simplifies: 300,
  label: 40,
  unit: 12,
  sentence: 300,
  names: 12,
  constants: 600,
  parts: 4,
  lanes: 6,
  results: 12,
  steps: 2_000,
  clockSteps: 240,
}
/** A name of a record: a letter first, so none is `__proto__`, which an object would take for its prototype. */
const MODEL_NAME = /^[A-Za-z]\w{0,31}$/
/** The words a formula reads for itself, so nothing of a record may take one as its name. */
const FORMULA_WORDS = [...ITEM_NAMES, ...SIGN_WORDS, 'true', 'false']
/** A sign nobody sees. A browser changes most of them when it reads a page, so the printed words would no longer be the calculated ones. */
const UNSEEN_SIGN = /[\x00-\x08\x0b-\x1f\x7f]/

/** Notes what is wrong with a formula or a shown text instead of ending the check. Called by the forms below. @example noted('when', report, () => readTree('a +')) // notes "when: ends too early: “a +”." */
function noted(place, report, read) {
  try {
    return read()
  } catch (error) {
    if (!error.isSaid) throw error
    report.add(place, error.message)
    return undefined
  }
}
/** Checks one piece of a shown text: a formula that can be read, or words without a single brace. Called by the form of a shown text in {@link modelKindsOf}. @example checkPiece({ words: 'a {' }, 'say', report) // notes "say: has a brace without its other one; …" */
function checkPiece({ formula: text, words, isBrace }, place, report) {
  if (text !== undefined) noted(place, report, () => readTree(text))
  else if (!isBrace && /[{}]/.test(words))
    report.add(
      place,
      'has a brace without its other one; a formula stands in {…}, and {{ shows a brace.',
    )
}
/** Marks what a form reads, so that {@link formulasIn} finds every formula of a record. @example reading('formula', check).reads // => 'formula' */
const reading = (reads, check) => Object.assign(check, { reads })
/** A formula. @example formula('a +', 'when', report) // notes "when: ends too early: “a +”." */
const formula = reading('formula', (value, place, report) => {
  if (typeof value !== 'string' || !value.trim())
    return report.add(
      place,
      'must be a formula: one line of text, such as "wait + 1".',
    )
  if (UNSEEN_SIGN.test(value))
    return report.add(place, 'holds a control character; write plain text.')
  noted(place, report, () => readTree(value))
})
/** A formula or a number. @example amount(300, 'to', report) */
const amount = reading('amount', (value, place, report) => {
  if (!Number.isFinite(value)) formula(value, place, report)
})
/** A colour's meaning: one of {@link TONES}, or a formula that gives one. @example tone('hot', 'tone', report) */
const tone = reading('tone', (value, place, report) => {
  if (!TONES.includes(value)) formula(value, place, report)
})
/** What a field does with a formula nobody marked as one: it keeps it as text. For each kind of field, how to write it instead. Read by {@link checkKeptTexts}. */
const KEPT_ADVICE = {
  braces: (text) => `write it in braces: "{${text}}".`,
  cell: (text) => `begin it with “=”: "=${text}".`,
  constant: () => 'write it under “values”, whose formulas are calculated.',
  words: () =>
    'write plain words, because only the texts of “show”, “say” and “cases” calculate.',
}
/** Marks a form whose field keeps a text as it is. @param stands - Where a result belongs: `row` for a text beside each row, `result` for a sentence; none for a name. @example keeping('words', textOf(40)).keeps // => 'words' */
const keeping = (keeps, check, stands) =>
  Object.assign(check, { keeps, stands })

/**
 * Builds the forms of the small models and their kinds.
 * Called once, for {@link MODELS}.
 * @returns Each kind by its name.
 * @example modelKinds().get('live-figure').namesAllAtOnce // => true
 */
function modelKinds() {
  /** A text with `{formulas}` in it; `most` bounds its own words, and `stands` says where a result belongs ({@link keeping}). */
  const shownText = (most, stands) =>
    keeping(
      'braces',
      reading('template', (value, place, report) => {
        const before = report.problems.length
        textOf(MODEL_LIMITS.text)(value, place, report)
        if (report.problems.length > before) return
        const pieces = piecesOf(value),
          written = pieces.reduce(
            (sum, { words = '' }) => sum + words.length,
            0,
          )
        if (written > most)
          report.add(
            place,
            `has ${written} characters beside its formulas; at most ${most} fit.`,
          )
        for (const piece of pieces) checkPiece(piece, place, report)
      }),
      stands,
    )
  /** A plain text, which takes no formula. */
  const plainText = (most) => keeping('words', textOf(most))
  /** An object whose names the author chooses. */
  const namedForm = (named) =>
    Object.assign(
      (value, place, report) => checkNamed(value, named, place, report),
      { named },
    )

  const laneForm = objectOf({
    label: shownText(RECORD_LIMITS.label),
    marks: optional(
      objectOf({
        rows: formula,
        at: formula,
        text: optional(shownText(RECORD_LIMITS.label, 'row')),
        when: optional(formula),
        tone: optional(tone),
      }),
    ),
    spans: optional(
      objectOf({
        rows: formula,
        from: formula,
        to: formula,
        text: optional(shownText(RECORD_LIMITS.label, 'row')),
        when: optional(formula),
        tone: optional(tone),
      }),
    ),
  })
  /** The form of one variant; its `type` has chosen it already. */
  const part = (fields) => objectOf({ type: textOf(20), ...fields })
  const partForm = variantForm({
    timeline: part({
      from: amount,
      to: amount,
      unit: optional(plainText(RECORD_LIMITS.unit)),
      lanes: listForm(1, RECORD_LIMITS.lanes, laneForm),
    }),
    bars: part({
      rows: formula,
      label: shownText(RECORD_LIMITS.label),
      size: formula,
      to: optional(amount),
      text: shownText(RECORD_LIMITS.label, 'row'),
      tone: optional(tone),
    }),
    prose: part({ text: shownText(600, 'result') }),
  })
  const inputFields = {
    id: modelName,
    label: plainText(RECORD_LIMITS.label),
    min: plainNumber,
    max: plainNumber,
    step: plainNumber,
    start: plainNumber,
    unit: optional(plainText(RECORD_LIMITS.unit)),
  }
  const inputForm = variantForm({
    number: part(inputFields),
    clock: part(inputFields),
  })
  const casesForm = ([least, most]) =>
    objectOf({
      id: modelName,
      values: listForm(
        least,
        most,
        objectOf({ is: caseValue, label: shownText(RECORD_LIMITS.label) }),
      ),
    })
  const sayText = shownText(RECORD_LIMITS.sentence, 'result'),
    sayLines = listForm(
      1,
      8,
      objectOf({
        when: optional(formula),
        text: sayText,
        tone: optional(tone),
      }),
    )
  const sayForm = Object.assign(
    (value, place, report) =>
      (Array.isArray(value) ? sayLines : sayText)(value, place, report),
    sayLines,
    sayText,
  )
  const modelFields = ({ inputs, cases }) => ({
    sources: listForm(1, RECORD_LIMITS.sources, objectOf(CITED_FIELDS)),
    simplifies: plainText(RECORD_LIMITS.simplifies),
    inputs: listForm(1, inputs, inputForm),
    ...(cases && { cases: casesForm(cases) }),
    lists: optional(
      namedForm(
        keeping('constant', (value, place, report) =>
          constant(value, place, report),
        ),
      ),
    ),
    tables: optional(
      namedForm(
        objectOf({
          from: optional(formula),
          rows: optional(listForm(1, MODEL_LIMITS.list, writtenRow)),
          columns: optional(namedForm(formula)),
        }),
      ),
    ),
    values: optional(namedForm(formula)),
    show: listForm(1, RECORD_LIMITS.parts, partForm),
    say: sayForm,
    expect: listForm(
      2,
      RECORD_LIMITS.results,
      objectOf({ with: givenInputs, is: formula }),
    ),
  })
  const kind = (limits, checkKind = checkNoClock) => {
    const fields = modelFields(limits)
    return {
      fields,
      namesAllAtOnce: true,
      check: (record, read, report) => {
        checkModel(
          record,
          fields,
          report,
          () => checkKind(record, report),
          (source, place) => checkCitation(source, place, read, report),
        )
      },
      draw: drawModelFigure,
      explanationOf: ({ simplifies }) => [simplifies],
      wordsOf: triedWordsOf,
    }
  }
  return new Map([
    ['live-figure', kind({ inputs: 3 })],
    ['reactive-document', kind({ inputs: 5 }, checkReactiveDocument)],
    ['simulation', kind({ inputs: 4 }, checkSimulation)],
    ['small-multiples', kind({ inputs: 2, cases: [3, 12] })],
    ['side-by-side-mechanism', kind({ inputs: 3, cases: [2, 2] })],
  ])
}
/** A written number. @example plainNumber('3', 'min', report) // notes "min: must be a number." */
const plainNumber = (value, place, report) => {
  if (!Number.isFinite(value)) report.add(place, 'must be a number.')
}
/** What the name of the cases stands for in one case. @example caseValue([1], 'cases.values[0].is', report) // notes "cases.values[0].is: must be a number or a text." */
const caseValue = (value, place, report) => {
  if (typeof value !== 'string' && !Number.isFinite(value))
    report.add(place, 'must be a number or a text.')
  else constant(value, place, report)
}
/** Checks an object whose names the author chooses: every name can stand in a formula. Called for `lists`, `tables`, `values` and `columns`. @example checkNamed({ 'a b': 1 }, constant, 'lists', report) */
function checkNamed(value, form, place, report) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return report.add(
      place,
      'must be an object that gives each name its value.',
    )
  const names = Object.keys(value)
  if (names.length > RECORD_LIMITS.names)
    return report.add(
      place,
      `has ${names.length} names; at most ${RECORD_LIMITS.names} fit.`,
    )
  for (const name of names) {
    modelName(name, place, report)
    if (MODEL_NAME.test(name)) form(value[name], `${place}.${name}`, report)
  }
}
/** A name that can stand in a formula. Called for the id of an input and, by {@link checkNamed}, for every name an author chooses. @example modelName('wait-ms', 'inputs[0].id', report) // notes "inputs[0].id: “wait-ms” is no name a formula can read; …" */
const modelName = (value, place, report) => {
  const shown = String(value).slice(0, 40)
  if (typeof value !== 'string' || !MODEL_NAME.test(value))
    report.add(
      place,
      `“${shown}” is no name a formula can read; use letters, digits and “_”, a letter first, at most 32.`,
    )
  else if (FORMULA_WORDS.includes(value))
    report.add(
      place,
      `“${shown}” is a word of the formulas; take another name.`,
    )
}
/** The number of plain values in a constant, or Infinity when something else stands in it, such as a number too large for JSON. Called by {@link constant}. @example plainCountOf([1, [2, 3]]) // => 3 */
function plainCountOf(value, depth = 0) {
  if (['string', 'boolean'].includes(typeof value) || Number.isFinite(value))
    return 1
  if (!Array.isArray(value) || depth > 2) return Infinity
  return value.reduce((sum, item) => sum + plainCountOf(item, depth + 1), 0)
}
/** A constant: a number, a text, true or false, or a list of these. @example constant([0, 130], 'lists.times', report) */
const constant = (value, place, report) => {
  const count = plainCountOf(value)
  if (count === Infinity)
    report.add(
      place,
      'must be a number, a text, true, false or a list of these.',
    )
  else if (count > RECORD_LIMITS.constants)
    report.add(
      place,
      `holds ${count} values; at most ${RECORD_LIMITS.constants} fit.`,
    )
  else if (
    [value]
      .flat(Infinity)
      .some((item) => typeof item === 'string' && UNSEEN_SIGN.test(item))
  )
    report.add(place, 'holds a control character; write plain text.')
}
/** A written row of a table: names with plain values; a text that starts with “=” is a formula. @example writtenRow({ name: 'a', at: '=wait' }, 'rows[0]', report) */
const writtenRow = Object.assign(
  (value, place, report) =>
    checkNamed(
      value,
      (cell, at) => {
        if (typeof cell === 'string' && cell.startsWith('='))
          formula(cell.slice(1), at, report)
        else constant(cell, at, report)
      },
      place,
      report,
    ),
  { isRow: true },
)
/** The inputs an expected result is worked out for. @example givenInputs({ wait: 0 }, 'expect[0].with', report) */
const givenInputs = (value, place, report) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    report.add(
      place,
      'must be an object that gives each input its value, such as { "wait": 0 }.',
    )
}

/** Lists what stands directly in a value with the form each has. Called by {@link formulasIn}. @example formsBelow([1], { items: plainNumber }, 'a') // => [{ value: 1, form: plainNumber, place: 'a[0]' }] */
function formsBelow(value, form, place) {
  if (form.variants)
    return [{ value, form: variantFormOf(form.variants, value) ?? {}, place }]
  if (Array.isArray(value))
    return form.items
      ? value.map((item, index) => ({
          value: item,
          form: form.items,
          place: `${place}[${index}]`,
        }))
      : []
  if (typeof value !== 'object' || value === null) return []
  const formOf = (name) => form.named ?? form.fields?.[name] ?? {}
  return Object.entries(value).map(([name, item]) => ({
    value: item,
    form: formOf(name),
    place: place ? `${place}.${name}` : name,
  }))
}
/** The formulas one value holds itself. Called by {@link formulasIn}. @example formulasOfValue('{a} calls', { reads: 'template' }) // => ['a'] */
function formulasOfValue(value, form) {
  if (form.isRow)
    return Object.values(value ?? {})
      .filter((cell) => typeof cell === 'string' && cell.startsWith('='))
      .map((cell) => cell.slice(1))
  if (
    typeof value !== 'string' ||
    (form.reads === 'tone' && TONES.includes(value))
  )
    return []
  if (form.reads === 'template')
    return piecesOf(value).flatMap(({ formula: text }) =>
      text === undefined ? [] : [text],
    )
  return form.reads ? [value] : []
}
/** Lists every value of a record, however deep, with its form and its place. Called by {@link formulasIn} and {@link checkKeptTexts}. @example entriesIn(record, fields)[1].place // => 'id' */
function entriesIn(record, fields) {
  const entries = [{ value: record, form: { fields }, place: '' }]
  // The list grows while it is read, until nothing holds another value.
  for (const { value, form, place } of entries)
    entries.push(...formsBelow(value, form, place))
  return entries
}
/** Reads a text as a formula. Called by {@link formulasIn} and {@link unmarkedIn}. @returns Its tree, or undefined for a text that is none. @example treeOf('3 to 4') // => undefined */
function treeOf(text) {
  try {
    return readTree(text)
  } catch (error) {
    if (!error.isSaid) throw error
    return undefined
  }
}
/** Lists every formula of a record that can be read, with its place and its tree; the form of any other has said so. Called by {@link checkNames}. @example formulasIn(record, fields)[0] // => { place: 'tables.keys.from', tree: ['name', 'times'] } */
const formulasIn = (record, fields) =>
  entriesIn(record, fields)
    .flatMap(({ value, form, place }) =>
      formulasOfValue(value, form).map((text) => ({
        place,
        text,
        tree: treeOf(text),
      })),
    )
    .filter(({ tree }) => tree !== undefined)
/** Lists the names, the columns and the calls of a tree, and what else its nodes are. Called by {@link checkNames} and {@link unmarkedIn}. @example usedIn(['call', 'min', [['name', 'a']]]) // => { names: ['a'], columns: [], calls: [['min', 1]], kinds: ['call', 'name'] } */
function usedIn(tree) {
  const names = [],
    columns = [],
    calls = [],
    waiting = [tree]
  for (const node of waiting) {
    if (node[0] === 'name') names.push(node[1])
    if (node[0] === 'field') columns.push(node[2])
    if (node[0] === 'call') calls.push([node[1], node[2].length])
    if (node[0] !== 'value')
      waiting.push(
        ...node
          .slice(1)
          .flatMap((part) =>
            Array.isArray(part) ? (Array.isArray(part[0]) ? part : [part]) : [],
          )
          .filter((part) => part.length),
      )
  }
  return { names, columns, calls, kinds: waiting.map(([kind]) => kind) }
}
/** The own names of an object the author wrote, or none. @example ownNames({ a: 1 }) // => ['a'] */
const ownNames = (value) =>
  typeof value === 'object' && value !== null ? Object.keys(value) : []
/** The items of a value that should be a list. @example listed('a') // => [] */
const listed = (value) => (Array.isArray(value) ? value : [])
/** The names a record gives, and those only a row has. Called by {@link checkNames}. @example namesOf(record) // => { own: ['wait', 'times', 'keys', 'calls'], columns: ['fires'] } */
function namesOf({ inputs, cases, lists, tables, values }) {
  const own = [
    ...[...listed(inputs), cases]
      .map((named) => named?.id)
      .filter((id) => typeof id === 'string'),
    ...[lists, tables, values].flatMap(ownNames),
  ]
  const columns = Object.values(tables ?? {}).flatMap((table) => [
    ...ownNames(table?.columns),
    ...listed(table?.rows).flatMap(ownNames),
  ])
  return { own, columns: [...new Set(columns)] }
}
/** Says what is wrong with one call of a formula, or nothing. Called by {@link checkNames}. @example callProblemOf('fetch', 1) // => 'there is no function “fetch”; …' */
function callProblemOf(name, count) {
  if (Object.hasOwn(ITEM_FUNCTIONS, name))
    return count === 2
      ? undefined
      : `${name} takes a list and a formula for each item, as in ${name}(list, it > 3).`
  if (!Object.hasOwn(FUNCTIONS, name))
    return `there is no function “${name}”; there are ${[...Object.keys(FUNCTIONS), ...Object.keys(ITEM_FUNCTIONS)].join(', ')}.`
  const [least, most] = FUNCTIONS[name]
  if (count >= least && count <= most) return undefined
  return `${name} takes ${least === most ? least : `${least} to ${most}`} ${most === 1 ? 'value' : 'values'}, not ${count}.`
}
/** Refuses what one formula reads or calls that nobody gave. Called by {@link checkNames}. @example checkUses({ place: 'values.calls', tree: ['name', 'keyz'] }, { own: ['keys'], columns: [] }, report) // notes "values.calls: nothing is named “keyz”; …" */
function checkUses({ place, tree }, { own, columns }, report) {
  const used = usedIn(tree),
    named = [...own, ...columns, ...ITEM_NAMES]
  for (const name of new Set(used.names))
    if (!named.includes(name))
      report.add(
        place,
        `nothing is named “${name}”; there are ${[...own, ...columns].join(', ')} and, for each row, ${ITEM_NAMES.join(', ')}. A text stands in quotes: '${name}'.`,
      )
  // A row of a table made from a list holds its item as “it”.
  for (const name of new Set(used.columns))
    if (!['it', ...columns].includes(name))
      report.add(
        place,
        `no table has a column “${name}”; there are ${['it', ...columns].join(', ')}.`,
      )
  for (const sentence of used.calls.map(([name, count]) =>
    callProblemOf(name, count),
  ))
    if (sentence) report.add(place, sentence)
}
/** Whether what a formula reads can change the figure: an input that stands alone in a sentence is only shown there, and a worked-out result changes nothing. Called by {@link checkNames}. @example isDeciding({ place: 'expect[0].is', text: 'calls == 2' }, ['calls']) // => false */
const isDeciding = ({ place, text }, own) =>
  !place.startsWith('expect') &&
  !(/^show\[\d+\]\.text$/.test(place) && own.includes(text.trim()))
/** Refuses every formula that reads a name or calls a function nobody gave, a name that stands for two things, and an input or a name of cases that no formula reads. Called by {@link checkModel}, also beside other mistakes, so a chat corrects all of them at once. @example checkNames(record, fields, report) // notes "values.calls: nothing is named “keyz”; …" */
function checkNames(record, fields, report) {
  const names = namesOf(record),
    formulas = formulasIn(record, fields)
  names.own.forEach((name, index) => {
    if (names.own.indexOf(name) !== index)
      report.add(
        name,
        'is the name of two things; every input, list, table and value needs its own.',
      )
  })
  for (const formula of formulas) checkUses(formula, names, report)
  const used = new Set(
    formulas
      .filter((formula) => isDeciding(formula, names.own))
      .flatMap(({ tree }) => usedIn(tree).names),
  )
  const isIdle = (named) => typeof named?.id === 'string' && !used.has(named.id)
  listed(record.inputs).forEach((input, index) => {
    if (isIdle(input))
      report.add(
        `inputs[${index}]`,
        `no formula reads “${input.id}”, so it changes nothing.`,
      )
  })
  if (isIdle(record.cases))
    report.add(
      'cases.id',
      `no formula reads “${record.cases.id}”, so every case is the same.`,
    )
}
/** What a person writes in words too: names and numbers with these signs between them, such as `price + tax` or `people >= 10`. */
const WORDY_KINDS = [
  'name',
  'value',
  'list',
  'negative',
  'not',
  'and',
  'or',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '<=',
  '>=',
]
/** Whether everything a formula reads is the model's own, at least one name among it. Called by {@link unmarkedIn}. @example isOfModel(usedIn(readTree('text(it)')), { own: [], columns: [] }) // => true */
const isOfModel = ({ names, columns: read, calls }, { own, columns }) =>
  names.length > 0 &&
  names.every((name) => [...own, ...columns, ...ITEM_NAMES].includes(name)) &&
  read.every((name) => ['it', ...columns].includes(name)) &&
  calls.every(
    ([name]) =>
      Object.hasOwn(FUNCTIONS, name) || Object.hasOwn(ITEM_FUNCTIONS, name),
  )
/**
 * Whether nobody writes a formula's form as words: it chooses with `?`, reads the item of a row, or calls and looks up something where a result belongs.
 * A name alone can be a word; only `it` beside each row is none. A name of a part may quote code, so a call says nothing there.
 * Called by {@link unmarkedIn}.
 * @example isNeverWords(usedIn(readTree('price + tax')), 'row') // => false
 */
function isNeverWords({ names, kinds }, stands) {
  const readsItem = names.includes('it')
  if (kinds.length === 1) return readsItem && stands === 'row'
  return (
    readsItem ||
    kinds.includes('if') ||
    (stands !== undefined && kinds.some((kind) => !WORDY_KINDS.includes(kind)))
  )
}
/**
 * Finds the formula a kept text is by its form, or, in a plain text, holds in braces. Braces of code (`${…}`, `width={…}`) and of a power (`x^{…}`) are not taken for one.
 * Called by {@link checkKeptTexts}.
 * @returns The formula and how the refusal begins, or undefined for a text somebody may mean.
 * @example unmarkedIn({ text: 'text(it)', keeps: 'braces', stands: 'row' }, { own: [], columns: [] }).formula // => 'text(it)'
 */
function unmarkedIn({ text, keeps, stands }, names) {
  const readsModel = (piece) => {
    const tree = treeOf(piece),
      used = tree && usedIn(tree)
    return used && isOfModel(used, names) ? used : undefined
  }
  const whole = text.trim().replace(/^=\s*/, ''),
    used = readsModel(whole)
  if (used && isNeverWords(used, stands))
    return { formula: whole, said: 'is a formula' }
  if (keeps !== 'words') return undefined
  const held = [...text.matchAll(/(?<![$=^_])\{([^{}]+)\}/g)]
    .map(([, piece]) => piece)
    .find((piece) => readsModel(piece)?.kinds.length > 1)
  return held && { formula: held, said: `holds the formula {${held}}` }
}
/** The texts one value keeps as they are, each with its place and what its field does with it. Called by {@link checkKeptTexts}. @example keptTextsOf({ value: 'ms', form: { keeps: 'words' }, place: 'unit' }) // => [{ text: 'ms', keeps: 'words', stands: undefined, place: 'unit' }] */
function keptTextsOf({ value, form: { isRow, keeps, stands }, place }) {
  const texts = isRow
    ? Object.entries(value ?? {}).map(([name, text]) => ({
        text,
        keeps: 'cell',
        place: `${place}.${name}`,
      }))
    : [{ text: value, keeps, stands, place }]
  return texts.filter(
    ({ text, keeps: isKept }) =>
      isKept && typeof text === 'string' && !(isRow && text.startsWith('=')),
  )
}
/**
 * Refuses a formula that would stand on the page as it is written, because nothing in its field marks it as one.
 * Why: a chat writes `rows`, `size` and `tone` as bare formulas and `text` beside them the same way; the page then showed `it == -1 ? '…' : text(it)` beside every bar.
 * Called by {@link checkModel}, also beside other mistakes.
 * @example checkKeptTexts(record, fields, report) // notes "show[1].text: is a formula, but here it stays the text it is; write it in braces: …"
 */
function checkKeptTexts(record, fields, report) {
  const names = namesOf(record),
    common = ['title', 'point'].map((name) => ({
      value: record[name],
      form: { keeps: 'words' },
      place: name,
    }))
  for (const kept of [...entriesIn(record, fields), ...common].flatMap(
    keptTextsOf,
  )) {
    const unmarked = unmarkedIn(kept, names)
    if (unmarked)
      report.add(
        kept.place,
        `${unmarked.said}, but here it stays the text it is; ${KEPT_ADVICE[kept.keeps](unmarked.formula)}`,
      )
  }
}
/** Checks what the numbers of an input say together. Called by {@link checkParts}. @example checkRangeOf({ min: 5, max: 1, step: 1, start: 1 }, 'inputs[0]', report) */
function checkRangeOf(input, place, report) {
  const { type, min, max, step, start } = input,
    most = type === 'clock' ? RECORD_LIMITS.clockSteps : RECORD_LIMITS.steps
  if (min >= max || step <= 0)
    report.add(place, 'needs min below max and a step above 0.')
  else if ((max - min) / step > most)
    report.add(
      `${place}.step`,
      `makes more than ${most} steps; take a larger one.`,
    )
  else if (!isTaken(input, max))
    report.add(
      `${place}.max`,
      `is not reached from ${min} in steps of ${step}.`,
    )
  else if (!isTaken(input, start))
    report.add(`${place}.start`, `must be ${rangeOf(input)}.`)
}
/** Checks the parts of a record that need no calculation. Called by {@link checkModel} once every field has its form. @example checkParts(record, report) */
function checkParts({ inputs, cases, tables = {}, show, say }, report) {
  if (
    cases &&
    new Set(cases.values.map(({ is }) => is)).size < cases.values.length
  )
    report.add(
      'cases.values',
      'gives two cases the same “is”; each needs its own.',
    )
  inputs.forEach((input, index) =>
    checkRangeOf(input, `inputs[${index}]`, report),
  )
  for (const [name, { from, rows }] of Object.entries(tables))
    if ((from === undefined) === (rows === undefined))
      report.add(
        `tables.${name}`,
        'needs either “from” (a formula that gives a list) or “rows” (a written list).',
      )
  show.forEach(({ lanes = [] }, index) =>
    lanes.forEach(({ marks, spans }, at) => {
      if ((marks === undefined) === (spans === undefined))
        report.add(
          `show[${index}].lanes[${at}]`,
          'needs either “marks” or “spans”.',
        )
    }),
  )
  if (Array.isArray(say) && say.at(-1).when !== undefined)
    report.add(
      `say[${say.length - 1}].when`,
      'must be left out: the last line stands when no other fits.',
    )
}
/** Every input at one of its ends, in all combinations. Called by {@link settingsOf}. @example cornersOf([{ id: 'a', min: 0, max: 1 }]) // => [{ a: 0 }, { a: 1 }] */
const cornersOf = (inputs) =>
  inputs.reduce(
    (settings, { id, min, max }) =>
      settings.flatMap((setting) => [
        { ...setting, [id]: min },
        { ...setting, [id]: max },
      ]),
    [{}],
  )
/** The settings a model is tried with before it is accepted: its start, every input at each of its ends, and all of them at their ends together. Called by {@link checkTrials}. @example settingsOf([{ id: 'wait', min: 0, max: 600 }]) // => [{}, { wait: 0 }, { wait: 600 }] */
const settingsOf = (inputs) => [
  {},
  ...inputs.flatMap((input) => cornersOf([input])),
  ...(inputs.length > 1 ? cornersOf(inputs) : []),
]
/** A model as it stands with a setting, before its script runs. Called by {@link checkTrials} and {@link triedWordsOf}. @example stateOf(record, { wait: 0 }).inputs // => { wait: 0 } */
function stateOf(record, setting) {
  const start = startOf(record)
  return { ...start, inputs: { ...start.inputs, ...setting } }
}
/** Names a setting in a sentence. @example settingNameOf({ wait: 0 }) // => 'wait 0' */
const settingNameOf = (setting) =>
  Object.entries(setting)
    .map(([id, value]) => `${id} ${value}`)
    .join(', ') || 'the start values'
/** Everything of a record that is calculated, each piece by itself, so one mistake does not hide another. Called by {@link checkTrials}. @example calculatedPiecesOf(record)[0].place // => 'tables.keys' */
function calculatedPiecesOf({
  inputs,
  cases,
  tables = {},
  values = {},
  show,
  say,
}) {
  const ids = inputs.map(({ id }) => id)
  const named = (field, names) =>
    names.map((name) => ({
      place: `${field}.${name}`,
      run: ({ views }) => views.forEach((view) => view.scope(name)),
    }))
  return [
    ...named('tables', Object.keys(tables)),
    ...named('values', Object.keys(values)),
    ...(cases
      ? cases.values.map(({ label }, index) => ({
          place: `cases.values[${index}].label`,
          run: ({ views }) => filled(views[index], label),
        }))
      : []),
    ...show.map((part, index) => ({
      place: `show[${index}]`,
      run: ({ view, views, ui }) =>
        drawnFor(part, holdsInput(part, ids) ? [view] : views, ui),
    })),
    { place: 'say', run: ({ view, ui }) => drawSentence(view, say, ui) },
  ]
}
/** Runs one piece of a model and keeps what it says when it cannot be worked out, with every setting that shows it; sentences that differ only in their numbers are one mistake. An error nobody wrote for an author is thrown on. Called by {@link checkTrials}. @example tryPiece(pieces[0], state, { wait: 0 }, failures) // failures holds "The last row has no next." with its place and setting */
function tryPiece({ place, run }, state, setting, failures) {
  try {
    run(state)
  } catch (error) {
    if (!error.isSaid) throw error
    const mistake = error.message.replace(/-?\d[\d.]*/g, '0')
    const failure = failures.get(mistake) ?? {
      place,
      setting,
      sentence: error.message,
      settings: new Set(),
    }
    failure.settings.add(setting)
    failures.set(mistake, failure)
  }
}
/** Names a mistake with the first setting that shows it and how many more do. Called by {@link checkTrials}. @example mistakeNameOf({ setting: { wait: 0 }, settings: new Set([1, 2]), sentence: 'The list is empty.' }) // => 'with wait 0 and 1 more: The list is empty.' */
const mistakeNameOf = ({ setting, settings, sentence }) =>
  `with ${settingNameOf(setting)}${settings.size > 1 ? ` and ${settings.size - 1} more` : ''}: ${sentence}`
/** Draws a model with every setting of {@link settingsOf} and names each mistake once. Called by {@link checkModel}. @example checkTrials(record, report) // notes "tables.keys: with wait 0: The last row has no next; …" */
function checkTrials(record, report) {
  const failures = new Map(),
    pieces = calculatedPiecesOf(record),
    whole = startRun(MODEL_LIMITS.trials)
  for (const setting of settingsOf(record.inputs)) {
    const ui = stateOf(record, setting),
      view = openView(record, ui.inputs),
      views = viewsOf(record, view)
    for (const piece of pieces)
      tryPiece(piece, { view, views, ui }, setting, failures)
    whole.work += view.run.work
  }
  if (whole.work > whole.most)
    report.add(
      'tables',
      'the trial runs of this model need too much work. Make its lists shorter.',
    )
  for (const failure of failures.values())
    report.add(failure.place, mistakeNameOf(failure))
}
/** Says what the names of a formula stand for, for a result that did not come out. Called by {@link checkExpected}. @example foundValues(view, ['name', 'calls']) // => 'calls is 3' */
function foundValues(view, tree) {
  return [...new Set(usedIn(tree).names)]
    .flatMap((name) => {
      try {
        const shown = shownValue(view.scope(name), view.run)
        return [
          `${name} is ${shown.length > 80 ? `${shown.slice(0, 79)}…` : shown}`,
        ]
      } catch {
        return []
      }
    })
    .join('; ')
}
/** What an expected result may set: each input and the name of the cases, with the value it has when it is left out, whether it takes a value, and which ones it takes. Called by {@link checkExpected} and {@link checkExpectations}. @example settableOf(record).get('wait').start // => 300 */
function settableOf({ inputs, cases }) {
  const settable = new Map(
    inputs.map((input) => [
      input.id,
      {
        start: input.start,
        takes: (value) => isTaken(input, value),
        range: rangeOf(input),
      },
    ]),
  )
  const values = cases?.values.map(({ is }) => is)
  return cases
    ? settable.set(cases.id, {
        start: values[0],
        takes: (value) => values.includes(value),
        range: `one of ${values.join(', ')}`,
      })
    : settable
}
/** Compares one result the author worked out from the source with what the model gives. Called by {@link checkExpectations}. @example checkExpected(record, settable, { with: { wait: 0 }, is: 'calls == 4' }, 'expect[1]', report) */
function checkExpected(record, settable, { with: setting, is }, place, report) {
  const unknown = Object.keys(setting).filter((id) => !settable.has(id))
  if (unknown.length)
    return report.add(`${place}.with`, `“${unknown.join('”, “')}” is no input.`)
  const wrong = Object.keys(setting).find(
    (id) => !settable.get(id).takes(setting[id]),
  )
  if (wrong)
    return report.add(
      `${place}.with.${wrong}`,
      `must be ${settable.get(wrong).range}.`,
    )
  const calculated = [...ownNames(record.tables), ...ownNames(record.values)]
  if (!usedIn(readTree(is)).names.some((name) => calculated.includes(name)))
    return report.add(
      `${place}.is`,
      `“${is}” reads no table and no value of this model, so it compares nothing.`,
    )
  noted(place, report, () => {
    const view = openView(record, {
        ...startOf(record).inputs,
        ...(record.cases && { [record.cases.id]: record.cases.values[0].is }),
        ...setting,
      }),
      answer = askOf(view, is)
    if (answer !== true)
      report.add(
        `${place}.is`,
        `“${is}” is not true with ${settingNameOf(setting)}: ${foundValues(view, readTree(is)) || `it gives ${inspected(answer)}`}. Correct the formulas so that they do what the source does, or this result if you worked it out wrongly.`,
      )
  })
}
/** Compares every worked-out result with the model; two of them have to stand for different inputs. Called by {@link checkModel}. @example checkExpectations(record, report) */
function checkExpectations(record, report) {
  const settable = settableOf(record),
    settingOf = (expected) =>
      JSON.stringify(
        [...settable].map(([id, { start }]) => expected.with[id] ?? start),
      )
  record.expect.forEach((expected, index) =>
    checkExpected(record, settable, expected, `expect[${index}]`, report),
  )
  if (new Set(record.expect.map(settingOf)).size < 2)
    report.add(
      'expect',
      'needs results for at least two different inputs; take one at an end of a range.',
    )
}
/** Refuses a clock outside of a Simulation. Called by {@link checkModel}. @example checkNoClock(record, report) // notes "inputs[0].type: only a “simulation” has a clock; write “number”." */
function checkNoClock({ inputs }, report) {
  inputs.forEach(({ type }, index) => {
    if (type === 'clock')
      report.add(
        `inputs[${index}].type`,
        'only a “simulation” has a clock; write “number”.',
      )
  })
}
/** Checks that a Simulation has one clock with a control of its own, which holds its Run button. Called by {@link checkModel}. @example checkSimulation(record, report) // notes "inputs: needs exactly one of the type “clock”…" */
function checkSimulation(record, report) {
  const clocks = record.inputs.filter(({ type }) => type === 'clock')
  if (clocks.length !== 1)
    return report.add(
      'inputs',
      'needs exactly one of the type “clock”: the time the reader lets run.',
    )
  if (isInProse(record, clocks[0].id))
    report.add(
      'show',
      `needs the clock outside of the sentences: its control holds the Run button. Say its time in “say” instead of {${clocks[0].id}}.`,
    )
}
/** Checks that a Reactive Document has its sentence and that every input stands in it. Called by {@link checkModel}. @example checkReactiveDocument(record, report) // notes "show: needs one part of the type “prose”…" */
function checkReactiveDocument(record, report) {
  checkNoClock(record, report)
  if (record.show.filter(({ type }) => type === 'prose').length !== 1)
    return report.add(
      'show',
      'needs one part of the type “prose”: the sentence whose numbers the reader changes.',
    )
  record.inputs.forEach(({ id }, index) => {
    if (!isInProse(record, id))
      report.add(
        `inputs[${index}]`,
        `stands nowhere in the sentence; write {${id}} where its number belongs.`,
      )
  })
}
/**
 * Checks what the fields of a small model say together. What can be told without a calculation is told beside the mistakes of single fields; the trial runs and the worked-out results follow once all of that holds.
 * Called through the `check` of each kind.
 * @param checkKind - What only this kind needs.
 * @param checkSource - Compares one cited line with its file.
 * @example checkModel(record, fields, report, () => {}, (source, place) => checkCitation(source, place, read, report))
 */
function checkModel(record, fields, report, checkKind, checkSource) {
  const hasForm = !report.problems.length
  listed(record.sources).forEach((source, index) => {
    if (isCited(source)) checkSource(source, `sources[${index}]`)
  })
  checkNames(record, fields, report)
  checkKeptTexts(record, fields, report)
  if (!hasForm) return
  checkParts(record, report)
  checkKind()
  if (report.problems.length) return
  checkTrials(record, report)
  if (!report.problems.length) checkExpectations(record, report)
}
/** Whether a source has the three fields a citation is compared by. Called by {@link checkModel}, which reads a record before every field has its form. @example isCited({ path: 'a.ts', line: 1, has: 'x' }) // => true */
const isCited = (source) =>
  typeof source?.path === 'string' &&
  Number.isSafeInteger(source.line) &&
  source.line > 0 &&
  typeof source.has === 'string'

// ---- What the printed page needs ----

/** What a page has to hold of a record so that its script can draw it, as JSON: no source, no title and no worked-out result. Called by {@link drawModelFigure}. @example pageRecordOf(record) // => '{"inputs":[…],"show":[…],"say":"…"}' */
const pageRecordOf = ({ inputs, cases, lists, tables, values, show, say }) =>
  JSON.stringify({ inputs, cases, lists, tables, values, show, say })
/** Says which values the inputs of a model take, for every reader. Called by {@link drawModelFigure}. @example takenBy(record) // => 'Wait, 0 to 600 ms in steps of 10' */
const takenBy = ({ inputs }) =>
  inputs.map((input) => `${input.label}, ${rangeOf(input)}`).join('; ')
/** The words a model shows in every state it is tried in, without the label Codebook writes itself, which are compared with what Codebook hides: a formula can put together what no text of the record holds whole. @example triedWordsOf(record) // => 'Wait: 300 msSeven letters…\nWait: 0 msSeven letters…' */
const triedWordsOf = (record) =>
  settingsOf(record.inputs)
    .map((setting) => {
      const [, ...shown] = drawModel(record, stateOf(record, setting)).children
      return shown.map(wordsOf).join('')
    })
    .join('\n')
/** Draws an element of a figure that holds a small model. */
const element = elementWith(
  [...MODEL_TAGS, ...DRAWN_TAGS],
  [...MODEL_ATTRIBUTES, 'data-model'],
)
/** Ends a text with a full stop when its author left it out. Called by {@link drawModelFigure}. @example ended('A file of 30 MB') // => 'A file of 30 MB.' */
const ended = (text) =>
  /[.!?。！？]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`
/** Takes over a drawing of a small model, element by element, through the closed lists of the kit. Called by {@link drawModelFigure}. @example takenOver({ tag: 'p', attributes: {}, children: ['a'] }) */
const takenOver = (node) =>
  typeof node === 'string'
    ? node
    : element(node.tag, node.attributes, ...node.children.map(takenOver))
/**
 * Draws a small model in its first state with what it is built from, what it leaves out and which inputs it takes. The drawing carries the record the page script calculates with.
 * Called for each record of a small model.
 * @example drawModelFigure(record, read) // draws "Small model, not real execution" and the first state
 */
function drawModelFigure(record, read) {
  const { tag, attributes, children } = drawModel(record, startOf(record))
  return [
    element(
      tag,
      { ...attributes, 'data-model': pageRecordOf(record) },
      ...children.map(takenOver),
    ),
    element(
      'p',
      { class: 'xp-basis' },
      'Built from ',
      record.sources.flatMap((source, index) => [
        index ? ', ' : '',
        placeLink(read, source),
      ]),
      `. Simplified: ${ended(record.simplifies)} Inputs: ${takenBy(record)}.`,
    ),
    element('p', { class: 'xp-still' }, STILL_FIGURE),
  ]
}
/** The style of the small models, beside that of `explainer-lines.mjs` and in the same colours: one accent for what the learner's input decides. Printed only into a page with a small model. No rule needs a style attribute, and nothing moves by itself. */
const MODEL_STYLES = `
.xp-model{--shape:color-mix(in srgb,var(--muted) 14%,var(--panel));padding:.2rem 0 .1rem}
.wiki-article .codebook-explainer .xp-tag{position:sticky;top:0;z-index:1;display:flex;justify-content:space-between;align-items:center;gap:.8rem;min-height:1.9rem;margin:0;background:var(--bg);font-size:.75rem;color:var(--muted)}.xp-tag button{padding:.1rem .5rem;font-size:.75rem;color:var(--text)}.xp-tag button[aria-disabled=true]{color:var(--muted);border-color:transparent;background:none;cursor:default}
.xp-operate{display:grid;gap:.2rem 1.6rem;align-items:center;margin:.2rem 0 .5rem}.xp-field{display:flex;align-items:center;gap:.7rem}.xp-field label{font-weight:600}.xp-field input[type=range]{flex:1;min-width:7rem;height:1.5rem;margin:0;accent-color:var(--link)}.xp-field output{min-width:4rem;font-weight:600;font-variant-numeric:tabular-nums}.xp-field button{min-width:4.2rem}
.wiki-article .codebook-explainer .xp-say{margin:.2rem 0;font-size:1rem}.xp-say b,.xp-prose b{font-variant-numeric:tabular-nums}.xp-say.xp-bad b{color:var(--changed)}.xp-say.xp-good b{color:var(--current)}.wiki-article .codebook-explainer :is(.xp-given,.xp-basis){color:var(--muted);font-size:.8rem}.wiki-article .codebook-explainer .xp-note{margin:0;color:var(--changed)}.xp-note:empty{display:none}
.codebook-explainer .xp-view svg{display:block;width:100%;max-height:none;overflow:visible}.codebook-explainer .xp-view .xp-track{height:28px}.codebook-explainer .xp-view .xp-axis{height:18px}.codebook-explainer .xp-view .xp-bar-line{height:18px}
.xp-lane{display:grid;grid-template-columns:6.2rem minmax(0,1fr);gap:.6rem;align-items:start;padding-right:1rem}.xp-lane .xp-name{line-height:28px}.xp-name{color:var(--muted);font-size:.8rem;overflow-wrap:anywhere}
.xp-tick{stroke:var(--border)}.xp-shape{fill:var(--shape);stroke:var(--muted)}.xp-shape.xp-hot{fill:var(--link);stroke:var(--link)}.xp-shape.xp-good{fill:var(--current);stroke:var(--current)}.xp-shape.xp-bad{fill:none;stroke:var(--changed);stroke-dasharray:4 3}.xp-shape.xp-dim{fill:none;stroke:var(--border)}
.xp-view text{fill:var(--text);font:600 13px system-ui,sans-serif}.xp-view text.xp-scale{fill:var(--muted);font-weight:400;font-size:11.5px}.xp-view :is(text.xp-in.xp-hot,text.xp-in.xp-good){fill:var(--bg)}.xp-view text.xp-in.xp-dim{fill:var(--muted);font-weight:400}
.xp-bars{display:grid;grid-template-columns:fit-content(40%) minmax(3rem,1fr) fit-content(35%);gap:.15rem .7rem;align-items:center}.xp-amount{font-size:.85rem;font-variant-numeric:tabular-nums;text-align:right}
.xp-cases{display:grid;grid-template-columns:repeat(auto-fill,minmax(12.5rem,1fr));gap:.4rem 1.4rem;margin-top:.6rem}.xp-cases.xp-two{grid-template-columns:repeat(auto-fit,minmax(18rem,1fr))}.xp-case{min-width:0;border-top:1px solid var(--border);padding-top:.2rem}.wiki-article .codebook-explainer .xp-case-name{margin:.2rem 0 .3rem;font-weight:600}
.xp-cases .xp-lane{grid-template-columns:minmax(0,1fr);gap:0}.xp-cases .xp-lane .xp-name{line-height:1.5}.xp-cases .xp-tracks{padding-inline:.75rem}
.wiki-article .codebook-explainer .xp-prose{margin:.3rem 0 .7rem;font-size:1.05rem;line-height:2.1}.xp-stepper{display:inline-flex;align-items:baseline;gap:.25rem;white-space:nowrap;margin:0 .1rem}.xp-stepper button{width:1.5rem;height:1.5rem;padding:0;line-height:1;color:var(--link)}.xp-stepper input{border:0;border-bottom:2px solid var(--link);background:none;color:var(--link);font-weight:700;text-align:center;padding:0;appearance:textfield;-moz-appearance:textfield}.xp-stepper input::-webkit-inner-spin-button{appearance:none}${Array.from({ length: 12 }, (_nothing, index) => `.xp-wide-${index + 1}{width:${index + 2.2}ch}`).join('')}
.codebook-explainer input:focus-visible{outline:2px solid var(--link);outline-offset:3px;border-radius:3px}
@container (min-width:40rem){.xp-operate:has(.xp-fields){grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}@container (max-width:28rem){.xp-lane{grid-template-columns:minmax(0,1fr);gap:0}.xp-lane .xp-name{line-height:1.5}}
`.trim()

/** The family as `explainer-families.mjs` lists it. */
export const MODELS = {
  module: 'explainer-models.mjs',
  reference: 'explainer-models.md',
  since: 2,
  kinds: modelKinds(),
  styles: MODEL_STYLES,
  script: () =>
    pageScriptOf(pageLines(), PAGE_FUNCTIONS, 'startModels(document);'),
}
