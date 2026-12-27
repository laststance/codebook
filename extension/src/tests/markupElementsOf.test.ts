import assert from 'node:assert/strict'
import { test } from 'node:test'

import { markupElementsOf } from '../utils/markupElementsOf'

/** Each element of a component as `name line < what it stands in | what it is given`, so a whole reading fits a line; those of the page itself are left out. */
const readingOf = (source: string, path: string): string[] =>
  markupElementsOf(source, path)
    .filter(({ name }) => /[A-Z-]/.test(name))
    .map(
      ({ name, line, around, given, hasSpread }) =>
        `${name} ${line} < ${around?.name ?? ''} | ${given.map((prop) => `${prop.name}:${prop.line}`).join(' ')}${hasSpread ? ' …' : ''}`,
    )

// Value: protects=the learner whose project is written with Vue; fails_when=a tag of the template is missed, a directive is taken for a prop, or a comment, the script or an apostrophe is read as code; why_new=Cycle 0211 (a tag in a comment was drawn as real); seam=none
test('the template of a Vue file gives its elements with their props, and its comments, scripts and words give none', () => {
  // Arrange
  const source = [
    '<script setup>',
    "const text = '<Fake one />'",
    '</script>',
    '<template>',
    '  <!-- <Gone :a="1" /> -->',
    "  <p>Don't <b>stop</b></p>",
    '  <List v-if="rows > 1" #default="{ row }">',
    '    <book-cover',
    '      v-for="row in rows" :key="row.id"',
    '      :page-size.sync="size" title="a > b" @pick.once="open" v-bind="rest"',
    '    />',
    "  </List> it's",
    '  <Last open />',
    '</template>',
  ].join('\n')

  // Act / Assert
  assert.deepEqual(readingOf(source, 'src/Shelf.vue'), [
    'List 7 < template | ',
    'book-cover 8 < List | key:9 page-size:10 title:10 pick:10 …',
    'Last 13 < template | open:13',
  ])
})

// Value: protects=the learner whose project is written with Svelte or Astro; fails_when=a prop in braces is missed, or a value without quotes is read as one; why_new=Cycle 0211; seam=none
test('props in braces are read in Svelte and Astro, and a value without quotes is no prop', () => {
  // Act / Assert
  assert.deepEqual(
    readingOf(
      "{#each rows as row}\n  <Row {row} {...more} on:pick={() => open('<Fake/>')} bind:size password=Hunter2 />\n{/each}",
      'src/Table.svelte',
    ),
    ['Row 2 <  | row:2 pick:2 size:2 password:2 …'],
  )
  assert.deepEqual(
    readingOf(
      "---\nconst a = <Fake />\n---\n<ul>{rows.map((row) => <li>It's <Row name={row.name} client:load /></li>)}</ul>\n<Foot />",
      'src/page.astro',
    ),
    ['Row 4 < li | name:4', 'Foot 5 <  | '],
  )
})

// Value: protects=the publisher, which must end; fails_when=a template of tags or braces that never close needs time that grows with the square of its length; why_new=Cycle 0211; seam=none
test('a template of a hundred thousand open tags is read in a moment', () => {
  // Act / Assert
  assert.equal(markupElementsOf('<A>'.repeat(100_000), 'a.vue').length, 100_000)
  assert.equal(
    markupElementsOf(`${'<A>'.repeat(50_000)}${'</B>'.repeat(50_000)}`, 'a.vue')
      .length,
    50_000,
  )
  assert.equal(markupElementsOf('<A {'.repeat(50_000), 'a.vue').length, 1)
})

// Value: protects=the password of a component, which a figure or its refusal would list as the name of a prop; fails_when=a value is read only directly behind its sign, or a text in quotes that stands nowhere is a name; why_new=review of release 0.2.199; seam=none
test('a value is no prop, whatever blanks, line ends or signs a template writes before it', () => {
  // Arrange
  const written = [
    'label = "low-entropy"',
    "label= 'low-entropy'",
    'label ="low-entropy"',
    'label\n=\n"low-entropy"',
    'label = low-entropy',
    'label = {"low-entropy"}',
    'label = `low-entropy`',
    'label == "low-entropy"',
    'label "low-entropy"',
  ]

  // Act
  const readings = written.flatMap((attribute) =>
    readingOf(`<Cover ${attribute} small />`, 'src/page.astro'),
  )

  // Assert
  assert.deepEqual(
    readings.map((reading) => reading.replace(/:\d/g, '')),
    Array(9).fill('Cover 1 <  | label small'),
  )
})
