import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  WIKI_ANSWER_LIMIT_CHARS,
  WIKI_READING_PROMPT_MIN_BYTES,
  WIKI_WANTED_PLACE_LINE_LIMIT,
  WIKI_WANTED_READING_LIMIT,
  WIKI_WANTED_READING_ROUNDS,
  WIKI_WIDER_EXCERPTS_LIMIT_BYTES,
} from '../constants'

import { readBundledSkillFile } from './utils/readBundledSkillFile'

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

// Value: protects=the learner's README names the credential-file refusal the generator enforces and every file shape it refuses, so an owner knows which tracked files a Wiki never indexes; fails_when=the README loses the sentence or one of the shapes the renderer refuses; seam=none; no_claim=that the agent never reads such a file while it explores the repository
test('the README says the generator refuses a Wiki that indexes environment files, private keys or password files', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      "The generator refuses a Wiki whose source index holds a file that can hold credentials, and names them: an environment file (`.env`, a name that starts with `.env.`, `.env-` or `.env_`, such as `.env.test`, a name that ends with `.env`, `.envrc` or `.dev.vars`) or a file in a `.env` folder, a private key, key store or variables file (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.p8`, `.ppk`, `.tfvars`), an SSH private key (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, with or without `_sk`) or an `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `.git-credentials`, `credentials` or `credentials.json` file, also when an indexed path is a link to one, cited or not. It also refuses a page with an editor source link (a `vscode://`, `cursor://`, `devin://` or `antigravity-ide://` link to Codebook's source handler) to such a file, however the link spells the path, and also when the path is a symbolic link to one. This is a list of names, not a check of the contents. The editor AI then lists those files under the excluded paths, so the published Wiki never indexes or cites them. A Wiki that an earlier version published with such a file stays readable, and its next update lists the file under the excluded paths before it publishes.",
    ),
  )
})

// Value: protects=the Wiki route tells the chat AI every credential file name the renderer refuses, so it keeps them out of includedSources at the start instead of meeting the refusal; fails_when=the skill (from 1.0.92) loses the sentence or a name the renderer refuses, and a chat indexes a tracked .env.test; seam=none; no_claim=that a chat model follows the sentence, which the native credential check covers
test('the bundled skill 1.0.105 names every credential file the renderer refuses and asks for them under excludedPaths', async () => {
  // Arrange / Act
  const skill = await readBundledSkillFile('references/deepwiki.md')

  // Assert
  assert.ok(
    skill.includes(
      '**Never index a file that can hold credentials**, whatever it is used for: an environment file (`.env`, `.env.*`, `.env-*`, `.env_*`, `*.env`, `.envrc`, `.dev.vars`) or a file in a `.env` folder, a private key, key store or variables file (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.p8`, `.ppk`, `.tfvars`), an SSH private key (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, with or without `_sk`), or an `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `.git-credentials`, `credentials` or `credentials.json` file.',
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
      'Beside a sentence stands a link such as `Table.tsx:21` that opens the line it rests on in your editor, and under the answer one line such as `2 sources · what was not read` opens the list of all cited lines and what the model did not see. A file that changed after the Wiki was made, and an answer that names no source line, are named under the answer without a press. A citation of a line the model was not sent, also inside a range of lines, is left out and counted among what was not read, and the rest of the answer stays; one that the model closes with one bracket, or in which it puts each place in brackets of its own, is a link all the same.',
    ),
  )
})

// Bug: a learner who put a key into a constant could not learn whether a question sends it.
test('the README says which values of the source do not leave for the model, which can, and where the conversation is kept', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'Of the source only written values that could themselves be a credential read `[masked]`; the code around them goes to the model as it stands.',
    ),
  )
  assert.ok(
    readme.includes(
      "A password that is an ordinary word is therefore hidden only where such a name gives it: `login('ann', 'sunflower')` is sent as it stands.",
    ),
  )
  assert.ok(
    readme.includes(
      "Codebook keeps the last 20 turns of each Wiki, 512 KB at most, in the editor's workspace storage on this computer, so an editor restart keeps them; the Wiki folder holds none of it. Once the Wiki excludes a file or no longer includes it, an answer written from that file and every answer after it are neither shown, within 20 seconds also on a page that is open, nor told to the model again; your next question starts anew.",
    ),
  )
})

// Bug: the answer said that omitted lines kept it from the point, and nothing told the learner how much of a file a question reads.
test('the README names how much of a file a question reads, when the model may ask for more, and how long an answer may be, with the numbers of the product', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  for (const [limit, value, words] of [
    [WIKI_WIDER_EXCERPTS_LIMIT_BYTES, 65_536, 'at most 64 KB'],
    [WIKI_WANTED_READING_LIMIT, 4, 'up to four files, places such as'],
    [WIKI_WANTED_PLACE_LINE_LIMIT, 200, '(200 lines at most)'],
    [WIKI_WANTED_READING_ROUNDS, 2, 'at most twice for a question'],
    [WIKI_READING_PROMPT_MIN_BYTES, 32_768, 'takes less than 32 KB'],
    [WIKI_ANSWER_LIMIT_CHARS, 12_000, 'longer than 12,000 characters'],
  ] as const) {
    assert.equal(limit, value)
    assert.ok(readme.includes(words), words)
  }
})

// Value: protects=the learner who looks for the keys of the heading search in the README; fails_when=the sentence with the keys is gone; no_claim=that the keys work (wiki-reader-dom-qa)
test('the README names the keys of the field that finds a heading', async () => {
  // Arrange / Act
  const readme = await readPackagedReadme()

  // Assert
  assert.ok(
    readme.includes(
      'Press `/` outside a text field to go there, the arrow keys to reach a hit, Enter to open the first hit or the chosen link, and Esc to clear the field.',
    ),
  )
})

// Value: protects=the owner's rule that the AI decides what a codebase needs explained: neither the skill nor the README asks for a number of pages, characters or figures, a page for each file, or a chapter by name; fails_when=one of the removed demands comes back; no_claim=every other way to word such a demand
test('neither the skill nor the README demands a number, a figure or a chapter of a Wiki', async () => {
  // Arrange
  const guidance = [
    await readBundledSkillFile('SKILL.md'),
    await readBundledSkillFile('references/deepwiki.md'),
    await readPackagedReadme(),
  ].join('\n')

  // Act
  const demands = [
    /at least \d[\d,]* (?:pages?|words|figures?|chapters?|characters of explanation)/i,
    /one page per \d/i,
    /figure on every page/i,
    /needs? (?:an?|one) \*\*(?:Examples|Testing)\*\*/i,
    /coverageExceptions|leftOut|--checked-tree/,
  ].flatMap((demand) => demand.exec(guidance)?.[0] ?? [])

  // Assert
  assert.deepEqual(demands, [])
})
