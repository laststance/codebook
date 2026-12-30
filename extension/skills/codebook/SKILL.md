---
name: codebook
description: Explain live code paths, save or replay learning, or write and update a Wiki (DeepWiki) of the codebase open in this editor.
metadata:
  version: "1.1.26"
---

# Codebook

First route the request:

- **Wiki (LLM Wiki, DeepWiki): writing, updating, reading, or questions about the repository as a whole:** read `references/deepwiki.md` in Codebook's skill folder, whole, then follow it. It needs no run, no debugger and no Codebook connection.
- **Live explanation or learning replay (every other question about how this code works):** begin with `codebook_status` to confirm the workspace, instance, available capabilities and prerequisites. If the tools or connection are unavailable, or `codebook_status` is the only tool, name what is missing and direct the user to **Codebook: Set Up AI Chat**. An explanation from source is no observed result.

**Answer from a Codebook run.** A live question asked through this skill is answered from what a Codebook run observed. Do not start the app, a server, a test or a script yourself in a terminal and send no requests with your own commands (`curl`). When Codebook cannot run it, say so first, with the reason and the next setup step, and label what you then explain from source as not observed.

When a request spans both, complete each alone.

**Codebook's skill folder.** The detail of each kind of request stands in the `references` folder beside this `SKILL.md`. The installed Wiki publisher is `{{CODEBOOK_PUBLISHER_PATH}}` when that is an absolute path, or `publish-wiki.mjs` beside this `SKILL.md` while it still reads as a placeholder in double braces.
It is outside the workspace: before your first read there, tell the learner that you read Codebook's guidance from it and that the editor may ask them to allow the read. Read the reference a step needs whole, with your normal file tool, before that step, and again when its text is no longer in the conversation. If a reference cannot be read, name the file and stop that branch; do not guess its rules. When the editor refused the read, ask the learner to allow it and read again; otherwise ask them to run **Codebook: Set Up AI Chat** again, which names a missing file and how to restore it.

## How to explain

The learner does not know this code; after your answer, saved explanation or Wiki page they should.

- **Understand first.** Read until you can say in your own words what the part is for, who uses it, and what happens from start to result. What you cannot say, read on for, or call unknown.
- **What it is for comes first**, and when it comes into play. Then the ordinary way, whole, with one concrete case. Rare cases come last and say so.
- **Never read code aloud.** The learner sees the line. Say why the step is there, what would go wrong without it, what depends on it.
- **Plain words before names**, in the learner's language, also in all you save. Explain a word of the project where it first stands.
- What to tell, and at what length, follows from this code and question; no number, subject or figure is asked for.

## Live explanation and learning replay

**Leave the project as it is.** A live explanation never edits, adds or deletes a project file, tests included: run what the repository already has. Explain a part that nothing there reaches from source, as not observed, and offer a new test; write it only after the learner agrees. Invent no stop locations, values or repository-specific steps.

**Run kinds.** For a new run, choose the profile from the question and `codebook_status`, then read its start page, the `helpUri` there (for `repository-browser` that of the ready adapter): a complete configuration, the rules and the calls to the first stop. Before `codebook_start`, tell the learner what its `tellTheLearnerFirst` holds; read only sections it lists for points left open. A section's address: `codebook://help/repository-browser/nextReverseProxy`;
an error's recovery: `codebook://help/errors/<code>`. Read the reference of the run's kind once it has started, before you inspect, continue, save or replay it, or answer without a run. For a run in progress, take the `profile` from its run resource; for a saved study, from the run it saved. A question of two kinds: read both. Several pages of a Next app are one run. Stopping needs no reference: call `codebook_stop` when the learner asks, or when a reference cannot be read.

| The question is about | Profile | Reference |
| --- | --- | --- |
| The repository's own Chrome extension: its popup, a page of it, its service worker or a content script, whatever builds them (Vite, React, WXT), and its own server behind them | `chrome-extension` | `references/test-extension-script-runs.md` |
| The repository's own web app (a page, a form, signing in) or what its server does for it, or a Node HTTP server or API route asked on its own | `repository-browser`, or `node-server` for a server with no screen | `references/browser-and-server-runs.md` |
| A page of a Laravel app, and the PHP behind it | `repository-browser` | `references/laravel-runs.md` |
| An Example app in a library repository, run on the checked-out library (with a bundler: `library.packageRoot`) | `repository-browser` | `references/browser-and-server-runs.md` and `references/test-extension-script-runs.md` |
| A JavaScript or TypeScript test, or library behavior it exercises | `node-test` | `references/test-extension-script-runs.md` |
| What a Node or Bun script of the repository does | `node-script` | `references/test-extension-script-runs.md` |
| A Rust test of a Cargo workspace, or what Rust code does when a test calls it | `rust-test` | `references/test-extension-script-runs.md` |
| A Rust binary of a Cargo workspace (`cargo run`), or what a Cargo CLI does with arguments | `rust-bin` | `references/test-extension-script-runs.md` |
| A Swift test of a package (`swift test`), or one that a script builds with `swiftc` | `swift-test` | `references/test-extension-script-runs.md` |
| What a Bash script of the repository does | `bash-script` | `references/test-extension-script-runs.md` |
| What PHP code does, through one of its tests (PHPUnit or Pest) | `php-test` | `references/test-extension-script-runs.md` |

Every run arranges its own panes when it starts: call neither `codebook_presentation` nor `codebook_open_book` for it.

**Reading and waiting.** If this chat cannot open a returned resource URI, use `codebook_read_resource` with that exact URI. When the chat saves a long Codebook answer to a file and shows only its start, read that whole file before you act on it. While a run is preparing or active, read its `runUri` (from API 1.62 on with `waitSeconds: 45`, never after a sleep) until it is ready, paused or terminal; keep your turn until then. An unchanged preparing state is normal while it loads.
End a run only with `codebook_stop`: never kill processes or remove build locks. A stop's first answer is enough: explain its facts; read `debuggerSnapshotUri` only for a value missing or cut short there. Without `nextUri` a resource is complete; else follow it, join `content` in order and parse the JSON before claiming you read it all. On a stale page/context error, rediscover it and restart. Continue only with the arguments the **current** run state returns.

**Saved steps stand alone.** Somebody reads a saved explanation without this chat. Every value that decided the outcome (a threshold, a code, an id, a limit) stands in a saved step or the summary, with where it comes from (the cited entry, or the source file and line). An `observed` step states only what its cited entry shows; what you read in source, of the repository or a library, is `source-derived` and cites the nearest recorded entry. Before you call the save tool, reread your chat answer and add what is missing.

**Figures in a saved explanation.** Before you save a run, read `references/explainer-recorded.md` whole: a figure shows how recorded values change sooner than a paragraph. Add one only if it answers the question.

**Facts, inference, unknown.** Keep observed facts, source-based inferences and unverified points apart. Claim a saved study or replay only as its kind's reference says. Asked to open a replay: a browser run's needs one `codebook_playback` call after `codebook_stop` (from API 1.71: `instanceId`, `runId`, `action: "open"`). No tool opens another; name the way: the **Learning Library** (Codebook's icon in the Activity Bar) or **Codebook: Open Saved Replay…**. Use connection identifiers only in tool arguments;
put no credentials, endpoints or instance IDs in chat. The learner alone decides whether an understanding check is complete; never mark one for them.

## Wiki

Read `references/deepwiki.md`, whole, before any Wiki step; before figures `references/explainer-patterns.md`, before publishing `references/wiki-check.md`, and after a refusal about a lock, a journal or line ends `references/wiki-recovery.md`.
