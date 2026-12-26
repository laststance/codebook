import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ShownBashVariable } from '../bashStopValues'
import { buildBashStopSnapshot } from '../utils/buildBashStopSnapshot'

/** A small generator with a fixed beginning, so a failure can be repeated. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return Math.floor((state / 2_147_483_648) * below)
  }
}

const textOf = (name: string, value: string): ShownBashVariable => ({
  name,
  value,
  type: 'text',
  children: [],
})

const arrayOf = (name: string, values: string[]): ShownBashVariable => ({
  name,
  value: `(${values.length})`,
  type: 'array',
  children: values.map((value, index) => textOf(`[${index}]`, value)),
})

const recordOf = (
  scopes: Array<{ name: string; variables: ShownBashVariable[] }>,
  declared: ShownBashVariable[],
) =>
  buildBashStopSnapshot({
    frames: [{ id: 1, name: 'main', line: 1, column: 1 }],
    moreFrames: false,
    scopes,
    declared,
    source: { path: 'run', hash: 'a'.repeat(64), text: 'echo\n' },
    missing: [],
    workspaceRoot: '/repo',
    hideRoots: (text) => text,
    hidePathRoots: (text) => text,
  })

// A required value was captured live and then missing in the replay, because the other variables had taken all its places.
test('whatever the article asks for is in the replay, beside any number of other variables', () => {
  // Arrange
  const random = randomFrom(20_261_225)
  const lost: string[] = []

  // Act
  for (let round = 0; round < 400; round += 1) {
    const valueOf = (): string =>
      'x'.repeat(random(12) === 0 ? 4096 : random(40))
    const own = Array.from({ length: random(300) }, (_, index) =>
      random(4) === 0
        ? arrayOf(`name_${index}`, Array.from({ length: random(40) }, valueOf))
        : textOf(`name_${index}`, valueOf()),
    )
    const open = [
      { name: 'Script variables', variables: own },
      {
        name: 'Arguments',
        variables: Array.from({ length: random(258) }, (_, index) =>
          textOf(`$${index}`, valueOf()),
        ),
      },
    ]
    const declared = Array.from({ length: 1 + random(10) }, (_, index) => {
      const variable = own[random(own.length)]
      if (!variable || random(4) === 0)
        return random(2) === 0
          ? textOf(`folded_${index}`, valueOf())
          : arrayOf(`folded_${index}`, Array(random(30)).fill('folded'))
      const element = variable.children[random(variable.children.length)]
      return element
        ? { ...element, name: `${variable.name}${element.name}` }
        : variable
    })
    const snapshot = recordOf(open, declared)
    const roots = (snapshot?.frames[0]?.scopes ?? []).flatMap(
      ({ variables }) => variables,
    )
    const values = new Map<string, string>()
    for (const root of roots) {
      const variable = snapshot?.variables[root]
      if (!variable) continue
      values.set(variable.name, variable.value)
      for (const child of variable.children) {
        const element = snapshot.variables[child]
        if (element)
          values.set(`${variable.name}${element.name}`, element.value)
      }
    }
    if (!snapshot || snapshot.variables.length > 256)
      lost.push(`round ${round}: no valid snapshot`)
    for (const { name, value, children } of declared) {
      if (values.get(name) !== value) lost.push(`round ${round}: ${name}`)
      for (const child of children.slice(0, 16))
        if (!values.has(`${name}${child.name}`))
          lost.push(`round ${round}: ${name}${child.name}`)
    }
  }

  // Assert
  assert.deepEqual(lost, [])
})

// The array had its place, and its second element had none.
test('a declared element is recorded when its array is the last variable that finds room and its elements do not', () => {
  // Arrange
  const items = arrayOf('items', ['"zero"', '"one"', '"two"'])
  const others = Array.from({ length: 254 }, (_, index) =>
    textOf(`aaa_${index}`, '"x"'),
  )

  // Act
  const snapshot = recordOf(
    [{ name: 'Script variables', variables: [...others, items] }],
    [textOf('items[1]', '"one"')],
  )

  // Assert
  const array = snapshot?.variables.find(({ name }) => name === 'items')
  assert.deepEqual(
    array?.children.map((index) => snapshot?.variables[index]),
    [{ name: '[1]', value: '"one"', type: 'text', children: [] }],
  )
  assert.equal(array?.unavailable, '1 of 3 elements were recorded.')
})

// The element had its place, and its text was gone: the room kept for it was not given to it.
test('a declared element of an array keeps its text beside many long values', () => {
  // Arrange
  const long = 'x'.repeat(4096)
  const others = Array.from({ length: 30 }, (_, index) =>
    textOf(`long_${index}`, long),
  )

  // Act
  const snapshot = recordOf(
    [
      {
        name: 'Script variables',
        variables: [...others, arrayOf('items', [long])],
      },
    ],
    [textOf('items[0]', long)],
  )

  // Assert
  const items = snapshot?.variables.find(({ name }) => name === 'items')
  assert.equal(
    items?.children.map((index) => snapshot?.variables[index]?.value).join(),
    long,
  )
})

// Value: protects=a private folder in the name of a paused function; fails_when=the name is cut to a snapshot's limit before the folder is hidden, so its first part stays; why_new=0.2.196, the order of masks and cuts; seam=none
test('a very long function name is cut behind a private folder, never inside it', () => {
  // Arrange
  const folder = '/Users/ada/private-shop'
  const name = `${'f'.repeat(4_080)}${folder}`

  // Act
  const snapshot = buildBashStopSnapshot({
    frames: [{ id: 1, name, line: 1, column: 1 }],
    moreFrames: false,
    scopes: [],
    declared: [],
    source: { path: 'run', hash: 'a'.repeat(64), text: 'echo\n' },
    missing: [],
    workspaceRoot: folder,
    hideRoots: (text) => text.replaceAll(folder, '<workspace>'),
    hidePathRoots: (text) => text,
  })

  // Assert
  assert.equal(snapshot?.frames[0]?.name.slice(4_080), '<workspace>')
})
