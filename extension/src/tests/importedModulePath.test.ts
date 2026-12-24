import assert from 'node:assert/strict'
import { test } from 'node:test'

import { importedModulePath } from '../utils/importedModulePath'

// Bug: `use crate::limits::{COLUMNS, ROWS}` was read as the module `limits/COLUMNS`, so the value of ROWS was not found; and for `{limits::ROWS, legacy::ROWS as OLD_ROWS}` the value came from `legacy`.
test('the module of an imported name is the one its own entry names, wherever it stands in its group and whatever another entry is renamed to', () => {
  // Arrange
  const statements: [statement: string, path: string[] | undefined][] = [
    ['use crate::limits::ROWS;', ['limits']],
    ['use crate::limits::{COLUMNS, ROWS};', ['limits']],
    ['use crate::limits::{ROWS, COLUMNS};', ['limits']],
    ['use crate::{old::{COLUMNS}, new::limits::{A, ROWS}};', ['new', 'limits']],
    ['use crate::limits::MOST as ROWS;', ['limits']],
    ['use crate::{limits::ROWS, legacy::ROWS as OLD_ROWS};', ['limits']],
    ['use crate::{legacy::ROWS as OLD_ROWS, limits::ROWS};', ['limits']],
    ['use crate::{old::{COLUMNS}, ROWS};', []],
    ['use crate::legacy::ROWS as OLD_ROWS;', undefined],
    ['use super::ROWS;', []],
    ['from app.limits import (COLUMNS, ROWS)', ['app', 'limits']],
    ['from app.limits import COLUMNS, MOST as ROWS', ['app', 'limits']],
    ['import com.acme.ROWS', ['com', 'acme']],
    ['use crate::limits::COLUMNS;', undefined],
  ]

  // Act
  const paths = statements.map(([statement]) =>
    importedModulePath(statement, 'ROWS'),
  )

  // Assert
  assert.deepEqual(
    paths,
    statements.map(([, path]) => path),
  )
})
