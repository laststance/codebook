import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The scope line `claude mcp get` prints for an entry in the user scope. */
export const USER_SCOPE = 'User config (available in all your projects)'

/**
 * Writes a stand-in for the `claude` program that keeps the user-scope MCP entries in one JSON file and prints what the real `claude mcp get/add/remove` printed in the QA VM (Claude Code 2.1.335): the entry as a block of labelled lines on stdout, every failure on stderr with exit code 1.
 * Every call is logged with its working folder, so a test can check what ran and where.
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
const servers = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : {}
const [, , , verb, ...rest] = process.argv
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ verb, cwd: process.cwd() }) + '\\n')
if (verb === 'get') {
  const entry = servers[rest[0]]
  if (!entry) {
    process.stderr.write('No MCP server named "' + rest[0] + '". Configured servers: claude.ai Claude Docs\\n')
    process.exit(1)
  }
  process.stdout.write(rest[0] + ':\\n  Scope: ' + entry.scope + '\\n  Status: ✘ Failed to connect\\n  Issue: CONNECTION_CLOSED\\n  Type: stdio\\n  Command: ' + entry.command + '\\n  Args: ' + entry.args.join(' ') + '\\n  Environment:\\n\\nTo remove this server, run: claude mcp remove ' + rest[0] + ' -s user\\n')
} else if (verb === 'add') {
  const name = rest[2]
  const [command, ...args] = rest.slice(rest.indexOf('--') + 1)
  if (servers.__failAdd) {
    process.stderr.write('boom with a secret detail\\n')
    process.exit(2)
  }
  if (servers[name]) {
    process.stderr.write('MCP server ' + name + ' already exists in user config\\n')
    process.exit(1)
  }
  servers[name] = { scope: ${JSON.stringify(USER_SCOPE)}, command, args }
  fs.writeFileSync(state, JSON.stringify(servers))
  process.stdout.write('Added stdio MCP server ' + name + ' to user config\\n')
} else if (verb === 'remove') {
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
