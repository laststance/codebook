import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

/** Asserts the guard's verdict on each command, naming the command that got the other one. */
function assertVerdicts(blocked, commands) {
  for (const command of commands)
    assert.equal(inspectCommandLine(command).blocked, blocked, command)
}

// Value: protects=a redirection never hiding a bare `node --test` nor cutting a timed run in two: `2>&1`, `>&2`, `&>`, `&>>`, `<&-` and `>|` belong to their command before, between and after its words, and a quoted `>` is an argument; fails_when=`2>&1 node --test a.test.js` runs unguarded, `node --test 2>&1 --test-timeout=60000` is refused, or a test name such as '>5 rows' is dropped as a redirection; no_claim=what the shell writes to the redirected file
test('a redirection before, inside or after a command neither hides a bare node --test nor hides its timeout', () => {
  assertVerdicts(true, [
    '2>&1 node --test a.test.js',
    '>&2 node --test a.test.js',
    '&>out.log node --test a.test.js',
    '&>>out.log node --test a.test.js',
    "> 'my log' node --test a.test.js",
    'node --test 2>&1 a.test.js',
    'FOO=1 2>&1 node --test a.test.js',
    '2>&1 FOO=1 node --test a.test.js',
    'FOO=1 BAR+=2 node --test a.test.js',
    'sleep 1 & node --test a.test.js',
    'cat <(node --test a.test.js)',
  ])
  assertVerdicts(false, [
    'node --test 2>&1 --test-timeout=60000 a.test.js',
    'node --test &>out.log --test-timeout=60000 a.test.js',
    'node --test >&2 --test-timeout=60000 a.test.js',
    'node --test 0<&- --test-timeout=60000 a.test.js',
    'node --test >| out.log --test-timeout=60000 a.test.js',
    'node --test --test-timeout=60000 a.test.js > >(tee out.log) 2>&1',
    "node --test --test-name-pattern '>5 rows' --test-timeout=60000 a.test.js",
    "node --test --test-name-pattern '<<<' --test-timeout=60000 a.test.js",
    "node '>report' --test",
    'echo node --test 2>&1 | cat',
  ])
})

// Value: protects=the text after a shell's `-c` being inspected whatever options stand before it; fails_when=`bash -o pipefail -c "node --test ..."` or `bash -euo pipefail -c "..."` runs unguarded because the option's value was taken for a script file, or the arguments of a script file are read as commands
test('a bare node --test in the text of bash -c is refused behind shell options that take a value', () => {
  assertVerdicts(true, [
    'bash -o pipefail -c "node --test a.test.js"',
    'bash -euo pipefail -c "node --test a.test.js"',
    'bash +o posix -c "node --test a.test.js"',
    'bash -O extglob -c "node --test a.test.js"',
    'bash --rcfile ./rc -c "node --test a.test.js"',
    'bash --init-file ./rc -c "node --test a.test.js"',
    'bash -c -e "node --test a.test.js"',
    "bash -c $'cd extension\\nnode --test a.test.js'",
  ])
  assertVerdicts(false, [
    'bash -o pipefail -c "node --test --test-timeout=60000 a.test.js"',
    'bash -o pipefail run.sh "node --test a.test.js"',
    'bash -c true "node --test a.test.js"',
  ])
})

// Value: protects=a heredoc or here-string being read as commands exactly when a shell runs it: on the shell's own standard input, through a pipe, or through the compound command around the shell; fails_when=`bash <<< 'node --test ...'` runs unguarded, or notes written with `cat <<'EOF' > notes.md && bash run.sh` are refused because a shell stands on the same line; no_claim=a shell started on another machine (ssh, docker exec)
test('text that a shell reads as its commands is inspected, and text for any other command is not', () => {
  assertVerdicts(true, [
    "bash <<< 'node --test a.test.js'",
    "cat <<< 'node --test a.test.js' | bash",
    "bash -s first <<< 'node --test a.test.js'",
    "bash /dev/stdin <<< 'node --test a.test.js'",
    "2>&1 bash <<'EOF'\nnode --test a.test.js\nEOF",
    "FOO=1 bash <<'EOF'\nnode --test a.test.js\nEOF",
    "cat <<'EOF' | tee copy.sh | bash\nnode --test a.test.js\nEOF",
    "cat <<'EOF' |\nnode --test a.test.js\nEOF\nbash",
    "(cat <<'EOF') | bash\nnode --test a.test.js\nEOF",
    "{ cat <<'EOF'; } | bash\nnode --test a.test.js\nEOF",
    "cat <<'EOF' | { cd extension; bash; }\nnode --test a.test.js\nEOF",
    "if true; then bash; fi <<'EOF'\nnode --test a.test.js\nEOF",
  ])
  assertVerdicts(false, [
    "cat <<< 'node --test a.test.js'",
    "bash <<< 'node --test --test-timeout=60000 a.test.js'",
    "bash run.sh <<< 'node --test a.test.js'",
    "cat <<'EOF'; bash -c true\nnode --test a.test.js\nEOF",
    "cat <<'EOF' > notes.md && bash run.sh\nnode --test a.test.js\nEOF",
    "curl -fsSL https://example.com/install | bash; cat <<'EOF'\nnode --test a.test.js\nEOF",
    "bash run.sh <<'EOF'\nnode --test a.test.js\nEOF",
  ])
})

// Value: protects=the end of a command substitution being found behind quotes, heredoc bodies and case patterns, so commands after it are still inspected and its text is not; fails_when=a `)` in a heredoc body ends `$(cat <<'EOF' ...)` early, which hides the bare run after the heredoc or reads the lines of a commit message as commands
test('a parenthesis or quote in a heredoc inside a command substitution neither hides a later node --test nor turns the text into commands', () => {
  assertVerdicts(true, [
    'echo "$(cat <<\'EOF\'\n)\nEOF\nnode --test a.test.js)"',
    'echo "$(cat <<\'EOF\'\n) it\'s "\nEOF\n)" && node --test a.test.js',
    'echo "$(echo "$(echo ")")"; node --test a.test.js)"',
    'echo "$(case a in a) node --test a.test.js;; esac)"',
    'echo "$((cat /dev/null; node --test a.test.js) | cat)"',
    "echo '' ; node --test a.test.js",
  ])
  assertVerdicts(false, [
    'git commit -m "$(cat <<\'EOF\'\nfix: 1) don\'t run it "bare":\nnode --test a.test.js\n:) done\nEOF\n)"',
    "echo $'it\\'s; node --test a.test.js'",
  ])
})

// Value: protects=commands the shell runs out of a heredoc body or a $'...' text, and the syntax check of a shell script: an unquoted heredoc runs its $(...) and backticks for any reader, `\\t` separates words, and `-n` runs nothing; fails_when=`cat <<EOF` with `$(node --test ...)` in its body runs unguarded, the same text behind a quoted delimiter is refused, or `bash -n` is refused for commands it never runs; no_claim=numeric escapes in $'...' (`\\x20`), which nobody types by mistake
test('substitutions in an unquoted heredoc are inspected, and commands a shell only checks are not', () => {
  assertVerdicts(true, [
    'cat <<EOF\n$(node --test a.test.js)\nEOF',
    'gh pr comment 1 --body-file - <<EOF\nIt\'s "$(node --test a.test.js)"\nEOF',
    'cat <<-EOF\n\t`node --test a.test.js`\n\tEOF',
    "bash -c $'node\\t--test a.test.js'",
    // An array is written to be run, and `"${args[@]}"` does not show what it holds.
    'args=(node --test a.test.js); "${args[@]}"',
  ])
  assertVerdicts(false, [
    "cat <<'EOF'\n$(node --test a.test.js)\nEOF",
    'cat <<"EOF"\n`node --test a.test.js`\nEOF',
    'cat <<\\EOF\n$(node --test a.test.js)\nEOF',
    'cat <<EOF\nnode --test a.test.js\n\\$(node --test a.test.js) \\`node --test a.test.js\\`\nEOF',
    'cat <<EOF\n$(node --test --test-timeout=60000 a.test.js)\nEOF',
    'args=(node --test --test-timeout=60000 a.test.js); "${args[@]}"',
    "bash -n -c 'node --test a.test.js'",
    "zsh -nc 'node --test a.test.js'",
    "bash -n <<'EOF'\nnode --test a.test.js\nEOF",
    'bash -n run.sh && echo "syntax ok"',
  ])
})

// Value: protects=the guard reading Node's options as Node 24 does: a timeout is a base-10 number (0x10 is 0, which means no timeout), `_` equals `-` in option names, the last timeout counts, and --experimental-test-isolation takes a value; fails_when=a run Node starts without a timeout passes, or a timed run in either spelling is refused; no_claim=other Node major versions
test('a timeout counts only when Node reads it as a positive number of milliseconds, in either spelling of the option', () => {
  assertVerdicts(true, [
    'node --test --test-timeout=0x10 a.test.js',
    'node --test --test-timeout 0x10 a.test.js',
    'node --test --test-timeout=60e3 a.test.js',
    'node --test --test-timeout=00 a.test.js',
    'node --test --test-timeout=60000 --test_timeout=0 a.test.js',
    'node --experimental-test-isolation process --test a.test.js',
    'node --experimental_test_isolation process --test a.test.js',
  ])
  assertVerdicts(false, [
    'node --test --test_timeout=60000 a.test.js',
    'node --test --test_timeout 60000 a.test.js',
    'node --test --test-timeout=0 --test-timeout=60000 a.test.js',
    'node --experimental-test-isolation process --test --test-timeout=60000 a.test.js',
  ])
})

// Value: protects=every agent of this repository: the hook answers each of its Bash calls, so an ordinary command that runs no `node --test` always passes, whatever quotes, heredocs, substitutions or redirections it holds and even when it names `node --test`; fails_when=the hook refuses one of these commands, or prints anything about it; no_claim=a payload Claude Code never sends
test('the hook lets every ordinary command through that runs no node --test', () => {
  // Arrange
  const ordinaryCommands = [
    'ls -la 2>/dev/null | head -20',
    'git status --short && git diff --stat origin/main...HEAD',
    'git commit -m "$(cat <<\'EOF\'\nfix(scripts): guard 2>&1 runs of `node --test`\n\n1) it\'s refused without "--test-timeout":\nnode --test a.test.js\nEOF\n)"',
    "gh issue comment 1 --body-file - <<'EOF'\nRun `node --test --test-timeout=60000`, not\nnode --test a.test.js\nEOF",
    'cat <<\'EOF\' > run.sh && bash run.sh\necho "node --test a.test.js"\nEOF',
    'grep -rn "node --test" extension/package.json .github | sort | uniq -c',
    "rg -n 'node\\s+--test(?![-\\w])' --glob '*.mjs' || true",
    "python3 - <<'PY'\nimport re\nprint(re.sub(r'(a|b)', ')', \"it's\"))\nPY",
    'node -e "console.log(process.argv)" -- --test',
    'node --input-type=module -e \'import test from "node:test"\'',
    'node extension/scripts/test-shard.mjs --shard 1/4 >out.log 2>&1',
    'pnpm --dir extension test 2>&1 | tail -40',
    'pnpm --dir extension exec tsc --noEmit; echo "exit $?"',
    'for file in extension/src/*.ts; do wc -l "$file"; done | sort -n | tail -5',
    'while ! curl -fsS "http://localhost:4100" >/dev/null 2>&1; do sleep 1; done',
    'case "$(uname -s)" in Darwin) echo mac ;; *) echo other ;; esac',
    'x=$(( (1 << 4) + $(wc -l < package.json) )); [[ $x -gt 3 && $x =~ ^(1|2) ]] && echo "$x"',
    "awk -F: '{ if ($1 > 3) print $2 }' <(cut -d' ' -f1 out.log)",
    'curl -fsSL https://bun.com/install | bash -s "bun-v1.5.0"',
    "sed -i '' -e 's/node --test/node --run test/' notes.md # don't touch code",
    'printf \'%s\\n\' "unbalanced ( and `date` and \\" quote" &',
    'echo "',
    '',
  ]
  for (const command of ordinaryCommands) {
    // Act: the payload Claude Code sends for a Bash call.
    const hook = spawnSync(
      process.execPath,
      [hookScriptPath, '--host=claude'],
      {
        input: JSON.stringify({
          session_id: 'session-1',
          cwd: '/work/codebook',
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command, description: 'Do ordinary work' },
        }),
        encoding: 'utf8',
      },
    )
    // Assert
    assert.deepEqual(
      { status: hook.status, stdout: hook.stdout, stderr: hook.stderr },
      { status: 0, stdout: '', stderr: '' },
      command,
    )
  }
})

// Value: protects=a hook payload the guard cannot read being refused in the host's own protocol, because the command in it stays unchecked: nothing, no JSON, JSON that is no object, and a stream that fails; fails_when=one of them passes, or null under --host=agy ends as an uncaught TypeError (which Antigravity takes for no answer); no_claim=an object without a command, which runs nothing and passes
test('the hook refuses an empty, damaged or non-object payload and a failing stream, and lets an object without a command through', () => {
  const refusal =
    'Refused hook payload that is empty, unreadable or no JSON object: cannot verify `--test-timeout` guard safely.'
  for (const input of ['', '  \n', '{"tool_input":', 'null', '[]', '"ls"']) {
    // Act
    const claude = spawnSync(
      process.execPath,
      [hookScriptPath, '--host=claude'],
      { input, encoding: 'utf8' },
    )
    const antigravity = spawnSync(
      process.execPath,
      [hookScriptPath, '--host=agy'],
      { input, encoding: 'utf8' },
    )
    // Assert
    assert.deepEqual(
      { status: claude.status, stderr: claude.stderr },
      { status: 2, stderr: `${refusal}\n` },
      input,
    )
    assert.equal(antigravity.status, 0, input)
    assert.deepEqual(
      JSON.parse(antigravity.stdout),
      { decision: 'deny', reason: refusal },
      input,
    )
  }

  // Act: a folder as standard input opens, and its first read fails.
  const folder = openSync(tmpdir(), 'r')
  const failingStream = spawnSync(
    process.execPath,
    [hookScriptPath, '--host=claude'],
    { stdio: [folder, 'pipe', 'pipe'], encoding: 'utf8' },
  )
  closeSync(folder)
  const withoutCommand = spawnSync(
    process.execPath,
    [hookScriptPath, '--host=claude'],
    { input: '{"tool_name":"Bash","tool_input":{}}', encoding: 'utf8' },
  )
  const antigravityWithoutCommand = spawnSync(
    process.execPath,
    [hookScriptPath, '--host=agy'],
    { input: '{"toolCall":null}', encoding: 'utf8' },
  )

  // Assert
  assert.equal(failingStream.status, 2)
  assert.equal(failingStream.stderr, `${refusal}\n`)
  assert.equal(withoutCommand.status, 0)
  assert.equal(antigravityWithoutCommand.status, 0)
  assert.deepEqual(JSON.parse(antigravityWithoutCommand.stdout), {
    decision: 'allow',
  })
})

// Value: protects=both Antigravity (.agents/hooks.json PreToolUse) and Claude Code (.claude/settings.json PreToolUse) hook protocols denying bare `node --test` and allowing positive `--test-timeout`; fails_when=either hook config drops the registration, Antigravity's group is switched off with `enabled: false`, or the script emits the wrong protocol/exit code; no_claim=host hook runner delivery itself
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
  // Antigravity runs a hook group unless it says `enabled: false`; leaving the field out keeps it on.
  assert.notEqual(agentsHooks['guard-node-test-timeout']?.enabled, false)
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
