# Product goal

Goal version: 23\
Owner: Raphtalia\
Initial design approved: 2026-09-18\
Product direction: D030–D036 (2026-09-26: synchronized replay, skill-driven DeepWiki, desktop and shortcut contracts, adopted v9 visual target); target operating systems (2026-10-05); approved PNG moved out of retired docs folder (2026-11-03; outcomes unchanged); Devin Desktop as third supported editor and nine more final-acceptance projects, P10–P18 (owner, 2026-11-22); Antigravity as fourth supported editor and Rust as supported language, with four Rust final-acceptance projects, P19–P22 (owner, 2026-12-02); Claude Code extension as second standard chat in VS Code (owner, 2026-12-02, version 14); wording compressed for agents' reading cost, every outcome, contract and acceptance rule unchanged (owner, 2026-12-05, version 15); default editor layout changed to side-by-side (Application left, source right), read-only output terminal in Application's place for runs without a browser page, bottom panel kept from reopening on debug attach, and manual layout choices preserved across runs (owner, 2026-12-10, version 16; overrides only Application-above-source stacking in v9 PNG, image bytes unchanged); Swift as supported language (owner, 2026-12-24, version 17); Bash as supported language (owner, 2026-12-24, version 18); P05's Expo and React Native Examples required on phone simulator, and P16 set to `drizzle-orm/`, `drizzle-zod/` and `integration-tests/` because its repository no longer has Examples (owner, 2026-12-25, version 19); fifty Explainer Patterns in Learning summary and LLM Wiki, DeepWiki as floor instead of whole target, measured comparison with DeepWiki, recorded values in Learning summary where explanation needs them, and final acceptance covering Devin Desktop, Antigravity, Claude Code extension, Windows, Ubuntu, Swift and Bash, with rules that end every check (owner, 2026-12-26, version 20); PHP as supported language, with one Laravel application and framework repositories of Laravel and Symfony as final-acceptance projects P23–P25 (owner, 2026-12-26, version 21); no fixed question, right answer, list of subjects or count judges what AI writes, for any application: content is judged by whether it is true and makes opened codebase understood, DeepWiki is reference for reader, not template for content, and development works on randomly picked open-source code, each repository once, so that required projects are met only in final acceptance (owner, 2026-12-28, version 22); Codex extension as third standard chat in VS Code, with same final-acceptance coverage as Claude Code extension (owner, 2026-12-30, version 23)

File owns Codebook's outcomes, feature contracts, design target and acceptance. Specifies outcomes, not implementation. Every section is normative. Read `## Final acceptance protocol` and archived [skill][skill-plan] and [Wiki-generation][gen-skill] plans when their work is selected. Active cycle Issue holds implementation state and evidence ([AGENTS.md](AGENTS.md#where-things-live)). Historical evidence and external references are reference material. These requirements live here; Issue may repeat one but is never its only place.

[design]: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/designs/codebook.md
[design-arch]: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/designs/codebook.md#architecture-and-evidence-ownership
[review]: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/cycle-0029-product-design.md
[review-states]: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/cycle-0029-product-design.md#pass-2--interaction-states-complete
[gen-skill]: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/deepwiki-generation-skill.md
[skill-plan]: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/bundled-codebook-skill.md

## No fixed answers

Owner, 2026-12-28 (version 22). Stands above every other section, contract, Issue and rule: where another text asks for something forbidden here, this section holds.

**Purpose:** whatever application or repository learner opened, AI model reads that codebase there and then, and makes content that helps its reader understand it. Codebook is never built, tuned or judged for particular application, question or answer.

**Never,** in product code, skill, help, prompt, test, experiment, Issue, development trial or final acceptance:

- question fixed beforehand together with its right answer, stops, values or wording; answer key; sealed set of questions; share of right answers as pass line;
- demand that Wiki, page, summary, figure or answer holds given subject, title, heading, sentence, word or figure, or same subjects as another product's documentation, DeepWiki's included;
- count of pages, characters, words, subjects, citations or figures that AI has to reach, or that stands for quality;
- question, answer, path, line, name or special case of particular application in skill, help, prompt or product code, and limit or rule chosen so that one application passes;
- test that compares AI's sentences with fixed text.

Whatever of this exists is removed, not adjusted.

**Instead:** somebody who doesn't know project opens it, asks what they want to know, in own words and as it comes to mind, and reads what AI made. Two things are judged against real source and real run: is it **true**, and does it make this code **understood**, soon and without needless effort. Judge says in own words what they understood, and where they got stuck or were misled. Repair goes into general guidance or product, helps every codebase, and is tried on other code than place where fault was seen.

**Not meant by this:** tests of Codebook's own mechanisms with made-up data (shown value is recorded value, citation opens its line, secret stays hidden, saved replay opens again, run leaves nothing behind); limits that protect machine, privacy or file size; required projects as places to try product, never as source of right answers.

### Development on unseen code

Owner, 2026-12-28 (version 22). Work on projects that final acceptance uses shapes product after them: instructions, checks and limits then fit these projects instead of any codebase. So, until final acceptance starts:

- **Not used by development:** required projects (P01–P25), `ryota-murakami/desktop-walkthrough` and former development target `nextjs-dashboard`. Development doesn't open, read, run, measure or cite them; no trial, experiment, reproduction, skill text, help example or test case comes from them.
- **Picked at random:** each trial takes public open-source repository, drawn at random among those that fit what is tried (language, framework, kind of program; for example Next.js application or PHP library). Nobody chooses one because it works.
- **Used once, then forbidden:** repository serves one trial in one editor. Recheck after repair, same check in another editor and next trial take new one. [Ledger](AGENTS.md#development-target) names every used one.
- **Support is for kind, never for project:** what works for one Next.js, Laravel, Swift, Rust or Chrome Extension project works for every ordinary project of that kind, in versions people use, with its own build and test tools and folder layout; or Codebook refuses before start, says so in `codebook_status`, and names true reason. Shape of project that development happened to try is no limit.
- **What trial leaves** is general repair or knowledge about product, never instruction, check or special case for that repository.

Final acceptance is where candidate meets required projects for first time, and tests whether general product explains code it wasn't made for. Projects that development used before version 22 stay required; final report names them as seen before.

## Product purpose and feature relationships

Codebook helps learner understand AI-written code, unfamiliar work codebases and OSS (TypeScript, JavaScript, Rust, Swift, Bash and PHP) in **Visual Studio Code, Cursor, Devin Desktop and Antigravity**:

| Feature | The learner | Result and relationship |
| --- | --- | --- |
| Live code explanation | asks editor's standard AI chat to explain real code path; AI operates real app and debugger, pauses in actual source, explains and continues. | In Copilot Chat, Claude Code extension, Codex extension, Cursor Agent, Devin Local or Antigravity's Agent panel, with application/browser, native source editor and native debugger as execution context. No Wiki needed. |
| Learning replay / time-travel debugging | saves explained session, then repeatedly plays, seeks backward/forward and revisits its recorded execution. | Application video, executing source and native-debugger history stay synchronized; learning summary replaces chat area and explains with [Explainer Patterns](#contract-explainer-patterns); library opens replays ([contract](#contract-learning-replay)). |
| LLM Wiki / DeepWiki | has editor AI create/update Wiki of codebase with carefully authored skill; reads it, asks repository questions, follows source links into local editor. | Repository documentation that makes this codebase understood, in reader that offers what DeepWiki's offers, explained with [Explainer Patterns](#contract-explainer-patterns), with local/configurable output, independent of live explanation, debug MCP, application browser and replay; skill-driven agent owns generation quality ([contract](#contract-llm-wiki)). |

```mermaid
flowchart LR
  Repo[Real project source] --> Live[Standard chat + app + native debugger]
  Live --> Explain[Grounded code-path explanation]
  Explain --> Save[Save as learning replay]
  Save --> Replay[Synchronized video + executed source + native debugger history]
  Replay --> Summary[Learning summary + sequence diagram + Explainer Patterns]
  Repo --> Wiki[Editor AI + DeepWiki generation skill]
  Wiki --> Site[Browser-readable DeepWiki site + Explainer Patterns]
  Site --> Links[Source deep links to the current editor]
```

Replay and Wiki have distinct artifacts and lifecycles; shared source identities and optional source-based links neither merge them nor make one prerequisite of other. Screens need not show together.

**One UI design family, multiple feature screens.** Three selectable UI themes/layouts are retired; replay and Wiki screens stay; no fixed arrangement must hold every feature. Entry is Codebook icon in editor's left Activity Bar, exposing Codebook navigation and actions. Owner adopted v9 visual specification (D036, [Design target](#design-target)).

## Defining live-to-learning experience

In real project with purchase flow, learner might ask:

> /codebook カートに入れてから購入するまでのコードパスを解説して

Chat AI inspects repository, operates its actual application, pauses debugger at meaningful source locations and explains, for example, how purchase button relates to backend POST request. It must tell stop before sending from observed sent request: source line alone does not prove completed network operation. Learner inspects variables, watches and call stacks in **editor's native debugger**, then can save session as **learning replay with time-travel debugging**.

Purchase is only example. Required targets use own real behavior, including server, Chrome Extension, library test, supplied Example, Rust and PHP execution, in real opened repositories; Swift and Bash execution use `ryota-murakami/desktop-walkthrough` ([Product constraints](#product-constraints)). Extension bundles no cart/sample target; fabricated application never replaces required target. Until final acceptance, development works on [unseen code](#development-on-unseen-code): evidence from there is development evidence only, additional target of nothing, and fills or passes no final row. Final acceptance uses twenty-five-project matrix.

## Required final capabilities

IDs stay stable for historical evidence. Active: **G01–G07 and G10–G12**. G08/G09 are retired IDs, not pending features or passed checks. Each [AC row](#product-acceptance-map) names its goals.

| ID | Required outcome | Evidence before verification |
| --- | --- | --- |
| G01 | One natural chat request drives meaningful code path in real opened project through application/runtime operations, debugger stops, grounded explanations and continuation to observed result. | Learner asks freely; standard chat AI completes flow with no prepared question, answer or stop and no manual wiring at any pause; causal links that it explains are true in this source and run. |
| G02 | Wiki of opened codebase, written by editor AI's generation skill, that makes this codebase understood, faster with Explainer Patterns, in reader that offers what DeepWiki's offers. | [Wiki verification](#wiki-verification); [explainer acceptance](#explainer-acceptance). |
| G03 | Explanations and replay use correct target, source/version, pause generation and observed runtime facts. Native debugger views inspect live values during execution and recorded values during replay. | AC-LIVE; [replay contract](#contract-learning-replay). |
| G04 | Save explained session as synchronized learning replay/time-travel debugging, with processing summary, sequence diagram, Explainer Patterns and explanations. | [Replay acceptance](#replay-acceptance); [explainer acceptance](#explainer-acceptance). |
| G05 | Learner owns saved learning material and explicit understanding/progress decisions. | AC-LEARNING. |
| G06 | Extension-owned MCP/native-debugger services support live explanation and synchronized learning replay; independent DeepWiki uses editor agent's source/file capabilities and generation skill. | Actual external-chat runtime/replay use in each host, with target/source identity, lifecycle/error handling and recovery. Wiki transport: [skill-first generation](#skill-first-generation-architecture). |
| G07 | One coherent UI design supports live explanation, learning library/replay and independent Wiki entry points. | AC-ENTRY, AC-DESKTOP, AC-SHORTCUTS. |
| G08, G09 | **Retired:** mandatory Living book (G08) and Guided walkthrough (G09) display variants. | D030 removes selectable-theme requirement and defines learning replay and independent LLM Wiki; reading/Wiki and live explanation/replay stay required above. |
| G10 | Packaged extension is useful on all twenty-five required real projects, without bundled target application. | Two-stage [protocol](#final-acceptance-protocol) in both hosts, on TypeScript, JavaScript, Rust and PHP targets: every applicable Web UI, Node server, Chrome Extension, library test and Example form, Rust crate tests and binary runs, and PHP tests and server requests; every library needs both tests and Examples (P16, P24 and P25 tests alone, [Required projects](#required-projects)); P05's phone Examples run on phone simulator; browser-only evidence shows no server or Chrome Extension support. |
| G11 | Complete active product experience works in VS Code, Cursor, Devin Desktop and Antigravity, and in VS Code with each of its standard chats. | Separate normally installed evidence per editor, and in VS Code per standard chat, for standard chat execution, native debugger inspection, learning replay, independent Wiki/update/source links and feature navigation; one host's or chat's evidence verifies no other; [Coverage](#coverage) names required rows. |
| G12 | One bundled thin skill supports explicit `/codebook` use in standard Copilot Chat, Claude Code extension, Codex extension, Cursor Agent, Devin Local and Antigravity's Agent panel with ordinary skill/MCP setup. | [Skill section](#bundled-thin-skill-and-explicit-chat-entry); Final acceptance step 8. |

## Bundled thin skill and explicit chat entry

G12 is mandatory for every active capability. Standard chat surfaces are **Copilot Chat**, **the Claude Code extension** and **the Codex extension** in VS Code, **Agent in Cursor**, **Devin Local in Devin Desktop** and **the Agent panel in Antigravity**. Users invoke common skill explicitly with natural request, not relying on automatic skill selection:

> /codebook ログイン処理を解説して
>
> /codebook このボタンを押してから画面が変わるまで、関係するコードと実際の値を見ながら説明して

`/codebook` in this document stands for host's own explicit form: Codex extension documents `$codebook` or its `/skills` picker instead.

Invocation puts Codebook's usage guidance in chat AI's context so AI itself performs workflow. Discovering or loading skill and performing workflow are separate acceptance checks.

**One versioned artifact.** One common `SKILL.md` (frontmatter `name: codebook`) ships in extension's VSIX, its version and content tracked and distributed with extension; every editor shares one procedure body. VS Code registers it through official `contributes.chatSkills` contribution. In Cursor, primary route is Codebook setup operation in ordinary onboarding that installs it into officially supported user skill directory (`~/.cursor/skills/codebook/SKILL.md`, to verify in declared target version). Users never have to find, author or manually copy skill body. Cursor plugin-registration API is alternative only once its normally installed target version shows skill discovery, `/codebook` visibility and actual invocation; API name in documentation is no compatibility proof. In Devin Desktop, same setup operation installs it into Devin's documented user skill directory (`~/.config/devin/skills/codebook/SKILL.md`, to verify in declared target version); Devin Desktop turns its built-in VS Code chat off by default, so Devin Local, not that chat, is its standard chat. In Antigravity, same setup operation installs it into Antigravity's documented global skill directory (`~/.gemini/antigravity/skills/codebook/SKILL.md`, to verify in declared target version); its standard chat is Agent panel of its editor. For Claude Code extension, same setup operation installs it into Claude Code's documented personal skill directory (`~/.claude/skills/codebook/SKILL.md`, to verify in declared target version), which every Claude Code session of that user shares, CLI included. For Codex extension, same setup operation installs it into Codex's documented user skill directory (`~/.agents/skills/codebook/SKILL.md`, to verify in declared target version), which every Codex session of that user shares, Codex CLI included, and which other agents that follow same open standard may read too.

Track installed-file ownership, originating extension/skill version and content identity; document update, removal and restoration. Never overwrite or delete pre-existing same-name user skill or later manual edits without user's informed choice; conflict keeps those bytes and offers actionable resolution. User-level skill files are shared across windows, so dedicated windows do not isolate them: check ownership and current bytes before every update, removal or restoration.

**Thin shared procedure.** Skill connects request to public Codebook capabilities:

- Route by feature. Live/replay uses Codebook's MCP capabilities and starts with `codebook_status` (workspace, instance, current capabilities), disclosing unavailable connection. Route Wiki request before requiring `codebook_status`, to shared generation guidance and agent's normal workspace read/write capabilities, with no live run, debugger or debug-MCP connection; unavailable runtime MCP never blocks it.
- Follow feature's public usage instructions and current state; for live/replay tools, refer to MCP descriptions and public help instead of copying their contracts.
- Live: source inspection, application operation, actual pauses/values in native debugger, chat explanation, continuation, synchronized learning replay with fitting [Explainer Patterns](#contract-explainer-patterns). Wiki: [generation skill][gen-skill] inspects repository, generates/updates full documentation, diagrams/citations and Q&A context, then validates quality. Thin entry may delegate detail within same versioned distribution; every host uses one procedure.
- Distinguish observed facts, source reasoning and unverified boundaries. Take continuation arguments from current execution state; never guess or reuse stale ones.
- Leave understanding checks to learner; AI never completes them for learner.
- State missing connections, unavailable capabilities and unmet prerequisites accurately; general source commentary is no successful Codebook execution or observation.

Skill holds no repository-specific answers, correct stopping locations, expected variable values or test-only recipes: it is guidance, not extra execution engine or answer key.

**One onboarding experience.** Public setup prepares shared skill availability and, for live/replay, MCP connectivity; registration alone establishes no runtime connection. Bind dedicated work window and selected repository to correct current Codebook instance; after restart, keep valid connection or follow documented reconnection flow. Keep credentials, cookies, bearer tokens, private account material and ephemeral connection details out of `SKILL.md`, VSIX, Git, evidence, public documentation and chat; use supported private connection mechanism and record only sanitized identities.

**Optional future transport.** MCP Skills Extension / SEP-2640 ([background article](https://azukiazusa.dev/blog/mcp-skills-extension/)) may later distribute this same skill. At research checkpoint its acquisition, host activation and slash-command availability were unproven in both editors, so product completion and final campaign never wait for it. Such route shares bundled body/version and proves recognition and activation as skill in each claimed host; text exposed as MCP resource proves neither.

Specification, upstream documentation and registration metadata are not implementation or ordinary-install validation ([skill plan][skill-plan]).

## Product constraints

- **Architecture B** for live execution and replay: extension owns runtime state, immutable evidence and recording correspondence; editor chat AI reasons and explains through API. Wiki is [skill-first](#skill-first-generation-architecture) (D033).
- Standard chat is live explanation surface; native source editors and debugger views serve live and recorded source/value inspection. Codebook's custom runtime-value display (duplicate values panel, Variables/Watch clone) is retired; historical value inspection is not, nor are recorded values that [explanation in Learning summary](#truth) needs (version 20).
- Remove active cart demo project, its packaged copies/assets, launch entry points and fixture-specific product instructions. Historical reports stay historical evidence; source history is no supported target. Small isolated unit-test inputs may test mechanisms but never replace real-project trials or ship as demo application.
- Chat, summaries, diagrams and Wiki pages distinguish observations, source-based reasoning and unknown boundaries; source-derived documentation is no evidence of executed behavior.
- Preserve source/version context; disclose missing, truncated, redacted, partial or stale evidence. Learning and saved replay stay available without original chat.
- **Layout (D034) and side-by-side default (version 16):** ordinary desktop display, editor/browser window expanded to available space, normal/default zoom. OS full-screen is optional; extremely small windows and extreme zoom such as 200% are outside mandatory design and acceptance. Default editor arrangement places Application view on the **left** and executed or recorded source on the **right** (side-by-side); runs without a browser page (CLI tools, scripts, tests, servers without a page) place their read-only live output terminal in the left editor column (Application view's place) beside source on the right rather than opening the bottom panel. Debug attaches keep the bottom panel from reopening while leaving any learner-opened bottom panel open. Manual layout choices (orientation toggle or sash resize) persist across subsequent live runs and replay opens when reusing an open Application pane; explicit layout restore returns to the side-by-side default. At this layout, keep keyboard access, meaningful labels, focus/reading return, native themes (four supported editor themes), readable contrast and reduced-motion behavior.
- **Target operating systems** (owner, 2026-10-05; version 10 adds this constraint and no feature, and v9 image stays visual target): macOS, Windows and Linux, with Ubuntu as supported distribution. Evidence names its system and stays separate per system, as per editor; result on one verifies no other. Native use in Windows editor comes in own feature cycle; [Coverage](#coverage) says how final acceptance covers three systems.
- **Supported editors** (owner, 2026-11-22 and 2026-12-02; version 12 adds Devin Desktop and version 13 Antigravity, neither a feature, and v9 image stays visual target): Visual Studio Code, Cursor, Devin Desktop, Cognition's VS Code-based editor (formerly Windsurf), whose standard chat is **Devin Local**, and Antigravity, Google's VS Code-based agentic editor, whose standard chat is **Agent panel** of its editor. G11 and G12 hold in each, with evidence kept apart per editor, as per system. Devin Desktop and Antigravity support come in own feature cycles; [Coverage](#coverage) says how final acceptance covers them.
- **Standard chats in VS Code** (owner, 2026-12-02 and 2026-12-30; version 14 adds Claude Code extension and version 23 Codex extension, neither a feature, and v9 image stays visual target): besides Copilot Chat, **the Claude Code extension** (Anthropic's Claude Code for VS Code) and **the Codex extension** (OpenAI's Codex for VS Code, `openai.chatgpt`) are standard chats of VS Code, each with own chat panel and ordinary skill/MCP setup. G11 and G12 hold in each, with evidence kept apart per chat, as per editor. Codex extension shares its MCP configuration (`~/.codex/config.toml`) with Codex CLI and ChatGPT desktop app of that user: setup adds only Codebook's own entry and keeps every other line. Their support comes in own feature cycles; [Coverage](#coverage) says how final acceptance covers them.
- **Supported languages** (owner, 2026-12-02, 2026-12-24 and 2026-12-26; version 13 adds Rust, version 17 Swift, version 18 Bash and version 21 PHP): TypeScript, JavaScript, Rust, Swift, Bash and PHP. Rust support is met when every active feature is usable on four Rust projects P19–P22 ([Required projects](#required-projects)): live explanation that pauses executed Rust code in native debugger, its learning replay, and repository's Wiki. Rust support comes in own feature cycles; this version decides no implementation, Rust debugger route included. Swift support is met when every active feature is usable on Swift code of `ryota-murakami/desktop-walkthrough` (its macOS HUD, `hud/`, and that HUD's tests): live explanation that pauses executed Swift code in native debugger, its learning replay, and repository's Wiki. Swift support comes in own feature cycles; [Coverage](#coverage) adds its rows and leaves required projects unchanged; this version decides no implementation. Bash support is met when every active feature is usable on Bash code of same repository (its `scripts/`, `scripts/dw` included): live explanation that pauses executed Bash code in native debugger, its learning replay, and repository's Wiki. Bash support comes in own feature cycles under same terms as Swift. PHP support is met when every active feature is usable on three PHP projects P23–P25 ([Required projects](#required-projects)): live explanation that pauses executed PHP code in native debugger, in tests and in server's part of page's request, its learning replay, and repository's Wiki. PHP support comes in own feature cycles; this version decides no implementation, PHP debugger route included. Other languages stay readable in Wiki, without live explanation. Named projects are where final acceptance looks at language, never limit of its support ([Support is for kind](#development-on-unseen-code)): ordinary project of each language, with its usual build and test tools, works too.
- **Shortcuts (D035):** every assigned shortcut shows in its UI tooltip; **?** opens list in eligible non-editing contexts ([contract](#contract-keyboard-shortcuts)).
- **Visual target (D036, amended by version 16):** implement corrected v9 hierarchy and accepted interactions with each host's native surfaces ([Design target](#design-target)), applying owner's 2026-12-10 side-by-side override for Application and source in regions 1 and 2 while leaving the v9 PNG bytes unchanged. Three old images are historical references only.

## Final acceptance

1. Freeze before results: goal version; final source revision; distributed VSIX/version/SHA-256; common skill body/version/hash; registration/setup and guide revisions; host/OS/chat/debugger/browser identities and supported dependency versions; target revisions. Questions, stops and answers are never frozen ([No fixed answers](#no-fixed-answers)). Bundled cart target is gone from source, build and package paths.
2. Per host, standard `/codebook` chat and public onboarding complete meaningful real-project code paths with required causal boundaries; native debugger/source inspection and truthful failures, with no custom values panel.
3. Saved as replays, those explanations pass [replay acceptance](#replay-acceptance) and [explainer acceptance](#explainer-acceptance).
4. Repository's independently generated DeepWiki passes [Wiki verification](#wiki-verification) and [explainer acceptance](#explainer-acceptance).
5. Feature screens and entry point match [Design target](#design-target) at D034, including focus, keyboard/theme/reduced-motion behavior and preservation of unrelated work; [shortcut acceptance](#shortcut-acceptance) (D035) passes. Switching among retired theme variants is no acceptance step.
6. [Stage 1](#stage-1-main-agent-practical-validation) completes every row of [Coverage](#coverage) through normal installed use.
7. [Stage 2](#stage-2-independent-junior-developer-reviewers-one-per-project) passes every required assessment ([verdicts](#verdicts-and-evidence)).
8. Verify G12 separately in both stages, as four distinct findings per host: skill discovery and invocation, actual context loading (bundled vs loaded guidance identity), correct current live/replay MCP connection, and AI-owned results for each feature, with missing-connection guidance, restart/reconnection, unavailable states and protection of existing skills/settings/work. Report Wiki generation quality and runtime-MCP independence separately, with runtime MCP unavailable.
9. [Retesting](#retesting-and-final-artifact-validity) keeps every final PASS valid for final fixed distributed VSIX.
10. Closure: all valid Stage 1 and Stage 2 rows; current evidence for all active IDs and integrated feature behavior, linked in active cycle Issue; verified distribution artifact; Raphtalia's separately recorded acceptance, which no subagent can give. Goal Issue #1 stays open until then.

Historical protocols and cycles keep criteria of their time and never override current goal version. Claude Code CLI review stays owner-skipped and is not native editor-chat acceptance.

## Design authority

[Design target](#design-target) is visual authority. Open and visually inspect [the actual PNG](assets/codebook-product-spec-v9.png). Implementation loop is in [AGENTS.md](AGENTS.md#working-loop); complete acceptance map is [below](#product-acceptance-map).

## Contract: learning replay

### Purpose and screen hierarchy

Learning replay lets learner repeatedly inspect how application behavior matches code that executed and runtime state at that moment. It is saved from real code-path explanation in standard Copilot Chat, Claude Code extension, Codex extension, Cursor Agent, Devin Local or Antigravity's Agent panel while AI operates actual project and debugger. Its center is synchronized playback and time-travel debugging; summary supports it.

Screen keeps live composition: recorded application, historical executed source in native source editor and historical values/call stacks in standard debugger. Chat area becomes **learning summary** (processing summary, saved explanation, sequence diagram, [Explainer Patterns](#contract-explainer-patterns)): Codebook-owned replay surface, not replacement chat client or change to native chat internals. Activity Bar entry opens learning library and selected replay. Document-like reader with small video thumbnail and source links never replaces synchronized source/debugger history. Native debugger is inspection surface, live and in replay.

#### Desktop layout and summary visibility

At D034, video, source, native debugger and summary show together. Approved **5A**: when space is limited, summary may collapse behind visible **Learning summary** button, keeping priority for application/source/debugger; opening/closing keeps selected moment, historical debug context, reading position and keyboard focus. Preserve manual layout choices and unrelated native panes.

### Shared historical moment

Play, pause, step backward/forward and seek share one selected recorded moment. Revisiting it recovers same application frame, executed source version/location, debugger values/stack and explanation, so earlier and later states compare without rerunning application.

| Surface | Required correspondence |
| --- | --- |
| Recorded application | Captured frame for selected time, identified as recorded. Server/test/extension evidence never invents Web UI. |
| Native source editor | Source version that actually executed, at its location; current checkout file or merely related source link is insufficient. |
| Native debugger | Recorded values, scopes and stack of same context, in replay debug context labeled so it cannot pass for running target; required values stay inspectable after original debugger exits. |
| Learning summary | Overall summary and selected step's explanation/sequence correspondence, separating complete path from what had happened at that instant. |
| Playback controls | One playhead/step for every surface. Historical state stays visibly selected while paused; earlier values never mix silently with later video. |

Capture skew, intervals without source/debug observation and truncated/redacted values stay explicit. Never interpolate value, fabricate executing line or carry last observed state forward as if fresh. Unsupported capture fidelity at required point is implementation gap, not alternative design. Sampling, storage and debug-adapter mechanics belong to engineering planning, under these outcomes.

#### Partial history (approved choice 4A)

Where video exists but source or debugger history is missing, video keeps playing and shared timeline marks interval. Affected source/debugger surfaces show **Not recorded at this moment** (Japanese: **この時点は未記録**), never another moment's line highlight, values or call stack. Genuinely available same-moment evidence stays, with its identity; never imply absent observation. This holds in playback, direct seeking and backward/forward navigation: entering gap clears any highlight or debugger state that would look current; recorded point restores its captured context at shared playhead. Gap neither pauses playback nor asks for confirmation; learner can still pause or seek with ordinary controls. This recovers playback and permits no omitted capture: missing history at required acceptance point stays unverified and cannot PASS.

### Capture and saved learning artifact

Video/source/runtime capture starts early enough to keep session; later save cannot recreate uncaptured execution. Finalization reports complete or partial capture. Private buffering or explicit start is engineering choice that must disclose capture state and keep required history. Owner choice **2A**: during live explanation, bottom status area shows capture state and **Save learning replay**, extension-owned controls outside standard chat UI, usable while learner reads chat or inspects source/debugger state.

| Content | Required behavior |
| --- | --- |
| Question and source identity | Natural question, project/revision, actual source hashes, session identity, capture time; dirty source identified, never shown as commit. |
| Processing summary | Purpose, main steps, inputs/results and important branches of actual explained path; unobserved outcomes identified. |
| Sequence diagram | Participating UI/components/services/functions and ordered interactions; meaningful steps link to their source, explanation and recorded moment. Observed interactions, source-derived relationships and unknown boundaries stay distinct; stack alone cannot prove every async arrow. |
| Explainer Patterns | Those that answer question, under [their contract](#contract-explainer-patterns); saved with replay and readable without original chat. |
| Saved explanation | Meaningful-stop explanations, source anchors and supporting evidence, readable after original chat closes. |
| Execution recording | Application frames where applicable, ordered actions/pauses, historical source, durable values/scopes/stack sufficient for native debugger replay, and source text, line counts, call-stack samples and durations where [Explainer Pattern](#truth) of answer needs them; never persist live debugger handles or reuse them as durable values. |
| Learner state | Selected moment/playhead, reading context, explicitly marked understanding/progress; execution success or saving never marks understanding. |
| Limitations | Partial/interrupted capture, unavailable/redacted facts, skew, source drift; failures stay inspectable. |

Internal evidence still grounds explanations; D032 also requires recorded runtime state in native debugger during replay, not only private facts or quoted text.

### Time travel and independence

Replay navigates captured history: it never sends another purchase request or reruns other side effects; deliberate new execution is separate live run. Replay controls never resume unrelated live debugger or borrow its state. Native debugger may use dedicated historical session; this contract does not freeze its implementation.

Replay needs no Wiki or Wiki-generation job. It may link to repository documentation, but its recording storage, playback/debug context, learner progress and source snapshots are independent. Regenerating, relocating or deleting Wiki output never erases replay or changes its explanation, sequence or captured history. Wiki pages never become lessons or gain learner progress automatically.

### Replay acceptance

Per host, with real project and natural question, explain real code path through standard chat and actual execution, crossing several meaningful source/runtime states, and save it as one replay; report complete or partial status. Stop original application/debugger, close chat, reopen replay from library, then prove following items (in run without page, recorded output terminal stands for application and video in each):

1. Playback shows recorded application with source executing at that moment and native debugger moving with it; pause shows that point's recorded values and call stack.
2. Backward/forward steps, non-adjacent seeks and repeated replay of interval return identical historical state, with no target state change, new application run, side effect or unintended live-debug change.
3. Summary/sequence navigation to recorded step keeps time, source, debugger and reading context aligned and stays grounded; current source opened separately discloses drift without rewriting recorded version.
4. Understanding is marked only by explicit learner action; after editor restart, progress, saved playhead and its source/debugger context return, and drift never replaces recorded state with current values/files.
5. Controlled interval with video and no source/debugger history shows 4A in playback, direct seeking and repeated traversal; required absent evidence still prevents PASS.
6. Partial, skewed, truncated or unavailable evidence keeps accurate labels and source/time identity; Wiki generation/update leaves replay and progress unchanged.
7. Explainer Patterns of summary keep to shared playhead and to [their truth rules](#truth).

Record native operation as video, extract and inspect frames for temporal correspondence and motion, and bind evidence to source/package/host/theme/viewport identity. Static screenshot, generated image, source-link-only reader or video plus summary without native historical inspection does not verify this feature.

## Contract: LLM Wiki

"LLM Wiki" is feature name. **It gives learner for own codebase what DeepWiki gives for public one: repository documentation, reader/navigation, diagrams, source citations and repository question answering.** Reader and its functions take DeepWiki as reference; content is its own (version 22): AI decides anew for each repository which chapters, subjects, order, length and words make it understood, and nobody compares them with DeepWiki's. [Explainer Patterns](#contract-explainer-patterns) make same code understood with less reading (version 20).

### DeepWiki is the reference for the reader

Reference: real [DeepWiki repository reader](https://deepwiki.com/microsoft/vscode), inspected read-only on 2026-09-26 (no question, upload or indexing request sent): repository header, indexing context, hierarchical chapter navigation, substantial article with relevant-source disclosure and inline citations, on-page outline, diagrams and anchored repository-question composer. [Official description](https://docs.devin.ai/work-with-devin/deepwiki) names generated architecture documentation, source links and code-grounded Q&A as core functions. Required:

- Coherent documentation of whole repository, from actual source: what it is for, how it is built, its important parts and code paths, how they work together, and concepts reader needs for them, with source-cited explanations and diagrams where they make code clearer. Which of these repository needs, and how much of each, is AI's judgment of what its learner needs. Single chat answer, page about one recorded session or disconnected source excerpts is insufficient.
- Chapter navigation, readable articles whose detail may open on demand, relevant-source disclosure, inline file/location citations, page outline and diagrams, as DeepWiki's reader has them. Specification image names **DeepWiki reproduction** for this reader; it sets no content.
- Working repository Q&A in reader, with source-grounded answers and usable citations; drawn question box is no functional proof. Model/agent prerequisites stay visible; reading continues without them.
- Accepted Codebook additions stay: local/configurable output, explicit chat/browser-button updates, independent lifecycle and citations into user's matching local VS Code, Cursor, Devin Desktop or Antigravity checkout. Source and output stay local under configured agent's normal setup; indexing in hosted DeepWiki service is not required.

Codebook's source links and local generation are deliberate adaptations. Reference observation is no evidence that Codebook implements any of them.

### Skill-first generation architecture

Under D033, primary generator is **editor's AI agent following carefully authored DeepWiki generation skill**: it reads opened codebase and writes/updates Wiki's files and content. Skill defines source exploration, chapter planning, explanation, diagram construction, Explainer Pattern choice, file/line citations, cross-links, output structure, update handling and quality checks, for any repository and without fixed subjects or counts ([No fixed answers](#no-fixed-answers)); [generation-skill plan][gen-skill] owns this quality contract. `/codebook` delegates Wiki work to it ([routing](#bundled-thin-skill-and-explicit-chat-entry)).

Extension supplies output configuration, update/open actions, source deep links and understandable state. Update/status/source-opening transport between reader and agent is supporting infrastructure: it never requires runtime/debug MCP or replaces generation skill; no large MCP Wiki engine is required; thin bridge may start skill and return status/results. Interactive Q&A uses configured agent/provider with source context, with no live-debugger or learning dependency.

Generation, updating and browsing need no live explanation, debugger session, application browser, runtime launch, learning replay or learning-item selection. Wiki describes source-derived structure and logic and never labels unexecuted paths as runtime observations. It may share repository/source-link utilities and optional links with other features, with own jobs, output and freshness state.

### Output, generation and update

- Durable site files go inside project folder by default; setting selects another location, and resolved destination shows before generation/update. Setting key and folder name are engineering decisions, not frozen UI design.
- Site is browser-readable locally, navigable across overview, architecture and module/detail pages, and readable without running debugger, application or original chat; any local serving prerequisite is part of ordinary documented use.
- Primary route is regular web browser; in-editor view is optional convenience, and external-browser use stays required.
- Generation owns only its identified output: preserve project source, unrelated files and manual edits and disclose conflicts before replacement. Changing output setting never silently deletes prior output or learning records.
- After editor restart Wiki reopens without corrective seeking or hidden repair.

| Action or state | Required behavior |
| --- | --- |
| Generate | From normal chat or Codebook's Wiki entry: inspect actual included sources; create navigable site with source/version manifest and visible completion state. |
| Source changed | Flag possibly outdated content against current included source set (additions, edits, deletions) and show last generation/update context; never present old pages as current. Detection/indexing is implementation choice. |
| Update from chat | Natural request such as "Update the LLM Wiki for this project" starts update without launching application or debugger. |
| Update from UI | Owner choice **3A**: **Update LLM Wiki** button beside browser Wiki's freshness state hands off to correct project's editor/agent and starts same skill update, with no retyped instruction. Site stays readable while editor is absent or updating. |
| Update processing | Re-read current source; refresh affected explanations, diagrams, Explainer Patterns, navigation and citations, including removed/renamed files and stale pages. Full regeneration is acceptable; no incremental indexing engine is prescribed. |
| Success / failure | Progress and clear result; coherent published result. Failure/cancellation keeps last usable output with accurate freshness; never report success while stale pages survive unnoticed. |

Updates come only from explicit chat or button requests; automatic background regeneration is not required. Model/provider orchestration, dependency tracking and publication mechanics are engineering decisions; costs and prerequisites stay visible in normal setup. Generated output and excluded/sensitive paths never feed ingestion recursively. Record included source scope and revision/content identity so freshness and citations can be checked. Private code and generated pages stay local unless user separately authorizes publishing them.

### Deep links to source

Citations open cited file and location in editor in use: VS Code for VS Code project, Cursor for Cursor project, Devin Desktop for Devin Desktop project, Antigravity for Antigravity project. Bind correct project root, so that similarly named file or another checkout never receives link. Moved projects, unavailable files and source drift get understandable guidance. Cited version context stays visible; current navigation stays distinct from historical cited text. Delivered reference, no further requirement: besides inline citations, every page's right rail has **Open in VS Code** (**Open in Cursor** when Cursor's reader serves page), which opens page's first cited source at its cited line and names that file and line under its label. Required and not yet delivered: Devin Desktop's reader names Devin Desktop there (**Open in Devin Desktop**) and opens source in Devin Desktop; Antigravity's reader names Antigravity there (**Open in Antigravity**) and opens source in Antigravity.

One generated site may be opened from any supported editor. Its durable static pages keep VS Code protocol fallback; Codebook reader serves source and update links with active host's registered scheme without changing published files. Cursor, Devin Desktop or Antigravity update keeps VS Code fallback and every editor's reader behavior. Direct offline file browsing stays readable, but its source/update links open only editor named by static fallback. Browser/OS protocol permission and editor installation belong in ordinary onboarding; generated pages never embed credentials or private connection tokens.

### Wiki verification

Per host, with no runtime/replay prerequisite and debug MCP unavailable, normal editor AI uses shared generation skill (identity verified) on real opened project. Verify every rule of this contract against accepted image: read several chapters, ask what reader wants to know about repository and follow citations to correct editor, checking actual browser-to-editor activation and source selection (plain source text or clickable-looking label proves no deep link). Mutation controls (additions/edits/deletions, failure/cancellation, manual-file conflicts) use isolated owned copies; required real-project trials preserve owner work. Saved replay/debug history and learner progress stay intact. Reader follows [Design target](#design-target) and [shortcut contract](#contract-keyboard-shortcuts) at D034; [working loop](AGENTS.md#working-loop) requires actual image inspection and applicable acceptance evidence. Its Explainer Patterns pass [explainer acceptance](#explainer-acceptance) 4 and 5; its 1 to 3 are campaign checks, not part of this verification.

## Contract: Explainer Patterns

Learning summary and LLM Wiki explain with fifty **Explainer Patterns**, Flowchart and Sequence Diagram among them, each where it fits (owner, 2026-12-26, version 20). **Direction: code understood 3,000 times faster than with DeepWiki, at low cognitive load.** Number is direction, never pass line; [explainer acceptance](#explainer-acceptance) decides. Standard chats keep their own display.

### The fifty patterns

Definition, use and working example of each: [Explainer Pattern](https://ryota-murakami.github.io/explainer/), pinned at [`ryota-murakami/explainer@2bc48f5`](https://github.com/ryota-murakami/explainer/blob/2bc48f51574e518621b2de4554d8f48eb3e1ee96/index.html) (`index.html`, 154,208 bytes, SHA-256 `0ba08c25bfa702a9984b006a3a09e21208abf8f5b52d0ab36ead2b69d29ce494`). Skill, UI, code and documents use these names. Page's examples show how pattern works; their content is never copied into explanation. Where page's definition or example differs from [Truth](#truth), Truth rules: API Playground answers from its labeled model, and recorded-execution pattern offers only inputs, conditions and moments that replay recorded.

| Group | From source: Wiki and Learning summary (27) | From recorded execution: Learning summary only (12) | Small model: Wiki and Learning summary, labeled (11) |
| --- | --- | --- | --- |
| Operate (触って確かめる) | Parsons Problem, Quiz | Place Your Bets, Scenario Switch | API Playground, Live Figure, Reactive Document, Simulation, Micro-world, Puzzle It Out |
| Time (時間を追う) | Scene Player, Code Step Tour, Scrollytelling | State Machine Replay, Time Scrubber, Trace Table, Call Stack + Heap Diagram, 運搬型 (`carry`), Flow Dots, 動作イメージ (`operation-state-chain`) | — |
| Structure (構造をつかむ) | Flowchart, Sequence Diagram, Stack Diagram, Semantic Zoom, Component Tree, UI → Code Map, Annotated File Tree, Call Tree, Dependency Structure Matrix | — | State Space Graph |
| Compare (比べる) | Before / After Toggle, Literate Diff, Comparison Matrix, Decision Table | — | Side-by-side Mechanism, Small Multiples, Marble Diagram |
| Read (コードを読む) | Numbered Callouts, Linked Highlighting, Pseudocode, Details on Demand, Variable Level of Detail, Type Expansion, Faded Worked Example, Railroad Diagram | — | Byte Layout |
| Measure (量を測る) | Treemap | Flame Graph, Trace Waterfall, Code Heatmap | — |

Flame Graph, Trace Waterfall and Code Heatmap need data that debugger stops do not give. Each is required until recorded experiment shows that no required runtime can record its data. Experiment tries, once per pattern, documented recording ways of every required runtime at versions fixed for it; its recorded negative result is enough. Then it leaves this contract, and counts above and in [explainer acceptance](#explainer-acceptance) fall with it (owner, 2026-12-26).

### Choice and writing

- Every standard chat can produce all fifty. Page or replay uses only patterns that answer its question: count is never target, and unused pattern is no gap by itself. Flowchart or Sequence Diagram stays right choice where it answers soonest. Replay keeps its required [sequence diagram](#capture-and-saved-learning-artifact).
- Answer comes first, except where pattern asks learner to answer before showing it. Each figure makes one point and carries its labels inside; prose beside figure adds to it instead of restating it (figure's text alternative and required [saved content](#capture-and-saved-learning-artifact) are no repetition); detail opens on demand; learner sets pace and nothing starts moving by itself.
- Subject opens with what it is for and when it is used; main way comes next, and rare cases after it, marked as such. Sentence that only repeats line of code in words explains nothing. Shorter reading comes from clearer explanation and shorter route to answer, never from leaving out what reader needs to understand this code.

### Truth

- **From source:** participants, steps, rows and relationships cite their source: Learning summary cites source text saved with replay, at version that executed, also for files where run never stopped; Wiki cites its indexed version; Before / After Toggle and Literate Diff cite both versions they compare. Inferred parts are labeled as source reasoning.
- **From recorded execution:** draws recorded facts alone, each linked to its recorded moment or, for total or sample, to recorded interval it covers. Shown value, order and time come from recording itself, never from chat's text. Activating fact moves shared playhead there; Time Scrubber is that playhead, never second clock. Every value, identity, order, duration and count shown needs its own recorded evidence (few stops make no Flame Graph), and time spent at debugger stop never counts as duration of code. Where evidence is missing, pattern is left out or its gap reads **Not recorded at this moment**. Wiki never uses these patterns.
- **Small model:** says on screen, throughout interaction, that it is not real execution; names source it is built from, what it simplifies and which inputs it accepts. It runs no project code, sends no request and changes no project file, application, recorded history or learner progress.
- **Values:** Learning summary may show recorded values that its explanation needs. Inspecting all variables, watches, scopes, members and stacks stays in native debugger: no variable browser, search or complete list.
- **Learner:** Quiz, Parsons Problem, Place Your Bets, Puzzle It Out and Faded Worked Example respond at once with reason. Answers and scores are never saved and never mark understanding.

### Surfaces

- Pattern looks and works same on every surface that [its column](#the-fifty-patterns) allows, whichever standard chat wrote it: at D034 and in narrow summary, by keyboard, in all four editor themes and Wiki's light and dark, with readable contrast, reduced motion and text that says what figure shows.
- Patterns work offline. Generated content never runs script of its own. Where Codebook's own script cannot run, figure's first state and its text stay readable.
- Pattern whose cited source changed is outdated with its page; **Update LLM Wiki** refreshes it. Wikis and replays saved before version 20 stay readable.

### Explainer acceptance

1. **Understanding**, per project and full host ([Coverage](#coverage)), under [No fixed answers](#no-fixed-answers).
   - **Reader:** fresh one, besides Stage 2's reviewers, who doesn't know project. They open its Wiki and Learning summary of one saved replay, ask what they want to know as it comes to mind, and look for answers there, question box included. Nobody hands them questions, answers or list of what must be found.
   - **Report:** in own words, how code works, what helped, where they got stuck, what was missing for their understanding, what misled them. Main agent checks what they understood against source and execution.
   - **Pass:** what reader understood is true, nothing on page misled them, and reader could answer what they wanted to know about this code, or page told them truthfully what stays unknown.
   - **Beside DeepWiki,** where it has indexed project: reader then reads its pages about same code and says where it helped more, and why. Such place is improved for every codebase; difference in subjects, order or length is no fault.
   - **After failure:** cause is repaired in general, and fresh reader reads that place, and same kind of place in another project. Passed projects stay passed: impact assessment lists them as carried, and [Retesting](#retesting-and-final-artifact-validity) reopens rows, never readings. Every attempt stays in ledger.
2. **People.** Raphtalia reads up to three projects of own choice and says whether Codebook makes them understood with less time and effort than DeepWiki does. Where it doesn't, Raphtalia says why; it is fixed, and that project alone is read again. AI reader's time proves nothing about people.
3. **All fifty work.** This checks that product can draw each pattern, never that page has to hold one. Across required projects together, each pattern is drawn at least once, written by ordinary standard chat about real project (Time Scrubber: Codebook's own playhead). Request may name pattern. Check on screen what pattern has: its interaction, its citations or recorded evidence and, for recorded execution, its missing-evidence state or that it is left out. Hand-written data proves renderer only. Each standard chat writes at least one pattern of each of three materials; for G11 this sample is that chat's required evidence, and report names patterns each chat wrote.
4. **Choice.** Operator of row (main agent in Stage 1, reviewer in Stage 2) reads Learning summary and Wiki pages of own choice and says of each figure whether it made code clearer than words alone. Figure that misled, or helped nobody, is repaired or removed, and that place is read again. Preferences are notes. Patterns requested by name for check 3 are outside this check.
5. **Truth.** Missing evidence, model label, unsaved answers, absent variable browser and blocked script of generated content are each checked on screen, in Wiki and Learning summary where they apply.

## Contract: keyboard shortcuts

### Every assigned shortcut is visible

- Action with shortcut shows its operation name and key combination in its UI tooltip, as in owner's reference: plain operation text, then distinct key label. Pointer hover and keyboard focus both show it. Action has own meaningful accessible name; shortcut alone is no action label.
- Use correct editor/browser, platform notation and active feature context. Tooltips, list and actual behavior agree, accounting for supported rebinding and conflicts; never present known stale/default binding as current.
- No invented shortcuts for unassigned actions. Native editor controls keep host behavior and key labels. Supplied Codex screenshot assigns no Cmd+B or other Codex binding to Codebook.

### Question-mark shortcut list

**?** in Codebook-owned, non-editing UI context opens **Keyboard shortcuts**, as does visible **Keyboard shortcuts** control with **?** key label and matching tooltip. Generated browser Wiki offers same pattern, independent of runtime/debug MCP. As in owner's reference, list is titled and searchable: operation names on left, key combinations on right, grouped by feature, help-opening shortcut included, only real assigned actions, each with its context. Empty search says that no shortcuts match and lets query be cleared. Wiki does not give its browser-only bindings power to invoke arbitrary native editor commands.

List is keyboard-accessible dialog: opening places focus inside; search/filtering and scrolling work by keyboard; Escape and clearly labeled close control dismiss it; closing returns focus to invoking control/context without changing replay playhead, reading position or learner state. Repeated **?** never opens duplicate dialogs. Search/index mechanism is implementation choice.

### Preserve normal typing and host behavior

Unmodified **?** acts only while Codebook UI context is active and user is not editing text. In chat, Wiki questions/search, source editing, terminals, other text inputs/contenteditable fields and IME composition never intercept it; it inserts/composes text normally. No global system binding or replacement native chat/debugger shortcut is authorized. Visible control and ordinary host command discovery give access when text focus makes **?** inappropriate. Respect active context, unavailable actions and existing user key assignments. Establish supported binding resolution, event routing and host APIs during engineering implementation, not infer them from this contract.

### Shortcut acceptance

At D034, in VS Code, Cursor, Devin Desktop, Antigravity and generated browser Wiki, verify every rule above against actual bindings and available contexts, plus platform notation, supported binding changes/conflicts, disabled states and no-match search; replay time, source/debugger identity and reading context stay unchanged. Key label drawn in mockup proves no working shortcut. Keep ordinary keyboard, focus, theme, contrast and reduced-motion checks. Record actual interaction and inspect video frames where motion/focus transitions matter.

## Design target

Status: owner approved on 2026-09-26 (D036); corrected iteration 8 is adopted unchanged. Authority: this goal, D030–D036 and archived [behavioral design][design].

### Open this image before implementing

![Approved Codebook product specification: native live explanation, synchronized learning replay, independent DeepWiki and shortcut discovery](assets/codebook-product-spec-v9.png)

**This is the product's visual target. Open the actual PNG and inspect it with an image-viewing tool.** Read required contracts in full and record entry and verification receipts, this inspection included, in active cycle Issue ([Mandatory entry](AGENTS.md#mandatory-entry), [Working loop](AGENTS.md#working-loop)). Image header's "Review candidate" predates adoption; approval and D036 set its status, and its bytes are unchanged since. GStack design discovery uses this section. Read [behavioral design][design] before runtime/capture/replay changes and [state/interaction review][review] before UI implementation.

Sheet is specification board of one design family with separate feature screens, not one screen with every feature. Host-owned VS Code, Cursor, Devin Desktop and Antigravity chrome uses each editor's native UI. Sample values, filenames, line numbers and timestamps are illustrative: neither pixel-exact native requirements nor execution evidence. **Version 16 side-by-side override (owner, 2026-12-10):** regions 1 and 2 place Application view (or, for non-page runs, the run's read-only editor-area output terminal) on the **left** and executed/recorded source on the **right** instead of stacking Application above source, and debug attach does not open the bottom panel, while one that learner opened stays open; every other hierarchy, control and interaction in the v9 PNG, and its bytes/SHA-256 below, stay unchanged. **Version 20 (owner, 2026-12-26):** [Explainer Patterns](#contract-explainer-patterns) stand inside region 2's Learning summary and region 3's article; PNG draws none beyond its diagrams and stays unchanged.

### Required visible outcomes

| Image region | Outcome | Acceptance |
| --- | --- | --- |
| 1 — Live explanation | Explanation in standard Copilot Chat/Claude Code extension/Codex extension/Cursor Agent/Devin Local/Antigravity's Agent panel beside actual app, stopped source and native debugger, with native source/value inspection; bottom status with capture and **Save learning replay** (2A). | G01/G03/G06/G11/G12; AC-LIVE/AC-SAVE |
| 2 — Learning replay | [Replay](#contract-learning-replay): live composition with **Learning summary** in place of chat; one recorded playhead for video, executed source and historical native-debugger values/scopes/stack. | G03/G04/G05/G07; D032 |
| 2 — Summary and gaps | Summary/sequence for time travel, explicit understanding, 5A collapse/reopen, 4A gaps. | AC-REPLAY/AC-GAPS/AC-LEARNING; D032/D034 |
| 3 — Independent DeepWiki | [DeepWiki reproduction](#contract-llm-wiki) by editor agent's generation skill, independent of live/replay and runtime/debug MCP. | G02/G06/G12; D033 |
| 3 — Update/output/source | Browser **Update LLM Wiki** (3A), freshness, project-local/configurable output (Change location reaches ordinary settings), citations into local editor. | AC-WIKI-UPDATE/AC-SOURCE-LINKS |
| Shortcut strip | Assigned shortcuts in action tooltips; **?** opens searchable **Keyboard shortcuts** list; question-mark typing works. | D035; [shortcut contract](#contract-keyboard-shortcuts); AC-SHORTCUTS |

Activity Bar entry and learning library are required, although board emphasizes opened learning item. Image does not exhaust loading, empty, error or unavailable states: implement full [review state table][review-states] and contracts. Board adds no selectable theme trio.

### Layout and accessibility baseline

D034 is set in [Product constraints](#product-constraints). Verify actual UI and motion in every supported editor: visual comparison and motion evidence come from real UI, and this raster, the target, proves none of those behaviors.

### Example causality and evidence boundary

Illustration was drawn from `nextjs-dashboard` at source revision `26e5b2c`, before version 22; it shows screens, and nothing is developed or checked with that application any more. Read-only inspection of `app/ui/invoices/create-form.tsx` and `app/lib/actions.ts` established this source path:

```mermaid
sequenceDiagram
    participant F as Invoice form
    participant A as createInvoice
    participant D as PostgreSQL
    participant L as Invoice list
    F->>A: Submit form
    A->>A: Validate and convert amount to cents
    A->>D: Insert invoice
    D-->>A: Result
    A->>A: Revalidate invoice list
    A->>L: Redirect to invoice list
```

Both compact raster diagrams keep ownership: PostgreSQL returns result; createInvoice revalidates and redirects (self-loop in replay sequence, note in Wiki figure); flow above expands that simplification. Failed validation/database operations take actual paths in real explanations. No application, database, debugger or editor AI flow ran for this image; sample amount/customer, frames, line numbers, times and URLs are illustrative. Selected before-insert moment is distinct from full summary and does not establish that insertion or redirect has completed. Never embed this example as answer key in skills or acceptance.

### Approval and verification boundary

GStack evaluated all seven design passes; owner answered **採用する。修正版v9を視覚仕様にする（推奨）**; D036 adopts corrected image. Design review and approval establish no implementation, native proof, accessibility, motion, packaging or final acceptance.

### Inspected references

Native editor surfaces follow [VS Code Views](https://code.visualstudio.com/api/ux-guidelines/views) and [Webviews](https://code.visualstudio.com/api/ux-guidelines/webviews): Activity Bar exposes navigation rather than directly launching webview; Codebook actions use appropriate view controls; native editor vocabulary rules over generic marketing typography. D033 [DeepWiki reference](#deepwiki-is-the-reference-for-the-reader) had reader typography Geist 16px/24px body, 22px/30px headings, text `#333333`, background `#F8F7F6` (generated raster is no CSS measurement). Local source links replace hosted destinations; hosted publishing/promotional actions are outside this local product requirement.

| Field | Value |
| --- | --- |
| Current approved file | `assets/codebook-product-spec-v9.png` |
| Dimensions / bytes | 1024 × 1536 / 1,878,402 |
| SHA-256 | `f189ee82541a72ed981e3f7a0e21bd35a19b6601df1c7208671117a335caf2aa` |

## Product acceptance map

Map covers G01–G07 and G10–G12 (G08/G09 retired) and defines outcomes; linked contracts control details; active cycle Issue records implementation, proof and next actions. Keep all 14 rows when updating it.

### Observable completion checks

| Check | Goals | Outcome and required failure/preservation checks | Image region |
| --- | --- | --- | --- |
| AC-LIVE | G01, G03, G06, G11, G12 | G01 from natural `/codebook` request in ordinary Copilot Chat, Claude Code extension, Codex extension, Cursor Agent, Devin Local and Antigravity's Agent panel, with native source/debugger usable beside application. Wrong/background target, stale pause or reference, manual resume, source drift, unavailable connection and missing/unresolved causal links stay explicit. [Defining experience](#defining-live-to-learning-experience); [runtime ownership][design-arch]. | 1 |
| AC-SAVE | G04, G05, G07, G11 | [Saved artifact](#capture-and-saved-learning-artifact) via bottom capture status and **Save learning replay**; saved items open through learning library. Empty/loading/finalizing/failure/partial states are truthful; failed save claims no durable completion; existing saved material and manual edits survive. [Review state table][review-states]. | 1 bottom, 2 |
| AC-REPLAY | G03, G04, G06, G07, G11 | [Shared historical moment](#shared-historical-moment) and [replay acceptance](#replay-acceptance) (D032, 5A). | 2 |
| AC-GAPS | G03, G04 | [Partial history](#partial-history-approved-choice-4a), also under direct seeking and repeated traversal. Required positive-flow history gaps still fail acceptance; negative-control pass only proves truthful handling. | 2 timeline/caption |
| AC-LEARNING | G05 | Learner state, summary and sequence of [saved artifact](#capture-and-saved-learning-artifact) and [replay acceptance](#replay-acceptance) 3–4. AI execution, save or Wiki update never marks understanding or rewrites past learning; Wiki generation needs no learner ledger; source changes signal review without erasing history. | 2 summary |
| AC-WIKI | G02, G06, G11, G12 | [Wiki contract](#contract-llm-wiki) through shared [generation skill][gen-skill], with runtime/debug MCP unavailable ([Wiki verification](#wiki-verification)): Wiki makes this codebase understood ([No fixed answers](#no-fixed-answers)), in reader with [DeepWiki's functions](#deepwiki-is-the-reference-for-the-reader). Outline, stub Q&A or generic Markdown viewer cannot pass. | 3 |
| AC-WIKI-UPDATE | G02, G11 | [Output, generation and update](#output-generation-and-update), including 3A. | 3 update/output |
| AC-EXPLAINERS | G02, G04, G05, G11 | [Explainer Patterns](#contract-explainer-patterns) in Learning summary and Wiki, passing [explainer acceptance](#explainer-acceptance). Drawn figure, renderer test or count of patterns alone cannot pass. | 2 summary, 3 article |
| AC-SOURCE-LINKS | G02, G03, G11 | [Deep links to source](#deep-links-to-source). Replay citations keep recorded-source context; reading return restores originating location; reading stays usable if opening editor fails. [Behavioral design][design]. | 2/3 source references |
| AC-ENTRY | G07, G11 | Left Activity Bar icon leads to learning library/replay and independent Wiki, distinct screens of one coherent design. Unrelated editor groups, focus and reading state survive; old theme-selection/product flows are removed. [Behavioral design][design], [review][review]. | 1–3 |
| AC-DESKTOP | G07, G11 | D034 layout rules in every supported editor and Wiki browser, with usable controls/text and summary collapse/open keeping learning context. Record actual host/display/window/theme/zoom. | all |
| AC-SHORTCUTS | G07, G11 | [Shortcut contract](#contract-keyboard-shortcuts) (D035). | shortcut strip |
| AC-SKILL | G06, G11, G12 | [Bundled thin skill](#bundled-thin-skill-and-explicit-chat-entry) in every standard chat through ordinary setup, verified as in Final acceptance step 8. Packaging, registration, discovery or loaded guidance alone is not workflow success. [Skill plan][skill-plan]. | — |
| AC-REAL-PROJECTS | G10, G11 | Cart removal ([Product constraints](#product-constraints)), [unseen code](#development-on-unseen-code) for development and [twenty-five projects](#required-projects) in both hosts, with sample hosts, Swift and Bash of [Coverage](#coverage), at final acceptance. Inspect final VSIX contents; preserve unrelated projects. | — |

## Final acceptance protocol

D029 fixed nine projects (P01–P09); owner added nine more on 2026-11-22 (P10–P18, version 12), four Rust projects on 2026-12-02 (P19–P22, version 13) and three PHP projects on 2026-12-26 (P23–P25, version 21); each of twenty-five is mandatory in both VS Code and Cursor, in two ordered stages; D030/D032/D033 define evaluated behavior. Development doesn't touch them before final acceptance ([Development on unseen code](#development-on-unseen-code)). Set is fixed, not candidate pool: no deletion, easier substitution, demo or fixture replacement; historical fixture, demo and development preflight results fill no cell. Version 5's ten consecutive fresh reviewers, random selection, ten-repository recommendation, reuse and reset-to-zero (reviewer 1) policies are replaced; no consecutive-pass counter applies. Keep full clone of every public target from now on: form, folder or repository that upstream removes or breaks is tried at newest revision that still has it. If P01's checkout, sign-in or services can no longer be used, Raphtalia alone replaces or releases it.

### Required projects

| ID | Required project (P02–P10 and P12–P25 on `https://github.com/`) | Execution mapping |
| --- | --- | --- |
| P01 | Designated private work application (`zumen-fe`) | Next/React Pages Router |
| P02 | `TanStack/query` | Library tests + browser/Node SSR Examples |
| P03 | `reduxjs/redux` | Library tests + browser Examples |
| P04 | `reduxjs/react-redux` | Library tests + Next RSC Example |
| P05 | `reduxjs/redux-toolkit` | Library tests + browser and Node Examples + Expo and React Native Examples on phone simulator |
| P06 | `laststance/bookmark-xp-explorer` | Chrome MV3 popup/fullpage + service worker |
| P07 | `laststance/nsx` | Vite Web UI + Express Node server + Chrome MV3 popup/content/service worker |
| P08 | `laststance/switch-time` | Web app + Hono Node API |
| P09 | `laststance/gitbox` | Next Web UI + server-side actions/authentication |
| P10 | `elysiajs/elysia` | Bun library: library tests (`test/`) + Examples (`example/`) |
| P11 | Project created by `bun create elysia app` | Elysia web server on Bun |
| P12 | `remix-run/remix` | Library tests (`packages/`) + Examples (`demos/`, `template/`) |
| P13 | `voidzero-dev/void` | Every applicable form of all code under `packages/`, `platform/`, `playground/`, `scripts/` and `test/` |
| P14 | `middleapi/orpc` | Every applicable form of all code under `apps/content/`, `benches/`, `packages/`, `playgrounds/` and `tests/` |
| P15 | `solidjs/solid` | Library tests (`packages/`) + Examples (`examples/`) |
| P16 | `drizzle-team/drizzle-orm` | Library tests of `drizzle-orm/`, `drizzle-zod/` and `integration-tests/` |
| P17 | `sveltejs/svelte` | Library tests (`packages/`) + Examples (`playgrounds/`) |
| P18 | `vercel/eve` | Library tests (unit, integration, `e2e/`) + Examples (`examples/`, `apps/`) |
| P19 | `oven-sh/bun` | Rust and TypeScript/JavaScript: every applicable form, Rust crate tests and binary runs included |
| P20 | `fallow-rs/fallow` | Rust and TypeScript/JavaScript: every applicable form, Rust crate tests and binary runs included |
| P21 | `nubjs/nub` | Rust and TypeScript/JavaScript: every applicable form, Rust crate tests and binary runs included |
| P22 | `oxc-project/oxc` | Rust and TypeScript/JavaScript: every applicable form, Rust crate tests and binary runs included |
| P23 | `ryota-murakami/engawa` | Laravel application: Web UI (Inertia, React) with its PHP server requests + PHP tests |
| P24 | `laravel/framework` | PHP framework itself: library tests (`tests/`) |
| P25 | `symfony/symfony` | PHP framework itself: library tests (`Tests/` folders below `src/Symfony/`) |

Library labels encode owner's mandatory test-plus-Example requirement, not inspection results. Two exceptions: P16's repository no longer has Examples, so its three named folders working satisfies it (owner, 2026-12-25, version 19); P24 and P25 are framework repositories themselves and hold no Examples, so their tests alone satisfy them (owner, 2026-12-26, version 21). Missing Examples there are no gap. P05's Expo and React Native Examples (`examples/publish-ci/expo`, `examples/publish-ci/react-native`) are mandatory on phone simulator (same decision): app runs in simulator, its executed code is explained step by step, saved and replayed as for every other Example; web build, Metro bundle, Jest run or browser evidence replaces none of it. P19–P22 are condition of Rust support (version 13): each needs rows for its executed Rust code, not only for its TypeScript/JavaScript. P23–P25 are condition of PHP support (version 21): each needs rows for its executed PHP code, P23 not only for its TypeScript/JavaScript. D034 layout changes no project or runtime row.

### Coverage

Owner, 2026-12-26 (version 20): Devin Desktop, Antigravity, Claude Code extension, Windows, Ubuntu, Swift and Bash are part of final acceptance; since version 23 (2026-12-30) Codex extension too. **Host** is one editor with one standard chat on one system.

| Hosts | Required rows, in both stages |
| --- | --- |
| **Full hosts** (2), on macOS: VS Code with Copilot Chat; Cursor with Agent. "Both hosts" and "both editors" in acceptance text mean these two; "per host" means every host of this table, for rows it has here | All twenty-five projects |
| **Sample hosts** (8): on macOS, VS Code with Claude Code extension, VS Code with Codex extension, Devin Desktop with Devin Local and Antigravity with Agent panel; on Windows and on Ubuntu, VS Code with Copilot Chat and Cursor with Agent | P07 (Web UI, Node server, Chrome Extension), P04 (library tests, Example) and P20 (Rust crate tests and binary runs), through every row of [stage table](#mandatory-stages-in-each-editor) |
| **Swift and Bash**, in all six macOS hosts | `ryota-murakami/desktop-walkthrough` at pinned revision: one Swift row (`hud/` and its tests) and one Bash row (`scripts/`, `scripts/dw` included) |

That is 50 + 24 + 12 = 86 assessments in each stage. Assessment is one project in one host (Swift row and Bash row are one each) and passes when all its rows pass. Other combinations of editor, chat and system are no acceptance rows. Form that only one system can run (Swift HUD, iOS simulator) is verified there alone.

### Mapping and evidence rules

TypeScript, JavaScript, Rust, Swift, Bash and PHP are required ([Coverage](#coverage)). Before trials, inspect each repository's code/configuration at pinned revision and expand it into rows for every applicable form: Web UI interaction, Node.js or Bun server processing, Chrome Extension contexts, library tests (on Bun's test runner too), library Examples (P05's phone Examples on phone simulator), Rust crate tests and Rust binary runs, PHP tests and PHP server requests. Swift HUD with its tests is one form, and so are Bash scripts. For P13 and P14 owner names folders in scope: every applicable form found in all code under them (packages, platform code, playgrounds, scripts, benches, tests and documentation app) is row. Row is one project, one form and one host, and for P13, P14 and P16 one named folder; it needs one real question about its code, asked by operator at time of trial in own words, never written down beforehand with its answer or stops, and more packages, Examples or test files of same form add no row. Question is about code that runs locally or with free account; where form has none, row waits for Raphtalia's decision. Record mapping's source/configuration paths, entry points, real commands, dependencies and normal setup burden. Never infer forms from repository names or assume browser/Next.js-only scope; browser-only evidence establishes no server or Chrome Extension support. Per host, as separate rows, every library (P16, P24 and P25: tests alone) needs real test-executed code explained step by step and executed Example's code/behavior explained; static source summaries cannot pass. Necessary unsupported forms are development gaps; never narrow support after finding them. NOT APPLICABLE needs code-based grounds and never removes required target or its applicable runtime. Missing prerequisites or external dependencies are NOT RUN or BLOCKED with reasons, never PASS.

Example that loads library from remote or unpinned source does not count as checked-out library: establish pinned correspondence first, and where Example depends on published version, verify that it matches checked-out source before trial. Chrome Extension rows need real extension contexts and isolated test data, not HTTP-only reproduction. Internal test bypass never rescues acceptance flow: establish normal local service, dependency, auth and database prerequisites, without production data.

Each stage has 86 assessments ([Coverage](#coverage)); rows are more, one per form. Per host, verify three feature areas independently (Final acceptance 2–4); retired display themes are no rows; new specification, old fixture run or coupled Wiki reader earns no PASS.

Create **P11** with `bun create elysia app` when candidate is frozen (Final acceptance 1): record Bun version, template's source and revision and generated files' hashes. Same generated project serves both hosts and both stages and is regenerated only as recorded retest.

**P01** is exactly owner's existing private work checkout named in request, not interchangeable application; its absolute local locator lives only in ignored private campaign metadata. Inspect it without changing working tree, inventory existing changes, use authorized isolation when needed. Publish only P01 alias and sanitized outcomes, never private source, business data, credentials or recordings; private evidence needs stable restricted locations and hashes, not copied contents.

### Stage 1: main-agent practical validation

When complete candidate reaches campaign, freeze it (Final acceptance 1; record unknown identities honestly) and run actual rows with packaged, normally installed extension and published setup/operations, as paying customer would, in ordinary standard chats of [Coverage](#coverage) with explicit `/codebook`. Development extension host is no acceptance evidence. Main agent personally completes every project/host/use-case row first, through ordinary onboarding and stages below, stepping and resuming as needed, and verifies features' ownership and independence. Record setup effort and whether ordinary users understand errors and can follow documented recovery. When development repairs are needed, preserve failures, then install newly identified package and retest normally.

**Stage 2 starts only after every row of [Coverage](#coverage) passes Stage 1, and explainer acceptance 1 and 3 pass on Stage 1's Wikis and replays, under frozen goal version.** Evidence that Stage 2 itself gives (G10, G12) is not needed before it; explainer acceptance 2 may run any time after 1. Development successes never become Stage 1 passes later.

### Stage 2: independent junior-developer reviewers, one per project

One fresh independent SubAgent per project (twenty-five, owner-authorized), junior developer new to project's internals, personally operates and evaluates it in both hosts, results separate, across all required use cases; one more such SubAgent per sample host evaluates its three projects, and one evaluates Swift and Bash rows. Each gets only frozen candidate, normal product documents, available target documentation and this protocol, and asks own questions about project; never forked development history, main-agent model answers, internal workarounds, right stops/value lists, previous evaluations or prior verdicts. Reviewers may inspect actual source and runtime for own understanding; main agent never performs missing operations or finishes their interpretation. Serialize native operations against contention when needed. Passes need not be consecutive; one failure never blocks independent evaluation of another ready target.

Central question: does normal use make this project's code easier to understand, without material obstacle for paying user, and can reviewer justify that with confidence of at least 9/10? Confidence is subjective assurance about evaluation, never statistical success probability, unset until actual evaluation.

### Mandatory stages in each editor

| Stage | Required operation and proof |
| --- | --- |
| Normal installation | Frozen VSIX through documented ordinary-editor path; verify archive hash, loaded extension version/build, host/debugger/browser identity, bundled skill version/content identity and no cart/sample target inside. Development-host or source-loaded execution fails. |
| Public onboarding | Dedicated work window on selected repository; published setup for skill guidance and live/replay MCP connection (G12 routes); record prerequisites, settings, owned-file receipts and integration steps. No hidden test wiring. |
| Loaded skill and explicit entry | Skill host actually resolved/loaded (path/origin, version, content hash) against VSIX, same-name overrides included; observe `/codebook` discovery and explicit context loading separately. Slash label or equal disk bytes alone is insufficient; where host hides loaded text, record that, and equal disk bytes with answer that only loaded text explains are enough. |
| Actual AI chat | Computer Use or equivalent native UI control submits operator's own question, in natural words with `/codebook`, in host's real standard chat; record timestamps, host/chat/provider/model identity, visible response and actions. No terminal AI, synthetic chat or reviewer MCP client substitutes. |
| AI-driven live execution | **Chat AI itself** follows skill's live route (`codebook_status` for correct workspace/instance, public help, current-state arguments) to operate applicable app, server, extension, test or Example, pause actual execution, inspect bound source and captured values, explain and continue to observed result, on real behavior that question is about. Skill loading, general commentary or bundled checkout fixture does not qualify. |
| Unavailable states | Via public controls, absent MCP connection and unavailable capability or unmet prerequisite: accurate guidance and documented recovery, no claimed unobserved execution, no source-only answer hiding problem. Intentional negative passes only on truthful refusal and working recovery; failed required positive workflow stays FAIL. |
| Explanation correctness | Claims against actual source revision, target/pause identity, captured values and application result. Claim that source or run contradicts fails, and so does causal link told as observed that nothing recorded shows. |
| Learning replay, partial history (4A) | [Replay acceptance](#replay-acceptance) with controlled gap; that negative control never excuses absent required history in positive workflow. |
| Saved learning navigation | Traverse summary, sequence steps, explanation, source and recorded moments, keeping replay/citation/reading context; explicit understanding checks persist as **reviewer test progress**, never Raphtalia's understanding or acceptance. |
| Independent DeepWiki | [Wiki verification](#wiki-verification). |
| Explainer Patterns | [Explainer acceptance](#explainer-acceptance) 4 and 5 in Learning summary and Wiki of this project and host. Its 1 to 3 are campaign checks on frozen candidate, with their own readers and Raphtalia, never part of one reviewer's row. |
| Feature screens | Via Activity Bar entry and learning library: live chat, D032 replay composition and independent Wiki access against design, keeping focus, reading context, historical debug selection and playhead. |
| Restart and recovery | After normal restart: `/codebook` discovery/invocation, same loaded guidance identity and, for live/replay, valid or publicly re-established MCP connection to correct window/repository/instance, which chat AI confirms via `codebook_status`. Saved learning (summary/diagram/selection/progress, paused replay) and, independently, Wiki reopen before any corrective seeking or hidden repair. Exercise required interruption/recovery and unrelated-target cases; record every failure and explicit recovery. |
| Shortcut discovery (D035) | [Shortcut acceptance](#shortcut-acceptance) in host's editor and generated Wiki. |
| Skill lifecycle and preservation | Published update, removal and restoration, plus existing-name and later-manual-edit conflicts, on controlled owned test material; record baseline, ownership/version/hash and before/after bytes. Restore frozen skill identity before positive workflow; preserve real user skills, settings and work. |
| Visible usability and cleanup | Video of on-screen operation, frames inspected for motion, transitions and understandable correspondence, with host, viewport, theme, revision and capture method; renderer assertions alone prove no native usability. At D034: four supported editor themes, visible focus, D034 accessibility, 5A keeping playback context. Verify unrelated drafts and owned-resource cleanup. |

Nobody, main agent or reviewer, rescues flow or manufactures success: no repository answers, correct stopping locations, exact breakpoints, expected variable/runtime values or per-stop tool instructions for chat; no internal or background MCP calls for steps chat AI failed; no direct source fixes, patches, developer-only operations, unpublished setup or wiring. Publicly documented debugger configuration and natural follow-up questions and actions public guide permits are allowed, with exact wording/actions, steps, burden and assistance recorded. Required flow that succeeds only with prohibited assistance is FAIL. Read-only evidence inspection may verify performed action, never complete missing one retroactively or turn incomplete flow into pass.

### Logged-in profiles and existing work

Raphtalia permits existing logged-in profiles in every supported editor for its AI features. Use dedicated work windows and separately checked-out trial targets; preserve unrelated windows, worktrees, files, dirty buffers, progress and native groups; never kill unrelated editor processes to simplify trial. Before testing, inventory relevant extension versions/enabled states, settings and same-name skills; record changes and restoration procedures; restore as appropriate without overwriting intervening user changes.

Keep credentials out of chat, Git and evidence ([onboarding](#bundled-thin-skill-and-explicit-chat-entry)). Pause capture for authentication; exclude sensitive screens from retained material. For reauthentication or two-factor authentication, ask Raphtalia to perform **only that manual step**. Pending authentication never establishes PASS; uncompletable required trial follows failure rules. Profile authorization covers no real purchases or production transactions: use project's authorized local/test environment and non-production data, never retired bundled checkout target.

### Verdicts and evidence

Unattempted row is NOT RUN; attempt issues PASS, FAIL or BLOCKED (not PASS). Distinguish product defects, external/editor/provider prerequisites, observer failures and missing evidence. Each project/host/use-case row records:

- pinned target revision, question as it was asked, setup prerequisites, source/build revision and other frozen identities (Final acceptance 1), actually loaded skill/setup and public connection identities;
- stage/operator, actual operations, timestamps, host order and assistance;
- processing followed, pause identities, observed actions/stops/values/state/arguments/call stacks, source/runtime correspondence;
- replay (synchronized history, repeated seeking, summary/sequence, Explainer Patterns used, learner-owned test progress), Wiki generation/update and browser-to-editor links, feature-screen usability, with stable sanitized evidence references;
- stuck points, support needed, misleading explanations, errors/help, unknowns and unverified items, videos/inspected frames, cleanup;
- verdict per host/use case and report link.

Stage 2 report adds junior's own-word explanation of what was learned, evidence that it is correct against source and execution, confidence score with specific reasons, project verdict and independence attestation.

Score alone never passes: unexecuted mandatory use case, material source/behavior mismatch, prohibited or indispensable developer-only assistance, or important unknown prevents PASS at any confidence. Every required Stage 2 assessment ([Coverage](#coverage), all required use cases) must PASS with concrete evidence and evidence-grounded confidence >=9/10. Confidence under 9 names obstacle, wrong explanation or unverified item; after fix or proof, same reviewer scores again. If score under 9 names nothing testable, or reviewer can no longer continue, one new fresh reviewer takes those rows and that verdict counts; earlier verdict stays in ledger. If that reviewer too names nothing testable, Raphtalia decides. Main agent checks completeness but never rewrites reviewer's adverse verdict. Implementation, development checks, Stage 1, independent Stage 2, package/distribution verification and owner acceptance stay distinct.

### Retesting and final artifact validity

Keep append-only attempt ledger in linked reports, with failed attempts and fix explanations; retest failed or affected target/host/use cases. Any extension, common skill, registration/setup or connection-path change needs recorded impact assessment against existing passes: old/new identities and hashes, changed paths/mechanisms, affected rows, rationale, regression evidence, any justified byte-equivalent/unaffected carry-forward. Change to shared execution, recording or explanation requires retesting all affected targets. Row is affected when its recorded steps run changed code or show changed text; only those steps are repeated, and row's other results stay. Reopened Stage 1 row does not stop Stage 2 of other rows. Failure with recorded cause outside product (service, observer, missing evidence) is repeated without product change. Second failure without fresh proof of that outside cause counts as product defect; with it, row is BLOCKED until cause is gone, then runs again. Where service, editor or standard chat is gone for good, row waits for Raphtalia's decision. Unaffected conclusion needs explicit technical grounds, never unchanged version labels or test counts. Validity map links each final PASS to final fixed distributed VSIX, skill and setup identities; PASS carried by recorded impact assessment counts for final VSIX; without it, different or incompatible versions never add up to claimed final pass. Change outside product after freeze (editor, system, browser, chat, its model, DeepWiki, upstream repository) voids no PASS: record old and new identity, use new one for rows still to run, and on changed host repeat one passed live, replay and Wiki row; only failure there reopens rows that use failed path. Retired chat model is replaced by that chat's default model. Later goal version reopens only rows whose text it changes. Assigned independent reviewer evaluates reviewer fixes; main agent never completes them on its behalf.