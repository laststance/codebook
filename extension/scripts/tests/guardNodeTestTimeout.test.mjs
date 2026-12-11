import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { inspectCommandLine } from '../guard-node-test-timeout.mjs'

const hookScriptPath = fileURLToPath(
  new URL('../guard-node-test-timeout.mjs', import.meta.url),
)

// Value: protects=structural refusal of bare `node --test` commands without a positive `--test-timeout` across direct calls, chained commands, and `c8` wrappers while allowing properly timed runs and non-test scripts; fails_when=a bare `node --test` or `--test-timeout=0` passes unblocked, or a valid `--test-timeout=60000` / `node -e` / `grep` command is falsely blocked; no_claim=shell runtime behavior outside the hook
test('inspectCommandLine blocks bare node --test and --test-timeout=0 while allowing positive --test-timeout and non-test commands', () => {
  // Arrange & Act & Assert: blocked invocations
  assert.equal(
    inspectCommandLine('node --test dist/tests/a.test.js').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'pnpm --dir extension build && node --test --test-concurrency=4 dist/tests/*.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('node --test --test-timeout=0 dist/tests/a.test.js')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('c8 node --test dist/tests/a.test.js').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('FOO=1 /usr/local/bin/node --test dist/tests/a.test.js')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'pnpm --dir extension exec node --test dist/tests/a.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('node --require ./setup.cjs --test dist/tests/a.test.js')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('c8 -r text node --test dist/tests/a.test.js').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('(node --test dist/tests/a.test.js)').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('node \\\n  --test dist/tests/a.test.js').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'node --test --test-timeout=60000 --test-timeout=0 dist/tests/a.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('node --test dist/tests/a.test.js --test-timeout=60000')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'pnpm --workspace-root exec node --test dist/tests/a.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'pnpm --dir extension exec -- node --test dist/tests/a.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine("/usr/bin/env -S 'node --test dist/tests/a.test.js'")
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('if node --test dist/tests/a.test.js; then echo ok; fi')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('cat <<< text\nnode --test dist/tests/a.test.js')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('echo $((1 << 4))\nnode --test dist/tests/a.test.js')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine("bash <<'EOF'\nnode --test dist/tests/a.test.js\nEOF")
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'node --test-name-pattern "" --test dist/tests/a.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      'node --test-isolation process --test dist/tests/a.test.js',
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('echo "$(node --test dist/tests/a.test.js)"').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('((true) && node --test dist/tests/a.test.js)').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('((echo a); node --test dist/tests/a.test.js)').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('echo $((1 + $(node --test dist/tests/a.test.js)))')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine("<<'EOF' bash\nnode --test dist/tests/a.test.js\nEOF")
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      "cat <<'EOF' | bash\nnode --test dist/tests/a.test.js\nEOF",
    ).blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('bash -c "node --test dist/tests/a.test.js"').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('env -S node --test dist/tests/a.test.js').blocked,
    true,
  )
  assert.equal(
    inspectCommandLine('echo "$(true # )\nnode --test dist/tests/a.test.js)"')
      .blocked,
    true,
  )
  assert.equal(
    inspectCommandLine(
      '$('.repeat(64) + 'node --test a.test.js' + ')'.repeat(64),
    ).blocked,
    true,
  )

  // Assert: allowed invocations
  assert.equal(
    inspectCommandLine('node --test --test-timeout=60000 dist/tests/a.test.js')
      .blocked,
    false,
  )
  assert.equal(
    inspectCommandLine(
      "env -S 'node --test' --test-timeout=60000 dist/tests/a.test.js",
    ).blocked,
    false,
  )
  assert.equal(
    inspectCommandLine(
      'node --test 2>errors.log --test-timeout=60000 dist/tests/a.test.js',
    ).blocked,
    false,
  )
  assert.equal(
    inspectCommandLine(
      'node --test --test-name-pattern=${PATTERN} --test-timeout=60000 dist/tests/a.test.js',
    ).blocked,
    false,
  )
  assert.equal(
    inspectCommandLine(
      'node --test --test-name-pattern=foo{a,b} --test-timeout=60000 dist/tests/a.test.js',
    ).blocked,
    false,
  )
  assert.equal(
    inspectCommandLine(
      'node --test --test-timeout \\\n  60000 dist/tests/a.test.js',
    ).blocked,
    false,
  )
  assert.equal(
    inspectCommandLine("cat <<'EOF'\nnode --test dist/tests/a.test.js\nEOF")
      .blocked,
    false,
  )
  assert.equal(
    inspectCommandLine('node --test --test-timeout 15000 dist/tests/a.test.js')
      .blocked,
    false,
  )
  assert.equal(
    inspectCommandLine('grep -n "node --test" extension/package.json').blocked,
    false,
  )
  assert.equal(
    inspectCommandLine('node -e "console.log(\'node --test\')"').blocked,
    false,
  )
  assert.equal(
    inspectCommandLine('node extension/scripts/test-shard.mjs --shard 1/4')
      .blocked,
    false,
  )
})

// Value: protects=both Antigravity (.agents/hooks.json PreToolUse) and Claude Code (.claude/settings.json PreToolUse) hook protocols denying bare `node --test` and allowing positive `--test-timeout`; fails_when=either hook config drops the registration or the script emits the wrong protocol/exit code; no_claim=host hook runner delivery itself
test('Antigravity and Claude Code PreToolUse hooks register and enforce guard-node-test-timeout.mjs', () => {
  // Arrange: verify both config files register the guard script
  const agentsHooks = JSON.parse(
    readFileSync(
      new URL('../../../.agents/hooks.json', import.meta.url),
      'utf8',
    ),
  )
  const claudeSettings = JSON.parse(
    readFileSync(
      new URL('../../../.claude/settings.json', import.meta.url),
      'utf8',
    ),
  )

  // Act: run hook CLI with Antigravity deny/allow payloads and Claude Code deny/allow payloads
  const agyDeny = spawnSync(process.execPath, [hookScriptPath], {
    input: JSON.stringify({
      hookEventName: 'PreToolUse',
      toolCall: {
        id: 'call_1',
        name: 'run_command',
        args: { CommandLine: 'node --test extension/dist/tests/a.test.js' },
      },
    }),
    encoding: 'utf8',
  })
  const agyAllow = spawnSync(process.execPath, [hookScriptPath], {
    input: JSON.stringify({
      hookEventName: 'PreToolUse',
      toolCall: {
        id: 'call_2',
        name: 'run_command',
        args: {
          CommandLine:
            'node --test --test-timeout=60000 extension/dist/tests/a.test.js',
        },
      },
    }),
    encoding: 'utf8',
  })
  const claudeDeny = spawnSync(process.execPath, [hookScriptPath], {
    input: JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'node --test extension/dist/tests/a.test.js' },
    }),
    encoding: 'utf8',
  })
  const claudeAllow = spawnSync(process.execPath, [hookScriptPath], {
    input: JSON.stringify({
      tool_name: 'Bash',
      tool_input: {
        command:
          'node --test --test-timeout=60000 extension/dist/tests/a.test.js',
      },
    }),
    encoding: 'utf8',
  })
  const claudeNullToolCallDeny = spawnSync(process.execPath, [hookScriptPath], {
    input: JSON.stringify({
      tool_name: 'Bash',
      toolCall: null,
      tool_input: { command: 'node --test extension/dist/tests/a.test.js' },
    }),
    encoding: 'utf8',
  })
  const oversizedClaude = spawnSync(
    process.execPath,
    [hookScriptPath, '--host=claude'],
    {
      input: JSON.stringify({
        tool_name: 'Bash',
        toolCall: null,
        tool_input: {
          command: 'node --test extension/dist/tests/a.test.js',
          padding: 'x'.repeat(2 * 1024 * 1024 + 1024),
        },
      }),
      encoding: 'utf8',
    },
  )
  const oversizedClaudeNoFlag = spawnSync(process.execPath, [hookScriptPath], {
    input: JSON.stringify({
      tool_name: 'Bash',
      toolCall: null,
      tool_input: {
        command: 'node --test extension/dist/tests/a.test.js',
        padding: 'x'.repeat(2 * 1024 * 1024 + 1024),
      },
    }),
    encoding: 'utf8',
  })
  const oversizedAgy = spawnSync(
    process.execPath,
    [hookScriptPath, '--host=agy'],
    {
      input: JSON.stringify({
        hookEventName: 'PreToolUse',
        padding: 'x'.repeat(2 * 1024 * 1024 + 1024),
        toolCall: {
          id: 'call_3',
          name: 'run_command',
          args: { CommandLine: 'node --test extension/dist/tests/a.test.js' },
        },
      }),
      encoding: 'utf8',
    },
  )

  // Assert: configs wired
  assert.equal(
    agentsHooks['guard-node-test-timeout']?.PreToolUse?.[0]?.matcher,
    'run_command',
  )
  assert.equal(
    agentsHooks['guard-node-test-timeout']?.PreToolUse?.[0]?.hooks?.[0]
      ?.command,
    'node ../extension/scripts/guard-node-test-timeout.mjs --host=agy',
  )
  assert.equal(claudeSettings.hooks.PreToolUse?.[0]?.matcher, 'Bash')
  assert.equal(
    claudeSettings.hooks.PreToolUse?.[0]?.hooks?.[0]?.command,
    'node "$CLAUDE_PROJECT_DIR/extension/scripts/guard-node-test-timeout.mjs" --host=claude',
  )

  // Assert: Antigravity protocol
  assert.equal(agyDeny.status, 0)
  assert.equal(JSON.parse(agyDeny.stdout).decision, 'deny')
  assert.equal(agyAllow.status, 0)
  assert.deepEqual(JSON.parse(agyAllow.stdout), { decision: 'allow' })

  // Assert: Claude Code protocol
  assert.equal(claudeDeny.status, 2)
  assert.match(claudeDeny.stderr, /--test-timeout/)
  assert.equal(claudeAllow.status, 0)
  assert.equal(claudeNullToolCallDeny.status, 2)
  assert.match(claudeNullToolCallDeny.stderr, /--test-timeout/)
  assert.equal(oversizedClaude.status, 2)
  assert.match(oversizedClaude.stderr, /2 MiB/)
  assert.equal(oversizedClaudeNoFlag.status, 2)
  assert.match(oversizedClaudeNoFlag.stderr, /2 MiB/)
  assert.equal(oversizedAgy.status, 0)
  assert.equal(JSON.parse(oversizedAgy.stdout).decision, 'deny')
})
