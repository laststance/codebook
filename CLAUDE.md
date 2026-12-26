# codebook agent instructions

Single entry point for every coding agent; Codex and Claude Code load it as project instructions. Instructions live in `CLAUDE.md`; `AGENTS.md` is symlink to it, so both names resolve to same text. Never add `.claude/CLAUDE.md` or `CLAUDE.local.md` in repo or any directory above: Claude Code reads that file instead of this one.

## Mandatory entry

Before planning, implementation or runtime trials:

1. New session, or PRODUCT_GOAL.md changed: read [PRODUCT_GOAL.md](PRODUCT_GOAL.md) fully except `## Final acceptance protocol`; open [the approved PNG](assets/codebook-product-spec-v9.png) with image tool; read active cycle Issue (open, label `cycle`) with comments (`gh issue view <N> --comments`).
2. After every context compaction, before any other work, whatever task: read PRODUCT_GOAL.md fully, every line; open PNG with image tool, check identity; then read active cycle Issue with comments. This file already loaded as project instructions: reread from disk only when text not in context or changed on disk since session began. Top rule: goal and image = final product every token spent for; plan or change made without them = waste. Compacted summary, restore hook text or earlier read = no substitute.
3. Final acceptance selected: read [`## Final acceptance protocol`](PRODUCT_GOAL.md#final-acceptance-protocol).

PNG = product to build:

- View it; match to identity (file, size, SHA-256) in [Design target](PRODUCT_GOAL.md#design-target); find live, replay, DeepWiki, shortcut regions. Filename, prompt or alt text don't count.
- Then verify branch, dirty files, tools, runtime, PR state; record reads and image inspection in Issue.
- Missing read, image check or gap audit = entry incomplete: continue independent preparation, report it.

## Where things live

- **Cycle Issue** (label `cycle`, title `Cycle NNNN: <outcome>`) = state. Body: Outcome, Tasks, Owner decisions, Next action; edit when state changes.
  - Tasks: numbered checklist, one line each (source, defect, what closes it); close with "fixed in <sha>" or "evidence: <one line>". Finding during bug-fix cycle = one more task.
  - Near GitHub's 65,536-character limit: continue list in one pinned comment.
- **PR** = results (gate, CI, native QA summary) + Issue reference.
- **Issue closing comment** = outcome + every carried defect; next bug-fix Issue copies that list and comes before other work. Bug-fix cycle states nothing carried (`/spec` starts feature cycle); defects ship review limit records are named, next cycle is bug-fix.
- **CHANGELOG.md** = what each version changes for users.
- **Tag `docs-archive-2026-10-20`** = every record and document removed here.

Read archived docs before work each governs (other records, prompts, external references: only when needed):

- [behavioral design](https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/designs/codebook.md): live, capture, replay, runtime, storage, evidence ownership, cross-feature architecture.
- [UI state and interaction review](https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/cycle-0029-product-design.md): UI implementation, visual verification.
- [G12 bundled skill plan](https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/bundled-codebook-skill.md): shared skill, onboarding.
- [Wiki generation skill plan](https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/plans/deepwiki-generation-skill.md): Wiki generation, update.
- Bring relevant GStack cache findings into Issue; needed evidence never only in chat or cache.

## Cycle rule

Fix every carried defect in next cycle; sole exception: [ship review limit](#delivery). No planning choice, review outcome or skill default overrides this; feature cycle starts clean.

- **Dependencies first**, every cycle (both kinds), before other work.
  - Run `pnpm --dir extension update --latest '!@types/vscode' '!@vscode/*' '!@types/node' '!typescript'`, then move `@types/node` to newest version of pinned Node major and `typescript` to newest 6.x.
  - No TypeScript 7: native port has no JS API for ESLint.
  - Fallow always follows latest release, majors included: catching up later costs more than scoring small step.
  - Bun follows latest release too: `.bun-version` and its pins in `extension/scripts/tests/workflowPins.test.mjs` move to it; install it ([Commands](#commands-and-checks)) and put it on gate's `PATH`.
  - VS Code packages, `engines` and Node pins stay as they are: newer VS Code API than Cursor's breaks extension in Cursor.
  - Keep exact pins, fix breakages, pass checks, commit on cycle branch.
  - Fallow or c8 version change follows [Fallow](#commands-and-checks) retake rules.
  - Small steps keep breaking changes cheap, security fixes immediate. High `pnpm audit` advisory found mid-cycle = defect of that cycle.
- **Defect** = Critical or Major finding (review marks critical, major, high, blocking, P0 or P1) or failed gate, CI or native check. Medium, Minor, Low, informational findings, test gaps, doc debt = no defects: fixed when cheap and in scope, else answered Skip and named once in PR or short later-candidate list; never start bug-fix cycle.
- **Feature cycle**: increment of final product. Starts only with nothing carried in; planned from final product alone (`/spec` + plan reviews, from PRODUCT_GOAL.md and gap audit). Defects left unfixed are carried.
- **Bug-fix cycle**: follows any cycle that left defect; fixes those, nothing else.
  - Issue: each defect a task (source: cycle + finding label; closing fix or evidence; test failing without fix). No increment; nothing selected, dropped or reduced.
  - Carries nothing: defects found in it (implementation, review, delegated review, native check, audit) fixed in it, except Critical/Major ones ship review limit records.
  - Closes when every carried and found defect closed → feature cycle, or another bug-fix cycle for defects that limit recorded.
- Defect closes by fix + test failing without it, or recorded evidence it is no defect / no longer applies.
- Carried defects live in bug-fix cycle's Issue as tasks; TODOS file, backlog or ledger of them forbidden (list that only records lets work end at recording). Later candidate increments: short list at most, never holding carried defect.
- Delivery: feature cycle fixes Critical findings before merge, carries Major; bug-fix cycle fixes every Critical/Major before merge, except as ship review limit allows. Same for every source (`/review`, `/gstack-ship`, `/coderabbit-resolver`, delegated review, native check, audit) and failed gate, CI or native check; below Major per defect rule.

## Working loop

Goal and visual target → gap audit → one observable increment → implementation and proof → updated gaps. At most two active cycles ([Chain](#delivery)), in authorized phase.

1. **Audit** (Issue = gap ledger).
   - All [acceptance map](PRODUCT_GOAL.md#product-acceptance-map) rows at new cycle, goal/design change or unassessed source change; else verify baseline and changed paths, inspect affected rows, justify carrying rest (docs-only commit may keep product-source baseline, said so).
   - Per row, from source and evidence: **implementation** (match, concrete mismatch, or UNKNOWN + next inspection; existing file, symbol or spec proves no behavior); **proof** (result, host, OS, identity, level, link; absent/stale = unverified; source mismatch and missing runtime evidence = separate gaps); **next action** (change or bounded experiment + verifying observation; UNKNOWN = investigate, never "implemented"/"absent").
   - Gate: all rows and active goals covered; baseline and affected IDs recorded. Read receipt, goal-link list, linked goal ID or old PASS proves nothing.
2. **Select** smallest connected behavior or bounded experiment closing gap or settling highest-impact unknown that could invalidate later work; core-experience blockers before polish; plan only that.
   - Inspect existing code, then freeze in Issue: AC IDs (primary, dependency, regression); gap and why now; starting action → expected result, failure behavior, modules, falsifying observation; procedure, target, host, evidence level, result location.
   - Changed assumption = new expectation version; keep old attempts.
   - E1 de-risking native route observes through product's adapter channels (browser route: js-debug `requestCDPProxy` on DAP session, journaling `Debugger.scriptParsed` there), not only direct CDP connection; harness fixtures copy URL spelling native journal shows.
   - E1 probe runs in window opened on target repository (`zsh -lic "code --profile <QA profile> <target>"`), or its attach passes `resolveSourceMapLocations` covering target: js-debug's default (`${workspaceFolder}/**`, `!**/node_modules/**`) ignores source maps outside window's folder, leaving breakpoints unbound.
   - Gate: action follows from audit; checkable outcome. Open product gap overrides no documentation-only assignment. Repeated inconclusive attempts → smaller question or new hypothesis, never silent loss of required behavior.
3. **Prove** normal user entry through its result, recovery and preservation included.
   - Reuse modules and real package scripts; mechanism tests for logic, declared native checks for product claims.
   - Record identities, actions, expected/actual results, artifacts, limits as NOT RUN, PARTIAL, FAIL or PASS; listed command = no execution evidence.
   - Gate: evidence supports outcome at declared level. Failed/inconclusive experiment names next hypothesis, proves nothing; code resolving uncertainty = experiment; increments need regression evidence; plan grows only with its question; build alone completes no live, replay or Wiki outcome.
4. **Reassess** changed and dependent rows and regressions.
   - Keep unaffected evidence only with impact reason; compare gaps before/after, keeping missing implementation, missing proof and UNKNOWN; nothing advances because checkbox, skill, image or PR done.
   - Keep, revise or replace approach; update Issue with results + one executable next action; check route still reaches every goal and next candidate hits largest blocker.
   - Gate: rows, checks, UI comparisons recorded; fresh agent recovers product, gaps, proof, phase, failed approaches and next step from repo + Issue, never chat (`/context-save` only speeds this). Markdown = auditable procedure, not proof of comprehension.

## Delivery

Driving agent owns state, cycle selection, completion claims; GStack supplies workflows.

**Chain.**

- Bounded cycles toward complete product, at most two at once: once a cycle is in its review round or later, `/spec` (+ plan reviews scope needs, `/plan-eng-review` for meaningful code) writes next cycle's Issue and its implementation starts; no third before the first merges.
- Work on `codex/` branch; keep existing edits; reuse fitting checkout.
- Per cycle: one **review round** (4 `open-code-review-delegate` (OCR) reviews, all parallel) → its fixes → `/gstack-ship` as PR (native checks: [Native QA](#native-qa)) → `/coderabbit-resolver` on the PR → required CI and separate exact-HEAD gate, both started at once on same head → merge as own step with `--match-head-commit`, after both pass.
- Prefer one cycle per PR. Join cycles in one PR only when their branches already build on each other.
- PR above 300 files: hosted CodeRabbit reads none of them, and its approval is no review.
  - Round = 4 OCR reviews split by area, started together on joined tree, before first exact-HEAD gate (their findings else cost another gate); they replace `/coderabbit-resolver`.
  - PR says that CodeRabbit read nothing, and names areas and files read.
- Tree joined from several parts, any size: every reviewer's brief says "earlier reviews went through each part alone; look at what stands between parts", and asks for probes instead of opinions.
- One round only: after fixes go straight to `/gstack-ship`; no second round to recheck (`/gstack-ship` review catches what they break).
- Parallel reviews: start every review reading no other review's result at once, never sequentially; review waits only for result or tree it reads (`/autoplan` phases stay in order, each reviewing previous phase's amendments; fix-check waits for its fix).
  - Examples: round's 4 OCR delegates (split by review lens when few files qualify); `/gstack-ship` pass 1's reviews (Codex structured review, red team, specialists); plan-review phase's native and outside voices (outside one in background shell, then native agent).
- Parallel fixers: pick fixer count and item split finishing soonest, cost no object. Independent items needing no knowledge of each other → one subagent each (100 items → 100 subagents, each own worktree from branch head); only items sharing file region or depending on another's result share subagent or run in order. Integrate by cherry-pick, then one full suite. At most three or four build-running fixers at once on development Mac (fewer when session watch says so); further ones wait their turn.
- Large cycle may use up to three PRs (`cycle100-pt1`, `cycle100-pt2`, …), each passing reviews, CI, gate alone, merged in order; Issue closes after last.
- Codex automatic review off (no Codex cloud step).
- Hosted CodeRabbit via `/coderabbit-resolver`: `.coderabbit.yaml` keeps `reviews.auto_review.enabled: true` (`auto_incremental_review: false`). Once `/gstack-ship` opens the PR, run `/coderabbit-resolver` on that PR to audit, fix, answer false positives, and resolve threads per [Cycle rule](#cycle-rule) (never `--use-credits`; stop before merge so exact-HEAD gate and `merge-pr.mjs` own the merge).
- Final-range check: once `/gstack-ship`'s last fixing cycle's fixes are integrated, before release commit, no further full read-only review (no `/gstack-ship` rerun for one): run one focused Codex structured check on fix range (`codex review --base <last reviewed head>`). It is no review round and reopens no loop: findings follow defect rule inside that still-open fixing cycle, within `/gstack-ship`'s limit of three (Critical and Major get one fix round; remaining Major follows [ship review limit](#delivery); Critical never merges open).
- Static CRAP listing: once `/gstack-ship`'s fixes are integrated, before QA build and native checks, run `cd extension && pnpm exec fallow health --complexity --max-crap 25 --top 1000`. Function of changed file at or above static CRAP 25 that baseline lacks = defect: split it before native checks (`health:static` checks no CRAP; unmatched callback reaches 25 from cyclomatic 9).
- Outside review early: `/gstack-ship` Step 9 pass 1 also runs Step 11's Codex structured review (`codex review --base main`) on whole diff, findings part of pass 1; plan changing process signalling, process identity or stop/kill path also gets Codex review before implementation. Fix-range pass (pass 2 on) under 300 changed lines dispatches red team and specialists whose area range changes.
- Step 11 FIXABLE promotion only for findings marked `Blocks: yes` or High and above. FIXABLE Low/Medium with `Blocks: no` follow defect rule (fixed when cheap in same fixing cycle, else named once in PR); never reopen loop after pass 1.
- Before first push, fix every cheap Low/Medium finding (note included) touching file reads, paths or secrets: hosted review escalates them, and post-push repair loop costs another exact-HEAD gate and CI run.
- Targeted reader runs once: on release head after release commit, with classes `gstack-review-plan` prints at that head; not on each pass's tree.
- Large-diff reader (targeted reader, review subagent): first message gives per-file chunk files and their list; reader answers `COVERED n of m`; collect only at m of m, else redispatch uncovered chunks. Fast `NO FINDINGS` on big diff = partial read.
- Outside-voice size: before Codex outside voice, measure rendered brief in bytes (`wc -c`).
  - Over 900,000 → re-render with tests and fixtures excluded (`--exclude`).
  - Still over → split by directory, recursing to single files, into briefs ≤ 900,000 bytes; file alone over limit left out, named in PR.
  - PR discloses either change; call never fails at provider's 1 MiB input limit.

**Delivery parameters.**

- Merge: `node extension/scripts/merge-pr.mjs <n>` after exact-HEAD gate in this checkout at PR head (`--help` lists enforced checks).
  - Docs-only exception: head without gate summary file merges on its nearest first-parent ancestor with passed gate when every later commit is no merge commit and changes only CHANGELOG.md, README.md, `extension/README.md` or `extension/src/tests/*Docs.test.ts`; required CI green on head. Head summary that exists but failed or cannot be read always refuses.
  - Script squashes with `--match-head-commit <head>`, then fast-forwards local `main` (script itself treats `CodeRabbit` and `Devin Review` checks as non-gating; run `/coderabbit-resolver` on the PR before calling it). Hand fallback, only for defect of script itself (named in PR): `gh pr merge <n> --squash --match-head-commit <sha>`.
- Cycle time report: right after each merge, comment on merged PR with cycle's start (Issue creation) and completion (this merge) times and time per work phase and step (spec, each /autoplan phase, implementation, each review and fix round, `/gstack-ship` with native checks, `/coderabbit-resolver`, CI, gate, merge). Times from recorded timestamps (Issue, commits, logs, `timing.json`); keep running timeline while cycle works; multi-PR cycle reports cycle so far on each.
- Artifact rotation (owner-authorized permanent deletion): after time report, before closing cycle Issue by hand: `node extension/scripts/rotate-artifacts.mjs --current <N> --apply` (`N` = merged cycle's number) keeps that cycle + 2 before it in `artifacts/`, moves older cycle folders and loose entries older than 30 days to private Releases of `ryota-murakami/codebook-artifacts`, deletes local copy only after download and per-file hash check. Exceptions: `artifacts/gate/` folders other than current HEAD's deleted unarchived; QA builds beyond newest 10 go to release `qa-builds` (then `qa-builds-2`, … as each nears GitHub's 1,000-asset limit), each file an asset whose SHA-256 `index.json` records (no `files.json`), never restored by `--restore`. Exit 3 = some entry failed and stays; rerun resumes; FAILED line naming copy under `artifacts/.rotate-tmp/` = move that copy back to `artifacts/<name>` by hand first. Its `ROTATE:` line goes into closing comment. Archived evidence stays reachable by location and hash: archive's `index.json` + each folder's `files.json` (per-file SHA-256), `artifacts/ARCHIVED.json` names tag; `--restore <folder>` brings it back.
- `/gstack-ship` documentation candidate (`gstack-docs-candidate snapshot`) `--docs` roots: AGENTS.md, CHANGELOG.md, PRODUCT_GOAL.md, README.md, `extension/README.md`, `extension/skills/codebook/SKILL.md`, v9 PNG.
  - `--select` = each path of `git diff --name-only <base>` and `git ls-files --others --exclude-standard` outside `extension/src/tests/` and `extension/scripts/tests/` (bundle check keeps both out of VSIX). Later test-only commit then leaves audit current: `compare` finds base, docs roots and shipped paths unchanged, so no re-audit, no owner decision; PR's Documentation section names audited revision and test files changed since. Any other changed path → its normal re-audit (Discussion 363).
  - Step 14.5 audit starts only once candidate head's exact-HEAD gate (before Step 12 writes release metadata: gate refuses dirty checkout) and final-range check finished, their Critical/Major fixes integrated: attempt run beside them audits tree they may still change (Cycle 0151: gate's Reader DOM check found 24 px return jump mid-audit, fix changed both READMEs, audit stale). Checks spending no audit attempt run in parallel.
- CI packages via `node extension/scripts/package.mjs --out artifacts/packages/codebook.vsix`, checks via `node extension/scripts/check-package.mjs artifacts/packages/codebook.vsix` (`package.yml`).
- Release commit: besides version files and CHANGELOG.md, one test line (expected version in `extension/scripts/tests/package.test.mjs`) and `extension/README.md` sentences `/gstack-ship` Step 14.5's docs audit adds or rewords for behaviors new entry names (nothing else in README; targeted reader on release head covers them); `/gstack-ship` Step 16 counts these as release metadata, not reviewed-tree change. Order: `/gstack-ship` Step 12 writes `VERSION` and CHANGELOG heading → `node extension/scripts/bump-version.mjs <VERSION>` writes three three-part places → Step 13 writes entry → `bump-version.mjs --check` exits 0 (`test:package` fails any commit whose five places disagree).
- Release commit route: `gstack-ship-release finish` reads `extension/package.json`'s version, `EXTENSION_VERSION` and package test's expected version as behavior (ship policy's stamp rules count only stamps of `VERSION`'s four-part width) → Step 16 by hand (Discussion 243):
  - `git diff <reviewed head> <release commit>` = those three-part strings, `VERSION`, CHANGELOG.md and audit-cited `extension/README.md` sentences only;
  - `gstack-ship-preflight --tests-only --base main --lane tests='pnpm --dir extension test'` on release head (writes full record receipt needs; Stage-1-only record refused `PREGATE_INCOMPLETE`);
  - exact-HEAD gate on release head (its suite and measured health = Step 16 lanes and release-head health run);
  - then Step 17;
  - remote `package.yml/package` obligation: PR opens first; its own `pull_request` run of `package.yml` at head clears it (`gstack-pregate clear --remote package.yml/package --run-url <run>`), never manual dispatch; then `receipt write --pr <n>`, `gstack-post pr-body`.

**Pre-gate:** `/gstack-ship` pre-gate = Stage 1 only: `gstack-pregate --stage preflight --allow-repo-commands`, secrets scan every time. Test lanes (Stage 2) = `pnpm --dir extension test` on final tree + required CI.
- Sole exception: Step 16 on release head runs tests-only preflight (record receipt needs), then exact-HEAD gate; both run suite, neither replaces other.
- Stage 1 also after every fix commit of review round and `/gstack-ship` fixing cycles, before next reader or native check (~2 s; fixer briefs say so): secrets finding renamed inside fixing cycle that introduced it, never at release step.

**Background work.**

- `node extension/scripts/watch-background.mjs` (from Claude Code's start directory, else `--project <it>`) lists this session's (`CLAUDE_CODE_SESSION_ID`) background tasks and subagents with last-output time; marks silent > 20 min, never marks finished/stopped subagents; shell's row stays marked after end (task notification authoritative).
- Review subagent silent 20 min → stop, redispatch on narrower scope.
- Subagent stopped by API safety filter → redispatch at once, same brief, fallback model.
- Waiting more than few minutes → tell owner what awaited and since when.

**Ship review limit.**

- Installed `/gstack-ship`: max three fixing cycles; no fourth, no counter reset after handoff, no round relabeled repair. Limit is `/gstack-ship`'s alone (one round is long; full convergence would stall delivery).
- Third cycle still has findings (`converged:false`) → feature and bug-fix cycles alike, per defect rule:
  - fix every last-round Critical/Major finding and cheap in-scope lower ones; Critical never merges open (one PR cannot close holds merge until fixed); answer rest Skip, named once in PR;
  - record only still-open Critical/Major defects in GitHub Issue (next cycle's tasks): defects of `/gstack-ship` rounds PR cannot close (e.g. Major finding whose fix/proof needs unknown root cause or native check); overrides no-carry for those only;
  - merge after required CI + exact-HEAD gate, reporting `converged:false` in PR.
- After third cycle's fixes: deliver with no further full read-only review; focused Codex check on the fix range replaces it (Critical fixed), then `/coderabbit-resolver` runs once `/gstack-ship` opens the PR.

**Ship-round fixes** (fixes inside `/gstack-ship`'s fixing cycles and after them).

- No new ownership or precedence rule for shared resource (Application pane, playback controller, debug session, view lease). Finding seeming to need one → conservative outcome: existing owner keeps resource, learner gets truthful notice or refusal. Redesign → later-candidate list or next cycle's plan, with Codex review before implementation.
- Fixer briefs for ship rounds say: "prefer report-and-keep over a new precedence rule".
- Outside voice marks finding High in path that behaved same before cycle → before fixing, record in cycle Issue whether fix changes who owns shared resource; if so, rule above applies.
- Two Major findings in a row in one function → stop patching: name findings' class in cycle Issue, change design so class cannot recur.
- Privacy-critical classification code fails closed by structure, not syntax heuristics: copy only scope-chain prefix ending at stopped function's own scopes, over-approximate names belonging to enclosing code, or use real parser.
- Finding about what browser draws → probe browser first (few lines: same nodes, `innerText` or measured box); probe output goes in commit message.
- QA build for native reruns installed only after review round preceding it has no open Critical.

**Skills** (read each installed SKILL.md at invocation; map guides, copies no workflow):

- Premise/final behavior → `/office-hours` or `/plan-ceo-review` (owner decision).
- Lasting API, MCP or integration change → `/plan-devex-review` (capability, error, lifecycle contract).
- Flow, layout, hierarchy, interaction → `/plan-design-review` (UX and state decisions).
- Architecture, concurrency, storage, meaningful code → `/plan-eng-review` after UX/API amendments (its review sections alone, without `/autoplan` chain); `/spec`'s own review (interrogation, Codex quality gate) stays for what it covers.
- Combined review on owner request → `/autoplan` (CEO → conditional Design → conditional DX → Eng).
- Unexplained failure → bounded experiment recorded in cycle Issue (question, separating observation, budget).
- Working browser/webview flow → test it yourself, no skill: run it, use it as a learner would, report what you saw, fix what fails.
- Implemented UI → `/design-review` (real visual and interaction evidence).
- Ready diff → `/review` (revision-bound findings, coverage limits).
- Releasable PR → `/gstack-ship` (actual commit, PR, checks), then `/coderabbit-resolver` on the opened PR.
- Merge/deploy → `/land-and-deploy` if available, else established extension delivery.
- Changed public behavior → `/document-release`.
- Pause/handoff → `/context-save`, then `/context-restore`, reconciled with repo and Issue.
- Ordinary coding = agent's work; docs-only changes need only applicable reviews; failed experiment may inform next cycle before release.
- Browser QA alone (Reader DOM included) proves no native behavior, e.g. pixels, DAP targeting, MCP integration, installed VSIX behavior; missing tool → report as missing coverage.

**Skills under the cycle rule** (each runs as installed):

- `/spec`: plans feature increment from PRODUCT_GOAL.md + gap audit, or writes bug-fix Issue from previous closing comment (one task + acceptance criterion per carried defect, nothing ranked or selected).
  - Cycle saving new observation fact (study field): AC + studyFormat unit test (pattern `extension/src/tests/studyFormat19.test.ts`) that replay reopened after window reload names and shows it.
- Plan reviews may change how carried defect fixed; never remove, merge away or defer one.
- `/review`, `/gstack-ship` review steps follow [Cycle rule](#cycle-rule)'s Delivery bullet; no automatic fixes of informational findings.
- `/gstack-ship`: commit coverage audit's tests; plan completion audit counts open bug-fix task NOT DONE and stops (no ship anyway, defer or drop); TODOS step writes no TODOS.md; fix documentation-audit blockers before commit.
- Test gap, deferral, non-blocking doc debt, skill follow-up: later candidates, no carried defects.

**Invocation.**

- Pass Issue, phase, bounded scope explicitly; PRODUCT_GOAL.md = destination, not permission to build everything.
- Retired G08/G09 never return via old prompt.
- Give design skills `## Design target` and PNG.
- Honor scope gates, passing no agent-chosen target off as user's; keep required reports; one approved recommendation authorizes no unrelated change.
- Shared-skill and Wiki-generation scope → `/plan-devex-review` + `/spec`'s review; discovery, loaded identity, runtime connection, AI-owned results = separate checks; Wiki works without runtime/debug MCP.

**CodeRabbit and OCR.**

- [.coderabbit.yaml](.coderabbit.yaml) = policy + exclusions: keep guidelines current (CodeRabbit reads PR branch's file).
- Required: OCR (picks files and rules, host reviews; each eligible file reviewed or skipped with reason; default exclusions reported apart; no independent external review), `/coderabbit-resolver` on the PR opened by `/gstack-ship` (above 300 files: OCR round by area instead, see [Chain](#delivery)), findings triage, CI.
- Review against implementation base; record completion, source cut, covered files, findings.
- Missing/private provider context = coverage limit.
- Every user-visible behavior CHANGELOG entry names needs sentence in packaged README (`extension/README.md`), as `.coderabbit.yaml`'s `CHANGELOG.md` instruction checks; fix changing user-visible behavior changes that README in same commit; fixers' briefs say so; fixer's report lists README clause it changed (or "none"), and integrator checks that list before commit lands.
  - Before final-range check (missing clause then fixed inside still-open fixing cycle, not after review bound): driving agent drafts new CHANGELOG entry; every sentence of it, carried-over ones included, has its README sentence, or is dropped when it states no change of this version. `/gstack-ship` Step 14.5 docs-audit brief cites README line per behavior entry names, else blocks: it confirms that check, finds nothing new.
- Claude Code CLI review: skipped; no native chat acceptance.

**States** (independent):

- Status: ready → planning → implementing → validating → closed, or blocked with condition + unblocking action (say why work moves back).
- Result: pending, demonstrated, falsified, inconclusive.
- Delivery: not-applicable, local-only, committed, PR-open, merged, packaged, published, installed-verified.

**Closure.** Name next cycle's kind; after clean bug-fix cycle, at most one candidate increment. Run integrated checks once capabilities depend on each other. Shipping task stays open until authorized gates finish.

**GitHub.**

- [laststance/codebook](https://github.com/laststance/codebook) public: everything pushed (Issues, PRs) world-readable, security defect before fix too.
- Goal Issue [#1](https://github.com/laststance/codebook/issues/1) stays open until full acceptance + owner approval.
- Use `goal` and `cycle` labels; link PRs and evidence; choose Issues from evidence, never speculative roadmap or planning tool's need; closed Issue alone proves nothing.
- Close cycle Issue only for demonstrated or falsified outcome with complete delivery (inconclusive investigation may stop with outcome open).
- GitHub unreachable → keep Issue edit pending.
- Tracking authorized; production deployment, publication, recurring automations need user's authorization.

## Standing directions

No decision log; delivery chain and ship limit: [Delivery](#delivery).

- **Fallow scores application code only:** `extension/src` without `src/tests`, plus `extension/skills`; tests and `extension/scripts` excluded ([checks](#commands-and-checks)).
- **Everything for the product:** all resources to fastest, highest-quality build of PRODUCT_GOAL.md's application.
  - Skip rule, convention or skill step plainly adding nothing to product instead of following by habit.
  - Docs unrelated to application ride on current work branch: no separate PR, no wait on CI with obvious result.
  - Still forbidden: spending money without owner's permission; anything illegal. Irreversible steps under **Never without the owner** still wait for owner.
- **Every agent rule in AGENTS.md:** every agent rule and procedure lives in this file. Never create `docs/` folder or another rule or procedure document, even when review suggests one. Assets like approved PNG live in `assets/`.
- **Process feedback:** development-flow step wasting much time, or step rules lack for completing product, once noticed → post in repo's [GitHub Discussions](https://github.com/laststance/codebook/discussions) (category Ideas): observation, evidence, cost, proposal. Public: no private paths or secrets. Current cycle continues meanwhile.
- **The owner cannot answer:** every decision point → recommended option, named in Issue's Owner decisions. Owner-directed pause → stop at once; only owner's explicit message lifts it. Conditional pause ("when X is done, stop") not immediate.
- **Dedicated Windows development machine:** setup and repair (IME settings, QA reinstall/reset, needed data removal) need no new permission. Spend time on live explanation, save, synchronized replay. Remedy truly needing owner → research it, finish independent preparation, give concrete verified steps. Outcomes and gates still govern.
- **Never without the owner:** buying credits, subscription or billing changes, new or changed credentials, permanent deletion, security settings, repository visibility.
  - Signing in with owner's existing sessions to what work needs = agent's job, no asking. Work runs signed in to owner's account; "can't sign in" never skips a step. QA VM's Claude Code extension: agent opens its sign-in URL in owner's Mac Chrome, approves, pastes code into VM itself.
  - Preserve owner's and others' edits, profiles, extensions, skills, settings, tabs, drafts, learning, target source, credentials.
- **Varied questions; learning fits the question:** learners study many processes in many codebases.
  - Trials, evaluations, examples ask natural questions about different code paths and processes of target, varied across rounds and hosts; never one fixed prompt (cart, login or invoice example) round after round.
  - v9 PNG fixes screen hierarchy and interactions, not learning content: summaries, sequence diagrams, explanations generated per question as clear, graphical learning resources from what actually ran.
  - Never shape skill, generation, help examples or acceptance to reproduce image's sample flow, participants or text.
- **Who operates a native check:** driving agent itself, always: subagent doesn't know PRODUCT_GOAL.md. Only while two QA VMs run does briefed subagent operate second VM, driving agent first ([Native QA](#native-qa)); never both VMs by subagents. Driving agent owns expectations, evidence review and completion claims; implementation may run in subagents.
- **Trial coordination:** dedicated VS Code and isolated-profile Cursor trials need no screen-time slot; on Mac they run in [macOS Space](#native-qa), never on owner's desktop. Ask only when real interference with owner's work blocks trial (possible focus change isn't that). Report recording truly needing exclusive foreground.
- **Hosts:** development on Mac or Windows machine with WSL2; owner moves it back to Mac when free. Target systems: [Product constraints](PRODUCT_GOAL.md#product-constraints).
  - Mac: macOS native checks and OBS recordings run in Cua Space `local:codebook-qa` (macOS VM) so owner keeps using Mac ([Native QA](#native-qa)); Mac's own desktop only when owner directs, with its procedures (protected Mac settings hashes, Computer Use grants).
  - `/Users/ryotamurakami` paths = Mac.
  - Native check on another host freezes own procedure and identities in Issue, reports what it couldn't run.
  - Evidence depending on Mac's private `artifacts/`, Space, QA profiles or local branches never carries over by assumption.
- **Final acceptance:** twenty-five fixed projects in two ordered stages per [protocol](PRODUCT_GOAL.md#final-acceptance-protocol): Stage 1, then one independent junior-developer Stage 2 evaluator per project, one more per sample host and one for Swift and Bash, each PASS with confidence ≥9/10, no consecutive-pass counter; ten-reviewer, random-pool, consecutive-pass gates retired. Completion also needs owner acceptance.

## Authority and completion

- PRODUCT_GOAL.md owns outcomes, its contracts the details, its [Design target](PRODUCT_GOAL.md#design-target) the visual target; cycle Issue = gaps, cycle decisions, plan, next action; PR = results. Later explicit owner direction wins.
- Write owner rule as rule itself into required read it governs.
- PRODUCT_GOAL.md changes only on explicit owner direction, with evidence and concrete alternative; then raise goal version, say why. Route within goal = agent's.
- Keep all active goals while selecting one increment. Change accepted behavior only on explicit owner direction. Routine choices in authorized phase need no repeated permission; open gap doesn't authorize leaving it.
- Keep evidence apart per host (VS Code, Cursor, independent browser) and per OS (macOS, Windows, Ubuntu): one verifies no other. Keep runtime and library coverage and stage order.
- Complete authorized cycle, update Issue, recommend one next action; go further only within owner authorization. These instructions create no background jobs, separate tasks or automations.
- Changed UI needs mapped evidence + current image comparison before review-complete.
- Keep distinct, report apart: implementation, live validation, review, CI, merge, packaging, publication, installed verification, owner acceptance. Missing required check blocks completion claim; unperformed work stays unverified.
- Recordings and sensitive runtime data stay in ignored or other durable private storage, out of public changes; link sanitized evidence (manifests) by stable location, hash, source identity. Before handoff or checkout deletion, make required evidence reachable, update location and hash; missing artifact voids its proof until revalidated.

## Development target

- Until final acceptance starts, actual-editor trials use `nextjs-dashboard` (same repo and revision): Mac **`/Users/ryotamurakami/repository/nextjs-dashboard`**; its macOS Space **`/Users/lume/repository/nextjs-dashboard`**; Windows host **`/home/murakami/laststance/nextjs-dashboard`**.
- Exception: Node server execution form, which `nextjs-dashboard` lacks, trialled on pinned clone of P08 `laststance/switch-time` in Space (`/Users/lume/qa/c57/switch-time`, revision recorded in cycle Issue), with documented local stack.
- Exception (Cycle 0073 decision D2, Issue #188; owner may revoke): Pages Router server-side forms (`getServerSideProps`, `getStaticProps`), which `nextjs-dashboard` lacks, trialled on pinned clone of P02 `TanStack/query`'s `examples/react/nextjs` in Space (`/Users/lume/qa/c73/tanstack-query`, revision recorded in cycle Issue).
- Exception (Cycle 0077 decision D2, Issue #200; owner may revoke): Vite app below repository root, which `nextjs-dashboard` lacks, trialled on same pinned P02 clone's Vite Examples (`examples/react/*`, workspace packages they import built).
- Exception (Cycle 0080 decision D2, Issue #208; owner may revoke): App Router app below repository root importing workspace library, which `nextjs-dashboard` lacks, trialled on same pinned P02 clone's `examples/react/nextjs-app-optimistic-updates`.
- Exception (Cycle 0081 decision D2, Issue #210; owner may revoke): App Router server component prefetching from workspace library, which `nextjs-dashboard` lacks, trialled on same pinned P02 clone's `examples/react/nextjs-app-prefetching`.
- Exception (Cycle 0083 decision D2, Issue #217; owner may revoke): Create React App app below repository root (react-scripts 5), which `nextjs-dashboard` lacks, trialled on pinned clone of P03 `reduxjs/redux`'s `examples/counter` in Space (`/Users/lume/qa/c83/redux`, revision recorded in cycle Issue).
- Exception (Cycle 0084 decision D2, Issue #220; owner may revoke): Node script run once (no port), which `nextjs-dashboard` lacks runnable (`db:seed` needs uninstalled `tsx`), trialled on pinned clone of P05 `reduxjs/redux-toolkit`'s `examples/publish-ci/node` in Space (`/Users/lume/qa/c84/redux-toolkit`, revision recorded in cycle Issue).
- Exception (Cycle 0086 decision D2, Issue #224; owner may revoke): App Router app whose library code runs only at module evaluation, which `nextjs-dashboard` lacks, trialled on pinned clone of P04 `reduxjs/react-redux`'s `examples/publish-ci/rr-rsc-context` in Space (`/Users/lume/qa/c86/react-redux`, revision recorded in cycle Issue).
- Exception (Cycle 0087 decision D2, Issue #226; owner may revoke): App Router route handlers (`app/**/route.ts`), which `nextjs-dashboard` lacks, trialled on same pinned P02 clone's `examples/react/nextjs-app-optimistic-updates`.
- Exception (Cycle 0088 decision D2, Issue #228; owner may revoke): Pages API routes (`pages/api/**`), which `nextjs-dashboard` lacks, trialled on same pinned P02 clone's Pages Router Examples with `src/pages/api` (`auto-refetching-nextjs-pages-router`, `pagination-nextjs-pages-router`, `load-more-infinite-scroll-nextjs-pages-router`, `infinite-query-with-max-pages-nextjs-pages-router`).
- Exception (Cycle 0089 decision D2, Issue #230; owner may revoke): Expo web app served by Metro, which `nextjs-dashboard` lacks, trialled on same pinned P08 clone's `apps/app` (`/Users/lume/qa/c57/switch-time`, revision recorded in cycle Issue).
- Exception (Cycle 0092 decision D2, Issue #237; owner may revoke): WXT-bundled Chrome extension, which `nextjs-dashboard` lacks, trialled on same pinned P07 clone's `browser-extension` (`/Users/lume/qa/c67/P07-nsx`, revision recorded in cycle Issue).
- Exception (owner may revoke): library Vite Example run on the checked-out library (pack route), which `nextjs-dashboard` lacks, trialled on same pinned P05 clone's `examples/publish-ci/vite` (`/Users/lume/qa/c84/redux-toolkit`, revision recorded in cycle Issue).
- Exception (owner may revoke): library react-scripts Example run on the checked-out library (pack route), which `nextjs-dashboard` lacks, trialled on same pinned P03 clone's `examples/counter` (`/Users/lume/qa/c83/redux`, revision recorded in cycle Issue).
- Exception (owner may revoke): library Next Example run on the checked-out library (pack route), which `nextjs-dashboard` lacks, trialled on same pinned P04 clone's `examples/publish-ci/rr-rsc-context` (`/Users/lume/qa/c86/react-redux`, revision recorded in cycle Issue).
- Exception (owner may revoke): Expo web app run together with its own Node API server (`apiServer`), which `nextjs-dashboard` lacks, trialled on same pinned P08 clone's `apps/app` with `apps/api` (`/Users/lume/qa/c57/switch-time`, revision recorded in cycle Issue).
- Exception (Cycle 0100 decision D2, Issue #261; owner may revoke): Vite app run together with its own Express API server through dev-server proxy (`apiServer` with `proxyPaths`), which `nextjs-dashboard` lacks, trialled on pinned P07 clone's root app with `server/` (`/Users/lume/qa/c67/P07-nsx`, revision recorded in cycle Issue).
- Exception (Cycle 0104 decision D2, Issue #269; owner may revoke): react-scripts 4 Example, which `nextjs-dashboard` lacks, trialled on same pinned P03 clone's `examples/todos` (`/Users/lume/qa/c83/redux`, revision recorded in cycle Issue).
- Exception (Cycle 0105 decision D2, Issue #272; owner may revoke): plain HTML Example importing its library from CDN, which `nextjs-dashboard` lacks, trialled on same pinned P03 clone's `examples/counter-vanilla` (`/Users/lume/qa/c83/redux`, revision recorded in cycle Issue).
- Exception (Cycle 0114 decision D2, Issue #292; owner may revoke): LLM Wiki generation and update at scale of largest required project, which `nextjs-dashboard` lacks (51 code files), trialled on owned clones of pinned P02 `TanStack/query` in Space (`/Users/lume/qa/c114/tq-vscode`, `/Users/lume/qa/c114/tq-cursor`; Cycle 0119, Issue #306: `/Users/lume/qa/c119/tq-vscode`, `/Users/lume/qa/c119/tq-cursor`; revision recorded in cycle Issue).
- Exception (Cycle 0116 decision D2, Issue #298; owner may revoke): LLM Wiki generation and update of one repository with several runtimes (web UI, Node server and Chrome extension), which `nextjs-dashboard` lacks, trialled on owned clones of pinned P07 `laststance/nsx` in Space (`/Users/lume/qa/c116/nsx-vscode`, `/Users/lume/qa/c116/nsx-cursor`, revision recorded in cycle Issue).
- Exception (Cycle 0118 decision D2, Issue #304; owner may revoke): LLM Wiki generation and update of workspace of apps and shared package they both import (Expo app and Hono API), which `nextjs-dashboard` lacks, trialled on owned clones of pinned P08 `laststance/switch-time` in Space (`/Users/lume/qa/c118/st-vscode`, `/Users/lume/qa/c118/st-cursor`, revision recorded in cycle Issue).
- Exception (Cycle 0120 decision D2, Issue #308; owner may revoke): LLM Wiki generation and update of library whose one main package holds several subsystems, with satellite packages, documentation code, tracked environment files and linked folders around it, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P05 `reduxjs/redux-toolkit` in Space (`/Users/lume/qa/c120/rtk-vscode`, `/Users/lume/qa/c120/rtk-cursor`, revision recorded in cycle Issue).
- Exception (Cycle 0121 decision D2, Issue #311; owner may revoke): LLM Wiki generation and update of library at repository root whose examples use published versions of it (one from CDN), with documentation site written as code beside it, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P03 `reduxjs/redux` in Space (`/Users/lume/qa/c121/redux-vscode`, `/Users/lume/qa/c121/redux-cursor`; run 2: `/Users/lume/qa/c121/redux-vscode-2`, `/Users/lume/qa/c121/redux-cursor-2`; run 3: `/Users/lume/qa/c121/redux-vscode-3`, `/Users/lume/qa/c121/redux-cursor-3`; revision recorded in cycle Issue).
- Exception (Cycle 0123 decision D2, Issue #316; owner may revoke): LLM Wiki generation and update of repository below renderer's 12-file depth threshold whose code sits in few long files (7 code files, 4,424 lines), which `nextjs-dashboard` (51 code files) lacks, trialled on owned clones of pinned P06 `laststance/bookmark-xp-explorer` in Space (`/Users/lume/qa/c123/bxe-vscode`, `/Users/lume/qa/c123/bxe-cursor`; run 2: `/Users/lume/qa/c123/bxe-vscode-2`, `/Users/lume/qa/c123/bxe-cursor-2`; run 3: `/Users/lume/qa/c123/bxe-vscode-3`, `/Users/lume/qa/c123/bxe-cursor-3`; revision recorded in cycle Issue).
- Exception (Cycle 0126 decision D2, Issue #322; owner may revoke): LLM Wiki generation and update of React binding library whose code centers on one long file, with type-level tests and Server Components entry, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P04 `reduxjs/react-redux` in Space (`/Users/lume/qa/c126/rr-vscode`, `/Users/lume/qa/c126/rr-cursor`; reruns `-2`; revision recorded in cycle Issue).
- Exception (Cycle 0127 decision D2, Issue #323; owner may revoke): library tests that run in Vitest's node environment from repository root's config, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P03 `reduxjs/redux` in Space (`/Users/lume/qa/c127/redux-vscode`, `/Users/lume/qa/c127/redux-cursor`; reruns `-2`; revision recorded in cycle Issue).
- Exception (Cycle 0128 decision D2, Issue #325; owner may revoke): library tests of workspace package that run in Vitest 5 under jsdom, and library's Next Example whose library is workspace package run on checked-out library (pack route), which `nextjs-dashboard` lacks, trialled on owned clones of pinned P05 `reduxjs/redux-toolkit` in Space (`/Users/lume/qa/c128/rtk-vscode`, `/Users/lume/qa/c128/rtk-cursor`; reruns `-2`; revision recorded in cycle Issue).
- Exception (Cycle 0130 decision D2, Issue #328; owner may revoke): library's Next Example whose library is workspace package, run on checked-out library (pack route) with operation in VS Code, and library tests that run in Vitest 4 under jsdom from repository root's config, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P05 `reduxjs/redux-toolkit` (`/Users/lume/qa/c130/rtk-vscode`) and P04 `reduxjs/react-redux` (`/Users/lume/qa/c130/rr-cursor`) in Space (reruns `-2`; revisions recorded in cycle Issue).
- Exception (Cycle 0131 decision D2, Issue #329; owner may revoke): library tests of workspace package that run in Vitest 5 under jsdom with coverage on in Cursor, and library tests that run in Vitest 4 under jsdom from repository root's config saved and replayed in VS Code, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P02 `TanStack/query` (`/Users/lume/qa/c131/tq-cursor`) and P04 `reduxjs/react-redux` (`/Users/lume/qa/c131/rr-vscode`) in Space (reruns `-2`; revisions recorded in cycle Issue).
- Exception (Cycle 0132 decision D2, Issue #330; owner may revoke): popup of WXT-built Chrome extension whose manifest grants private-network host, run in VS Code and Cursor with its server stopped, which `nextjs-dashboard` lacks, trialled on owned clones of pinned P07 `laststance/nsx` (`/Users/lume/qa/c132/nsx-vscode`, `/Users/lume/qa/c132/nsx-cursor`) in Space (reruns `-2`; revision recorded in cycle Issue).
- Exception (Cycle 0152 decision D2, Issue #379; owner may revoke): web server that runs on Bun, which `nextjs-dashboard` lacks, trialled on project made with `bun create elysia app` (P11's creation command) plus two-stop route, in Space (`/Users/lume/qa/c152/elysia-app`; Bun version, generated-file hashes and route commit recorded in cycle Issue).
- Exception (Cycle 0156 decision O3, Issue #392; owner may revoke): library tests that run on Bun's test runner (`bun test`), which `nextjs-dashboard` lacks, trialled on pinned clone of P10 `elysiajs/elysia` in Space (`/Users/lume/qa/c156/elysia`, revision recorded in cycle Issue).
- Exception (Cycle 0176 decision, Issue #443; owner may revoke): Rust crate tests (Cargo workspace, `cargo test`), which `nextjs-dashboard` lacks, trialled on pinned clone of P20 `fallow-rs/fallow` in Space (`/Users/lume/qa/c176/fallow`, same path in `local:codebook-qa` and `local:codebook-qa-2`; revision recorded in cycle Issue).
- Never easier repo, never extra acceptance target. Recheck revision, settings, dirty state; tell owner before occupying desktop; record unsupported behavior and missing setup. Docs-only work needs no native launch.
- All development results, exceptions included, = development evidence only: no final-acceptance credit, no final row filled; fixture results likewise. Final acceptance freezes own targets and candidate; Stage 1 starts only when prerequisites hold.
- Use real opened repos; isolated inputs verify mechanisms only, never as bundled demos or practical trials. Retired local trial resources removed; old records in Git = no current proof.
- Development chats: VS Code = Copilot Chat, model **MAI Code 2** at effort **high** (owner 2026-12-18, replacing GPT-6.1 Terra); Cursor = Agent, model **Grok 4.6 high** with **Fast off** (owner 2026-11-07; each new Agent chat defaults to Grok 4.7 with Fast on, and picking 4.6 turns Fast on again: switch model, then turn Fast off, and check label reads `Grok 4.6 High`); Devin Desktop = Devin Local, model **SWE-2 Max** (owner 2026-12-18, replacing SWE-2; check label reads `SWE-2 Max`; never Flash model); Antigravity = Agent panel of its editor, model **Gemini Hydrogen** (owner 2026-12-02); Claude Code extension in VS Code = its chat panel, model **Sonnet 5.6** at effort **low** (owner 2026-12-24, replacing Sonnet 5.5); after observed credit exhaustion: VS Code = installed **Claude Code extension**, model **Sonnet 5.6** (owner 2026-12-24), Cursor = installed **Codex Extension**.
  - Claude Code extension trial in VS Code: close Copilot Chat, put Claude Code extension's panel in its place (where Copilot Chat sat), as its real users do; check placement before sending question, record it as trial identity.
  - Model missing from picker → that host's trial NOT RUN, picker list recorded.
  - Record actual chat and fallback reason; buy no credits; never label fallback evidence Copilot.
  - QA profiles run chat tools with full access (owner 2026-11-03), so no trial spends steps on per-tool approval clicks: VS Code QA profile `chat.permissions.default: "autoApprove"` (Allow all); Cursor Settings → Agents → Run Mode **Run Everything (Unsandboxed)**. Check before each trial; record it as trial identity. Cursor's theme is **Cursor Dark** (`window.autoDetectColorScheme: false`; owner preference).
  - Final acceptance has own standard-chat rules. Historical Claude extension observations keep identities.

## Commands and checks

- Node per `.node-version` (mirrored in `extension/.node-version`: version manager's shim reads nearest package's `engines` there), pnpm per extension's `packageManager`, Bun per `.bun-version`.
  - `pnpm install` doesn't provide Bun: install that version, e.g. `curl -fsSL https://bun.com/install | bash -s "bun-v$(cat .bun-version)"`, else commit hook and format check fail.
  - Put that Node's own `bin` first in `PATH`; run from repo root.

Delivery commands (`--help` prints usage, exit codes, `E_…` codes; refusal's first line = code, last line `Fix:`):

| Command | When |
| --- | --- |
| `node extension/scripts/bump-version.mjs <v>` / `--check` | release commit, after `/gstack-ship` Step 12 |
| `node extension/scripts/qa-build.mjs` (`--status`) | on clean commit whose VSIX native check installs |
| `node extension/scripts/native-precheck.mjs` (`--json`) | before each native step in Space; exit 3 reports current condition to resolve. Use `--experiment` for recorded local overlap |
| `node extension/scripts/post-trial-evidence.mjs <run-log.md> --manifest artifacts/<cycle>/<host>-<run>` | after native check |
| `node extension/scripts/merge-pr.mjs <n>` (`--dry-run`) | merge, after CI and exact-HEAD gate |
| `node extension/scripts/rotate-artifacts.mjs --current <N>` (plan) / `--apply` / `--restore <folder>` / `--init` | after cycle time report, before Issue closes |

Formatting: `pnpm --dir extension format` / `format:check` and lint-staged hook run `bun fmt` (Bun of `.bun-version` on `PATH`, installed by `format.yml`, checked by gate; reads `.prettierrc.json` and `.prettierignore`; gives Prettier 3.9.8 result on this tree). Never format README with it: hand-edit README sentences.

**Gate and focused runs.**

- Exact-HEAD gate: `pnpm --dir extension gate` = sixteen delivery checks in order (static checks incl. import-cycle check, build, five Reader DOM checks, package tests, measured health, compaction-hook test), one log each under `artifacts/gate/<HEAD>`; suite runs once, in measured health (its c8 run = suite verdict, counts printed as `15-health suite: …`); refuses Node, pnpm or Bun off pins and checkout with changes; exits 0 only when every check passed on unmoved HEAD.
- `pnpm --dir extension test` = build + Node's isolated runner (files parallel, tests in file serial; never same-process concurrency globally: workspace cases mock shared prototypes and timers). `pnpm --dir extension test:package` = package tests.
- CI failures: `node extension/scripts/ci-failures.mjs <PR>` (or `--run <id>`) prints each failed job's failing tests + first error line, also mid-run.
- Test file ≤ 60 s recorded (`extension/test-timings.json`; full run ends no earlier than slowest file): longer → split by topic into `<base><Topic>.test.ts`, test statements moved unchanged, fixtures several partitions share in one `tests/utils/<base>Harness.ts`, then `test:shard --record`.
- Load-sensitive test (fails only under load: gate's `15-health`, CI, neighbour's workload): reproduce with `node extension/scripts/stress-tests.mjs --runs <n> --concurrency <c> [--name <pattern>] [--timeout <s>] [--failures <empty dir>] <dist test files>`; fix cause, in order: product awaits work it started → test awaits that promise → test holds racing step or waits on state (`waitUntil`, reader's `stopOwnTimer()`). Never widen production deadline, never rerun away; not reproduced in 200 runs and no cause found by reading → later candidate.
  - Failure only CI shows, not reproduced by local stress run: before it becomes later candidate, run it under `.github/workflows/stress-ci.yml` (push to `stress/**` branch, inputs from `stress-ci.json` committed there): 200 runs per mode, plain and c8.
  - Experiment's own commit (with `stress-ci.json`) goes on top of commit under test, never as PR's head: `merge-pr.mjs` counts every workflow run of head commit.
  - Download cited artifacts into `artifacts/<cycle>/` with SHA-256 before their 7-day expiry.
- Focused replay/workspace work: `pnpm --dir extension build` once, then `node --test --test-timeout=60000 extension/dist/tests/studyWorkspace*.test.js extension/dist/tests/playbackController.test.js` (every partition; `studyWorkspace.test.js` alone is one); reuse current build. Every direct `node --test` call MUST pass a positive `--test-timeout` (`extension/scripts/guard-node-test-timeout.mjs` enforces this as a `PreToolUse` hook in `.agents/hooks.json` and `.claude/settings.json`; `package.json` uses `180000` for plain `test`, `240000` for `test:package`, and `300000` for c8 `test:coverage` / `checkHealth.mjs` to cover 1 MB HTML parser tests under V8 coverage).
- `studyWorkspaceHarness.ts` = fixtures only; each harness makes own temp repo. Related race steps in one test; await each observable result before next action. Keep real timeouts, production deadlines, assertions.

**Order and isolation.**

- Build before any `extension/dist` reader; context-hook test needs no `dist`.
- Package regressions (≤ 4 isolated processes; one package producer per checkout) start after every extension test process or shard ends: they rebuild `dist` (live readers fail with missing modules; separate checkout isolates, another VSIX path doesn't).
- `pnpm health` runs alone. Test timing earns no native credit.
- Checkout untouched while package tests or `health` run.
- Every `package.test.mjs` test failing with one sentence ("The checkout changed during compilation…"/"…packaging", "Package command failed: pnpm (<code>)", "Package command exceeded its time limit." after 3 min) → read first failure; no package defect; rerun on stable checkout.

**Local shards.** Split whole files (one big file gains nothing): after build, `node --test --test-timeout=60000 --test-concurrency=4 --test-shard=1/4 extension/dist/tests/*.test.js` for all four indices, one file set and source, every exit 0; read-only shards may share build. Each shard own concurrency (4 × 4 = 16 processes): no unrestricted shards. Single runner stays default; measure before adding workers or CI jobs; keep Node's file isolation.

**CI Test shards.** `pnpm --dir extension test:shard --shard 3/14 --lanes 2`; `--list` prints plan.

- Each file runs once; new partition needs no workflow change. Job's test step ≈ 2–4 min, whole job ≈ 3–5 min (14 shards × 2 lanes); GitHub's shown time includes runner wait repo can't shorten.
- Test job (`test.yml`) restores `extension/node_modules` cache, calls `node` directly (no `pnpm install --frozen-lockfile`); cache miss → shared `prepare` action.
- `extension/test-timings.json` records every file + every test of file slower than 8 s. Unknown tests still run once; later-added test runs in its file's complement part until timings re-recorded.
- Change Test job's `matrix.shard` (`.github/workflows/test.yml`) and both `after_n_builds` (`codecov.yml`) together; `split-files` job's own four shards upload no coverage.
- Job slower than usual: compare planned vs measured seconds in log (`▶ … (planned … s)`); re-record drifted timings (`test:shard --record`, on its machine's scale) or add shard. Org runs 20 jobs at once; new shard/job uses that margin.
- Failed Codecov upload never fails job (`continue-on-error: true`); prints warning `Coverage upload failed` (pinned by `workflowPins.test.mjs`).
- Split files run with `--test-force-exit` by top-level test name (errors after part's last test unreported there). Whole-file runs, local run and `split-files` job (4 shards after `main` push whose shards passed: `test-shard.mjs --whole-split-files --shard <i>/<n>`, n = `strategy.job-total`, each split file whole in one shard, Node's default exit) still report them → register tests synchronously; no subtest/suite member named like recorded top-level test, no recorded name with line break (each breaks split); else leave file unsplit.
- Silence: call printing nothing for 120 s (`--silence-seconds`) has whole process tree ended (SIGTERM, SIGKILL after 5 s; `taskkill /T /F` on Windows) and named, shard fails whatever exit code. Pre-gate runner (`run-pregate-tests.mjs`) does same, gives run holding `package.test.mjs` 180 s extra unless `--silence-seconds` given (that test's build logs progress every 30 s), ends build's tree after 300 s (`--build-seconds`). SIGINT/SIGTERM/SIGHUP to either runner ends every live child's tree (exit 128 + signal: 130/143/129). Limits: `--shard` total and `--lanes` ≤ 1,000; last 4,000,000 characters of call's output kept; `--record` stops at silence limit + 5 s (max 2,147,483.647 s). `FORCE_COLOR` stripped, option and timings-file refusals name way out, `main` push keeps its Test run; details in headers and docstrings of `extension/scripts/test-shard.mjs`, `extension/scripts/run-pregate-tests.mjs`, `extension/scripts/utils/` and `concurrency` comment of `.github/workflows/test.yml`.
- Package-workflow VSIX ≠ Test jobs passed: that workflow runs no product suite, only compaction hook test, compiler build, `build:fast --check` emit comparison, `test:package` and VSIX. `build:fast` needs `isolatedModules`.

**Windows job** (`storage-locks-windows.yml`).

- One test file at a time (`--test-concurrency=1`; product bounds PowerShell process-start reads at 3 s); new test of kind job runs joins its run command, path filter and `workflowPins.test.mjs` pin (script tests as `scripts/<name>`).
- Path filter omits `extension/src/constants.ts` and `extension/src/runtimeSupport/constants.ts` on purpose; weekly run (Mondays 05:17 UTC, default branch) and manual runs cover them.

**Reader DOM** (`reader-dom.yml`).

- Five checks: `study-bootstrap-qa.mjs`, `wiki-reader-dom-qa.mjs` (Wiki reader rail with end sentences, 640–1200 px; at 960 × 600 they fit rail ≤ 45vh), `study-reading-pose-qa.mjs`, `understanding-focus-qa.mjs`, `repository-return-qa.mjs`. Each `extension/scripts/*-qa.mjs` runs in workflow or listed retired in `workflowPins.test.mjs`.
- Setup once per checkout or worktree, before gate (its five Reader DOM checks) or Reader DOM check runs there (`npm ci` again after lockfile changes): `(cd .github/reader-dom && npm ci --ignore-scripts)` (pins `playwright-cli` 0.1.24); `export PATH="$PWD/.github/reader-dom/node_modules/.bin:$PATH"`; `playwright-cli install-browser ffmpeg`; installed Chrome (or `PLAYWRIGHT_MCP_EXECUTABLE_PATH`).
- Run `node extension/scripts/<check>-qa.mjs verify <folder>` after build, one folder per concurrent run. Check passes flow to browser CLI as file (arguments > 131,072 bytes fail with `spawn E2BIG`).
- New case: uses only `page`, `options` and own definitions (no import; `page.evaluate` takes values as arguments); writes revisions as `revisionAt(n)` (Saved studies: `savedRevision`); fails first under `red <folder>` (all five checks take it).

**Fallow.**

- **Lower the scores actively**, any cycle. Finding behaviour-neutral refactor can remove = refactored: tests unchanged and green, native path rechecked when natively verified. Fixed findings then dropped from baseline. Prefer hotspots and targets `fallow health --hotspots --targets` ranks, and `fallow fix --dry-run` for dead code.
- `pnpm --dir extension dupes` / `dead-code` fail on clones or dead code beyond `fallow-dupes-baseline.json` / `fallow-dead-code-baseline.json` (`dupes` runs `fallow duplication`). `.fallowrc.json` also keeps excluded tests and scripts as entry points (`ignoreFindings`), so code they call counts as used.
- `pnpm --dir extension health` (`scripts/checkHealth.mjs`, 20-min job; header: exit codes, options `--format json` + sharded form below, never writes baseline) scores health with this run's coverage against `fallow-health-measured-baseline.json` (cyclomatic 20, cognitive 15, CRAP 25). Exit 2 = refused/no verdict (e.g. pins differing from `fallow-health-reference.json`, runner option in `NODE_OPTIONS`).
  - Baselines = current codebase at retake, not one fixed old revision: fix findings above committed baseline in source.
  - Both baselines hold no CRAP entry: function at CRAP 25 or above fails, in old code too (owner, 2026-12-26). Never save one into them.
  - Changing pinned producer or one of three settings → retake on current code in separate worktree with new pins, record revision and hashes in reference (`health.test.mjs` pins it), state in PR.
  - Moving baselined functions to another file → re-key `fallow-health-baseline.json` and retake measured baseline as **exact transfer**: findings compared as (name, severity, cyclomatic, cognitive, CRAP) multisets before/after, only path and line may differ; any difference is fixed in source, never absorbed.
  - Never rename callback or add test only to move its static estimate.
  - Sharded form (CI): `health --shard i/N --out <dir>` runs share of whole test files (balanced by `test-timings.json`) with `NODE_V8_COVERAGE`, writes renamed dumps + `manifest.json`; `health --merge <dir> [--compare <coverage-final.json>]` builds, refuses unless manifests, exit codes, identity (Node, c8, `.c8rc.json`, `dist`/source hashes, checkout path), every planned file once and every dump (parses, matches SHA-256) check out, then one `c8 report --all` + same Fallow scoring. CI runs only this form (D16: one CI run gave single and merged runs same Fallow report; two single runs already differ in branch maps, so coverage maps of independent runs never compare equal). `--compare <map>` (with `--keep-coverage` of single run) stays diagnostic: identical or covered-or-not equal, else exit 2 naming first difference. Local `pnpm health` stays single run.
  - Run measured health on integrated tree after review-round fixes and before `/gstack-ship`, then again on release head after version change. For concurrent Mac native QA, follow recorded workload experiment in [Native QA](#native-qa).
- `pnpm --dir extension health:static` (~2 s; in `check` after `lint`, before tests): cyclomatic/cognitive limits of `pnpm health` without coverage, per function (`--baseline-mode identity`), against `fallow-health-baseline.json`. CRAP needs coverage → stays with `pnpm health`.
  - Fixers run it after every change, before full gate.
  - Fix new findings in source; re-save baseline (`fallow health --complexity --max-crap 1000000000 --baseline-mode identity --save-baseline fallow-health-baseline.json`) only to drop fixed findings, never to absorb one. `--skip-rules high-crap-score` doesn't replace that limit: estimated CRAP then still raises finding's tier, and baselined function may grow unseen.
- `pnpm --dir extension architecture` (~1 s; own CI job): `fallow-architecture-baseline.json` holds no cycle, so new import cycle fails.
- **Every free local Fallow analysis runs in CI.**
  - Today also `audit`, `flags`, `security`, `project suppressions`, `audit --decisions` and `mutation`. Not `similar-code`: needs `fallow-similar-code` package and 324 MB model per run, run time unmeasured.
  - Command Fallow update adds gets CI step in that cycle's dependency step.
  - Deterministic pass/fail results gate, against baseline where command has one.
  - Candidate or discovery output (`security --candidates`, `flags`, `project suppressions`, `audit --decisions`) goes to job summary without gating.
  - `mutation` checks tests fail without code they test, which delegated fixer may skip. Own job, pull requests only, whole job ≤ 10 min: `pnpm --dir extension mutation` (`scripts/run-mutation.mjs`; header: steps, options, exit codes) tries up to 250 mutants, best rank first, one per changed line of `src` and `skills`, on ≤ 5 nearest fast tests per changed file; tests starting Chrome, debuggers, compilers or servers left out (`scripts/utils/chooseMutationTests.mjs`). Gates with `--min-score 55` when every chosen mutant ran and ≥ 50 counted, time-outs left out; time ran out = report only; nothing measured (every chosen test fails without mutant, none chosen, no mutant decided in time) = exit 2. Surviving mutant raises test that only walks branch into one failing on real bug in real application state; when that state hard to reach, function too complex: simplify (lower scores, above).
  - Prefer `parallel:` steps in one job over new jobs: 20 concurrent jobs on Free plan.
  - Fallow Cloud runtime coverage stays out: paid.

## Native QA

- Native checks part of `/gstack-ship`, not own phase: VS Code and Cursor checks cycle owes run as `/gstack-ship` Step 9.2.1's required plan checks (QA step), beside smoke probes.
- Build and evidence: build VSIX with `qa-build.mjs` from clean commit `/gstack-ship` reviews, install in each host; build gets no own review. Critical/Major finding of check fixed in that `/gstack-ship` pass (new commit, new build, check repeated). Post each run's log with `post-trial-evidence.mjs --manifest`, quoting exit line.
- After every VSIX install: reload each host window, then confirm loaded build (run's `header.json` `sourceBuild.revision` or that window's Output header; installed `dist/build.json` proves installation only) before counting run.
- Loaded skill identity, recorded beside loaded build before run counts:
  - VS Code Copilot Chat: record which `SKILL.md` and `references/*.md` Copilot Chat actually loaded — `contributes.chatSkills` from the loaded build, or managed `~/.claude/skills/codebook/` when Claude Code extension setup coexists in the same profile (Issue #476) — and verify both `SKILL.md` (publisher-path substitution only) and sibling `references/*.md` (byte-identical) match the VSIX.
  - Cursor, Devin Desktop, Antigravity, Claude Code extension: user `SKILL.md` equals VSIX's bundled `SKILL.md` with publisher-path substitution as the only allowed difference (`unzip -p <vsix> extension/skills/codebook/SKILL.md | diff - <user skill file>`), AND every sibling `references/*.md` equals the VSIX copy byte-for-byte (`unzip -p <vsix> extension/skills/codebook/references/<name>.md | diff - <user skill folder>/references/<name>.md`).
  - Devin Desktop also: session's injected skill text (Devin's local session store) equals that file.
  - Mismatch = observer failure, no pass: reload, verify reload (new extension-host log folder or new Codebook instance id), rerun live step.
- Host updated before native check → run live step once on baseline build first; judge candidate against that same-day baseline, never earlier cycles' runs. Failure of unknown origin → scan Space's run journals for its signature's first build and date before blaming candidate.
- Guidance text native check exercises (`SKILL.md`, renderer's refusal sentences): cycle's review round reviews that text before QA build check installs, also for trials before `/gstack-ship`; its notes fixed, then one build. Build itself still gets no own review.
- QA VMs by what else runs (owner, 2026-12-05; driving agent decides within it):
  - Watcher decides it, not memory: `tools/session-watch/session-watch.mjs` samples every 10 min (launchd `io.laststance.codebook.session-watch`) every Claude Code session (project, process-tree CPU/memory, heavy tools), host load, memory, QA VMs; this repo's hooks (SessionStart, UserPromptSubmit, PostToolUse) inject its verdict whenever it changes. Act on each notice at once (VM count, worker cap); `--print` shows current one. Owner works only through Claude Code, so other sessions mean another project.
  - Codebook alone: two QA VMs (`local:codebook-qa`, `local:codebook-qa-2`; macOS allows two macOS guests); native checks split between driving agent and one briefed subagent, one VM each; every other independent step parallelized.
  - Another project's session running: one VM, operated by driving agent itself; still parallelize actively as host load and memory allow.
  - Each VM starts at 16 GiB; change its allocation to fit work (Docker, web server or database beside editor), back down after.
  - Nothing is built inside them: builds, tests and QA VSIXes run on Mac; VMs install VSIX and run editors and target app. Judge host headroom by memory pressure and load, never retained swap. Record actual guest allocation when comparing runs. [16 and 32 GiB trial results in Cycle 0151](https://github.com/laststance/codebook/issues/376)
- Run solo native trial or solo build even when host swap usage remains high. Before each native step, run `node extension/scripts/native-precheck.mjs --json`. Read current host pressure and active jobs. Retained swap is telemetry and has no admission ceiling. Critical host pressure or missing required host observations warrants fresh check. No waiting for old swap to drain.
- Normally sequence heavy build, suite, package test or measured health run with native QA. For local load experiment, start recorder, run precheck with `--experiment`, then overlap actual product workload being investigated. Unexpected stops of this QA VM are acceptable evidence. Keep unrelated host apps, work and drafts intact.
- Start `node extension/scripts/native-trial.mjs watch --id <unique-id> --cycle <N> --profile <scenario>` on Mac before measured work. Record editor task, build/test command and their start/end times. After observing task result, run `finish --id <id> --outcome healthy` on same script. Use `plan-stop --id <id>` before deliberate shutdown and keep recorder running through stop. If guest disconnects, record provider state and time; distinguish unexpected VM stop, guest/observer disconnect, planned shutdown and unknown outcome. Stopped VM alone cannot identify guest memory exhaustion.
- Use recorder's `report --json` and saved host-side samples when revising scheduling rule. Compare like workloads across guest RAM sizes, actual overlap, host/guest pressure, swap-out changes and rates, and observed resource use. Count successful and interrupted trials and give denominator, missing observations and trial IDs. Repeat real conditions to check suspected boundary. Lone retained-swap reading or one crash cannot establish it.
- Native candidate frozen once cycle's defects fixed; `/gstack-ship` reviews that tree. Fix after freeze reruns only native steps whose path it changed (frozen expectations name them).
- Candidate or `/gstack-ship` review P2/Low/Medium finding on path native check already verified: Skip by default, named once in PR, unless it blocks that check's frozen expectation.
- Cycle Issue's timeline records, per candidate review, count of P2/Low/Medium findings per natively verified file; two consecutive reviews each ≥ 3 on same file → structural task for that file on later-candidate list (not current cycle).
- UI changes: view PNG again; compare real screenshots with its region at normal desktop baseline; record differences and interaction.
- Motion needs recorded interaction + inspected frames; generated pixels or renderer assertions prove no native behavior.
- All work on WSL desktop or in macOS Space (setup, repair, native check, recording, moving evidence to Mac) follows rules below.

**Host event traces** (Discussion 183; `extension/src/tests/fixtures/host-traces/`):
- Plan touching editor-group bookkeeping (creation, retirement, identity) → before implementation, record takes of commands its native checks use, each host, Agent chat open and closed; replay them in window tests.
- Record with `tools/host-event-recorder` (private VSIX, QA profiles in Space only, never in Codebook's VSIX): Start, `Codebook Dev: Mark Host Event Recording` before each step (label = step), Stop; takes land in workspace's `.codebook-host-traces/` (recorder writes `.gitignore` of `*` there; other repositories do not ignore it).
- Commit only `node extension/scripts/sanitizeHostTrace.mjs <take> <out> --repository <root>` output (exit 0); raw takes stay in private `artifacts/`.
- Window replay tests (`studyWorkspaceHostTrace*.test.ts`) build start state with harness helpers, assert role-normalized equality at start mark, replay one window; counts hard-coded.
- Host version change (VS Code or Cursor update) → record takes again for that host, rerun window tests; changed host order = harness or product work, never weakened test.

**Observing a native check** (Cua Space `local:codebook-qa` or desktop). `computer_screenshot` answers ~600,000 characters; in Cycles 0056 to 0058 screenshots were 85% of all tool output and forced most context compactions → check state with **text** first, spend **pictures** on visual evidence.

- Text for every step only needing to know what's there (window, dialog, label, value, process, file):
  - windows and focus: `computer_window_list` (filter with `app`), `computer_get_current_window`;
  - controls and labels (buttons, dialog titles, picker entries, chat's input text): `computer_get_accessibility_tree` with window's `window_id` and `max_depth`;
  - acting on control: `computer_accessibility_act` with tree's `snapshot_id` and `element_id` (`press`, `focus`, `set_value`), no coordinates, so no screenshot to find them;
  - processes, ports, files, logs in Space: `space_bash`, e.g. `lsof -nP -iTCP:4100 -sTCP:LISTEN`, `pgrep -fl 'Visual Studio Code'`, `osascript -e 'tell application "System Events" to get name of every window of process "Code"'`, or `tail` of file step writes;
  - verify action's result same way (tree, process or file).
- Pictures for claim about what learner sees (layout against v9 PNG, rendering, motion frame): capture region in Space, shrink, then `download` `/tmp/shot.jpg` and Read it:

```sh
screencapture -x -R<x>,<y>,<width>,<height> /tmp/shot.png
sips -s format jpeg -s formatOptions 70 -Z 1000 /tmp/shot.png --out /tmp/shot.jpg
```

- Evidence stills: keep full-size PNG as evidence file (downloaded per macOS Space rules below); Read only reduced copy.
- Coordinates: `computer_screenshot` when click needs coordinates accessibility tree can't give (canvas, webview without accessible names); its pixel space = one clicks use.
- Motion: recordings and frames follow OBS rules below; Read reduced frames (`ffmpeg … -vf scale=1000:-1`).

**WSL desktop (WSLg on Windows).**

- At most one window each for browser, VS Code, Cursor across QA profiles (child processes excluded); reuse windows and tabs; preserve drafts, unsaved files, settings before closing extra owned windows; keep limit when reopening or following editor links.
- Layout: supervising terminal left; active app (browser and editors take turns), Ubuntu windows too, in larger right region via supported move/resize, normal zoom.
- Before testing: check current screenshot of layout; record display size, window and viewport geometry, scaling, host, theme; take coordinates from current screen.
- After each switch: confirm visible app and focus before input (activation success not enough); verified input still failing → report so owner can minimize terminal.
- Yield while owner uses desktop; then find window again.
- Screenshot proves placement only; PNG, both hosts, every acceptance condition still govern.

**macOS Space (`local:codebook-qa`).**

- macOS 26 VM from `ghcr.io/trycua/macos:26`, run by Cua Spaces on Mac with own Lume (Apple Virtualization framework): 8 CPUs, guest RAM configurable up to 32 GiB for authorized local QA trials, 150 GB disk, display 1920 × 1080, account `lume`.
- Setup and repair inside (tools, target clone, QA profiles, OBS) need no new permission; treat its settings, profiles, data as owner's.
- Keep Space's VS Code and Cursor current:
  - `update.mode` stays `default` in both;
  - before each native check, check each host's update feed, install newer release (notarized, same Team ID as installed app); record versions in Issue;
  - during final acceptance update changes frozen host identity ([Final acceptance](PRODUCT_GOAL.md#final-acceptance) 1): record old and new versions, retest rows it affects ([Retesting](PRODUCT_GOAL.md#retesting-and-final-artifact-validity)).
- Drive via `cua` MCP (`space_bash`, `computer_screenshot`, `computer_click`, `computer_type`, `download`) or `cua sb exec`. Guest's Cua Driver refuses background keys (foreground delivery inside VM fine); `type_text` reports less than delivered → check screen.
- Start with `cua doctor local:codebook-qa`. `No route to host` = daemon lost Local Network access → restart (`cua daemon start` from Terminal when Cua Spaces app not running).
- Sign in to what native checks need (Copilot, Cursor, GitHub):
  - `cua teleport push --app com.google.Chrome --scope full --include ".config/google-chrome/Default/Cookies" --url http://<Space address>:3211 --no-launch` (`CUA_ENV_TOKEN` from `~/.cua/spaces-credentials.json`) copies Mac Chrome's cookies into Space's Chrome;
  - keep only needed sites; make Chrome default browser; click through each app's sign-in;
  - only Mac's Chrome Safe Storage prompt waits for owner.
- Guest sign-ins can be lost at next VM boot (login keychain re-keyed every boot; teleported cookies stay) → restart VM only when needed.
- Evidence leaves Space (`download`) for Mac's ignored `artifacts/` with matching SHA-256 both sides (`shasum -a 256` in Space); Space keeps no only copy: each evidence still downloaded right after it is taken, never collected at run's end.

**macOS video: OBS Window Capture in the Space.**

- Records chosen window behind other windows, no exclusive foreground hold; gathers evidence, changes nothing in Codebook's own recording or replay.
- One-take comparison in Space (identities, limits, evidence hashes: [#108](https://github.com/laststance/codebook/issues/108)): OBS kept 30 fps, new frame every 33 ms, sharper text; Space's own window stream lost 69–271 ms at each window change; Cua Driver's recorder has no guest video backend → neither of those two records evidence.
- Never QuickTime/Screenshot (blocks interaction). `screencapture -v -l <window-id>` gave black background frames → needs new passing pixel and motion preflight first.
- Working recorder doesn't prove input reached target.

OBS steps (plan replay takes click-only: while OBS captures editor window, driver refuses that process's background keys; palette commands and layout resets before OBS starts or after it quits):

1. Install [official OBS](https://obsproject.com/download) in Space (version and architecture checked), never in extension, build graph or VSIX.
   - Keep existing profiles and scenes; use named QA profile and scene collection; record actual active name.
   - Renderer Metal (`global.ini`, `[Video] Renderer=Metal`): OpenGL renders in software at ~6 fps, recording doesn't start.
   - Keep editor settings, unrelated windows, drafts, debugger sessions, learner data.
   - Grant screen recording only (no camera, microphone, input monitoring, remote control) in Space's System Settings; reopen OBS when asked; allow macOS's direct window capture prompt.
   - Turn global audio devices off before starting; check silent take's tracks.
2. Per host, identify exact editor window, repo and profile (never first similar name); recheck title, host version, source and dirty state, VSIX, runtime and skill identities, display and window size, zoom, theme.
3. Add **macOS Screen Capture**. Before every take, check Properties:
   - **Method: Window Capture** (Display/Application Capture records other windows);
   - **Window:** exact QA window (`[Code] … (Workspace) — <QA profile>`); name never shows mode;
   - **Show fullscreen and hidden windows** only widens window list; no deprecated Window Capture source, no display crop;
   - minimizing pauses stream (occlusion and another desktop differ);
   - switching hosts: pick other window, redo steps 4–6.
4. **Edit → Transform → Reset Transform**; check size, position, rotation, four crops.
   - Pixel comparisons: Base (Canvas) and Output (Scaled) resolution = source, even pixels (H.264 needs even sizes: resize odd window first); recheck after canvas/window changes; label scaled overview, keep unscaled evidence.
   - Check preview's corners (title, Activity Bar or debugger, source, summary or chat, transport or status bar): cropped = not ready.
   - Verify frame rate in saved file; claim no finer timing (30 fps proven, not 60).
5. Preflight, before take counts:
   - start; see **Stop Recording** with running timer;
   - make reversible visible change; confirm painted pixels change (titles or AX values can lead); restore it;
   - another app in front without minimizing: target keeps updating, other stays out;
   - before native input (brief activation allowed): check focus and stale-target errors; never type into unverified palette or submit terminal draft;
   - stop; check metadata and frames; reject black, frozen, wrong-window or cropped output; tell input from recorder failures; diagnose no product from them.
6. Take: new recording; stable source, host, VSIX build, geometry; action times logged; whole transition with loading and gaps; finalization confirmed. Recreated target needs reselection + new preflight.

OBS control and evidence:

- Use OBS's public controls: its window via Space's tools, or obs-websocket in Space (`StartRecord`, `GetRecordStatus`, `StopRecord`); [`--startrecording`](https://obsproject.com/kb/launch-parameters) only with prepared profile whose active configuration and output path you verify.
- No blind duplicate launch; `--multi` only as bounded retry with old processes verified as owned.
- Copy each recording to Mac as evidence (above); inspect without overwriting; originals stay private.
- Extract metadata, 10 fps frames (make folder first), hash, every native frame of transition for temporal defects, and silent copy keeping original (set audio before recording):

```sh
ffprobe -v error -show_entries format=duration,size:stream=codec_name,width,height,avg_frame_rate,nb_frames -of json "$QA_VIDEO"
ffmpeg -hide_banner -loglevel error -i "$QA_VIDEO" -vf fps=10 "$QA_FRAMES/frame-%05d.png"
shasum -a 256 "$QA_VIDEO"
ffmpeg -hide_banner -loglevel error -ss "$QA_TRANSITION_START" -i "$QA_VIDEO" -t "$QA_TRANSITION_SECONDS" -fps_mode passthrough "$QA_TRANSITION_FRAMES/frame-%05d.png"
ffmpeg -hide_banner -loglevel error -i "$QA_ORIGINAL_VIDEO" -map 0:v:0 -c copy -an "$QA_SILENT_VIDEO"
```

- Keep failed attempts and failed takes as evidence.
- Tested OBS takes verified window recording and visible updates (Space, VS Code behind Safari); not Cursor, minimized or locked-screen operation, child dialogs, exact update latency or replay synchronization.
- Open frames with image tool: target identity, full edges, content changes, gaps and clearing, correspondence.
- Record beside [loop](#working-loop)'s fields: real fps and duration, inspected frames, hashes, inspected file. Picture, AX dump, filename, frame count or green indicator replaces nothing.
- Black/frozen → recheck identity, minimization, permission, redraw; never substitute desktop or stale frame.
- Wrong input target → refresh state, verify window and control, retry only reversible action (connection errors prove no recorder or product failure).
- Finish: confirm finalization; restore tabs and panels; close only sessions check started; verify owned PIDs before any signal, never terminate unknown or owner processes or kill all OBS/editor processes; keep evidence and reusable QA configuration; never reset permissions or settings broadly.
- Preflight stays mandatory whatever [upstream docs](https://obsproject.com/kb/macos-screen-capture-source) say.

## External validation targets

- Never embed demo or validation application in extension, its runtime dependencies, build graph, commands or VSIX; open owner-designated real repo as external workspace.
- Keep isolated unit-test data out of production imports and package assets; packaging must reject application fixtures and experiment dependencies.

## Working conventions

- Japanese chat with owner only; English code, comments, documents (except quoted user requests). Review tools `/gstack-ship` runs (Codex outside voice, `codex review --base`, subagent readers) answer in English with exact markers (`NO FINDINGS`, `[P0]`–`[P3]`, `Recommendation:`): Japanese reply without markers = unverified coverage (Discussion 243).
- Context7 for third-party library/API docs; Serena symbols for substantial code understanding or refactoring when available.
- Commit messages hold no numeric HTML entity (`&#38;lt;`): gstack reads it as Issue reference, and ship receipt then demands that false reference in PR body. Write such characters in words.
- Before TypeScript work read `/Users/ryotamurakami/.claude/rules/ts-rules.md`; for React also `/Users/ryotamurakami/.claude/rules/react-rules.md`.
- Check for existing utilities, hooks, components, types before adding one. Reusable functions and classes: short purpose, trigger and caller docs with example; workspace symbols as JSDoc links; brief notes on non-obvious branches and loops.
- DAMP behavior tests, hard-coded expectations, Arrange/Act/Assert, `test`; `toBeVisible` for displayed UI.
- Current MCP API version and skill version stand as literals in one test file, `extension/src/tests/currentVersion.test.ts` (package test keeps its own); every other test reads `API_VERSION` or names only version that added its feature, so version bump changes no other test.
- Harness test of change to Application preparation or live run's layout starts run as product does: through service start (as `extension/src/tests/utils/startFakeChromeExtensionRun.ts` does), so Study's live entry (`StudyWorkspace.open()` on reader refresh) follows; run's view lease and that live entry interleave deterministically by holding one host command until other step is reached. Shared start helper comes with first test needing it.
- Test waits poll against time budget and fail when condition never holds (shared `waitUntil`); no loop bounded by event-loop turns that returns silently.
- New fixtures: no secret-named field (`key`, `token`, `secret`, `password`, `auth`) with high-entropy literal value; unavoidable saved-format `key` field uses fixed low-entropy product name already allowlisted in `.gstack/pregate.json` (e.g. `entry-load`).

## Agent skills

### Issue tracker

Issues and specs live as GitHub Issues on laststance/codebook, via `gh` CLI for every operation. This file's [Where things live](#where-things-live), [Cycle rule](#cycle-rule) and GitHub paragraph of [Delivery](#delivery) win (cycle Issue, goal Issue #1, labels, Issues from evidence, public repo).

- Create: `gh issue create --title "..." --body "..."` (heredoc for multi-line bodies). Skill's "publish to the issue tracker" = create GitHub issue.
- Read: `gh issue view <number> --json number,title,body,labels,comments`; skill's "fetch the relevant ticket" = this.
- List: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with fitting `--label` and `--state` filters.
- Sub-issue of parent: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in Blocking below). Without sub-issues: `Part of #<parent>` at top of child body.
- Comment: `gh issue comment <number> --body "..."`. Labels: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`. Close: `gh issue close <number> --comment "..."`.
- PRs as request surface: **no** (`/triage` reads this flag; `yes` would make external PRs feature requests). When `yes`, PRs take issues' labels and states through `gh pr`: read `gh pr view <number> --comments` and `gh pr diff <number>`; list external PRs `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`; comment, label, close with `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.
- Issues and PRs share one number space: resolve bare `#42` with `gh pr view 42`, fall back to `gh issue view 42`.
- Wayfinding (`/wayfinder`): **map** = one issue labelled `wayfinder:map` holding Notes / Decisions-so-far / Fog body (`gh issue create --label wayfinder:map`); its **child** issues = tickets.
  - Child ticket: linked to map as GitHub sub-issue (above); where sub-issues not enabled, entry in map body's task list + `Part of #<map>` at top of child body. Labels `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Claimed ticket assigned to driving dev.
  - Blocking: GitHub's native issue dependencies, canonical, UI-visible form: `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, `<blocker-db-id>` = blocker's numeric database id (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, not `#number` or `node_id`). `issue_dependencies_summary.blocked_by` counts open blockers only (live gate). Without dependencies: `Blocked by: #<n>, #<n>` line at top of child body. Ticket unblocked when every blocker closed.
  - Frontier query: map's open children (`gh issue list --state open`, scoped to map's sub-issues / task list), minus any with open blocker (`issue_dependencies_summary.blocked_by > 0`, or open issue in `Blocked by` line) or assignee; first in map order wins.
  - Claim: `gh issue edit <n> --add-assignee @me`, session's first write.
  - Resolve: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append context pointer (gist + link) to map's Decisions-so-far.

### Triage labels

Five canonical triage roles skills (mattpocock/skills) speak of, each label named after role (all five exist on GitHub); skill naming role (e.g. "apply the AFK-ready triage label") → use its label. Changed label vocabulary edited here.

- `needs-triage`: maintainer needs to evaluate issue.
- `needs-info`: waiting on reporter for more info.
- `ready-for-agent`: fully specified, ready for AFK agent.
- `ready-for-human`: requires human implementation.
- `wontfix`: won't be actioned.

### Domain docs

Single-context: one root `GLOSSARY.md`, created lazily. Product outcomes live in PRODUCT_GOAL.md and owner rules in this file, stated as rules; glossary entry never restates or overrides either.

- Before exploring, read root `GLOSSARY.md`, or, when root `GLOSSARY-MAP.md` exists, each per-context `GLOSSARY.md` it points at relevant to topic.
- Absent → proceed silently: never flag absence or suggest creating upfront. `mattpocock-skills:domain-modeling` (reached via `mattpocock-skills:grilling` and `mattpocock-skills:codebase-design`) creates it lazily when terms actually resolved.
- Name domain concept (issue title, refactor proposal, hypothesis, test name) with glossary's term; no synonym it avoids. Concept it lacks = invented language (reconsider) or real gap (note for `mattpocock-skills:domain-modeling`).
- No ADRs, no `docs/adr/`: no decision log ([Standing directions](#standing-directions)).
- Output contradicting recorded owner decision (cycle Issue's Owner decisions) names conflict explicitly instead of silently overriding.

## Compaction hook

[`.claude/settings.json`](.claude/settings.json) registers `SessionStart` with matcher `compact` (startup, resume ignored) and [`.agents/hooks.json`](.agents/hooks.json) registers Antigravity `PreInvocation`, both running [`.claude/restore-product-context.mjs`](.claude/restore-product-context.mjs); `.claude/` shares only its settings, hook and test, and `.agents/` shares only `hooks.json`.

- Command (Node) prints ≤ 10,000 characters: re-entry rule first ([Mandatory entry](#mandatory-entry) 2), scope and pause sentence, then this file's `## Mandatory entry` and `## Standing directions` verbatim. Why: Claude Code injects longer hook context only as 2,000-character preview + file path.
  - Antigravity has no compaction-only event: on `PreInvocation`, the hook incrementally scans `transcriptPath` (`transcript.jsonl`) for a new `DONE` `CHECKPOINT` `step_index`, tracks its byte offset and last seen checkpoint in `artifactDirectoryPath/scratch/restore-product-context-state.json`, and returns `injectSteps` (`systemMessage`) once per compaction (`{}` otherwise).
  - Sections outgrowing limit → prints rule, points to AGENTS.md.
  - Missing or renamed section (CRLF line ends, trailing spaces after heading tolerated) → rule still printed; names what's missing on stderr; exit 0.
  - Restores no editing gate or Stop continuation.
- Collaborators: each enables hooks, trusts project, checks fresh `/compact` shows `CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION` (proves delivery, not reading or understanding).
- Files alone establish no activation.
- Test: `node --test --test-timeout=60000 .claude/restore-product-context.test.mjs` (CI too): rule within first 2,000 characters, whole output ≤ 10,000, both sections verbatim, Antigravity checkpoint detection and deduplication; missing/renamed section = no error (exit 0, above); any other failure (e.g. unreadable AGENTS.md, malformed hook input) exits nonzero with stderr, no fail-closed guarantee.