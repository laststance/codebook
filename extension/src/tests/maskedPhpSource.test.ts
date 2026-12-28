import assert from 'node:assert/strict'
import { test } from 'node:test'

import { maskSecretSourceValues } from '../utils/maskSecretSourceValues'

/** The lines of a PHP file as a Wiki question gets them, the opening tag left out. */
const masked = (...lines: string[]): string[] =>
  maskSecretSourceValues(['<?php', ...lines], 'config/app.php').slice(1)

// Value: protects=secrets written into PHP source, in each way PHP writes a name and its value on one line; fails_when=an array key, a variable, a constant or the default of env() lets its value out; no_claim=a secret whose name does not say that it is one
test('a PHP line that gives a value to the name of a secret hides the value and nothing else', () => {
  // Arrange
  const lines = [
    "'password' => 'hunter2',",
    "$token = 'hunter2';",
    "define('API_KEY', 'hunter2');",
    "const API_KEY = 'hunter2';",
    "$key = env('APP_KEY', 'hunter2');",
    "config(['app.key' => 'hunter2']);",
    '$this->appKey = "hunter2";',
    // Names that PHP and its frameworks have of their own.
    "'password_confirmation' => 'hunter2',",
    "'PHP_AUTH_PW' => 'hunter2',",
    "'PHP_AUTH_USER' => 'ann',",
  ]

  // Act
  const shown = lines.map((line) => masked(line)[0])

  // Assert
  assert.deepEqual(shown, [
    "'password' => [masked],",
    '$token = [masked];',
    "define('API_KEY', [masked]);",
    'const API_KEY = [masked];',
    "$key = env('APP_KEY', [masked]);",
    "config(['app.key' => [masked]]);",
    '$this->appKey = [masked];',
    "'password_confirmation' => [masked],",
    "'PHP_AUTH_PW' => [masked],",
    "'PHP_AUTH_USER' => 'ann',",
  ])
})

// Value: protects=a secret whose value stands below its name; fails_when=the value behind `=>` or `=`, in a heredoc or as the next argument of define(), env() or a setter is shown because it stands on another line; no_claim=a value that no structure ties to the name
test('a value on the lines below the name of a secret is hidden with it', () => {
  // Arrange
  const written: Array<[lines: string[], shown: string[]]> = [
    [
      ["return ['password' =>", "  'hunter2', 'user' => 'ann'];"],
      ["return ['password' =>", "  [masked], 'user' => 'ann'];"],
    ],
    [
      ['$token =', "    'hunter2';", "$user = 'ann';"],
      ['$token =', '    [masked];', "$user = 'ann';"],
    ],
    [
      // Between `<` and the `>` of `->` stands no tag of a page.
      ['if ($size <MAX && $row->id) $token =', "    'hunter2';"],
      ['if ($size <MAX && $row->id) $token =', '    [masked];'],
    ],
    [
      ['$token = <<<EOT', '  hunter2', '  EOT;', "$user = 'ann';"],
      ['$token = [masked]', '', ';', "$user = 'ann';"],
    ],
    [
      ['define(', "  'API_KEY',", "  'hunter2',", ');'],
      ['define(', "  'API_KEY',", '  [masked],', ');'],
    ],
    [
      ["'key' => env(", "  'APP_KEY',", "  'hunter2'", '),'],
      ["'key' => env(", "  'APP_KEY',", '  [masked]', '),'],
    ],
    [
      ['$headers->set(', "  'x-api-key',", "  'hunter2'", ');'],
      ['$headers->set(', "  'x-api-key',", '  [masked]', ');'],
    ],
  ]

  // Act
  const shown = written.map(([lines]) => masked(...lines))

  // Assert
  assert.deepEqual(
    shown,
    written.map(([, expected]) => expected),
  )
})

// Value: protects=the PHP code a learner asks about; fails_when=a word of code counts as a secret as it does in a template, so everything below a line that names one is hidden: a member, a class with its namespace, a list of names in quotes, or the page behind the code; no_claim=a word given to such a name as its value
test('PHP code that names a secret and gives it no value of its own stays readable', () => {
  // Arrange
  const lines = [
    '$token =',
    '    $request->user()->token ?? \\App\\Tokens::none();',
    '$password =',
    '    clone $this->hasher;',
    '$request->only(',
    "    'password',",
    "    'title',",
    ');',
    'if ($size <MAX && $user->token) {',
    '}',
    'return $token ?>',
    "<p title='two'>",
  ]

  // Act
  const shown = masked(...lines)

  // Assert
  assert.deepEqual(shown, [
    '$token =',
    '    $request->user()->token ?? \\App\\Tokens::none();',
    '$password =',
    '    clone $this->hasher;',
    '$request->only(',
    "    'password',",
    "    'title',",
    ');',
    'if ($size <MAX && $user->token) {',
    '}',
    'return $token ?>',
    "<p title='two'>",
  ])
})

// Value: protects=the other languages; fails_when=the public key of a push service (`appKey`) is hidden in TypeScript because Laravel calls its secret one the same; no_claim=Laravel's key in YAML or Docker files
test('the key of an application is a secret in PHP alone', () => {
  // Act
  const inTypeScript = maskSecretSourceValues(["const appKey = 'ann'"], 'a.ts')
  const inPhp = masked("$appKey = 'ann';")

  // Assert
  assert.deepEqual(
    [inTypeScript, inPhp],
    [["const appKey = 'ann'"], ['$appKey = [masked];']],
  )
})
