import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { CLAUDE_SETUP_CHECK_ENV } from '../../constants'

/** The scope line `claude mcp get` prints for an entry in the user scope. */
export const USER_SCOPE = 'User config (available in all your projects)'

/**
 * Writes a stand-in for the `claude` program that keeps the user-scope MCP entries in one JSON file and prints what the real `claude mcp get/add/remove` printed (Claude Code 2.1.336): the entry as a block of labelled lines on stdout, every failure on stderr with exit code 1.
 * `get` prints the line `  Environment:` after the `Args:` line, as the real command does, followed by one `    NAME=value` line per variable of the entry's `env` (a name-to-value record); an entry without `env` has no such line.
 * Every call is logged with its verb, its working folder and whether it carried the setup-check variable, so a test can check what ran, where and how.
 * `add` and `remove` refuse a call without `--scope user`. A key in the state file switches a failure on: `__failAdd` (exit 2, nothing written), `__addThenFail` (the entry is written, then exit 2), `__failRemove` (exit 2, nothing removed), `__failGetAfterAdd` (every `get` after the first `add` call exits 2 with a line of its own, as a command that times out or crashes does) and `__getExitsNonZero` (`get` prints the entry's block, then exits 1, as a command that crashes after its print does).
 * @param directory - A private temporary folder that holds its state and its log.
 * @param program - Where the program file is written; `directory/claude` by default.
 * @returns The program path and the paths of its state and log files.
 * @example const fake = await writeFakeClaude(directory) // fake.program is an executable file
 */
export async function writeFakeClaude(
  directory: string,
  program = join(directory, 'claude'),
) {
  const state = join(directory, 'servers.json'),
    log = join(directory, 'calls.log')
  await writeFile(
    program,
    `#!${process.execPath}
const fs = require('node:fs')
const state = ${JSON.stringify(state)}
const userScope = ${JSON.stringify(USER_SCOPE)}
const servers = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : {}
const [, , , verb, ...rest] = process.argv
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ verb, cwd: process.cwd(), isSetupCheck: process.env.${CLAUDE_SETUP_CHECK_ENV} === '1' }) + '\\n')
if (verb === 'get') {
  if (servers.__getBroken) {
    process.stderr.write('boom while reading\\n')
    process.exit(2)
  }
  const entry = servers[rest[0]]
  if (!entry) {
    process.stderr.write('No MCP server named "' + rest[0] + '". Configured servers: claude.ai Claude Docs\\n')
    process.exit(1)
  }
  const environment = Object.entries(entry.env ?? {}).map(([name, value]) => '\\n    ' + name + '=' + value).join('')
  process.stdout.write(rest[0] + ':\\n  Scope: ' + entry.scope + '\\n  Status: ✘ Failed to connect\\n  Issue: CONNECTION_CLOSED\\n  Type: stdio\\n  Command: ' + entry.command + '\\n  Args: ' + entry.args.join(' ') + '\\n  Environment:' + environment + '\\n\\nTo remove this server, run: claude mcp remove ' + rest[0] + ' -s user\\n')
  // A command that printed the block and still failed (a crash after the print) gives no answer the setup may read.
  if (servers.__getExitsNonZero) process.exitCode = 1
} else if (verb === 'add') {
  if (servers.__failGetAfterAdd) {
    servers.__getBroken = true
    fs.writeFileSync(state, JSON.stringify(servers))
  }
  // The real command adds to the local scope unless told otherwise: a call without the user scope would write the wrong file.
  if (rest[0] !== '--scope' || rest[1] !== 'user') {
    process.stderr.write('fake claude: add without --scope user\\n')
    process.exit(4)
  }
  const name = rest[2]
  const [command, ...args] = rest.slice(rest.indexOf('--') + 1)
  if (servers.__failAdd) {
    process.stderr.write('boom with a secret detail\\n')
    process.exit(2)
  }
  if (servers.__addThenFail) {
    // The real command can write the entry and still fail afterwards (a killed process, a failed second file).
    servers[name] = { scope: userScope, command, args }
    fs.writeFileSync(state, JSON.stringify(servers))
    process.stderr.write('boom after the write\\n')
    process.exit(2)
  }
  if (servers[name]) {
    process.stderr.write('MCP server ' + name + ' already exists in user config\\n')
    process.exit(1)
  }
  servers[name] = { scope: userScope, command, args }
  fs.writeFileSync(state, JSON.stringify(servers))
  process.stdout.write('Added stdio MCP server ' + name + ' to user config\\n')
} else if (verb === 'remove') {
  if (rest[1] !== '--scope' || rest[2] !== 'user') {
    process.stderr.write('fake claude: remove without --scope user\\n')
    process.exit(4)
  }
  if (servers.__failRemove) {
    process.stderr.write('boom while removing\\n')
    process.exit(2)
  }
  if (!servers[rest[0]]) {
    process.stderr.write('No MCP server named "' + rest[0] + '" in user scope\\n')
    process.exit(1)
  }
  delete servers[rest[0]]
  fs.writeFileSync(state, JSON.stringify(servers))
  process.stdout.write('Removed MCP server ' + rest[0] + ' from user config\\n')
} else process.exit(3)
`,
  )
  await chmod(program, 0o755)
  return { program, state, log }
}
