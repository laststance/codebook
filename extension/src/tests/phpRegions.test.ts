import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceTokensOf, tokenTextOf } from '../utils/sourceTokens'
import { textRegionsOf } from '../utils/textRegionsOf'

/** Each region of a PHP file as its kind and its text. */
const regionsOf = (text: string): string[] =>
  textRegionsOf(text, 'src/Cart.php').map(
    ({ start, end, kind }) => `${kind} ${text.slice(start, end)}`,
  )

// Value: protects=what a reader of PHP source takes for code; fails_when=the page around the code, or a quote in it, counts as code and turns the rest of the file inside out; no_claim=what a template prints
test('the page around PHP code is one text up to the next opening tag, whatever quotes stand in it', () => {
  // Arrange
  const page = [
    "<p>It's here</p>",
    '<?php $title = 1; ?>',
    '<b class="a">don\'t</b> <?= $title ?> <?xml version="1.0"?>',
    '',
  ].join('\n')

  // Act
  const regions = regionsOf(page)

  // Assert
  assert.deepEqual(regions, [
    "text <p>It's here</p>\n<?php",
    'text ?>\n<b class="a">don\'t</b> <?=',
    'text ?> <?xml version="1.0"?>\n',
  ])
})

// Value: protects=the code of an attribute, a comment's end and an excerpt without a tag; fails_when=`#[Route]` hides the code behind it, or a comment runs over the closing tag into the page; no_claim=the attribute's meaning
test('`#[` begins an attribute and `#` a comment, and a comment of one line ends with the code', () => {
  // Arrange
  const file = [
    '<?php',
    "#[Route('/cart')] # a route",
    'run(); // now ?><i>',
  ].join('\n')

  // Act
  const regions = regionsOf(file)
  const excerpt = regionsOf('run(); /* it\'s */ stop("now")')

  // Assert
  assert.deepEqual(regions, [
    'text <?php',
    "text '/cart'",
    'comment # a route',
    'comment // now ',
    'text ?><i>',
  ])
  assert.deepEqual(excerpt, ["comment /* it's */", 'text "now"'])
})

// Value: protects=texts as PHP writes them; fails_when=a text ends too early or too late at an escaped quote, at a quote in the braces of a text, or at a word in a heredoc that only looks like its label; no_claim=what a text evaluates to
test('a text ends where PHP ends it: over lines, behind escapes, behind code in its braces, and at the label of a heredoc', () => {
  // Arrange
  const file = [
    '<?php',
    "$a = 'it\\'s \\\\';",
    '$b = "two',
    'lines \\" {$row["name"]} {$n["}"]} end";',
    '$c = <<<EOT',
    "  EOTS don't",
    '  EOT . `ls {$dir["a`b"]}`;',
    "$d = <<<'RAW'",
    '{$no["code',
    'RAW;',
    '$e = 1 << 2;',
  ].join('\n')

  // Act
  const regions = regionsOf(file)

  // Assert
  assert.deepEqual(regions, [
    'text <?php',
    "text 'it\\'s \\\\'",
    'text "two\nlines \\" {$row["name"]} {$n["}"]} end"',
    "text <<<EOT\n  EOTS don't\n  EOT",
    'text `ls {$dir["a`b"]}`',
    "text <<<'RAW'\n{$no[\"code\nRAW",
  ])
})

// Value: protects=the time and the safety of reading a file nobody can run; fails_when=a text that never ends is taken for code, or braces nested a hundred thousand times end the extension host; no_claim=a sensible reading of a broken file
test('what never ends goes to the end of the file, and data behind __halt_compiler() is a text', () => {
  // Arrange
  const nested = `<?php $a = "${'{$a["'.repeat(100_000)}`

  // Act
  const open = [
    '<?php $a = "never',
    '<?php /* never',
    '<?php $a = <<<EOT\nnever',
    "<?php run(); __halt_compiler(); it's data",
  ].map((text) => regionsOf(text).slice(1))
  const deep = textRegionsOf(nested, 'a.php')

  // Assert
  assert.deepEqual(open, [
    ['text "never'],
    ['comment /* never'],
    ['text <<<EOT\nnever'],
    ["text __halt_compiler(); it's data"],
  ])
  assert.deepEqual(deep.slice(1), [
    { start: 11, end: nested.length, kind: 'text' },
  ])
})

// Value: protects=whoever reads the end of a PHP statement; fails_when=a value before a closing tag seems to go on through the page behind it, so half a template is hidden with one secret; no_claim=other languages
test('a closing tag ends the statement before it', () => {
  // Arrange
  const text = '<?php $title = $page ?>\n<h1>two</h1>\n<?php show();'

  // Act
  const tokens = sourceTokensOf(text, textRegionsOf(text, 'a.php'))

  // Assert
  assert.deepEqual(
    tokens.kinds.map((kind, index) => [
      kind,
      tokenTextOf(text, tokens, index).replaceAll('\n', ' '),
    ]),
    [
      ['semicolon', '<?php'],
      ['word', '$title'],
      ['sign', '='],
      ['word', '$page'],
      ['semicolon', '?> <h1>two</h1> <?php'],
      ['word', 'show'],
      ['open', '('],
      ['close', ')'],
      ['semicolon', ';'],
    ],
  )
})
