# Codebook

Understand an actual project's code through standard editor AI chat, real execution and the native debugger in **VS Code and Cursor**. Save an explained code path as learning material, or independently generate a Wiki of the whole repository. Codebook is made for any codebase you open, not for chosen ones.

## Product features

| Feature                                 | Experience                                                                                                                                                                                                                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live explanation                        | Ask `/codebook` in Copilot Chat or Cursor Agent. The AI operates the real application/runtime, pauses actual source, explains in chat and continues. Inspect values in the native debugger.                                                                                                  |
| Learning replay / time-travel debugging | Replay the application, the source executing at that time and historical values/stack in the native debugger in sync. Repeatedly step backward/forward and seek after runtime exit. The live chat area becomes a learning summary with a sequence diagram.                                   |
| Independent LLM Wiki / DeepWiki         | The editor AI's generation skill writes a Wiki that makes this codebase understood, in a reader with what DeepWiki's reader offers: chapters, diagrams, source citations, navigation and repository Q&A. Its content is its own. Keep local/configurable output, chat/browser updates and source links into your editor. Runtime/debug MCP and learning are independent. |

The owner retired the three selectable UI themes, not these distinct feature screens. Codebook Activity Bar navigation reaches them. The [v9 product image](PRODUCT_GOAL.md#design-target) is owner-approved after GStack design review. Implementation follows the [working loop](AGENTS.md#working-loop) and the [acceptance map](PRODUCT_GOAL.md#product-acceptance-map), with mandatory visual inspection.

Codebook contributes `debug.focusEditorOnBreak: false` as the native debugger default, so a breakpoint can select its source and values without moving the keyboard out of the chat. This default applies to native debugging throughout editors where Codebook is enabled. At a stop Codebook did not cause (a step or a continue of yours, a refresh of the debug adapter, or a debug session that is not a Codebook run), Codebook gives the paused file the keyboard once, as the editor would without this default; it does nothing while a recording is open or when you set the setting yourself. Existing explicit User and Workspace preferences take precedence; Codebook writes no settings file. Set `debug.focusEditorOnBreak` to `true` in the ordinary editor settings if you prefer the debugger to focus source at a break. Disabling or removing Codebook removes its default contribution.

## Implementation status

This is a preview, not a Marketplace or Open VSX release. [VERSION](VERSION) names the current development version, the [change history](CHANGELOG.md) says what each version changes, and the active cycle Issue (the open Issue with the label `cycle`) says where the delivery stands. The records of the cycles before Cycle 0048, with their tests, trials and limits, are kept under the tag [`docs-archive-2026-10-20`](https://github.com/laststance/codebook/tree/docs-archive-2026-10-20/docs/cycles); from Cycle 0048 on, the cycle's Issue holds its tasks and state, and its pull requests the results.

The specification is [goal version 22](PRODUCT_GOAL.md), and the implementation targets external repositories. Historical fixture or coupled-Wiki success is not proof of that destination.

Until final acceptance begins, development tries Codebook on open-source repositories that [a script draws at random](AGENTS.md#development-target), each used once. What the AI writes is judged by whether it is true and makes the code understood, never by [a fixed question, answer, subject or count](PRODUCT_GOAL.md#no-fixed-answers). Final acceptance is where the candidate meets [the twenty-five designated projects](PRODUCT_GOAL.md#final-acceptance-protocol), in two stages, both editors and every applicable runtime use case. No Stage 1 or Stage 2 PASS is claimed under goal version 21 or any earlier version.

## Start here

| Question                                        | Source of truth                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| How must an agent build and verify the product? | [AGENTS.md](AGENTS.md)                                                                              |
| What image must an agent open and inspect?      | [Approved v9 PNG and visual contract](PRODUCT_GOAL.md#design-target)                                |
| What are the features and how do they relate?   | [PRODUCT_GOAL.md](PRODUCT_GOAL.md)                                                                  |
| What exactly is saved learning?                 | [Learning replay contract](PRODUCT_GOAL.md#contract-learning-replay)                                |
| How is Wiki independent, generated and updated? | [LLM Wiki contract](PRODUCT_GOAL.md#contract-llm-wiki)                                              |
| What must pass before completion?               | [Final acceptance protocol and the fixed project matrix](PRODUCT_GOAL.md#final-acceptance-protocol) |
| What is implemented, verified and next?         | The active cycle Issue (the open Issue with the label `cycle`)                                      |
| How does the existing preview work?             | [Version-qualified installation and usage](extension/README.md), [change history](CHANGELOG.md)     |
| How do development and review work?             | [Delivery](AGENTS.md#delivery)                                                                      |
| What is the current design authority?           | [Design target](PRODUCT_GOAL.md#design-target)                                                      |

Read [AGENTS.md](AGENTS.md) when starting or resuming work. Its text lives in [CLAUDE.md](CLAUDE.md), and `AGENTS.md` is a symbolic link to that file, so Codex (which loads `AGENTS.md`) and Claude Code (which loads `CLAUDE.md`) read the same project instructions; a `.claude/CLAUDE.md` or `CLAUDE.local.md` would make Claude Code read that file instead. PRODUCT_GOAL.md owns the outcomes, AGENTS.md the way of working, and the active cycle Issue the state.

## Set up a clone

You need Git, Node 22 or later to start the setup, and bash or zsh for the commands after it. On Windows, work in WSL2.

```sh
git clone https://github.com/laststance/codebook.git && cd codebook
node tools/setup.mjs
source tools/env.sh
```

`tools/setup.mjs` installs the pinned Node, Bun and pnpm, the packages with the commit hook and the browser tools of the Reader DOM checks, and names the programs that are still missing. It can run again at any time; `--check` changes nothing. On the owner's account it also brings back local settings and the notes of unfinished work. The commands of daily work stand in [AGENTS.md](AGENTS.md#commands-and-checks). To try the extension itself, read [Development setup](extension/README.md#development-setup).

## Tracking and continuation

- [Goal Issue #1](https://github.com/laststance/codebook/issues/1) remains open until all acceptance conditions and owner acceptance hold.
- The [Issues with the label `cycle`](https://github.com/laststance/codebook/issues?q=is%3Aissue+label%3Acycle) are the cycles: the open one is active, and each closed one ends with its outcome and names its pull requests.
- The closed cycle records, kept under the tag `docs-archive-2026-10-20`, preserve historical results, failed attempts and their exact source/host boundaries.

Advance only the active phase authorized by the owner. After the v9 design review, the owner authorized product implementation; the current state of the active cycle's record holds the current phase and next action. Record actual evidence and update the active cycle's record and its current state before handoff.
