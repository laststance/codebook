---
name: codebook
description: Explain live code paths, save or replay learning, or generate and update a DeepWiki for the current editor workspace.
metadata:
  version: "1.1.13"
---

# Codebook

Use this skill for the user's request in the current editor workspace. First route the request:

- **DeepWiki generation, update, reading or repository questions:** read `references/deepwiki.md` in Codebook's skill folder, whole, then follow it. Use normal editor-agent workspace capabilities. Runtime/debug MCP, an application launch and a saved learning session are not prerequisites.
- **Live explanation or learning replay (every other question about how this code works):** begin with `codebook_status` to confirm the workspace, instance, available capabilities and prerequisites. If the tools or connection are unavailable, identify the missing capability and direct the user to **Codebook: Set Up AI Chat**. A generic source explanation is not an observed Codebook result.

**Answer from a Codebook run.** A live question asked through this skill is answered from what a Codebook run observed. Do not start the app, a server, a test or a script yourself in a terminal, and do not send requests with your own commands (`curl`), also when that looks quicker. When Codebook cannot run it, say so first, with the reason and the next setup step, and label what you then explain from source as not observed.

If a request spans both branches, complete each independently and label its source/version and evidence. A Wiki article documents source; a replay describes captured execution.

**Codebook's skill folder.** This file holds the routing and the rules shared across requests. The detail of each kind of request is in the `references` folder beside this `SKILL.md` (both in the installed extension and in every copy **Codebook: Set Up AI Chat** writes). For DeepWiki publishing, the installed Wiki publisher is `{{CODEBOOK_PUBLISHER_PATH}}` when that is an absolute path, or `publish-wiki.mjs` beside this `SKILL.md` while it still reads as a placeholder in double braces. This skill folder is outside the workspace: before your first read there, tell the learner that you read Codebook's guidance from it and that the editor may ask them to allow the read. Read the reference a step needs whole, with your normal file tool, before that step, and again when its text is no longer in the conversation. If a reference cannot be read, name the file and stop that branch; do not guess its rules. When the editor refused the read, ask the learner to allow reading that folder, then read it again; otherwise ask them to run **Codebook: Set Up AI Chat** again, which names a missing file and how to restore it.

## Live explanation and learning replay

**Leave the project as it is.** A live explanation never edits, adds or deletes a project file, tests included: run what the repository already has. Explain a part that nothing there reaches from source, as not observed, and offer a new test; write it only after the learner agrees. Do not invent stop locations, values or repository-specific steps.

**Run kinds.** For a new run, choose the profile from the question and `codebook_status`, then read its start page, the `helpUri` there (for `repository-browser` that of the ready adapter): a complete configuration, the rules and the calls to the first stop. Before `codebook_start`, tell the learner what its `tellTheLearnerFirst` holds; read only sections it lists for points left open. A section's address: `codebook://help/repository-browser/nextReverseProxy`; an error's recovery: `codebook://help/errors/<code>`. Read the reference of the run's kind once the run has started, before you inspect, continue, save or replay it, or answer without a run. For a run in progress, take the `profile` from its run resource; for a saved study, from the run it saved. When a question spans two kinds, read both. Stopping needs no reference: call `codebook_stop` when the learner asks, or when you give up a run whose reference cannot be read.

| The question is about | Profile | Reference |
| --- | --- | --- |
| The repository's own web app (a page, a screen, signing in, a form, a button) or what its server does for it, or a Node HTTP server or API route asked on its own | `repository-browser`, or `node-server` for a server with no screen | `references/browser-and-server-runs.md` |
| An Example app in a library repository, run on the checked-out library (an Example of a bundler with `library.packageRoot`) | `repository-browser` | `references/browser-and-server-runs.md` and `references/test-extension-script-runs.md` |
| A JavaScript or TypeScript test, or library behavior such a test exercises | `node-test` | `references/test-extension-script-runs.md` |
| The repository's own Chrome extension | `chrome-extension` | `references/test-extension-script-runs.md` |
| What a repository's own Node or Bun script does when it runs | `node-script` | `references/test-extension-script-runs.md` |
| A Rust test of a Cargo workspace, or what Rust code does when a test calls it | `rust-test` | `references/test-extension-script-runs.md` |
| A Rust binary of a Cargo workspace (`cargo run`), or what a Cargo CLI does with arguments | `rust-bin` | `references/test-extension-script-runs.md` |
| A Swift test that a script builds with `swiftc` | `swift-test` | `references/test-extension-script-runs.md` |
| What a Bash script of the repository does | `bash-script` | `references/test-extension-script-runs.md` |

Every run arranges its own panes when it starts: call neither `codebook_presentation` nor `codebook_open_book` for it.

**Reading and waiting.** If this chat cannot open a returned MCP resource URI, use `codebook_read_resource` with that exact URI. When the chat saves a long Codebook answer to a file and shows only its start, read that whole file before you act on it. While a run is preparing or active, read its `runUri` (from API 1.62 on with `waitSeconds: 45`, never after a sleep) until it is ready, paused or terminal; keep your turn until then. An unchanged preparing state is normal while the app loads. End a run only with `codebook_stop`: never kill processes or remove build locks. A stop's first answer is enough: explain its facts; read `debuggerSnapshotUri` only for a value missing or cut short there. Without `nextUri` a resource is complete; else follow it, join `content` in order and parse the JSON before claiming you read it all. On a stale page/context error, rediscover it and restart. Continue only with the arguments the **current** run state returns.

**Saved steps stand alone.** A saved explanation of any run must be readable after the chat closes. Every value you named in chat as deciding the outcome (a threshold, a code, an id, a limit) appears in a saved step or the summary, with where it comes from (the cited entry, or the source file and line). A claim you took from reading source, in the repository or a library, rather than from a recorded entry is its own step with evidence `source-derived`, citing the nearest recorded entry; never fold it into an `observed` step. An `observed` step states only what its cited entry shows. Before you call the save tool, reread your chat answer: each number, code or limit it used to explain why the outcome happened must already be in the summary or a step you are saving; add the missing ones first.

**Figures in a saved explanation.** Before you save a run of any profile but `repository-browser`, read `references/explainer-recorded.md` whole: a figure drawn from recorded values shows how they change sooner than a paragraph does. Add one only where it answers the learner's question.

**Facts, inference, unknown.** Keep directly observed facts, source-based inferences and unverified points apart in the answer. Claim a saved study or replay only as the reference of its kind says. When the learner asks you to open a saved replay, name the way: the **Learning Library** (Codebook's icon in the Activity Bar) or **Codebook: Open Saved Replay…**; `codebook_playback` opens browser recordings only, and no tool opens another replay. Use connection identifiers only in tool arguments; do not repeat credentials, endpoints or temporary instance IDs in chat prose. The learner alone decides whether an understanding check is complete; never mark one on their behalf.

## DeepWiki generation and update

Read `references/deepwiki.md` in Codebook's skill folder, whole, before any Wiki step. Before you write or refresh a page, read `references/explainer-patterns.md` whole too: figures the reader operates, which answer some questions sooner than a paragraph. Runtime/debug MCP, an application launch and a saved learning session are not prerequisites.
