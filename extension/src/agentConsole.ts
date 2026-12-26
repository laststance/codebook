import { readFile, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'

import { z } from 'zod'

import { StudyClient, connectionSchema } from './client'

const commandSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('discover') }),
  z.object({
    operation: z.literal('tool'),
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()),
  }),
  z.object({ operation: z.literal('resource'), uri: z.string() }),
  z.object({ operation: z.literal('exit') }),
])

type AgentCommand = z.infer<typeof commandSchema>

/** Reads the two files the console is started with; called by {@link main}. @throws The usage when one is missing. @example consoleFiles(['/private/connection.json', '/private/transcript.json']).transcriptPath // => '/private/transcript.json' */
function consoleFiles(commandLine: readonly string[]): {
  descriptorPath: string
  transcriptPath: string
} {
  const [descriptorPath, transcriptPath] = commandLine
  if (!descriptorPath || !transcriptPath)
    throw new Error(
      'Usage: agentConsole <private connection file> <transcript file>',
    )
  return { descriptorPath, transcriptPath }
}

/** Sends one command's request to the window's server; called by {@link answerLine}. @example await requestOf(agent, { operation: 'resource', uri: runUri }) */
async function requestOf(
  agent: StudyClient,
  command: Exclude<AgentCommand, { operation: 'exit' }>,
): Promise<unknown> {
  switch (command.operation) {
    case 'discover':
      return agent.discover()
    case 'tool':
      return agent.tool(command.name, command.arguments, z.unknown())
    case 'resource':
      return agent.read(command.uri)
  }
}

/** Answers one line of stdin with one line of stdout, a failure included; called by {@link main}. @returns `false` for the `exit` command, which gets no answer. @example await answerLine(agent, '{"operation":"exit"}') // => false */
async function answerLine(agent: StudyClient, line: string): Promise<boolean> {
  try {
    const command = commandSchema.parse(JSON.parse(line))
    if (command.operation === 'exit') return false
    const result = await requestOf(agent, command)
    console.log(JSON.stringify({ result }))
  } catch (error) {
    console.log(JSON.stringify({ error: String(error) }))
  }
  return true
}

/** Bridges agent-chosen stdin commands to the actual SDK without planning actions or writing supplied values as observations. @example node dist/agentConsole.js /private/connection.json /private/transcript.json */
async function main(): Promise<void> {
  const { descriptorPath, transcriptPath } = consoleFiles(process.argv.slice(2))
  const descriptor = connectionSchema.parse(
      JSON.parse(await readFile(descriptorPath, 'utf8')),
    ),
    agent = await StudyClient.connect(descriptor)
  const input = createInterface({ input: process.stdin })
  console.log(
    JSON.stringify({
      connected: true,
      instanceId: descriptor.instanceId,
      workspace: descriptor.workspace,
    }),
  )
  try {
    for await (const line of input) {
      if (!(await answerLine(agent, line))) break
      await writeFile(transcriptPath, JSON.stringify(agent.transcript, null, 2))
    }
  } finally {
    input.close()
    await agent.close()
    await writeFile(transcriptPath, JSON.stringify(agent.transcript, null, 2))
  }
}
void main().catch((error) => {
  console.error(String(error))
  process.exitCode = 1
})
