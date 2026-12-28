import assert from 'node:assert/strict'
import { test } from 'node:test'

import { importedModuleSources } from '../utils/importedModuleSources'

/** Lists the files a source of some lines imports, among the given paths. */
const importsOf = (path: string, lines: string[], paths: string[]): string[] =>
  importedModuleSources(
    { path, lines },
    paths.map((candidate) => ({ path: candidate })),
  ).map((source) => source.path)

test('a file’s imports lead to the files of the project in each language that names a module by its path', () => {
  // Act
  const found = {
    python: importsOf(
      'app/web/rows.py',
      [
        'import os',
        'from app.db import Row',
        'from app.limits import (',
        '  ROWS,',
        ')',
      ],
      ['app/db/__init__.py', 'app/limits.py', 'app/os_tools.py'],
    ),
    java: importsOf(
      'src/main/java/com/acme/web/Page.java',
      ['import java.util.List;', 'import com.acme.data.Rows;'],
      [
        'src/main/java/com/acme/data/Rows.java',
        'src/main/java/com/acme/List.java',
      ],
    ),
    kotlin: importsOf(
      'src/web/Page.kt',
      ['import com.acme.data.Rows'],
      ['src/com/acme/data/Rows.kt', 'src/com/acme/data/Rows.java'],
    ),
    php: importsOf(
      'app/Http/Page.php',
      ['use App\\Models\\Row;', 'use Vendor\\Tools\\Log;'],
      ['app/Models/Row.php', 'app/Log.php'],
    ),
  }

  // Assert
  assert.deepEqual(found, {
    python: ['app/db/__init__.py', 'app/limits.py'],
    java: ['src/main/java/com/acme/data/Rows.java'],
    kotlin: ['src/com/acme/data/Rows.kt'],
    php: ['app/Models/Row.php'],
  })
})

test('of several files with the path of an import the nearest is meant, and a module of one word has to stand beside or above the source', () => {
  // Act
  const ofTwoApps = importsOf(
    'shop/web/page.py',
    ['from data.rows import load'],
    ['shop/data/rows.py', 'blog/data/rows.py'],
  )
  const oneWord = importsOf(
    'shop/web/page.py',
    ['import limits', 'import json'],
    ['shop/web/limits.py', 'blog/limits.py', 'blog/json.py'],
  )

  // Assert
  assert.deepEqual(ofTwoApps, ['shop/data/rows.py'])
  assert.deepEqual(oneWord, ['shop/web/limits.py'])
})

test('an import that stands in a comment or a text leads nowhere', () => {
  // Act
  const found = importsOf(
    'app/page.py',
    ['# from app.rows import load', "text = 'import app.rows'"],
    ['app/rows.py'],
  )

  // Assert
  assert.deepEqual(found, [])
})
