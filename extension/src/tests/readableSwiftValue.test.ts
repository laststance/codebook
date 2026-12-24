import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readableSwiftValue } from '../utils/readableSwiftValue'

// Protects from: a learner who reads LLDB's own way of writing `nil` and `false`. The texts are what lldb-dap of Xcode 26 gave for a real program.
test('nil, true and false read as Swift writes them', () => {
  assert.equal(readableSwiftValue('nil nil', '(CGRect, main.Link)?'), 'nil')
  assert.equal(readableSwiftValue('0 false', 'Bool'), 'false')
  assert.equal(readableSwiftValue('1 true', 'Bool'), 'true')
  assert.equal(readableSwiftValue('some 1 true', 'Bool?'), 'some true')
  assert.equal(readableSwiftValue('some "yes"', 'String?'), 'some "yes"')
  assert.equal(readableSwiftValue('some 10 values', 'Any?'), 'some 10 values')
})

// Protects from: two replays of one run that differ only in addresses, and from an address in place of a type.
test('an address goes and the type or the text beside it stays', () => {
  assert.equal(
    readableSwiftValue(
      'main.InputBoxState @ 0x16fdff0e8',
      'main.InputBoxState',
    ),
    'main.InputBoxState',
  )
  assert.equal(
    readableSwiftValue('0x000000010088a5a0', 'main.TestReport'),
    'main.TestReport',
  )
  assert.equal(
    readableSwiftValue(
      '0x0000007c5cc8cf30 0x0000007c5cc8cf30',
      '_NSTrackingAreaCGViewHelper?',
    ),
    '_NSTrackingAreaCGViewHelper?',
  )
  assert.equal(
    readableSwiftValue('0x8e7235bc138f38ed Int64(112)', 'NSNumber'),
    'Int64(112)',
  )
  assert.equal(readableSwiftValue('Error @ 0x1006680c8', 'Error'), 'Error')
  assert.equal(readableSwiftValue('0x0000000000000000', 'id'), 'nil')
  assert.equal(
    readableSwiftValue(
      '0x000000010013acf0 hud-unit`closure #1 (inout main.Expectation) -> () in main.navigationTests(main.TestReport) -> () at NavigationTests.swift:14',
      '(main.Expectation) -> ()',
    ),
    'closure #1 (inout main.Expectation) -> () in main.navigationTests(main.TestReport) -> () at NavigationTests.swift:14',
  )
})

// Protects from: a text of the program changed because it looks like LLDB's.
test('a string, a number and an error of the debugger stay as they are', () => {
  assert.equal(
    readableSwiftValue('"at 0x16fdff0e8 or nil nil"', 'String'),
    '"at 0x16fdff0e8 or nil nil"',
  )
  assert.equal(
    readableSwiftValue(
      String.raw`(label = "0x123456 \"0x789abc\"", owner = 0x00000001008a5a0)`,
      'Card',
    ),
    String.raw`(label = "0x123456 \"0x789abc\"", owner = )`,
  )
  assert.equal(readableSwiftValue('537001984', 'UInt64'), '537001984')
  assert.equal(
    readableSwiftValue('(x = 1190, y = 609)', 'CGPoint'),
    '(x = 1190, y = 609)',
  )
  assert.equal(
    readableSwiftValue('<error: variable not available>', 'Int'),
    '<error: variable not available>',
  )
})
