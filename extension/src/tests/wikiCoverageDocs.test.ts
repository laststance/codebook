import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  WIKI_CONTEXT_CLUSTER_MIN_ANCHORS,
  WIKI_CONTEXT_LINE_LIMIT,
  WIKI_CONTEXT_NAMED_HEAD_IDENTIFIER_COUNT,
  WIKI_CONTEXT_UNIT_LINE_LIMIT,
  WIKI_CONTEXT_WIDER_LINE_LIMIT,
  WIKI_CONTEXT_WINDOW_LEAD_LINES,
  WIKI_CONTEXT_WINDOW_TRAIL_LINES,
  WIKI_READING_OFFER_LIMIT_MS,
  WIKI_READING_PROMPT_MIN_BYTES,
  WIKI_WANTED_PLACE_LINE_LIMIT,
  WIKI_WANTED_READING_LIMIT,
  WIKI_WANTED_READING_ROUNDS,
  WIKI_WIDER_EXCERPTS_LIMIT_BYTES,
} from '../constants'

import {
  BUNDLED_SKILL_FILES,
  readBundledSkillFile,
} from './utils/readBundledSkillFile'

/**
 * Reads the packaged `README.md`, the learner's documentation, so a test can pin the sentence that describes a Wiki rule.
 *
 * Tests run from `dist/tests`, so the path climbs two folders to the extension root. Called by the README tests of this file.
 *
 * @returns The README's text.
 *
 * @example
 * ```ts
 * const readme = await readPackagedReadme()
 * assert.ok(readme.includes('An answer names the repository files it relies on by path'))
 * ```
 */
const readPackagedReadme = (): Promise<string> =>
  readFile(join(__dirname, '..', '..', 'README.md'), 'utf8')

// Value: protects=the Wiki route tells the chat AI that every included code file needs a citation or a coverageExceptions entry with its reason, before the renderer refuses it; fails_when=the skill (from 1.0.88) loses the coverage sentence and the chat learns of the rule only from a refusal it may answer by excepting application modules (C113-W1); why_new=skill 1.0.87 never asked for coverage, and a 6-page Wiki citing 32 of 71 sources published; seam=none; no_claim=how thoroughly a chat model explains each file
test('the bundled skill 1.0.105 asks the Wiki generator to cite every included code file or name it as an exception with a reason', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      'Every included code file must be cited by a page `sources` list, a diagram node or edge, a figure, or an inline editor source link, or be listed under optional `coverageExceptions`',
    ),
  )
  assert.ok(
    skill.includes('never for an application module a learner would read.'),
  )
})

// Extended by Cycle 0170 ship Step 7: the may-delete sentence and the unpublished-candidate sentence of the scratch paragraph are pinned too.
// Value: protects=the learner's README says a Wiki run's scratch folder and an unpublished candidate stay where they are: Codebook never removes the folder, the chat deletes nothing in it and tells its path when the run starts and again when it ends, the learner may delete a run's folder after looking at what it holds, a candidate that was not published stays where it is and the chat tells its path, and 0.2.165's --discard is withdrawn, so a learner knows the scripts are theirs to delete after looking at them; fails_when=the README loses the never-removes clause, the start-and-end clause, the may-delete sentence, the unpublished-candidate sentence or the withdrawn sentence, names --discard anywhere but in that one sentence, or holds "publishing removes that folder"; why_new=0.2.165's README said publishing removes the folder and told the learner to run --discard, and Cycle 0170 rewrote the paragraph; seam=none; no_claim=other words that say a step removes the scratch folder, what a chat removes or says (native checks N3 and N4), or what the publisher does (publishWiki.test.mjs)
test('the README says Codebook never removes a Wiki run’s scratch folder, the chat deletes nothing in it and names it when the run starts and when it ends, and --discard is withdrawn', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'Codebook never removes that folder and the chat deletes nothing in it',
    ),
  )
  assert.ok(
    readme.includes(
      "and the chat tells you the folder's path when the run starts and again when it ends.",
    ),
  )
  assert.ok(
    readme.includes(
      "You may delete a run's folder after looking at what it holds.",
    ),
  )
  assert.ok(
    readme.includes(
      'A candidate that was not published also stays where it is, and the chat tells you its path.',
    ),
  )
  assert.ok(
    readme.includes(
      "0.2.165's `--discard` is withdrawn, and the publisher answers it with its usage text and changes nothing.",
    ),
  )
  assert.equal(readme.includes('publishing removes that folder'), false)
  // `--discard` appears once: in the sentence that says it is withdrawn.
  assert.equal(readme.split('--discard').length - 1, 1)
})

// Value: protects=the learner's README, in the scratch-folder paragraph, says --prepare and the publish refuse a Wiki folder or a candidate folder that is .codebook/scratch, lies inside it or holds it, name that folder and write nothing, and that --recover refuses none of them, so a learner who names .codebook or .codebook/scratch as the Wiki folder knows why the run stops, and one whose earlier publish stopped there knows that --recover still ends it; fails_when=the README loses the refusal sentence or the --recover sentence; why_new=Cycle 0170 /gstack-ship pass 1 (Codex structured P2 and outside voice 5: a Wiki at .codebook/scratch was prepared and then refused at its publish); pass 2 (outside voice 1: --recover refuses none of them); seam=none; no_claim=what the publisher refuses (publishWiki.test.mjs)
test('the README says --prepare and the publish refuse a Wiki folder or a candidate folder that meets .codebook/scratch, and --recover still ends a publish stopped there', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'So that the Wiki never shares a folder with those scripts, `--prepare` and the publish refuse a Wiki folder or a candidate folder that is `.codebook/scratch`, lies inside it or holds it (such as `.codebook`), name that folder and write nothing. `--recover` refuses none of them, so it still ends a publish that an earlier version stopped in such a folder.',
    ),
  )
})

// Value: protects=the learner's README, in the scratch-folder paragraph, says how to keep a Wiki run's kept scripts out of commits: `.codebook/scratch/` in the project's .gitignore, which Codebook does not change, since `git add .codebook` would commit them with the Wiki; fails_when=the README loses the .gitignore sentence; why_new=Cycle 0170 /gstack-ship pass 1 (Red Team: every run now leaves its scripts, and nothing keeps them out of a commit of .codebook); seam=none; no_claim=what a learner's .gitignore holds, or that Codebook writes none (no code path writes one)
test('the README says how to keep a Wiki run’s kept scripts out of commits with .codebook/scratch/ in the project’s .gitignore', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "Because the scripts stay, `git add .codebook` would commit them with the Wiki: add `.codebook/scratch/` to your project's `.gitignore` to keep them out of your commits (Codebook does not change that file).",
    ),
  )
})

// Value: protects=the learner's README names the coverage rule the generator enforces; fails_when=the README says nothing about a refused Wiki that leaves code unexplained (C113-W1); why_new=the renderer gained the refusal in Cycle 0113; seam=none; no_claim=the refusal's exact wording
test('the README says the generator refuses a Wiki that leaves an included code file unexplained', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'The generator refuses to publish a Wiki that leaves an included code file unexplained, unless that file is listed as needing no explanation, with the reason.',
    ),
  )
})

// Value: protects=the learner's README names the credential-file refusal the generator enforces and every file shape it refuses, so an owner knows which tracked files a Wiki never indexes; fails_when=the README loses the sentence or one of the shapes the renderer refuses (Cycle 0116 found an agent that indexed the tracked .env.e2e and .env.test of P07 nsx); why_new=the renderer gained the refusal in Cycle 0116 (indexed links and page links from the /ship review), and E3 showed that an update of a Wiki published before it lists the file under excludedPaths; seam=none; no_claim=that the agent never reads such a file while it explores the repository
test('the README says the generator refuses a Wiki that indexes environment files, private keys or password files', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "A source link written in an article counts toward that only when it points to this project's included file with that file's hash and a line within it. The generator also refuses a Wiki whose source index holds a file that can hold credentials, and names them: an environment file (`.env`, a name that starts with `.env.`, `.env-` or `.env_`, such as `.env.test`, a name that ends with `.env`, `.envrc` or `.dev.vars`) or a file in a `.env` folder, a private key, key store or variables file (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.p8`, `.ppk`, `.tfvars`), an SSH private key (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, with or without `_sk`) or an `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `.git-credentials`, `credentials` or `credentials.json` file, also when an indexed path is a link to one, cited or not. It also refuses a page with an editor source link (a `vscode://`, `cursor://`, `devin://` or `antigravity-ide://` link to Codebook's source handler) to such a file, however the link spells the path, and also when the path is a symbolic link to one. This is a list of names, not a check of the contents. The editor AI then lists those files under the excluded paths, so the published Wiki never indexes or cites them. A Wiki that an earlier version published with such a file stays readable, and its next update lists the file under the excluded paths before it publishes.",
    ),
  )
})

// Value: protects=the Wiki route tells the chat AI every credential file name the renderer refuses, so it keeps them out of includedSources at the start instead of meeting the refusal; fails_when=the skill (from 1.0.92) loses the sentence or a name the renderer refuses (Cycle 0116: Cursor's agent indexed the tracked .env.e2e and .env.test of P07 nsx); why_new=Cycle 0116 review round (CodeRabbit: the skill named no credential file); seam=none; no_claim=that a chat model follows the sentence, which the native credential check covers
test('the bundled skill 1.0.105 names every credential file the renderer refuses and asks for them under excludedPaths', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      'Never index a file that can hold credentials, whatever it is used for: an environment file (`.env`, `.env.*`, `.env-*`, `.env_*`, `*.env`, `.envrc`, `.dev.vars`) or a file in a `.env` folder, a private key, key store or variables file (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.p8`, `.ppk`, `.tfvars`), an SSH private key (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, with or without `_sk`), or an `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `.git-credentials`, `credentials` or `credentials.json` file; list each under `excludedPaths`, because the renderer refuses a Wiki whose `includedSources` holds one.',
    ),
  )
})

// Value: protects=the Wiki route tells the chat AI how to cover a repository of several hundred code files: a chapter per package, an Examples chapter whose pages cite each family's files, a Testing page citing the tests, source lists built by a scratch script, or by commands that need no script where --prepare reported no scratch folder, examples and tests kept out of excludedPaths, and work that goes on until the Wiki is published; fails_when=the skill (from 1.0.91) loses the paragraph, and a large repository's Wiki again leaves examples and tests out through excludedPaths (C114-W2) or excepts learner files (C114-W1), or a chat ends its turn with an unpublished candidate (Cycle 0114 E1 run 1), or the source-list sentence again asks for a scratch script where --prepare reported no scratch folder (Cycle 0169 final-range Codex P1-6); why_new=Cycle 0114 H3 held in Cursor on TanStack/query, 2,498 code files; seam=none; no_claim=that a chat model follows the paragraph, which the native reruns check
test('the bundled skill 1.0.105 tells the Wiki of a large repository to cite its examples and tests in Examples and Testing pages instead of leaving them out', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      '**Large repositories.** When the included code reaches several hundred files (a monorepo of packages, examples and tests), plan the tree from the folder layout before reading files one by one, and cover every kind of code the repository holds:',
    ),
  )
  assert.ok(
    skill.includes(
      'Give each package a chapter of its own, or its own page in a `section` of closely related packages, with child pages for its main modules and flows. Never make one package, adapter or example family the `parent` of its peers (step 5).',
    ),
  )
  assert.ok(
    skill.includes(
      "Give the examples an **Examples** chapter whose child pages each explain one family of examples (one framework, or one feature shown in several) and list every file of that family in the page's `sources`.",
    ),
  )
  assert.ok(
    skill.includes(
      'Give the tests a **Testing** page, or one per package, that explains how the tests are organized and what they check, and lists the test files in its `sources`; as for examples, the list is not explanation.',
    ),
  )
  assert.ok(
    skill.includes(
      'The list covers the files but is not explanation: the article explains what the family shows and how its files use the code they exercise.',
    ),
  )
  assert.ok(
    skill.includes(
      "Build these source lists, and `includedSources` with its hashes, with a script in that `scratch` folder that applies step 1's exclusions (or, when `--prepare` reported no `scratch` folder, with commands that need no script), instead of by hand",
    ),
  )
  assert.ok(
    skill.includes(
      "Examples, tests, build scripts and configuration code are code a learner reads: keep them out of `excludedPaths`, which holds only step 1's exclusions (the owner's exclusions and files holding credentials, such as a test fixture with a real key, stay excluded), and out of `coverageExceptions`, which stays limited to code that needs no explanation.",
    ),
  )
  assert.ok(
    skill.includes(
      'Keep working until the Wiki is published. When a refusal names unexplained files, thin chapters or text that does not count, extend the plan, write the explanation it asks for and run the publisher again; do not end your turn with an unpublished candidate',
    ),
  )
})

// Value: protects=the chapter tree a learner navigates: a child page details part of its parent, and peers (packages, adapters, example families) sit side by side in one section; fails_when=the skill (from 1.0.91) loses the parent sentence, and a section's first page again becomes the parent of unrelated peers (C114-W4: Solid, Svelte, Angular, Preact and Lit Query under "Vue Query"), or any file of the skill (SKILL.md or a reference) again makes a child page "a child page in a chapter of closely related packages"; why_new=Cycle 0115 (C114-W4 nominal parents); Cycle 0116 adds the shared library (VS Code's P07 Wiki put the root lib/ utilities under the frontend state page); seam=none; no_claim=that a chat model follows the sentence, which the native tree check covers
test('the bundled skill 1.0.105 gives a page a parent only when it details part of that parent, and keeps peers, a shared library among them, side by side in one section', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')
  const wholeSkill = (
    await Promise.all(
      BUNDLED_SKILL_FILES.map((file) => readBundledSkillFile(file)),
    )
  ).join('\n')

  // Assert
  assert.ok(
    skill.includes(
      "An optional `parent` names a page in the same section to make a chapter tree: give a page a `parent` only when it details part of that parent's subject (one of its modules, flows, example families or test areas); peers, such as several packages, adapters or example families, or a shared library beside the code that uses it, stay without a `parent` in one `section`, which the reader lists together; the child pages the depth floor asks for are the module, flow, example-family or test-area pages under the page they detail.",
    ),
  )
  assert.ok(
    !wholeSkill.includes(
      'a child page in a chapter of closely related packages',
    ),
  )
})

// Value: protects=the chapter tree a learner navigates: each section with child pages opens at a page about its whole unit, and a page about one part never holds the unit's other parts (Cycle 0116 found VS Code's Copilot Chat with GPT-6.1 Terra hanging the input, notification and post components under "common layout and navigation" on P07 nsx, 3 of 22 children); fails_when=the skill (from 1.0.93) loses the whole-unit rule, or (from 1.0.94) the shared library among the peer units, or (from 1.0.95) the check of the tree the publish refusal shows and the --checked-tree digest to publish with, so the agent is never asked to put a unit's parts under it, to keep a shared library beside its users, or to check the tree before publishing; why_new=Cycle 0117 (C116-E1-1; C117-E2-1, where Cursor's agent hung a page mostly about the root lib/ that all three runtimes import under "Frontend application"; C117-E2-2, where Cursor's agent ran the preview three times and still published "Build tooling" holding the infrastructure's CI and hosting pages); seam=none (the packaged skill text); no_claim=that an editor AI follows the rule, which only the native E1 and E2 runs show
test('the bundled skill 1.0.105 puts every part of a unit under the page about the whole unit, keeps peer units and shared libraries side by side, and checks the tree the publish refusal shows before publishing with its digest', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "When one unit (a single package, app, runtime, folder or suite) is split into pages, the page about the whole unit is the `parent` of its parts: its title covers every page of the unit, so each part reads as a part of that title. A page whose title names only some of the unit (one group of components, one flow, one kind of test) is a part, a peer of the unit's other parts and never their `parent`. A section that lists several peer units (packages, adapters, example families, or a shared library that several units import) needs no page above them; each peer unit applies this rule to its own pages.",
    ),
  )
  assert.ok(
    skill.includes(
      "Its answer's `chapterTree` lists each section's pages as a tree, each with its title and the top-level folders its sources cite.",
    ),
  )
  assert.ok(
    skill.includes(
      'That publish is refused until you check the chapter tree: the refusal shows the tree, the rule of step 5 and a digest. Check every child page against step 5 before anything else. Where a page titled for part of a unit holds another part of that unit, make the page about the whole unit the `parent` of every part, the former holder included; when the unit has no such page, add one and write it like any other page, with its own sources, a figure and an explanation of how the parts fit together, not a list of its children. Use the folder counts to find a child about code that several units import, such as a shared library, and give it no `parent`: it is a unit of its own beside them. After any change to the pages or their `parent` fields, run the `--render-only` command again, then publish again: a changed tree is refused with its new digest. When every child passes, publish with `--checked-tree <digest>`, the digest the latest refusal named.',
    ),
  )
})

// Value: protects=the learner's README says the skill opens each section with child pages at a page about its whole unit and checks the chapter tree before publishing; fails_when=the README loses that sentence, or the refusal and the --checked-tree digest, while the skill (1.0.105) asks for them; why_new=Cycle 0117 (C116-E1-1; C117-E2-2); seam=none (the packaged README text); no_claim=that an editor AI builds such a tree
test('the README says every part of a unit hangs under the page about the whole unit, a shared library stays a peer, and the publisher refuses to publish until the tree is checked', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "The bundled skill also asks that when one unit, such as a package or an app, is split into pages, the page about the whole unit holds all its parts as children, never a page about one part, while peer units, such as several packages or a shared library that several of them import, stay side by side. The publisher's preview (`--render-only`) answers the chapter tree with the top-level folders each page cites, and the publisher refuses to publish until the editor AI has checked that tree: the refusal shows the tree, the rule and a digest, the editor AI fixes the tree (adding a full page for a missing whole unit) and previews again, then publishes with the digest of the tree it checked (`--checked-tree`), and a tree changed after its check is refused again.",
    ),
  )
})

// Value: protects=the Wiki pages a learner reads explain the repository only: no text about the Wiki's own generation, and no rule of the project the project's files do not hold; fails_when=the skill (from 1.0.96) loses the sentences that keep the editor AI's own instructions, user rules and editor settings out of the articles and ask it to name a repository convention only from a cited file, so a page can again present the agent's rules as the project's (Cycle 0117 run C: Cursor's agent wrote "Prefer DAMP over clever helpers ... the Arrange/Act/Assert comments the workspace rule asks for" on P07 nsx's unit-test page, a rule no file of nsx holds, and a sentence about how the Wiki attached its test sources, leaving that page at 64% explanation), or (from 1.0.98) the sentence that keeps the terms of the agent's own instructions out of the articles (run D: "so those specs stay DAMP" on the end-to-end test page, a style no file of nsx names); why_new=Cycle 0117 (C117-E2-3, hypotheses D and E); seam=none (the packaged skill text); no_claim=that an editor AI follows the rule, which only the native runs show
test('the bundled skill 1.0.105 asks the editor AI to write only about the repository, to name a convention of the repository only from a file the page cites, and to keep the terms of its own instructions out', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "Write about the repository and nothing else: a sentence about this Wiki, how it was generated or why a page lists its sources explains no code, and your own instructions, user rules and editor settings are not the repository's. Describe a convention of the repository, such as how its tests are named or written, only from a file of the repository that the page cites, and never present general advice as its rule.",
    ),
  )
  assert.ok(
    skill.includes(
      "Their terms are not the repository's either: never describe its code or tests with a term from your own instructions or user rules, such as the name of a testing or naming style, unless a file of the repository uses it.",
    ),
  )
})

// Value: protects=the learner's README says the Wiki writes only about the learner's repository and never shows the AI's own instructions or user rules as the project's rules; fails_when=the README loses that sentence, or the sentence that the skill and the Generate and Update requests keep the terms of the AI's own instructions out, while the skill (1.0.105) and the requests ask for them; why_new=Cycle 0117 (C117-E2-3, hypotheses D and E); seam=none (the packaged README text); no_claim=that a generated Wiki holds no such text
test('the README says the editor AI writes only about the repository and never presents its own rules or their terms as the project rules', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "The bundled skill asks the editor AI to write only about your repository: no sentence about the Wiki itself or how it was made, and a rule or convention of the project, such as how its tests are named, only from a project file the page cites, so the AI's own instructions or user rules never appear as your project's rules. It also asks the editor AI not to describe your code or tests with a term from its own instructions or user rules, such as the name of a testing style, that no file of your project uses, and the requests that **Generate LLM Wiki** and **Update LLM Wiki** send to the editor AI say the same.",
    ),
  )
})

// Value: protects=the learner's README says what the skill asks of a large repository's Wiki (package chapters, an Examples chapter, a Testing page, examples and tests kept in); fails_when=the README loses that sentence while the skill (1.0.105) asks for it, so a learner of a large repository cannot tell why the Wiki has Examples and Testing chapters, or the paragraph still ends with Cycle 0116's known limit about VS Code's chapter tree after Cycle 0117's runs fixed it; why_new=Cycle 0114 skill 1.0.91, Cycle 0116 skill 1.0.92 for the shared library and the known limit its native run left (C116-E1-1), and Cycle 0117 for removing that limit once both hosts passed; seam=none; no_claim=that a generated Wiki has those chapters
test('the README says a large repository gets a chapter per package, an Examples chapter and a Testing page', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "For a repository of several hundred code files, the bundled skill asks for a chapter per package (or its own page among related packages, never a page under another package, and a shared library never under the code that uses it), an **Examples** chapter whose pages each cite one family of examples, and a **Testing** page that cites the tests, and it asks that examples, tests and build code be covered rather than left out, that example and test pages explain what their files show rather than only list them, and that the editor AI stop and report when a refusal needs your agreement. The source-list script it asks for keeps the repository's exclusions: files holding credentials and exclusions you asked for stay out. The bundled skill also asks that when one unit, such as a package or an app, is split into pages, the page about the whole unit holds all its parts as children, never a page about one part, while peer units, such as several packages or a shared library that several of them import, stay side by side. The publisher's preview (`--render-only`) answers the chapter tree with the top-level folders each page cites, and the publisher refuses to publish until the editor AI has checked that tree: the refusal shows the tree, the rule and a digest, the editor AI fixes the tree (adding a full page for a missing whole unit) and previews again, then publishes with the digest of the tree it checked (`--checked-tree`), and a tree changed after its check is refused again.\n",
    ),
  )
})

// Value: protects=the Wiki route tells the chat AI the depth floors the renderer enforces (child pages, pages per file, a figure on every page, counted explanation per page and per file with CJK counted twice, and what does not count) and the learner's README says the generator refuses a thin Wiki and what counts as explanation; fails_when=the skill or the README loses the depth sentence and a flat 7-page Wiki with one diagram is published (C113-W3), or a Wiki of templates is written because the chat does not know they do not count (C114-W4); why_new=the renderer gained the depth refusal in Cycle 0113 and counted explanation in Cycle 0115; seam=none; no_claim=how deep a chat model's articles really are
test('the skill and the README say a Wiki too thin for its code is refused: no child pages, too few pages, a page without a figure or too little explanation', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    skill.includes(
      "at least 2 pages with a `parent`, at least one page per 8 explained code files (up to 30 pages), a figure on every page (flow, sequence or an Explainer Pattern), and at least 1,200 characters of explanation on every page and 400 per explained code file in total (the total required stops at 60,000), CJK characters counted twice. Explanation is article text written for this page: a sentence the Wiki uses three or more times, counting sentences that differ only in file names, code names or numbers (a template written for every file), counts only where it is first used, and a list of names or paths (four or more words, most of them identifiers) or a sentence copied from a source the page cites does not count; a refusal names the thinnest pages with what did not count. Write each page's own explanation instead of templates, export lists or copied doc comments. These are floors, not targets: DeepWiki's pages hold 2,500–7,000 characters. Reach its depth with more questions answered, never with longer sentences. The sentences of a figure count as explanation, its code does not. Choose a figure by its page's question, never for a number.",
    ),
  )
  assert.ok(
    readme.includes(
      'Once 12 or more included code files need explanation, or fewer such files hold 1,200 or more lines in total (every line counts, blank and comment lines included), it also refuses a Wiki whose chapters are too thin for the code it covers: no child pages, too few pages for its code (one per 8 explained code files, up to 30 pages), a page without a figure (a flow or sequence diagram, or an Explainer Pattern), or too little explanation (including a page that is only a stub).',
    ),
  )
  assert.ok(
    readme.includes(
      'Explanation is what a page writes for itself: a sentence used three or more times, counting sentences that differ only in file names, code names or numbers, counts once, and lists of names or paths and text copied from the cited source files do not count; the refusal names the thinnest pages with what did not count.',
    ),
  )
  assert.ok(
    readme.includes(
      "A list of names or paths is a sentence of four or more words, at least 60% of them names, and a copied sentence is one of 40 or more characters that a page's cited source holds word for word. Every page needs at least 1,200 characters of explanation, and the Wiki 400 per explained code file, up to 60,000.",
    ),
  )
})

// Bug: a learner could not tell what the links in an answer open, or why a citation is missing.
test('the README says that an answer names files by path, links each sentence to its line, and leaves a wrong citation out', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'An answer names the repository files it relies on by path, never by an internal excerpt id such as S1, and may cite several lines of each file, each listed once under the answer.',
    ),
  )
  assert.ok(
    readme.includes(
      'Beside a sentence stands a link such as `BashResult.tsx:21` that opens the line it rests on in your editor, and under the answer one line such as `2 sources · what was not read` opens the list of all cited lines and what the model did not see. A file that changed after the Wiki was made, and an answer that names no source line, are named under the answer without a press. A citation of a line the model was not sent, also inside a range of lines, is left out and counted among what was not read, and the rest of the answer stays; one that the model closes with one bracket, or in which it puts each place in brackets of its own, is a link all the same.',
    ),
  )
})

// Bug: a learner who put a key into a constant could not learn whether a question sends it.
test('the README says that the values of names of secrets do not leave for the model, and where the conversation is kept', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'A line that names a secret (`API_KEY`, `password`, `sessionId`, `"signing key"`) goes to the model without its values: everything from the first quote mark (`\'`, `"` or a backquote) or digit to the end of the line reads `[masked]`, and in settings files, shell scripts, comments and documents everything behind the name does too, in a YAML file also the value that its structure gives to such a name on other lines, and what stands beside `name: DB_PASSWORD` in the same item. A YAML file that names a secret and cannot be read as YAML, such as a Helm template, goes without the values of all its lines. A value on another line than its name can still be sent in other files.',
    ),
  )
  assert.ok(
    readme.includes(
      "Codebook keeps the last 20 turns of each Wiki, 512 KB at most, in the editor's workspace storage on this computer, so an editor restart keeps them; the Wiki folder holds none of it. Once the Wiki excludes a file or no longer includes it, an answer written from that file and every answer after it are neither shown, within 20 seconds also on a page that is open, nor told to the model again; your next question starts anew.",
    ),
  )
})

// Value: protects=the learner's README telling how a question on a large Wiki finds its code and how long Cursor may take: the route through the Wiki's own pages and the files each cites (its source list, diagrams and text links), the matching files no page cites, every page kept by its title and best file when a large Wiki's list is too long, the best matches kept first when pages must still be left out, the code identifiers that pick the answering lines before question words, and the 5-minute bound of each cursor-agent request; fails_when=the README loses that sentence, or still says nothing of the two requests and the bound after the Cycle 0119 F1 fix changed both, or of the text links and the ranked cut after the /ship pass 1 fix, or still promises a ranked cut for a question whose words match no file, or that every question in another language reaches its code, or says nothing of the page index, after the hosted review's fix; why_new=Cycle 0119 (H1 E2 step 6, F1; hosted CodeRabbit review of PR #307); seam=none (the packaged README's text); no_claim=that a real model picks the right page or answers within the bound
test('the README says how a question on a large Wiki is routed through its pages and how long each Cursor request may run', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "On a Wiki that cites more than six unchanged source files, a question that names none of them by path is answered in two requests: the editor model first picks up to six source files from the Wiki's own pages (each page's title, the start of its first paragraph and the files it cites in its source list, its diagrams or the source links of its text) and from up to six files that no page cites but whose names or lines match the question's words (a Wiki without such pages offers the files with their first lines instead), and names the code identifiers that mark the answering lines, so a question worded in another language than the code can still reach the code that answers it; then it answers from those lines, and in a long file the lines that hold those identifiers are chosen before lines that only match the question's words. When a large Wiki's pages and files do not all fit in that first request, each page lists fewer of its files, those whose names or lines best match the question's words first (among files that match equally, its code before its examples, tests and documentation), down to one file and then its title with that one file alone, so every page stays offered; only when even that does not fit are pages left out, the pages that cite the best matches kept first and otherwise the first pages in the Wiki's order. In Cursor each `cursor-agent` request may run for up to 5 minutes before the page reports `Cursor Agent timed out answering the Wiki question. Retry or use editor chat.`",
    ),
  )
})

// Bug: the answer said that omitted lines kept it from the point, and nothing told the learner how much of a file a question reads.
test('the README says how much of a file a question reads and when the model may ask for more, with the numbers of the product', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'Each chosen file goes to the model whole as long as the files together take at most 64 KB; of a file that does not fit it gets up to 320 lines, those chosen as described above and the ones around them.',
    ),
  )
  assert.ok(
    readme.includes(
      'it asks for up to four files, places such as `src/a.ts:120-200` (200 lines at most), functions or words, and Codebook sends them before the answer is written: at most twice for a question, not once the question has run for two minutes, and not to a model that takes less than 32 KB.',
    ),
  )
  assert.equal(WIKI_WIDER_EXCERPTS_LIMIT_BYTES, 65_536)
  assert.equal(WIKI_CONTEXT_WIDER_LINE_LIMIT, 320)
  assert.equal(WIKI_WANTED_READING_LIMIT, 4)
  assert.equal(WIKI_WANTED_PLACE_LINE_LIMIT, 200)
  assert.equal(WIKI_WANTED_READING_ROUNDS, 2)
  assert.equal(WIKI_READING_OFFER_LIMIT_MS, 120_000)
  assert.equal(WIKI_READING_PROMPT_MIN_BYTES, 32_768)
})

// Value: protects=the learner's README telling that a Wiki answer reads a long file's matching comments together with the code they describe: a matching line brings the whole function, method, class or object it documents or declares, with its body and the comment above it, within the 40-line unit cap, without pushing out the three best matches or a line of a route identifier, and the README's two numbers are the product's constants; fails_when=the README is silent on the rule, names another excerpt size or unit cap, or the constants move away from the 80 and 40 lines, the two-anchor minimum, the two lead and four trail lines and the one identifier a named head counts that the README states; why_new=Cycle 0122 F3 (hypothesis A, criterion 5) and its review round (hard-coded expectation; the identifier reservation); Cycle 0124 F3 (Issue #318) moved the sentence's end to the long-function windows, the whole-name match and their two-anchor minimum, and its /ship pass to the windows' four trail lines, the named functions' order and the half count; seam=none; no_claim=that the excerpt rule finds every declaration in every formatting style
test('the README says a matching line in a long source file brings the whole declaration it documents or declares', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'In a source file longer than 80 lines, each matching line first brings the whole function, method, class or object it documents or declares, with its body and the comment directly above it, when that fits in 40 lines without pushing out the three best matching lines or a line holding an identifier the editor model named, so an answer sees the code a matching comment describes, not the comment alone; the line that declares a function, class or variable the editor model named comes first (of two such lines that match equally, the one declaring the identifier it named first), and if that declaration is too long for a whole unit and holds lines with other identifiers the editor model named, it brings, right there, its first 40 lines, or, when more of those lines lie past them, its declaration line and, of those lines, the most that fit in 39 lines, from up to two lines before the first of them to four lines after the last, never past its closing line; before the first matching line that comes alone, such named functions still waiting bring theirs, then each other function too long for a whole unit that holds two or more lines with those identifiers brings its first 40 lines when all those lines lie there and the same part of itself otherwise, the functions holding more different identifiers first (an identifier a function holds only by its last part, such as `create` in `chrome.tabs.create` for `chrome.bookmarks.create`, counts half), and a named function that holds no other identifier brings its first 40 lines after the functions holding more than one identifier and before the rest; once those are placed, another matching function too long for one brings its first 40 lines, as far as the excerpt has room. An identifier the editor model named matches only as a whole name, so `get` does not match `getElementById` or `targetId`.',
    ),
  )
  assert.equal(WIKI_CONTEXT_LINE_LIMIT, 80)
  assert.equal(WIKI_CONTEXT_UNIT_LINE_LIMIT, 40)
  assert.equal(WIKI_CONTEXT_CLUSTER_MIN_ANCHORS, 2)
  assert.equal(WIKI_CONTEXT_WINDOW_LEAD_LINES, 2)
  assert.equal(WIKI_CONTEXT_WINDOW_TRAIL_LINES, 4)
  assert.equal(WIKI_CONTEXT_NAMED_HEAD_IDENTIFIER_COUNT, 1)
})

/**
 * Reads the bundled `render-wiki.mjs`, the renderer that enforces the depth floors the skill states, so a test can compare its constants with the skill's sentence.
 *
 * Tests run from `dist/tests`, so the path climbs two folders to the extension root. Called by the depth-floor test of this file.
 *
 * @returns The renderer's source text.
 *
 * @example
 * ```ts
 * const renderer = await readRenderer()
 * assert.match(renderer, /const DEPTH_MIN_PAGE_TEXT = 1200;/)
 * ```
 */
const readRenderer = (): Promise<string> =>
  readFile(
    join(__dirname, '..', '..', 'skills', 'codebook', 'render-wiki.mjs'),
    'utf8',
  )

// Value: protects=the skill's depth sentence and the renderer's floors stay the same numbers; fails_when=a depth constant in render-wiki.mjs changes (for example the 1,200-character page floor or the 30-page cap) while the skill still states the old value, so the chat aims at a floor the renderer no longer enforces; why_new=C113 /ship review (core docs-drift note); seam=none (reads the shipped files); no_claim=the renderer's behavior, which renderWikiDepth.test.mjs covers
test('the renderer enforces the same depth floors the bundled skill states', async () => {
  // Arrange
  const renderer = await readRenderer()
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Act
  const constants = Object.fromEntries(
    [...renderer.matchAll(/^const (DEPTH_[A-Z_]+) = ([\d_.]+);$/gm)].map(
      (match) => [match[1], match[2]],
    ),
  )

  // Assert
  assert.deepEqual(
    {
      DEPTH_MIN_EXPLAINED_FILES: constants.DEPTH_MIN_EXPLAINED_FILES,
      DEPTH_MIN_EXPLAINED_LINES: constants.DEPTH_MIN_EXPLAINED_LINES,
      DEPTH_MIN_CHILD_PAGES: constants.DEPTH_MIN_CHILD_PAGES,
      DEPTH_FILES_PER_PAGE: constants.DEPTH_FILES_PER_PAGE,
      DEPTH_MAX_REQUIRED_PAGES: constants.DEPTH_MAX_REQUIRED_PAGES,
      DEPTH_MIN_PAGE_TEXT: constants.DEPTH_MIN_PAGE_TEXT,
      DEPTH_TEXT_PER_FILE: constants.DEPTH_TEXT_PER_FILE,
      DEPTH_MAX_REQUIRED_TEXT: constants.DEPTH_MAX_REQUIRED_TEXT,
      DEPTH_REPEATED_SENTENCE_USES: constants.DEPTH_REPEATED_SENTENCE_USES,
      DEPTH_LIST_MIN_WORDS: constants.DEPTH_LIST_MIN_WORDS,
      DEPTH_LIST_NAME_SHARE: constants.DEPTH_LIST_NAME_SHARE,
      DEPTH_MIN_COPIED_TEXT: constants.DEPTH_MIN_COPIED_TEXT,
    },
    {
      DEPTH_MIN_EXPLAINED_FILES: '12',
      DEPTH_MIN_EXPLAINED_LINES: '1200',
      DEPTH_MIN_CHILD_PAGES: '2',
      DEPTH_FILES_PER_PAGE: '8',
      DEPTH_MAX_REQUIRED_PAGES: '30',
      DEPTH_MIN_PAGE_TEXT: '1200',
      DEPTH_TEXT_PER_FILE: '400',
      DEPTH_MAX_REQUIRED_TEXT: '60_000',
      DEPTH_REPEATED_SENTENCE_USES: '3',
      DEPTH_LIST_MIN_WORDS: '4',
      DEPTH_LIST_NAME_SHARE: '0.6',
      DEPTH_MIN_COPIED_TEXT: '40',
    },
  )
  assert.ok(
    skill.includes(
      'a sentence the Wiki uses three or more times, counting sentences that differ only in file names, code names or numbers (a template written for every file), counts only where it is first used, and a list of names or paths (four or more words, most of them identifiers)',
    ),
  )
  assert.ok(
    skill.includes(
      'from 12 explained code files (included code files no exception covers), or fewer files that hold 1,200 or more lines in total, at least 2 pages with a `parent`, at least one page per 8 explained code files (up to 30 pages)',
    ),
  )
})

// Value: protects=the Wiki route tells the chat AI, before the renderer refuses it, that each package page of a workspace names what the package imports from another workspace package; fails_when=the bundled skill (from 1.0.98) loses the workspace sentence of its article step or stops saying that the renderer refuses a Wiki that leaves it out; why_new=Cycle 0118 (H1 E1 and E2, step 2: neither host's P08 Wiki said what the Expo app and the Hono API take from the shared package); seam=none; no_claim=that the chat AI follows the sentence (the renderer's refusal and the native rerun prove that)
test('the bundled skill 1.0.105 asks each package page of a workspace to name what the package imports from another workspace package', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "a page whose listed sources lie mostly in one package is that package's page. For each other workspace package that package's code imports, one paragraph of one of its pages names the imported package and a function or schema the code uses from it at runtime, says what for, and cites a file of the package that imports it. Types, constants written in capitals and imports made only by tests or fixtures need no mention, and one precise sentence per imported package is enough, not a list of imports. The renderer refuses a Wiki whose package pages leave that out, naming the package and what it imports.",
    ),
  )
})

// Value: protects=an update corrects every page that states a changed rule, not only the pages that cite the changed file; fails_when=the bundled skill (from 1.0.98) loses the update step's sentence that a page describing changed behavior is affected whether or not it cites the file, or stops naming the overview and architecture pages, or stops asking that the changed lines themselves be cited; why_new=Cycle 0118 (H1 E2 step 7: Cursor's update refreshed the stats page and left the overview saying idle spans are those "longer than" the threshold; H1 E1 step 7: VS Code's corrected statement cited only the first line of segmentsInRange, not the changed comparison); seam=none; no_claim=that the chat AI finds every such statement
test('the bundled skill 1.0.105 asks an update to correct every page that describes a changed rule, the overview included, and to cite the changed lines', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "A page is affected when its text describes changed behavior, whether or not it cites the changed file: for each changed rule, search the text of every published page, the overview and architecture pages included, for statements about it (by the changed function and constant names and by the rule's own wording) and correct each one, so no page keeps the old rule.",
    ),
  )
  assert.ok(
    skill.includes(
      'Cite the changed lines themselves beside each corrected statement (the changed line, or a range that holds it), not only the first line of the function that holds them;',
    ),
  )
})

// Value: protects=an update corrects a sentence that says another function or check applies the same rule as the changed code, not only the sentences that name the changed function or quote the rule; fails_when=the bundled skill (from 1.0.101) loses the update step's sentence that a comparison with a changed rule states that rule, even in a paragraph about something else; why_new=Cycle 0121 (H1 run 1, E2 step 7, F1: after dispatch began to accept a symbol type, Cursor's update corrected every explicit string-only statement but kept "isAction is exported so application code can apply the same rule before calling dispatch"); seam=none; no_claim=that the chat AI finds every such comparison
test('the bundled skill 1.0.105 asks an update to correct a sentence that compares another function or check with a changed rule, wherever it sits', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      'A sentence that compares another function, check or type with a changed rule (says it applies the same rule, mirrors it or matches it) states that rule too, even in a paragraph about something else: correct the comparison or remove it when the change makes it untrue.',
    ),
  )
})

// Value: protects=the learner's README says an update also corrects a sentence that compares another function or check with the changed code; fails_when=the README loses that sentence while the skill (1.0.105) asks for it, so a learner cannot tell that such a comparison is kept current; why_new=Cycle 0121 (H1 run 1, F1); seam=none; no_claim=that an update meets the promise (the native update checks do)
test('the README says an update also corrects a sentence that says another function or check applies the same rule as the changed code', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'A sentence that says another function or check applies the same rule as the changed code, mirrors it or matches it counts as describing that behavior, so the update corrects or removes it once the change makes it untrue, even when it sits in a paragraph about something else.',
    ),
  )
})

// Value: protects=an update finds a sentence that words a changed rule differently, by searching pages for single words as well as phrases; fails_when=the bundled skill (from 1.0.101) loses the update step's instruction to search for single words (changed names, the old rule's type name) and to read every sentence a word search finds; why_new=Cycle 0121 (H1 run 2, E2 step 7, F2: after dispatch began to accept a symbol type, Cursor's update ran only phrase searches and kept a sentence that said "string-<code>type</code> checks", which inline code and a hyphen kept from matching); seam=none; no_claim=that an update meets the promise (the native update checks do)
test('the bundled skill 1.0.105 asks an update to search pages for single words of a changed rule as well as phrases and to read every sentence a word search finds', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "Search for single words as well as phrases: each changed function and constant name, and each word naming what the old rule required (for a rule about a value's type, that type's name on its own). Inline code, links and hyphens split a phrase in a page's HTML, so a phrase search misses sentences. Read every sentence a word search finds, and correct each one that still presents the old requirement as current, however it is worded.",
    ),
  )
  const step7 = skill.slice(skill.indexOf('7. **Update intentionally.**'))
  assert.ok(
    step7.indexOf('Search for single words as well as phrases') <
      step7.indexOf('Cite the changed lines themselves'),
  )
})

// Value: protects=the learner's README says an update also searches every page for each changed name and each word of the old rule on its own; fails_when=the README loses that sentence while the skill (1.0.105) asks for it, so a learner cannot tell that a sentence worded differently from the old rule is still found; why_new=Cycle 0121 (H1 run 2, F2); seam=none; no_claim=that an update meets the promise (the native update checks do)
test('the README says an update also searches pages for each changed name and each word of the old rule on its own, not only whole phrases', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "The update also searches every page for each changed name and for each word of the old rule on its own, not only for whole phrases, because inline code, links and hyphens split a phrase in a page's markup, so a sentence that words the old rule differently is still found and corrected.",
    ),
  )
})

// Value: protects=the learner's README names the workspace rule the generator enforces and the update's promise to fix every page that states a changed rule; fails_when=the README says nothing about the refusal of a workspace Wiki that never says what a package takes from another, about which imports the rule reads (require() calls, awaited import() calls, a component's script elements), or about updates correcting overview pages; why_new=Cycle 0118 (H1 E1 and E2, steps 2 and 7; PR 305's hosted review); seam=none; no_claim=the wording of the refusal itself (the renderer test pins it)
test('the README says a workspace Wiki must say what each package takes from the others and that an update fixes every page that describes a change', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "the generator also refuses a Wiki in which a package's own pages (pages whose listed sources lie mostly in that package) never say what the package uses from another workspace package it imports, by that package's name or by a relative path into its folder",
    ),
  )
  assert.ok(
    readme.includes(
      'A type-only import, a constant written in capitals, an import made only by tests, mocks or fixtures, and a file the Wiki lists as a coverage exception owe no such sentence, and an import line pasted into a code block does not count.',
    ),
  )
  assert.ok(
    readme.includes(
      'Imports are read from `import` and `export … from` statements, `require()` calls and awaited dynamic `import()` calls; in a Vue, Svelte or Astro component (`.svelte`, `.vue`, `.astro`), only its executable `<script>` elements (including `<script module>`, `<script setup>` and `<script lang="ts">`) and Astro\'s leading `--- ... ---` frontmatter are read, while `<template>`, `<style>`, HTML comments and non-JavaScript `<script>` data blocks are ignored, and single-file components participate in repository source discovery and LLM Wiki freshness under the same hidden, sensitive, generated and lockfile exclusions.',
    ),
  )
  assert.ok(
    readme.includes(
      'the bundled skill asks the editor AI to correct every page that describes the changed behavior, the overview and architecture pages included, not only the pages that cite the changed file, and to cite the changed lines themselves beside each corrected statement.',
    ),
  )
})

// Value: protects=the Wiki of a browser extension gets a chapter or page for each runtime context its manifest declares and for its tests, and a repository of few but large files is held to the depth floors; fails_when=the bundled skill loses the runtime-context sentence of step 3 or the 1,200-line size condition of step 5, or the README loses either sentence; why_new=Cycle 0123 (Issue 316): P06's service worker had no page and its 7 files held 4,424 lines under the 12-file exemption; seam=none; no_claim=that an editor AI follows the sentences
test('the skill and the README ask a browser extension Wiki for a page per runtime context and apply the depth floors to a repository of 1,200 lines', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    skill.includes(
      'For a browser extension, give each runtime context its manifest declares (the service worker or background script, the popup, the options page and other extension pages, the content scripts) and its tests their own chapter or page.',
    ),
  )
  assert.ok(
    skill.includes(
      'from 12 explained code files (included code files no exception covers), or fewer files that hold 1,200 or more lines in total, at least 2 pages',
    ),
  )
  assert.ok(
    readme.includes(
      'For a browser extension, the skill plans a chapter or page for each runtime context its manifest declares (the service worker or background script, the popup, the options page and other extension pages, the content scripts) and for its tests.',
    ),
  )
})

// Value: protects=the Wiki of a browser extension gets a page for each extension page the code opens itself and a page that names mostly its own context's files, and the learner knows the generator refuses a Wiki without them; fails_when=the bundled skill loses the own-page sentence of step 3 or the README loses the refusal sentence; why_new=Cycle 0123 (Issue 316, F2): P06's service worker shared its only page with the settings page's files although the skill asked for a page per context; seam=none; no_claim=that an editor AI follows the sentences
test('the skill and the README say a browser extension Wiki gives each runtime context and extension page a page that names mostly its own context', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    skill.includes(
      "Also give each extension page the code opens itself, such as a full-page or settings page that no manifest key declares, a page of its own. A page about one context names mostly that context's files, more than any other context's (it may also cite another context's files, and shared files such as the manifest, the README or a shared library count for none), and the renderer refuses a Wiki that leaves a context without such a page.",
    ),
  )
  assert.ok(
    readme.includes(
      "The generator also refuses a browser-extension Wiki that gives a runtime context or an extension page the extension opens itself no page of its own, one whose sources name more of that context's files than of any other context's.",
    ),
  )
})

// Value: protects=the bundled DeepWiki reference and the learner's README explaining Cargo workspace crate import verification and Cargo `target/` exclusion before the renderer refuses a Rust workspace Wiki; fails_when=references/deepwiki.md or README.md loses the Cargo workspace sentence or `target/` exclusion note; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (packaged docs); no_claim=that an editor AI follows the sentence
test('the bundled skill and the README document Cargo workspace import verification and Cargo target directory exclusion', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    skill.includes(
      "The same rule applies to a Cargo workspace whose included sources hold two or more crates (each with its own `Cargo.toml` declaring `[package] name`, excluding Cargo's `target/` build outputs): a crate's pages must name each other workspace crate its `.rs` code uses (`use`, `extern crate` or a qualified crate path, outside `tests/`, `benches/` and `#[cfg(test)]` code) by its package name, Rust crate identifier, folder or dependency alias together with an imported item (for whole-crate `extern crate` or glob `use`, naming the crate is enough).",
    ),
  )
  assert.ok(
    readme.includes(
      "The same workspace rule applies to a Cargo workspace of two or more crates, each with its own `[package]` `Cargo.toml` among the included sources: for each other workspace crate a crate's `.rs` code uses (via `use`, `extern crate` or a qualified crate path, ignoring `tests/`, `benches/`, `*_test.rs`, `*_tests.rs`, `tests.rs` and `#[cfg(test)]` items), one of its pages names that crate (by package name, Rust crate identifier, folder or dependency alias) and an imported item (for whole-crate `extern crate` or glob `use`, naming the crate is enough), and Cargo `target/` build outputs are excluded from source discovery and added-file Wiki freshness checks while source folders such as `src/target/` stay included.",
    ),
  )
})

// Value: protects=the learner's README describing browser Q&A's Rust indexing behavior named in CHANGELOG 0.2.175.0 (declarations, outer attributes, signatures, control flow, `::`-qualified identifiers, supporting paths, and local module imports); fails_when=extension/README.md loses the Rust browser Q&A sentence; why_new=Cycle 0178 (PR #449 CodeRabbit path-instructions check on CHANGELOG.md:11); seam=none (packaged README text); no_claim=runtime Q&A accuracy (covered by declaredNamesOf/selectWikiSourceLines/answerDeepWikiQuestion tests)
test('the README documents Rust-aware browser Q&A declarations, attributes, route identifiers and local module imports', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'In Rust sources, browser Q&A recognizes Rust declarations (`fn`, `struct`, `enum`, `trait`, `impl`, `mod`, `macro_rules!`, `pub type`, `pub const`, `static` and `static mut`), single- and multi-line `#[…]` outer attributes, `where`/`->`/bare-`{` signatures, `match` and `loop` control flow, `::`-qualified route identifiers, `benches/` and `tests.rs` supporting paths, and local `mod`, `self::`, `super::` and `crate::` module imports while keeping directly named sources alongside their imported targets.',
    ),
  )
  assert.ok(
    readme.includes(
      'Relative Rust paths shadowed in scope by a same-named local `mod`, `struct`, `enum`, `trait`, `union`, non-associated `type` (including in compact `pub(crate)trait` headers), aliased `extern crate`, or non-extern type/module `use` binding resolved through declared `mod` chains from each Cargo target root (following `#[path]` attributes, cross-file `super::` and `self::super::` parents, and chained module aliases) are treated as local, whereas leading `::` paths always resolve to the external crate and value-namespace bindings (`let`, `fn`, uppercase local functions, constants and enum variants), unconditionally disabled `#[cfg(…)]` declarations (`cfg(any())`, `cfg(false)`, `cfg(not(all()))`, `cfg(not(true))`) and unexpanded `macro_rules!` tokens never suppress external crate calls.',
    ),
  )
  assert.ok(
    readme.includes(
      "Independent Cargo workspaces resolve their own `[workspace.dependencies]` (honoring explicit `[package] workspace` paths without falling back to unrelated ancestors), npm packages named `bench` or `benches` remain verified while `bench/` and `benches/` folders inside npm packages stay excluded, the Rust scanner ignores raw identifier `r#use` and Rust 2024 `use <'a>` bounds, strips `as r#ident` aliases, and skips const-generic `{ … }` expressions and long stripped-comment whitespace inside disabled `#[cfg(…)]` items, and Cargo `target/` exclusion also covers `cargo-timings` and two-part official Rust target triples such as `wasm32-wasip1`, `wasm32-wasip2`, `wasm32-wasi`, `wasm32v1-none` and `avr-none`.",
    ),
  )
  assert.ok(
    readme.includes(
      'Direct file matching is case-insensitive on path boundaries (so a shorter path such as `src/lib.rs` does not match inside `crates/a/src/lib.rs`), top-level grouped `use {crate::…}` imports are scanned while raw identifiers `r#use` and `r#mod` are ignored, and multi-file `src/bin/<name>/main.rs` binaries resolve `crate::` imports inside their own binary folder.',
    ),
  )
})

// Value: protects=the bundled DeepWiki reference and README documenting .svelte/.vue/.astro SFC source discovery, Astro frontmatter + <script> workspace import scanning, and physical-line-preserving browser Q&A; fails_when=references/deepwiki.md or extension/README.md drops the SFC guidance; why_new=Cycle 0183 Part 2; seam=none (packaged docs); no_claim=runtime SFC parsing (covered by componentScriptLines and renderWikiWorkspaceImports tests)
test('the bundled skill and the README document .svelte, .vue, and .astro SFC source indexing, Astro frontmatter, and physical-line browser Q&A', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    skill.includes(
      'Single-file components (`.svelte`, `.vue`, `.astro`) are indexed as repository and Wiki code sources under the same hidden, sensitive, generated and lockfile exclusions: for workspace import verification and browser Q&A (declared names, declaration priority, code-unit extraction and local import resolution), Codebook scopes scanning to executable `<script>` elements (including `<script module>`, `<script setup>` and `<script lang="ts">`) plus Astro leading `--- ... ---` frontmatter while ignoring `<template>`, `<style>`, HTML comments and non-JavaScript `<script>` data blocks, and citations must use each symbol\'s exact 1-based physical file line number across frontmatter and multiple `<script>` blocks.',
    ),
  )
  assert.ok(
    readme.includes(
      'in a Vue, Svelte or Astro component (`.svelte`, `.vue`, `.astro`), only its executable `<script>` elements (including `<script module>`, `<script setup>` and `<script lang="ts">`) and Astro\'s leading `--- ... ---` frontmatter are read, while `<template>`, `<style>`, HTML comments and non-JavaScript `<script>` data blocks are ignored, and single-file components participate in repository source discovery and LLM Wiki freshness under the same hidden, sensitive, generated and lockfile exclusions.',
    ),
  )
  assert.ok(
    readme.includes(
      'In single-file components (`.svelte`, `.vue`, `.astro`), browser Q&A scopes declared names, declaration priority, code-unit extraction and local import resolution to Astro frontmatter and executable `<script>` blocks (ignoring `<template>`, `<style>`, HTML comments and non-JavaScript `<script>` data blocks) while preserving exact 1-based physical file line numbers across frontmatter and multiple `<script>` blocks.',
    ),
  )
})

// Value: protects=a figure is chosen by the question of its page, in a plan that stands before the script that fills the pages; fails_when=step 3 loses the question, the soonest answer, the meeting of two mechanisms or the sentence that puts the script after the plan; why_new=Cycle 0210: a chat drew the same kind of figure on all 30 pages of a measured Wiki, and a fact that crossed three pages cost its reader 1,780 words; seam=none; no_claim=that a chat model follows the plan
test('the bundled skill asks for a plan with each page’s question and soonest answer before any script, and one section where two mechanisms meet', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      '**Soonest answer:** the pattern that answers this question soonest, by the table of `references/explainer-patterns.md`. Decide it page by page from the shape of the code. When all pages come out with one kind of figure, you have not decided yet.',
    ),
  )
  assert.ok(
    skill.includes(
      '**Where two mechanisms meet** (one wraps, calls, replaces or goes around the other): one section, on one page, says what passes through both and what goes around one of them, the calls each of them makes on its own included. Its heading names both, and the other pages link to it (`page.html#section-id`) instead of telling it again.',
    ),
  )
  assert.ok(
    skill.includes(
      "Then write the pages, or the script that fills them, from this file: headings, text and figures are the plan's data for each page, and no section, heading or figure comes from the script for all of them.",
    ),
  )
})

// Value: protects=a reader is not told at every paragraph that a Wiki comes from source; fails_when=the skill asks for a label of source-derived statements again, or no longer asks to name reasoning; why_new=Cycle 0210: “Label statements as source-derived” made a chat start all 180 paragraphs and captions with it; seam=none; no_claim=that no chat writes the label
test('the bundled skill asks for no label of source-derived statements, only for reasoning to be named as reasoning', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.equal(skill.includes('Label statements as source-derived'), false)
  assert.ok(
    skill.includes(
      'Everything in a Wiki comes from source, so no sentence says so: never open one with “Source-derived”. Only where a statement goes beyond its cited lines (why somebody wrote it, what a library does with it), say there that it is reasoning.',
    ),
  )
})

// Value: protects=a learner who changes the source of a library knows whether an example of the same repository shows the change; fails_when=the skill no longer asks what the examples run and for the line that decides it; why_new=Cycle 0210: no page of a measured Wiki said it, and its reader gave up after 39 searches; seam=none; no_claim=that the line a chat cites is the one that decides
test('the bundled skill asks the overview of a repository’s examples to say whether they run this checkout or a published version', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      "Where the repository holds examples, demos or templates of itself, their overview says what they run: this checkout, or a published version of it. Cite the line that decides it (the version in an example's manifest, a workspace or alias setting, a script address), so that a reader who changes the source knows whether an example shows the change.",
    ),
  )
})

// Value: protects=the learner's README says what Codebook does for a wide diagram and for code in backticks, and what the refusal of a publish asks to look at again; fails_when=the README loses one of these sentences while the publisher still does it; why_new=Cycle 0210; seam=none; no_claim=the drawing itself (wikiDiagramLayout.test.mjs)
test('the README says that a diagram wider than the article is laid out anew, that backticks show as code, and what the publish check asks to look at twice', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'A flow that is wider than the article, or whose arrow would pass behind a part and read as two arrows, is laid out anew with the same parts and arrows, so that it fits an article in a window of 1300 pixels; a sequence diagram of up to six participants fits it too.',
    ),
  )
  assert.ok(
    readme.includes(
      "Code that the editor AI marked with Markdown's backticks is shown as code.",
    ),
  )
  assert.ok(
    readme.includes(
      'The refusal that shows the chapter tree also names, for a second look, the pages whose flow diagram has no branch, once three or more pages draw one, and words that more than half of all paragraphs and captions start with; the editor AI may publish them as they are.',
    ),
  )
})

// Value: protects=a page's headings are written in the plan, as facts, before a script can bring one frame for all pages, and the chat knows the refusal of a frame; fails_when=the skill loses the headings of the plan with their reason, or the sentence about the refusal; why_new=Cycle 0212: a chat planned each page and then gave all 30 the same six headings, and its reader opened every section of a page to find one answer; seam=none; no_claim=that a chat model follows it
test('the bundled skill asks for each page’s headings in the plan, as facts, and names the refusal of a heading that three pages share', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      '**Headings:** one for each section, stating the fact it holds (`A full queue refuses the job`), never the name of a point of this plan. They stand here, before the script, because a script that brings its own headings gives every page the same ones, and a reader, who chooses by headings alone, then opens every section.',
    ),
  )
  assert.ok(
    skill.includes(
      "The renderer refuses a heading or an outline entry that you write on three or more pages, also when only the page's title or the number of a part (`Part 2:`) differs, except above a list of links, and a Wiki whose pages cite none of the repository's automation files. An update is not held to what the published Wiki had already.",
    ),
  )
})

// Value: protects=a newcomer learns what runs on a pull request, a push or a release; fails_when=the skill no longer names the automation as a part of the source index and the plan, or no longer says that a list by code extension leaves it out; why_new=Cycle 0212: a chat indexed files by their code extension and left the workflows out, two others indexed them and cited none; seam=none; no_claim=what a page says of them
test('the bundled skill counts the automation of a repository’s host among the sources to read and the chapters to plan', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      'and the automation that checks, builds and publishes the repository on its host, also in a hidden folder (`.github/workflows/`, `.gitlab-ci.yml`, `Jenkinsfile`): a list of files made by code extension leaves it out.',
    ),
  )
  assert.ok(
    skill.includes(
      'the automation (what starts each run, what it does, when it is skipped)',
    ),
  )
})

// Value: protects=the learner's README names the two refusals and what an update is not asked for; fails_when=the README loses a sentence while the publisher still refuses; why_new=Cycle 0212; seam=none; no_claim=the refusals themselves (renderWikiHeadings.test.mjs, renderWikiAutomation.test.mjs)
test('the README says that a Wiki is refused for a heading three pages share and for automation no page cites, and what an update is not refused for', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "A repository of any size gets no Wiki with one heading on three or more pages, compared without case, the page's title and the number of a part (`Part 2:`), in the articles or their outlines; only a heading above a list of links may repeat. An update is refused only for headings it writes itself, not for those its pages had already, and not for automation that no page of the published Wiki cited.",
    ),
  )
  assert.ok(
    readme.includes(
      'It also refuses such a Wiki when none of its pages cites the automation that a host runs for your repository',
    ),
  )
})

// Value: protects=a chat reads the functions it explains and not a list of their first lines, and knows what the publisher's second look asks and where an answer belongs; fails_when=the skill loses the sentence about reading whole files, what the look asks, or `leftOut`; why_new=Cycle 0214: a chat wrote 30 pages from the first 18 matching lines of each file, and half of its Wiki's answers missed a step or a part of a condition; seam=none; no_claim=that a chat model reads them
test('the bundled skill asks for whole files behind each explained behavior and says what the second look at the source wants', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      'Read the files whose behavior a page will explain whole: a list of their first lines, or of matches of a pattern, leaves out the condition in the middle and the `catch` at the end, which are what readers ask about.',
    ),
  )
  assert.ok(
    skill.includes(
      'Tell what happens in which order with every step between, what decides with all its parts, and what fails, when, and who learns of it: in the section whose heading asks for it, or in a new one, with the link in the sentence, list item or table row that tells it: a row of links answers nothing.',
    ),
  )
  assert.ok(
    skill.includes(
      "Give a place no reader needs a reason of its own, of at most 200 characters, in the manifest's `leftOut`",
    ),
  )
})

// Value: protects=the learner's README says what the second look asks, what it does not judge, and how to find a heading; fails_when=the README loses one of these sentences while the publisher or the page still does it; why_new=Cycle 0214; seam=none; no_claim=the look (secondLook.test.mjs) and the field (wiki-reader-dom-qa.mjs)
test('the README describes the second look at the source and the field that finds a heading', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'it names up to 120 lines where the code and the workflows that the pages explain decide something, catch a failure or start a run, and of which no page tells beside a link, spread over their files. An update is asked only about files that changed since the published Wiki, at most 40 lines, unless it writes more than half of the pages anew.',
    ),
  )
  assert.ok(
    readme.includes(
      'Press `/` outside a text field to go there, the arrow keys to reach a hit, Enter to open the first hit or the chosen link, and Esc to clear the field.',
    ),
  )
})
