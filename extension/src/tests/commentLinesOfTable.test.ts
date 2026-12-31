import assert from 'node:assert/strict'
import { test } from 'node:test'

import { commentLinesOfTable } from '../utils/commentLinesOfTable'

for (const { what, toml, lines } of [
  {
    what: 'above the table, with blank lines between, but not above another one',
    toml: '# 1\nmodel = "x"\n\n# 4\n\n# 6\n[servers.a]\nrun = "x"\n\n# 10\n[servers.b]\nrun = "y"\n',
    lines: [4, 6],
  },
  {
    what: 'beside the header, beside a key, on a line of its own and in an array',
    toml: '[servers.a] # 1\nrun = "x" # 2\n# 3\nargs = [ # 4\n  "y", # 5\n  # 6\n] # 7\n# 8, after the last value\n[other]\n',
    lines: [1, 2, 3, 4, 5, 6, 7],
  },
  {
    what: 'at a table below it that stands apart',
    toml: '[servers.a]\nrun = "x"\n[other]\nkey = 1\n# 5\n[servers.a.tools.t] # 6\nmode = "y"\n',
    lines: [5, 6],
  },
  {
    what: 'at the end of the file: none, also without a last line end',
    toml: '[servers.a]\nrun = "x"\n# 3\n# 4',
    lines: [],
  },
  {
    what: 'nowhere: a # inside each kind of string is text',
    toml: `[servers.a]\nrun = "/c#1/\\"#2"\npath = '/c#3'\nlong = """\n# 5 \\""" # 5\n"""\nraw = '''\n# 8 ''\n'''''\n`,
    lines: [],
  },
  {
    what: 'at dotted keys, below a header and without one',
    toml: '# 1\nservers.a.run = "x" # 2\nservers.b.run = "y" # 3\n',
    lines: [1, 2],
  },
  {
    what: 'at a table that is one key below its parent’s header',
    toml: '[servers]\n# 2\nb = { run = "y" }\n# 4\n"a" = { run = "x" } # 5\n',
    lines: [4, 5],
  },
  {
    what: 'at a member of its parent’s inline table, and not at the other members',
    toml: '# 1\nservers = { # 2\n  # 3\n  b = { run = "y,}" }, # 4\n  # 5\n  a = { run = "x" }, # 6\n  # 7\n} # 8 }\n',
    lines: [4, 5],
  },
  {
    what: 'around an inline table of its parent: none',
    toml: '# 1\nservers = { b = { run = "y" }, a = { run = "x" } } # 2\n# 3\n',
    lines: [],
  },
  {
    what: 'in a file with Windows line ends and quoted names',
    toml: 'b = 1 # 1\r\n\r\n# 3\r\n\r\n["servers" . \'a\']\r\nrun = "x" # 6\r\n# 7\r\n\r\n[other]\r\n',
    lines: [3, 6],
  },
  {
    what: 'below a table whose name every JavaScript object knows',
    toml: '[constructor]\n[servers.a]\nrun = "x" # 3\n',
    lines: [3],
  },
  {
    what: 'at the second of two members that write the table with dotted keys',
    toml: 'servers = { a.run = "x", b.run = "y", a.args = [\n  # 2\n  "z"\n] }\n',
    lines: [2],
  },
  {
    what: 'at another member, below a parent whose quoted name holds an escape and one with a = in it',
    toml: '"s=t" = 1\n"\\u0073ervers" = { a = { run = "x" }, b = { args = [\n  # 3\n  "y"\n] } }\n',
    lines: [],
  },
  {
    what: 'at the table itself, below a parent whose quoted name holds an escape',
    toml: '"\\u0073ervers" = { b = { run = "y" }, "\\u0061" = { args = [\n  # 2\n  "x"\n] } }\n',
    lines: [2],
  },
  {
    what: 'in a file without the table',
    toml: '# 1\n[servers.ab] # 2\nrun = "x"\n',
    lines: [],
  },
])
  // Value: protects=the learner's comment lines in config.toml, which Codex deletes without a word together with the server they stand at; fails_when=a comment that goes with the table is missed, so Codebook lets Codex delete it, or one that stays is counted, so Codebook refuses for no reason; no_claim=what Codex deletes (the real program was run on these forms by hand, Issue 559)
  test(`finds the comments that go with a table: ${what}`, () => {
    // Act
    const found = commentLinesOfTable(toml, 'servers', 'a')
    // Assert
    assert.deepEqual(found, lines)
  })
