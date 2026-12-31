import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { link, lstat, mkdir, open, readFile, readdir, readlink, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { hostname, uptime } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, posix, relative, resolve, sep, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { articleTextOf, browserAddressText, codeLeftOutOf, foldersAbove, isCredentialPath, isExcludedPath, isReadableIndex, isSameProjectRoot, LANGUAGE_TAG, linkedPathOf, loadFigureReader, READ_WITHOUT_WAITING, realPlaceOf, renderWikiPages, ROOT_FOLDER, sourceOfLink } from './render-wiki.mjs';
import { withAttributeValues } from './render-wiki-diagrams.mjs';
import { citedFilesOf, citedPathsOfPage, DOCUMENT_EXTENSIONS, DRAFT_FOLDER, draftHashesOf, draftOfWiki, draftRefusalOf, folderNumberOf, indexedKindsOf, linkOnWayTo, openDraftsOf, ownRecordOf, pageOf, pathsWithoutWordsOf, readDraft, RUN_RECORD } from './wiki-draft.mjs';

const MANIFEST = 'codebook-wiki.json';
const RECEIPT = 'codebook-publication.json';
const HASH = /^[a-f0-9]{64}$/;
const reserved = path => [MANIFEST, RECEIPT].includes(path.split('/')[0].toLowerCase());
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const safePath = path => typeof path === 'string' && path !== '' && !isAbsolute(path) && !/[\\\x00-\x1f]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..');
const isMissing = error => error.code === 'ENOENT';
/** The system errors of a move or a removal that passes once another process lets go of the folder or file: Windows answers them while an indexer, a virus scanner or a watcher holds it for a moment. Read by {@link retriedWhilePassing}. */
const PASSING_RENAME_ERRORS = ['EPERM', 'EBUSY'];
/** How many times {@link retriedWhilePassing} tries a move or a removal that fails with a passing error, and by how much its wait before the next try grows each time, in milliseconds: at most 2.25 seconds of waiting in all. */
const RENAME_TRIES = 10, RENAME_RETRY_STEP_MS = 50;
/** The marks on a step's refusal that a reader further out checks, which {@link refusalWithKeptRecordOf} carries onto the refusal it makes anew: the path of a record whose look failed, and the flags of a refusal after a swap of the path, of a failed read of the candidate, of a candidate not synced and of a recovery that another superseded. Read by {@link marksOf}. */
const REFUSAL_MARKS = ['unreadRecordPath', 'isHoldRefusal', 'isCandidateReadFailure', 'isUnsyncedCandidate', 'isSupersededRestore'];
/** The permission bits a copy of a learner's file takes from its original: read, write and execute for the owner, the group and others (octal 777), never a setuid, setgid or sticky bit. Read by {@link copyLearnerFiles}. */
const COPIED_MODE_BITS = 0o777;
/** The flags with which a file or a folder is opened to be synced: read-only and never waiting on a FIFO put at the path since the look (`O_NONBLOCK`; none on Windows). A link is followed as before. Read by {@link syncFolder}. */
const SYNC_WITHOUT_WAITING = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
/** The errors with which a system answers the open with `O_NOFOLLOW` of a link: `ELOOP` on Linux and macOS, `EMLINK` on FreeBSD. Read by {@link readRegularFile}. */
const LINK_AT_OPEN_ERRORS = ['ELOOP', 'EMLINK'];

/** Runs a move or a removal of a folder or file, and runs it again, a bounded number of times with a growing wait ({@link RENAME_TRIES}), while it fails with an error that passes once another process lets go of the entry ({@link PASSING_RENAME_ERRORS}); any other error, and the last passing one, is passed on at once. Called by {@link renameRetried} and {@link unlinkRetried}. @param call - The move or the removal. @returns What the call resolves with. @throws What its last try rejects with. @example await retriedWhilePassing(() => unlink('/repo/.codebook/wiki.publish-lock.json')) // resolves after a passing EBUSY */
async function retriedWhilePassing(call) {
  for (let tries = 1; ; tries++) {
    try { return await call(); }
    catch (error) {
      if (!PASSING_RENAME_ERRORS.includes(error.code) || tries >= RENAME_TRIES) throw error;
      await delay(tries * RENAME_RETRY_STEP_MS);
    }
  }
}

/** Moves a folder or file as `rename` does, tried again while the move fails with an error that passes ({@link retriedWhilePassing}). Called by {@link publishWiki} for the moves of the swap, by {@link undoRefusedPublish} for the move of the prior Wiki back, by {@link replaceOwnFileThrough} for the move of a file into its name, and by {@link restorePriorWiki} and {@link restoreManifest} for the moves of a recovery. @throws What the last try of `rename` rejects with. @example await renameRetried('/repo/.codebook/wiki', '/repo/.codebook/wiki.previous-1') // resolves after a passing EBUSY */
async function renameRetried(from, to) {
  return retriedWhilePassing(() => rename(from, to));
}

/** Removes a file as `unlink` does, tried again while the removal fails with an error that passes ({@link retriedWhilePassing}). Called by {@link takePublishLock} for the release of the publish lock, by {@link publishJournalWriterOf} for the publish's removal of its journal, by {@link runRecovery}, {@link endStoppedLock} and {@link endLockOfRun} for the recovery's removals of the journal and the lock, and by {@link releaseClaims} for the claims. @throws What the last try of `unlink` rejects with. @example await unlinkRetried('/repo/.codebook/wiki.publish-lock.json') // resolves after a passing EBUSY */
async function unlinkRetried(path) {
  return retriedWhilePassing(() => unlink(path));
}

/** Whether bytes start with a signature, at an offset: a format's first bytes. Called by the tests of {@link RASTER_ASSET_FORMATS}. @example startsWith(Buffer.from('GIF89a'), 'GIF89a') // => true */
const startsWith = (bytes, signature, at = 0) => bytes.subarray(at, at + signature.length).equals(Buffer.from(signature, 'latin1'));

/** The brands an ISO media file names in its first box (`ftyp`): the major brand, then each compatible one, up to the box's end. Called by the AVIF test of {@link RASTER_ASSET_FORMATS}. @example brandsOf(Buffer.from('\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1avif', 'latin1')) // => ['mif1', 'mif1', 'avif'] */
const brandsOf = bytes => {
  const end = Math.min(bytes.length, bytes.length >= 4 ? bytes.readUInt32BE(0) : 0), brands = [bytes.toString('latin1', 8, 12)];
  // The compatible brands follow the minor version, four bytes each.
  for (let at = 16; at + 4 <= end; at += 4) brands.push(bytes.toString('latin1', at, at + 4));
  return brands;
};

/** The formats an asset may have, by its extension in lower case, each with the test of the bytes it starts with: the raster images an article shows. Nothing else may be an asset: an HTML, SVG, script or style file would run or fetch in a page opened from disk, where no reader sends a policy. Read by {@link formatTestOf}. */
const RASTER_ASSET_FORMATS = {
  png: bytes => startsWith(bytes, '\x89PNG\r\n\x1a\n'),
  jpg: bytes => startsWith(bytes, '\xff\xd8\xff'),
  jpeg: bytes => startsWith(bytes, '\xff\xd8\xff'),
  gif: bytes => startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a'),
  webp: bytes => startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8),
  avif: bytes => startsWith(bytes, 'ftyp', 4) && brandsOf(bytes).some(brand => brand === 'avif' || brand === 'avis'),
};

/** The test of the bytes an asset must start with, by its extension in lower case ({@link RASTER_ASSET_FORMATS}); one that no bytes pass for any other extension. Called by {@link requireRasterAsset}. @example formatTestOf('assets/flow.PNG')(bytes) // => true for the bytes of a PNG image */
const formatTestOf = path => {
  const extension = extname(path).slice(1).toLowerCase();
  return Object.hasOwn(RASTER_ASSET_FORMATS, extension) ? RASTER_ASSET_FORMATS[extension] : () => false;
};

/** Refuses an asset of a candidate that is no raster image ({@link RASTER_ASSET_FORMATS}) by its extension and by its first bytes, before anything is written; the asset is read as a regular file of the stage, never through a link ({@link regularBytes}). The learner's own files in the Wiki folder, which no manifest lists, are not judged. Called by {@link readCandidateManifest} for every asset the candidate's manifest lists. @example await requireRasterAsset('/repo/.codebook/next', 'assets/notes.html') // throws: Wiki asset assets/notes.html is not a PNG, JPEG, GIF, WebP or AVIF image by its name or its first bytes. … */
async function requireRasterAsset(stage, path) {
  if (!formatTestOf(path)(await regularBytes(join(stage, path))))
    throw new Error('Wiki asset ' + path + ' is not a PNG, JPEG, GIF, WebP or AVIF image by its name or its first bytes. Nothing was written. Convert it to one of these formats, or delete the file from the stage and its entry from assets, then publish again.');
}

/** The refusal of a Wiki manifest that is no JSON object: one a cloned repository carries may hold any text, which the parser's error would quote. Read by {@link parseManifest} and {@link manifestSyntaxRefusalOf}. */
const INVALID_MANIFEST_REFUSAL = 'The Wiki manifest is not a JSON object; its text is not repeated here.';

/** The whitespace JSON allows between its tokens. Read by {@link jsonSyntaxErrorOffsetOf}. */
const JSON_WHITESPACE = new Set([' ', '\t', '\n', '\r']);
/** A JSON string and a JSON number, each from where it starts, as RFC 8259 writes them. Read by {@link jsonScalarEndOf}. */
const JSON_STRING = /"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y, JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** Where a JSON value without parts that starts at an offset ends: a string, a number, `true`, `false` or `null`. Called by {@link valueStep} and {@link keyStep}. @returns The offset after it; undefined where none starts there. @example jsonScalarEndOf('[true]', 1) // => 5 */
function jsonScalarEndOf(text, at) {
  for (const pattern of [JSON_STRING, JSON_NUMBER]) {
    pattern.lastIndex = at;
    if (pattern.test(text)) return pattern.lastIndex;
  }
  const literal = ['true', 'false', 'null'].find(word => text.startsWith(word, at));
  return literal === undefined ? undefined : at + literal.length;
}

/** The state a JSON walk is in after a whole value ({@link JSON_STEPS}): a comma or the end of the container that holds it, or the end of the text at the top. Called by the steps of {@link JSON_STEPS}. @param open - The open objects and arrays, innermost last. @example stateAfterValue(['[']) // => 'comma-or-end' */
const stateAfterValue = open => open.length > 0 ? 'comma-or-end' : 'end';

/** The step of a JSON walk that closes the innermost object or array, at the offset of its end ({@link JSON_STEPS}). Called by the steps of {@link JSON_STEPS} where an end may come. @returns The offset after the end and the state after the container. @example closeContainer(3, ['[']) // => { at: 4, expected: 'end' } */
function closeContainer(at, open) {
  open.pop();
  return { at: at + 1, expected: stateAfterValue(open) };
}

/** The step of a JSON walk where a value must start: an object or an array opens, or a value without parts is read whole ({@link jsonScalarEndOf}). Called by the steps of {@link JSON_STEPS} for a value. @returns The offset after the token and the state after it; undefined where no value starts there. @example valueStep('[1]', 0, []) // => { at: 1, expected: 'value-or-end' } */
function valueStep(text, at, open) {
  const char = text[at];
  if (char === '{' || char === '[') {
    open.push(char);
    return { at: at + 1, expected: char === '{' ? 'key-or-end' : 'value-or-end' };
  }
  const end = jsonScalarEndOf(text, at);
  return end === undefined ? undefined : { at: end, expected: stateAfterValue(open) };
}

/** The step of a JSON walk where an object's key must stand: a whole string ({@link jsonScalarEndOf}). Called by the steps of {@link JSON_STEPS} for a key. @returns The offset after the key and the state of the colon; undefined where no string starts there. @example keyStep('{"a":1}', 1) // => { at: 4, expected: 'colon' } */
function keyStep(text, at) {
  const end = text[at] === '"' ? jsonScalarEndOf(text, at) : undefined;
  return end === undefined ? undefined : { at: end, expected: 'colon' };
}

/** The step of a JSON walk after a value inside an object or an array: the end of that container, or a comma, after which a key or a value comes. Called by the steps of {@link JSON_STEPS}. @returns The offset after the token and the state after it; undefined for any other token. @example commaOrEndStep('[1,2]', 2, ['[']) // => { at: 3, expected: 'value' } */
function commaOrEndStep(text, at, open) {
  const isInObject = open.at(-1) === '{';
  if (text[at] === (isInObject ? '}' : ']')) return closeContainer(at, open);
  return text[at] === ',' ? { at: at + 1, expected: isInObject ? 'key' : 'value' } : undefined;
}

/** The steps of a JSON walk ({@link jsonSyntaxErrorOffsetOf}), by what may come next: a value, a value or the end of an array, a key, a key or the end of an object, a colon, a comma or the end of the open container, or the end of the text. Each step is given the text, the offset of the next token after whitespace and the open objects and arrays, and answers the offset after the token with the state after it, or undefined where the token cannot stand there. A container closes where its end may come: at once after it opened, or after one of its values. */
const JSON_STEPS = {
  value: valueStep,
  'value-or-end': (text, at, open) => text[at] === ']' ? closeContainer(at, open) : valueStep(text, at, open),
  key: keyStep,
  'key-or-end': (text, at, open) => text[at] === '}' ? closeContainer(at, open) : keyStep(text, at),
  colon: (text, at) => text[at] === ':' ? { at: at + 1, expected: 'value' } : undefined,
  'comma-or-end': commaOrEndStep,
  end: () => undefined,
};

/** Where a text stops being JSON: the offset of the first token that cannot stand where it stands (the start of a string, a number or a word that is not whole there), or the text's length where it ends too early. It walks the text with a stack of the open objects and arrays, one step for each token ({@link JSON_STEPS}), so no depth of nesting exhausts the call stack. Called by {@link manifestSyntaxRefusalOf} once the parser refused the text, since the parser's message names no position for every error and quotes the text for some. @returns The offset; undefined for a text that is JSON. @example jsonSyntaxErrorOffsetOf('[1,]') // => 3 */
function jsonSyntaxErrorOffsetOf(text) {
  const open = [];
  let at = 0, expected = 'value';
  for (;;) {
    while (JSON_WHITESPACE.has(text[at])) at++;
    // The text may end only after its one value.
    if (at >= text.length) return expected === 'end' ? undefined : at;
    const step = JSON_STEPS[expected](text, at, open);
    if (step === undefined) return at;
    ({ at, expected } = step);
  }
}

/** The refusal of a Wiki manifest that starts with a UTF-8 byte order mark, which JSON does not allow and the parser reads as a break at line 1, column 1: a tool may write one before the text (PowerShell 5.1's `Set-Content -Encoding UTF8`), and the agent sees no error in the text itself. The publisher does not read past the mark, since the extension's reader parses the manifest too. Read by {@link manifestSyntaxRefusalOf}. */
const BYTE_ORDER_MARK_MANIFEST_REFUSAL = 'The Wiki manifest is not a JSON object: it starts with a UTF-8 byte order mark, which JSON does not allow before its first value (PowerShell 5.1’s Set-Content -Encoding UTF8 writes one). Write the file again as UTF-8 without that mark; its text is not repeated here.';

/** The refusal of a Wiki manifest that is no JSON, with the line and the column where its syntax breaks ({@link jsonSyntaxErrorOffsetOf}), both numbers, so the agent finds its own error in a candidate it edits and no text of the manifest is repeated; {@link BYTE_ORDER_MARK_MANIFEST_REFUSAL} for one that starts with a UTF-8 byte order mark, the first break there; {@link INVALID_MANIFEST_REFUSAL} where no place is found. Called by {@link parseRecordOf} for {@link parseManifest}. @param text - The manifest as the parser read it, where a UTF-8 byte order mark stands as U+FEFF. @example manifestSyntaxRefusalOf('{\n  "pages": [1,]\n}') // => 'The Wiki manifest is not a JSON object: its JSON syntax breaks at line 2, column 15; its text is not repeated here.' */
function manifestSyntaxRefusalOf(text) {
  // The mark is no whitespace of JSON: the parser refuses it before the first value.
  if (text.startsWith('\uFEFF')) return BYTE_ORDER_MARK_MANIFEST_REFUSAL;
  const offset = jsonSyntaxErrorOffsetOf(text);
  if (offset === undefined) return INVALID_MANIFEST_REFUSAL;
  const before = text.slice(0, offset);
  return 'The Wiki manifest is not a JSON object: its JSON syntax breaks at line ' + before.split('\n').length + ', column ' + (offset - before.lastIndexOf('\n')) + '; its text is not repeated here.';
}

/** Parses inventory for {@link publishWiki} and recovery before any owned file can be replaced: the manifest of the Wiki, of the kept prior Wiki or of a candidate, and the one a record retains. A manifest that is no JSON is refused with the line and the column where its syntax breaks ({@link manifestSyntaxRefusalOf}), and JSON that is no object with {@link INVALID_MANIFEST_REFUSAL} ({@link parseRecordOf}), so none of its text reaches the agent. @param namesProject - How the manifest's project is compared with `projectRoot`: {@link isSameProjectRoot} for the opened project, {@link isSameWrittenRoot} for one a record names. @throws Those refusals, and the refusal of a manifest that names another project, no whole inventory or an unsafe path. @example parseManifest(bytes, '/repo') */
function parseManifest(bytes, projectRoot, namesProject = isSameProjectRoot) {
  const manifest = parseRecordOf(bytes, INVALID_MANIFEST_REFUSAL, manifestSyntaxRefusalOf);
  if (manifest.schemaVersion !== 1 || !namesProject(manifest.repositoryRoot, projectRoot) || !Array.isArray(manifest.pages) || !Array.isArray(manifest.assets))
    throw new Error('The Wiki manifest does not identify this project and a complete page inventory.');
  const owned = new Set(['index.html', ...manifest.pages.map(page => page?.path), ...manifest.assets]);
  if ([...owned].some(path => !safePath(path) || reserved(path))) throw new Error('The Wiki manifest contains an unsafe or reserved owned path.');
  return { manifest, owned };
}

/** Whether the project roots that a manifest and its publication record name are one text, in whatever Unicode form. Both may come from a cloned repository and name no folder of this computer, so the disk is not asked: on Windows a look at `\\host\share` alone opens a connection to that host. Called by {@link parsePublishedManifest}. @example isSameWrittenRoot('/old/caf\u00e9', '/old/cafe\u0301') // => true */
const isSameWrittenRoot = (manifestRoot, recordRoot) => typeof manifestRoot === 'string' && manifestRoot.normalize('NFC') === recordRoot.normalize('NFC');

/** Parses the manifest of a published Wiki: the text its record keeps, or the manifest file of a Wiki without one. The manifest names the opened project, or the one its record names. Called by {@link inspectOutput} and {@link publishedManifestOf}. @param receipt - The publication record; undefined for a Wiki without one. @throws The refusals of {@link parseManifest}, and that of a source index that cannot be read ({@link UNREADABLE_INDEX_REFUSAL}). @example parsePublishedManifest(bytes, undefined, '/repo') // => { manifest, owned } */
function parsePublishedManifest(bytes, receipt, root) {
  const parsed = receipt === undefined || receipt.repositoryRoot === root ? parseManifest(bytes, root) : parseManifest(bytes, receipt.repositoryRoot, isSameWrittenRoot);
  if (!isReadableIndex(parsed.manifest.includedSources)) throw new Error(UNREADABLE_INDEX_REFUSAL);
  return parsed;
}
/** The refusal of a published Wiki whose source index is no list of files in their plain form, which only a crafted or damaged manifest holds; the extension refuses it too. None of its text is repeated. Read by {@link parsePublishedManifest}. */
const UNREADABLE_INDEX_REFUSAL = 'The manifest of the published Wiki lists its source files in a form that cannot be read: each has to stand there once, by its path below the project, with “/” and without “.” or “..”, and with its SHA-256. Nothing was changed. Move the Wiki folder aside, then prepare again, which begins a new Wiki.';

/** Reads publisher metadata and owned files without accepting a symlink or special file: the look at the path refuses them, and the read goes through a handle that cannot wait on a FIFO put at the path since the look and follows no link put there ({@link readRegularFile}). A regular file put at the path since the look is read as it was before: the metadata files are replaced by their writers, each whole. @example await regularBytes('/wiki/codebook-wiki.json') */
async function regularBytes(path, optional = false) {
  let stat;
  try { stat = await lstat(path); } catch (error) { if (optional && isMissing(error)) return undefined; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Wiki publication requires a regular file: ' + path);
  const reading = readRegularFile(path, 'Wiki publication requires a regular file: ' + path).then(({ bytes }) => bytes);
  // A file that another process removed between the look and the read is a missing one, as it is when the look finds nothing.
  return optional ? reading.catch(error => { if (isMissing(error)) return undefined; throw error; }) : reading;
}

/** Reads a file whole through one handle that was opened without waiting and without following a link ({@link READ_WITHOUT_WAITING}), and answers its bytes with the handle's status, read before the bytes: the handle must be a regular file, and, where `looked` is given, the file of that look (the same device and file id), so a FIFO, a link or another file put at the path between the look and the open is refused and never read. Called by {@link regularBytes}, {@link readLearnerFile} and {@link regularFileOf}. @param path - The file's path, which the caller looked at. @param refusal - The message of the refusal of an entry that is no regular file, or no longer the file the look found. @param looked - The look's status with bigint ids; none where only a regular file is required. @returns The bytes and the handle's status. @throws An error with `refusal` for a link at the path, a handle that is no regular file or another file than the look found; what the open, the status read or the read rejects with otherwise. @example await readRegularFile('/repo/.codebook/wiki/manual.sh', 'A manual Wiki file changed during publication: /repo/.codebook/wiki/manual.sh', await lstat('/repo/.codebook/wiki/manual.sh', { bigint: true })) // => { bytes: <Buffer …>, status: BigIntStats { … } } */
async function readRegularFile(path, refusal, looked) {
  let handle;
  try { handle = await open(path, READ_WITHOUT_WAITING); }
  catch (error) { throw LINK_AT_OPEN_ERRORS.includes(error.code) ? new Error(refusal, { cause: error }) : error; }
  try {
    const status = await handle.stat({ bigint: true });
    // An entry that is no regular file, or not the file the look found, was put at the path since the look: its bytes are not read.
    if (!status.isFile() || (looked !== undefined && !isSameFile(status, looked))) throw new Error(refusal);
    return { bytes: await handle.readFile(), status };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Inventories stage/output for the shared publisher; linked and special files remain untouched. @example await listFiles('/repo/.codebook/wiki') */
async function listFiles(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Wiki publication refuses a linked file: ' + path);
    if (entry.isDirectory()) files.push(...await listFiles(directory, path));
    else if (entry.isFile()) files.push(path);
    else throw new Error('Wiki publication refuses a special file: ' + path);
  }
  return files;
}

/** Whether a real path is the project root itself or lies below it. Called by {@link isRealPathInProject} and {@link isWhereItWasResolved}. @example isInProject('/repo', '/repo/.codebook') // => true; isInProject('/repo', '/elsewhere') // => false */
const isInProject = (root, path) => { const within = relative(root, path); return within === '' || !isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep); };

/** Whether the real path of an entry lies in the project; an entry whose real path the system cannot name (`EACCES` for a folder of another user, `EINVAL` for some junctions on Windows) counts as one that leaves it, so it is refused inside the project with the sentence of a link instead of the system's error. Called by {@link isOwnFolder} and {@link enteredProjectAt}. @example await isRealPathInProject('/repo/.codebook', '/repo') // => true for a folder of the project's own */
const isRealPathInProject = (path, root) => realpath(path).then(real => isInProject(root, real), () => false);

/** Looks at one entry without following it; called by {@link enteredProjectAt}, {@link requireRegularFolder}, {@link restoreFinalized}, {@link restoreStoppedCandidate}, {@link finalizingFilesIn} and {@link removeFileOfRun}. @returns The entry's status, or undefined when nothing stands there. @example await lookAt('/repo/.codebook') // => undefined in a project without it */
const lookAt = path => lstat(path).catch(error => { if (isMissing(error)) return undefined; throw error; });

/** Whether an entry is a directory as a look without following answers it: no link and no file. Called by {@link isOwnFolder} and {@link makeScratchFolder}. @example isRegularFolder(await lstat('/repo/.codebook/wiki')) // => true for a folder */
const isRegularFolder = stat => stat.isDirectory() && !stat.isSymbolicLink();

/** Whether an entry is a folder of the project's own: a directory as a look without following answers it and, where `mustStayInProject` holds, one whose real path stays in the project, so a junction on Windows to another volume, which lstat calls a directory, is none. Called by {@link requireOwnFolder}, {@link requireRegularFolder} and {@link restoreStoppedCandidate}. @example await isOwnFolder('/repo/.codebook', stat, '/repo', true) // => false while `.codebook` leads out of the project */
const isOwnFolder = async (path, stat, root, mustStayInProject) => isRegularFolder(stat) && (!mustStayInProject || await isRealPathInProject(path, root));

/** The refusal of a Wiki folder that is no folder of its own, for {@link locations}; the same sentence for a link, a file and a junction that leads out of the project. @example outputRefusalOf('/repo/.codebook/wiki') // => 'The Wiki folder /repo/.codebook/wiki is a link, a file or a folder that leads out of the project. …' */
const outputRefusalOf = path => 'The Wiki folder ' + path + ' is a link, a file or a folder that leads out of the project. Nothing was written. Replace it with a real folder, or choose an output folder outside the project.';

/** The refusal of a stage beside the Wiki folder that is no folder of its own, for {@link locations}; its step is the stage's own. @example stageRefusalOf('/repo/.codebook/wiki.stage-1') // => 'The Wiki stage /repo/.codebook/wiki.stage-1 is a link, a file or a folder that leads out of the project. …' */
const stageRefusalOf = path => 'The Wiki stage ' + path + ' is a link, a file or a folder that leads out of the project. Nothing was written. Remove it, then prepare the Wiki again.';

/** The refusal of an output inside the project whose path passes through a folder that is no folder of the project's own, for the path it names; for {@link requireOwnFolder} and {@link holdOfPath}. @example linkedPathRefusalOf('/repo/.codebook') // => 'The Wiki output lies inside the project, but its path passes through a link or an entry that is no folder of the project’s own: /repo/.codebook. …' */
const linkedPathRefusalOf = path => 'The Wiki output lies inside the project, but its path passes through a link or an entry that is no folder of the project’s own: ' + path + '. Nothing was written. Replace it with a real folder, or choose an output folder outside the project.';

/** The refusal of the prior Wiki an interrupted publish kept beside the Wiki folder when it is no folder of its own, for {@link recoverWikiPublication}; recovery moves nothing then. @example backupRefusalOf('/repo/.codebook/wiki.previous-1') // => 'The prior Wiki kept at /repo/.codebook/wiki.previous-1 is a link, a file or a folder that leads out of the project. …' */
const backupRefusalOf = path => 'The prior Wiki kept at ' + path + ' is a link, a file or a folder that leads out of the project. Nothing was moved. Inspect it, then run --recover again.';

/** Refuses an entry on the output's path inside the project that is no folder of the project's own: a link, a file, or a folder whose real path leaves the project (a junction on Windows that lstat calls a directory). Called by {@link enteredProjectAt} for the folders above the output; the output and its stage are held to the same rule by {@link requireRegularFolder} through {@link isOwnFolder}. @example await requireOwnFolder('/repo/wiki-link', stat, '/repo') // throws while wiki-link is a link */
async function requireOwnFolder(path, stat, root) {
  if (!(await isOwnFolder(path, stat, root, true))) throw new Error(linkedPathRefusalOf(path));
}

/** Looks at one entry of the output's path, in the order {@link requireOwnFoldersToOutput} walks it: inside the project it must be a folder of the project's own ({@link requireOwnFolder}); before it, its real path says whether the project begins here. @returns Whether the path is inside the project from this entry on; undefined for a missing entry, below which nothing exists yet. @example await enteredProjectAt('/repo/.codebook', '/repo', true) // => true for a folder of the project's own */
async function enteredProjectAt(path, root, hasEntered) {
  const stat = await lookAt(path);
  if (!stat) return undefined;
  if (hasEntered) await requireOwnFolder(path, stat, root);
  return hasEntered || isRealPathInProject(path, root);
}

/** Refuses an output whose path, once it has entered the project, passes through a link or through an entry that is no folder of the project's own, before anything is created, read or written there: the stage, the journal and the backup lie beside the output, so a cloned repository that carries `.codebook` (or any folder on the way) as a link would have the publisher write outside the project. The folders up to the point where the path enters the project are the learner's choice, as is an output outside the project. Called by {@link locations} first, and by {@link createParentOf} again once the output's parent is made. @returns Whether the output's folder lies inside the project, so the output itself is held to the same rule ({@link requireRegularFolder}); false when a folder on the path is missing, so no output stands there yet. @example await requireOwnFoldersToOutput('/repo/wiki-link/wiki', '/repo') // throws while /repo/wiki-link is a link; => true for /repo/.codebook/wiki */
async function requireOwnFoldersToOutput(requested, root) {
  const parent = dirname(requested);
  let path = parse(parent).root, hasEntered = false;
  for (const part of relative(path, parent).split(sep).filter(Boolean)) {
    path = join(path, part);
    hasEntered = await enteredProjectAt(path, root, hasEntered);
    // Nothing below a missing folder exists yet; the preparation creates it as a folder of the project's own.
    if (hasEntered === undefined) return false;
  }
  return hasEntered;
}


/** Refuses a Wiki folder, a stage beside it or the prior Wiki a publish kept beside it that is no folder of its own, with the sentence `refusalOf` words for it: a link, a file or a special file, and, when the output lies inside the project, a folder whose real path leaves the project (a junction on Windows to another volume, which lstat calls a directory), by the rule {@link requireOwnFolder} holds the folders above it to; a path that holds nothing yet passes. Called by {@link locations} for the output and the stage, and by {@link restorePriorWiki} for the kept prior Wiki before it reads or moves it. @example await requireRegularFolder('/repo/.codebook/wiki', '/repo', true, outputRefusalOf) // throws while wiki is a junction to another volume */
async function requireRegularFolder(path, root, isOutputInProject, refusalOf) {
  const stat = await lookAt(path);
  if (stat && !(await isOwnFolder(path, stat, root, isOutputInProject))) throw new Error(refusalOf(path));
}

/** The folders one recursive mkdir made, deepest first: from the folder it was asked for up to the first one it created, which it answers; none when it created none. Called by {@link createParentOf} and {@link makeFolderHeld}. @example madeFoldersOf('/repo/.codebook', '/repo/.codebook/sub') // => ['/repo/.codebook/sub', '/repo/.codebook'] */
function madeFoldersOf(made, parent) {
  const folders = [];
  // From the folder asked for up to the first one made.
  for (let folder = parent; made !== undefined && folder.length >= made.length; folder = dirname(folder)) folders.push(folder);
  return folders;
}

/** Removes folders the preparation or the publish made, in the order given, each with rmdir: that removes only an empty folder and follows no link at its own name, so a folder that holds something now, or is gone, stays as it is. Called by {@link createParentOf}, {@link prepareWikiStage} and {@link makeFolderHeld} before they refuse, and by {@link removeWritten} after the files it removes. @example await removeMadeFolders(['/repo/.codebook/wiki.stage-1', '/repo/.codebook']) */
async function removeMadeFolders(folders) {
  for (const folder of folders) await rmdir(folder).catch(() => undefined);
}

/** Makes the output's parent, then looks at the output's path again ({@link requireOwnFoldersToOutput}): a folder that was missing at the first look, or that another process swapped for a link since, is refused there, and the folders this call made are removed. The look also says for certain whether the output lies inside the project, since no folder on the path is missing now. Called by {@link locations} for a preparation. @returns Whether the output lies inside the project, and the folders made, deepest first. @example await createParentOf('/repo/.codebook/wiki', '/repo') // => { isOutputInProject: true, madeFolders: ['/repo/.codebook'] } */
async function createParentOf(requested, root) {
  const madeFolders = madeFoldersOf(await mkdir(dirname(requested), { recursive: true }), dirname(requested));
  try { return { isOutputInProject: await requireOwnFoldersToOutput(requested, root), madeFolders }; }
  catch (error) { await removeMadeFolders(madeFolders); throw error; }
}

/** The name of a folder as its real path gives it, so one folder has one name, and so one lock and one journal beside it, whatever name the command line used: on NTFS the short name (`CODEBO~1`) and the long one name one folder, and on macOS and Windows names of another case do. A name that stands as a folder and no link, whose real path lies in the same parent, is read from its real path; a name that is missing, a link, a file or a junction to a folder elsewhere keeps the name it was given, since the folder checks that follow refuse it by that name. Called by {@link locations} for the output and the stage. @param path - The absolute path the command line gave. @returns The last segment of the folder's real path, or of `path` where no folder stands there. @example await realNameOf('C:\\repo\\.codebook\\WIKI~1') // => 'wiki' on NTFS */
async function realNameOf(path) {
  const status = await lookAt(path);
  if (status === undefined || !status.isDirectory() || status.isSymbolicLink()) return basename(path);
  const [real, parent] = await Promise.all([realpath(path), realpath(dirname(path))]);
  // A junction that lstat calls a folder leads to a folder elsewhere: it keeps its name, and the folder checks refuse it by that name.
  return dirname(real) === parent ? basename(real) : basename(path);
}

/** The name a Wiki folder has, or will have once its parent is made, by the rule {@link locations} resolves the output and the stage by: where its parent stands, the parent's real path and the folder's own real name ({@link realNameOf}); where its parent is missing, the real path of the deepest folder above it that stands and the names below that one as given, the names a make gives the folders it makes. An entry whose real path the system cannot name counts as missing. So the folder is named before any folder on its path is made. Called by {@link requireApartFromScratch}. @param path - An absolute path. @returns That path, resolved as far as folders stand. @example await resolvedNameOf('/tmp/repo/.codebook/scratch/new/site') // => '/private/tmp/repo/.codebook/scratch/new/site' on macOS, where /tmp links to /private/tmp, while .codebook is missing */
async function resolvedNameOf(path) {
  const missingNames = [];
  // Up from the folder's parent to the deepest entry the system resolves; the names below that entry stay as given.
  for (let at = dirname(path); ; at = dirname(at)) {
    const real = await realpath(at).catch(() => undefined);
    // A parent that stands names the folder by its real name, as locations does; below a missing folder nothing stands, so the name stays as given.
    if (real !== undefined) return join(real, ...missingNames.reverse(), missingNames.length === 0 ? await realNameOf(path) : basename(path));
    if (dirname(at) === at) return path;
    missingNames.push(basename(at));
  }
}

/** The Wiki output by its parent's real path and its own real name ({@link realNameOf}), refused when it is the project root or a folder that holds it; an output inside the project (the default `.codebook/wiki`) or outside it is accepted. Called by {@link locations} once the output's parent stands. @param requested - The output's absolute path as the command line named it. @param root - The project root's real path. @throws The refusal of the project root or a folder above it. @example await outputNamedIn('/repo/.codebook/wiki', '/repo') // => '/repo/.codebook/wiki' */
async function outputNamedIn(requested, root) {
  const output = join(await realpath(dirname(requested)), await realNameOf(requested));
  const within = relative(output, root);
  if (!isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep)) throw new Error('The Wiki output cannot be the project root or a folder that contains it. A folder inside the project, such as .codebook/wiki, is accepted.');
  return output;
}

/** The stage the command line names, by its parent's real path and its own real name ({@link realNameOf}), refused unless it is a sibling of the output and not the output itself. Called by {@link locations} after {@link outputNamedIn}. @param stageDirectory - The stage as the command line named it. @param output - The output as {@link outputNamedIn} named it. @throws The refusal of a stage that is no distinct sibling. @example await stageBesideOutput('/repo/.codebook/wiki.stage-1', '/repo/.codebook/wiki') // => '/repo/.codebook/wiki.stage-1' */
async function stageBesideOutput(stageDirectory, output) {
  const stage = join(await realpath(dirname(resolve(stageDirectory))), await realNameOf(resolve(stageDirectory)));
  if (dirname(stage) !== dirname(output) || stage === output) throw new Error('The Wiki stage must be a distinct sibling of its output.');
  return stage;
}

/** Resolves paths for {@link prepareWikiStage}, {@link publishWiki} and recovery without following directory aliases: the output, the stage, and beside the output the journal and the publish lock ({@link takePublishLock}). With `refuseScratch`, which the preparation and the publish pass, an output or a stage that meets `.codebook/scratch` is refused before the output's parent is made, so that refusal makes and removes nothing ({@link requireApartFromScratch}), and again by the names this call answers ({@link requireLocatedApartFromScratch}), which a link another process retargets in between can change; the recovery passes none. @param options.createParent - Whether the output's missing parent is made ({@link createParentOf}), for a preparation. @param options.refuseScratch - Whether an output or a stage that meets `.codebook/scratch` is refused. @example await locations('/repo', '/repo/.codebook/wiki', undefined, { createParent: true, refuseScratch: true }) */
async function locations(projectRoot, outputDirectory, stageDirectory, { createParent = false, refuseScratch = false } = {}) {
  const root = await realpath(projectRoot), requested = resolve(outputDirectory);
  // Checked before the parent is created: a missing folder behind a link would otherwise be made outside the project.
  const isInProjectBefore = await requireOwnFoldersToOutput(requested, root);
  // A step that writes a Wiki or a candidate refuses a folder that meets .codebook/scratch before the output's parent is made, so that refusal makes and removes nothing.
  if (refuseScratch) await requireApartFromScratch(root, requested, stageDirectory);
  const { isOutputInProject, madeFolders } = createParent ? await createParentOf(requested, root) : { isOutputInProject: isInProjectBefore, madeFolders: [] };
  const output = await outputNamedIn(requested, root);
  const stage = stageDirectory === undefined ? undefined : await stageBesideOutput(stageDirectory, output);
  // The names were read again for use: a link on the path that another process pointed into .codebook/scratch since the first check names other folders now, refused here; the folders createParentOf made stay.
  if (refuseScratch) requireLocatedApartFromScratch(root, output, stage);
  // The output and the stage themselves are held to the rule of the folders above them: the prior Wiki is read and the new one written there.
  await requireRegularFolder(output, root, isOutputInProject, outputRefusalOf);
  if (stage !== undefined) await requireRegularFolder(stage, root, isOutputInProject, stageRefusalOf);
  return { root, output, stage, journal: output + '.publish-journal.json', lock: output + '.publish-lock.json', isOutputInProject, madeFolders };
}

/** Validates a captured ownership inventory used by candidate and published receipts. @example validHashes({ 'index.html': hash }) */
function validHashes(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([path, hash]) => safePath(path) && !reserved(path) && typeof hash === 'string' && HASH.test(hash));
}

/** Reads the publication record of a published Wiki, which may name the place the project stood at before ({@link isMovedWithProject}). Called by {@link inspectOutput} and {@link publishedManifestOf}. @param folder - The folder that holds the Wiki. @param output - The Wiki folder it is, or was before a publish moved it aside. @returns Undefined where no record stands. @throws The refusals of {@link parseReceipt}, and that of a record of another project ({@link otherProjectRefusalOf}). @example await readPublishedRecord('/repo/.codebook/wiki', '/repo', '/repo/.codebook/wiki') // => { schemaVersion: 1, kind: 'published', … } */
async function readPublishedRecord(folder, root, output) {
  const bytes = await regularBytes(join(folder, RECEIPT), true);
  if (bytes === undefined) return undefined;
  const receipt = parseReceipt(bytes, () => holdsMergeMarks(bytes) ? mergedWikiRefusalOf(output, root) : INVALID_RECEIPT_REFUSAL);
  if (!isSameProjectRoot(receipt.repositoryRoot, root) && !isMovedWithProject(receipt, root, output)) throw new Error(otherProjectRefusalOf(output));
  if (receipt.kind !== 'published') throw new Error('The prior Wiki publication record is not published.');
  return receipt;
}
/** Whether a file holds the conflict marks of a Git merge. Called by {@link readPublishedRecord} for a record that may be one. @example holdsMergeMarks(Buffer.from('<<<<<<< HEAD\n')) // => true */
const holdsMergeMarks = bytes => /^<{7} /m.test(bytes);
/** The refusal of a Wiki that Git merged: each of two updates wrote every file of it anew, so no mark in them can be settled by hand, and the update after it brings either side to the merged source. `git restore` takes one side whole, without the pages that only the other one has. Called by {@link readPublishedRecord}. @example mergedWikiRefusalOf('/repo/.codebook/wiki', '/repo') // => 'The Wiki publication record holds the conflict marks of a Git merge: … git restore --source=HEAD --staged --worktree -- ".codebook/wiki" …' */
function mergedWikiRefusalOf(output, root) {
  const { folder, path } = gitPlaceOf(output, root);
  return 'The Wiki publication record holds the conflict marks of a Git merge: two updates of this Wiki met, and each had written all of its files. Nothing was changed. Settle no mark by hand. Take the whole Wiki folder of one side: run git restore --source=HEAD --staged --worktree -- ' + quotedForGit(path, 'the Wiki folder’s path') + ' in ' + folder + '. Then update the Wiki, which brings it to the merged source.';
}
/** Where a Git command that names the Wiki folder is run, and the folder's path from there: the project for a Wiki inside it, else the Wiki folder's parent. Called by {@link mergedWikiRefusalOf} and {@link lineEndRefusalOf}. @example gitPlaceOf('/repo/.codebook/wiki', '/repo') // => { folder: '/repo', path: '.codebook/wiki' } */
const gitPlaceOf = (output, root) => isInProject(root, output) ? { folder: root, path: relative(root, output).split(sep).join('/') } : { folder: dirname(output), path: basename(output) };
/** A path between double quotes for a Git command that a refusal gives, or a stand-in where a shell may read a character of it otherwise ({@link QUOTABLE_GIT_PATH}), since a cloned repository names its files. Called by {@link mergedWikiRefusalOf} and {@link movedWikiStepOf}. @param standIn - What the path is, in words. @example quotedForGit('.codebook/wiki/a.html', 'that file’s path') // => '".codebook/wiki/a.html"' */
const quotedForGit = (path, standIn) => '"' + (QUOTABLE_GIT_PATH.test(path) ? path : '<' + standIn + '>') + '"';

/** Reads the publication record of a candidate, which has to name this very project: a candidate of another place is none of this one's. Called by {@link readCandidateRecord} and {@link recoveryState}. @throws The refusal of an invalid record, and that of a candidate of another place. @example readCandidateReceipt(await readFile('/repo/.codebook/next/codebook-publication.json'), '/repo') // => { schemaVersion: 1, kind: 'candidate', … } */
function readCandidateReceipt(bytes, root) {
  const receipt = parseReceipt(bytes);
  if (receipt.repositoryRoot !== root) throw new Error('This Wiki candidate was prepared in another project folder, as one that was renamed or moved since, so it is not used here. Nothing was changed. Run --prepare again; the pages in that candidate stay there to read.');
  return receipt;
}

/** The refusal of a publication record that cannot be read as one. Read by {@link parseReceipt}. */
const INVALID_RECEIPT_REFUSAL = 'The Wiki publication record is invalid; output was preserved.';
/** The refusal of a published Wiki whose record names another project, or another place in this one. The names it holds are not repeated, since a cloned repository carries them. Called by {@link readPublishedRecord}. */
const otherProjectRefusalOf = output => 'The Wiki in ' + output + ' belongs to another project, or to another folder of this one, as its publication record says. Nothing was changed. Choose an output folder of this project (the setting codebook.wikiOutputDirectory), and leave this Wiki as it is.';

/** Parses and checks the bytes of a publication record, whatever project it names. Called by {@link readPublishedRecord} and {@link readCandidateReceipt}, which judge the project. @param unreadRefusalOf - Words the refusal of a text that is no JSON. @returns The record. @throws The refusal of an invalid record or of an invalid retained manifest. @example parseReceipt(await readFile('/repo/.codebook/next/codebook-publication.json')) // => { schemaVersion: 1, kind: 'candidate', … } */
function parseReceipt(bytes, unreadRefusalOf = () => INVALID_RECEIPT_REFUSAL) {
  let receipt;
  try { receipt = JSON.parse(bytes); } catch (cause) { throw new Error(unreadRefusalOf(), { cause }); }
  if (!isReceipt(receipt) || !isValidBaseline(receipt.baseline)) throw new Error(INVALID_RECEIPT_REFUSAL);
  if (!retainsItsManifest(receipt)) throw new Error('The retained Wiki manifest is invalid: it does not fit its digest in ' + RECEIPT + '; output was preserved. Bring that file back as it was published (in a cloned project, with git checkout), then run this command again.');
  return receipt;
}

/** Whether a parsed publication record is of a kind the publisher writes and names a project and an output, in the form of any system. Called by {@link parseReceipt}. @example isReceipt({ schemaVersion: 1, repositoryRoot: '/repo', kind: 'candidate', output: '/repo/.codebook/wiki' }) // => true */
const isReceipt = receipt => receipt?.schemaVersion === 1 && ['candidate', 'published'].includes(receipt.kind) &&
  [receipt.repositoryRoot, receipt.output].every(path => typeof path === 'string' && win32.isAbsolute(path));

/** Whether a published Wiki came here with its project, which was renamed, moved or cloned: its folder stands at the same place in the opened project as in the project its record names. A Wiki that was copied to another place of a project, or that lies in a checkout nested in it, does not, and neither does one outside the project. The extension draws the same line in its `isWikiMovedWithProject`. Called by {@link readPublishedRecord}. @param root - The opened project's real path. @param output - The Wiki folder's real path. @example isMovedWithProject({ repositoryRoot: '/old', output: '/old/.codebook/wiki' }, '/new', '/new/.codebook/wiki') // => true */
function isMovedWithProject({ repositoryRoot, output: writtenOutput }, root, output) {
  const place = folderInProject(root, output);
  return place !== undefined && place === folderInProject(repositoryRoot, writtenOutput);
}

/** Where a folder stands in its project, written with `/`, for the paths of any system: a colleague's record may come from Windows. A folder that macOS keeps as `cafe` with an accent of its own comes out of a clone in one character, so the place is given in one Unicode form. Called by {@link isMovedWithProject}. @returns Undefined for the project itself and for a folder outside it. @example folderInProject('C:\\work\\app', 'C:\\work\\app\\.codebook\\wiki') // => '.codebook/wiki' */
function folderInProject(root, folder) {
  const system = root.startsWith('/') ? posix : win32, within = system.relative(root, folder);
  const isInside = within !== '' && within !== '..' && !within.startsWith('..' + system.sep) && !system.isAbsolute(within);
  return isInside ? within.split(system.sep).join('/').normalize('NFC') : undefined;
}

/** Whether a publication record's baseline is none, for a new output, or a whole capture of the generation it replaces: the manifest's text with its SHA-256 digest, the digests of the owned files, and whether it was adopted as legacy. Called by {@link parseReceipt}. @example isValidBaseline(null) // => true */
const isValidBaseline = baseline => baseline === null || Boolean(baseline) && HASH.test(baseline.manifestSha256) && typeof baseline.manifestText === 'string' &&
  digest(baseline.manifestText) === baseline.manifestSha256 && validHashes(baseline.ownedFiles) && typeof baseline.legacy === 'boolean';

/** Whether a published record retains its manifest's text with that text's SHA-256 digest; a candidate's record retains none. Called by {@link parseReceipt}. @example retainsItsManifest({ kind: 'candidate' }) // => true */
const retainsItsManifest = receipt => receipt.kind !== 'published' || typeof receipt.manifestText === 'string' && HASH.test(receipt.manifestSha256) && digest(receipt.manifestText) === receipt.manifestSha256;

/** The characters of a path that a `.gitattributes` pattern and a Git command line take as they stand between double quotes, in every shell the skill names: letters, digits, spaces, dots, hyphens and underscores, in names joined by `/`. Read by {@link lineEndRefusalOf}. */
const QUOTABLE_GIT_PATH = /^[A-Za-z0-9 ._-]+(?:\/[A-Za-z0-9 ._-]+)*$/;

/** Whether a published file's bytes are those its publication record names with each LF written as CRLF, as Git's line-end conversion (`core.autocrlf`, or a `text` attribute) writes a text file it checks out: they hold a CRLF, and with each CRLF read as LF they have the recorded SHA-256 digest. Called by {@link changedFileRefusalOf}. @param bytes - The file's bytes; undefined for a file that is missing. @param recordedSha256 - The digest the record names for it. @example isOfCrlfCheckout(Buffer.from('{\r\n}\r\n'), digest('{\n}\n')) // => true */
const isOfCrlfCheckout = (bytes, recordedSha256) => bytes !== undefined && bytes.includes('\r\n') && digest(Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')) === recordedSha256;

/** The refusal of a committed Wiki that Git checked out with CRLF line ends (the owner's D13), which names that cause and the way out, as Git's documentation gives it and as tried in a repository checked out with `core.autocrlf`: mark the Wiki folder `-text` in a `.gitattributes` file (a later line of it overrides an earlier one for that folder alone), then take the folder's files out of the index and check them out of the last commit again, which writes the bytes the commit holds, with LF line ends, where a plain checkout keeps a file the index counts as unchanged. The `.gitattributes` file is the project's for a Wiki inside it (the default `.codebook/wiki`), else the one in the Wiki folder's parent folder; a path of other characters than {@link QUOTABLE_GIT_PATH} stands as a placeholder, since a shell or the pattern may read it otherwise. No text of the manifest or of a page is repeated, since a cloned repository carries them. Called by {@link changedFileRefusalOf}. @param output - The Wiki folder. @param root - The project. @returns The sentence. @example lineEndRefusalOf('/repo/.codebook/wiki', '/repo') // => 'A file of the published Wiki has CRLF line ends where the publisher wrote LF: … add the line ".codebook/wiki/**" -text to the .gitattributes file in /repo …' */
function lineEndRefusalOf(output, root) {
  const { folder, path } = gitPlaceOf(output, root);
  // A path that a shell or the pattern may read otherwise is named by a placeholder the agent fills in.
  const shown = QUOTABLE_GIT_PATH.test(path) ? path : '<path>', placeholder = shown === path ? '' : ', with the path of the Wiki folder from there as <path>,';
  return 'A file of the published Wiki has CRLF line ends where the publisher wrote LF: read with LF line ends, it matches the publication record, so Git’s line-end conversion (core.autocrlf, or a text attribute) changed it when it checked the Wiki folder out. Nothing was changed. Mark the Wiki folder -text: add the line "' + shown + '/**" -text to the .gitattributes file in ' + folder + placeholder +
    ' and commit that file; then, in that folder, run git rm -r --cached --quiet -- "' + shown + '" and git checkout HEAD -- "' + shown + '", which write the folder’s committed files again with LF line ends (a change of them that is not committed is lost), and run this command again.';
}

/** The refusal of a published file whose bytes differ from those its publication record names ({@link inspectOutput}): {@link lineEndRefusalOf} where they are the record's with CRLF line ends ({@link isOfCrlfCheckout}), so the learner learns the cause, which no recovery undoes; the step's own refusal otherwise. Called by {@link inspectOutput} for the manifest and for each owned file. @param bytes - The file's bytes; undefined for a missing manifest. @param recordedSha256 - The digest the record names for it. @param refusal - The step's own sentence. @returns The error to throw. @example changedFileRefusalOf(bytes, hash, 'A published Wiki file changed after generation: index.html', '/repo/.codebook/wiki', '/repo').message */
const changedFileRefusalOf = (bytes, recordedSha256, refusal, output, root) => new Error(isOfCrlfCheckout(bytes, recordedSha256) ? lineEndRefusalOf(output, root) : refusal);

/** What the refusal of a changed or missing file adds for a Wiki that came here with its project ({@link isMovedWithProject}): the digests alone say that its files are the publisher's. The command names the file with its Wiki folder, since a project may have an `index.html` of its own. Called by {@link ownedHashesOf}. @param path - The file's path from the project. @example movedWikiStepOf('.codebook/wiki/index.html', '/repo') // => '. This Wiki came here with its project, … git checkout HEAD -- ".codebook/wiki/index.html" in /repo …' */
const movedWikiStepOf = (path, root) => '. This Wiki came here with its project, so it is taken over only as it was published. Keep a copy of a change you want, then bring that file back as it was published: in a project under Git, run git checkout HEAD -- ' + quotedForGit(path, 'that file’s path') + ' in ' + root + ' (a change of it that is not committed is lost). Then run this command again. If Git has no such file, or this refusal comes again, the published file cannot be brought back: move the whole Wiki folder aside and prepare again, which begins a new Wiki.';

/** The folder of a published Wiki, or null where none stands. Called by {@link inspectOutput}. @throws For a link or a file at its path. */
async function requireOutputFolder(output) {
  const stat = await lstat(output).catch(error => { if (isMissing(error)) return undefined; throw error; });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('The prior Wiki output is not a regular directory.');
  return stat ?? null;
}
/** Refuses a Wiki without a publication record whose manifest names another project folder, as one that was renamed, moved or cloned without it: the record alone says where the Wiki stood, so nobody can tell whose it is, and `--adopt-existing` cannot take it. Called by {@link inspectOutput} and {@link publishedManifestOf} for a Wiki without a record. @throws That refusal; a manifest that cannot be read is left to {@link parseManifest}. @example await requireLegacyOfProject('/repo/.codebook/wiki', '/repo') // throws while its manifest names /old and no record stands */
async function requireLegacyOfProject(folder, root) {
  const bytes = await regularBytes(join(folder, MANIFEST), true);
  let writtenRoot;
  try { writtenRoot = JSON.parse(bytes)?.repositoryRoot; } catch { return; }
  if (typeof writtenRoot !== 'string' || isSameProjectRoot(writtenRoot, root)) return;
  throw new Error('The Wiki in ' + folder + ' has no publication record (' + RECEIPT + '), and its manifest names another project folder, so nobody can tell whether it is this project’s as it was published. Nothing was changed. If it came here with the project, bring that file back into the Wiki folder as it was published, from Git or from where the project came. If nobody has it, move the whole Wiki folder aside and prepare again, which begins a new Wiki. --adopt-existing does not take it.');
}
/** Refuses a prior Wiki without a record that was not asked to be adopted. Called by {@link inspectOutput}. */
function requireRecordUnlessLegacy(receipt, allowLegacy) {
  if (!receipt && !allowLegacy) throw new Error('The prior Wiki has no publication record. Inspect it, then use --prepare with --adopt-existing.');
}
/** Refuses a record without the hashes of its files, and a manifest that is not the one the record holds. The record is independent of the mutable manifest that previously escaped every ownership check. Called by {@link inspectOutput}. */
function requireRecordedManifest({ parsed, actual, receipt, allowManifestDrift }, output, root) {
  if (!validHashes(parsed.manifest.ownedFiles)) throw new Error('The retained Wiki ownership inventory is invalid.');
  if (allowManifestDrift || (actual !== undefined && digest(actual) === receipt.manifestSha256)) return;
  throw changedFileRefusalOf(actual, receipt.manifestSha256, 'The published Wiki manifest changed after generation. Preserve the edit and run --recover; do not adopt or republish it.', output, root);
}
/** The digest of every file a published Wiki owns. Called by {@link inspectOutput}. @throws For a file whose bytes are not those the manifest records, and for a missing one; both name the file, and for a Wiki that came here with its project its place in the project and what to do ({@link movedWikiStepOf}). */
async function ownedHashesOf({ manifest, owned }, output, root) {
  const hashes = Object.create(null), recorded = manifest.ownedFiles, isMoved = !isSameProjectRoot(manifest.repositoryRoot, root);
  // A Wiki that came with its project lies in it, so the path from the project leads to the file.
  const named = path => { const place = [...relative(root, output).split(sep), path].join('/'); return isMoved ? place + movedWikiStepOf(place, root) : path; };
  for (const path of owned) {
    const fileBytes = await regularBytes(join(output, path), isMoved);
    if (fileBytes === undefined) throw new Error('A published Wiki file is missing: ' + named(path));
    hashes[path] = digest(fileBytes);
    if (recorded && recorded[path] !== hashes[path]) throw changedFileRefusalOf(fileBytes, recorded[path], 'A published Wiki file changed after generation: ' + named(path), output, root);
  }
  return hashes;
}
/** Checks current output against its retained manifest before preview, replacement or recovery. A changed manifest or owned file is refused by {@link changedFileRefusalOf}, which names CRLF line ends that a checkout wrote. A Wiki that came here with its project ({@link isMovedWithProject}) passes by the same digests; its manifest names the project its record names. @param folder - The folder that holds the Wiki. @param options.output - The Wiki folder that `folder` was before a publish moved it aside; `folder` itself unless named. @example await inspectOutput('/wiki', '/repo') */
async function inspectOutput(folder, root, { allowLegacy = false, allowManifestDrift = false, output = folder } = {}) {
  if (await requireOutputFolder(folder) === null) return null;
  const files = await listFiles(folder), receipt = await readPublishedRecord(folder, root, output);
  if (!receipt) await requireLegacyOfProject(folder, root);
  requireRecordUnlessLegacy(receipt, allowLegacy);
  const actual = await regularBytes(join(folder, MANIFEST), Boolean(receipt));
  const bytes = receipt ? Buffer.from(receipt.manifestText) : actual, parsed = parsePublishedManifest(bytes, receipt, root);
  if (receipt) requireRecordedManifest({ parsed, actual, receipt, allowManifestDrift }, folder, root);
  return { ...parsed, bytes, actual, receipt, files, hashes: await ownedHashesOf(parsed, folder, root) };
}

/** Captures the previous generation for {@link prepareWikiStage}; null denotes a new output. @example baselineOf(state) */
function baselineOf(state) {
  return state ? { manifestSha256: digest(state.bytes), manifestText: state.bytes.toString('utf8'), ownedFiles: state.hashes, legacy: !state.receipt } : null;
}

/** Whether two baselines name the same manifest, the same kind of Wiki and the same files. Called by {@link assertBaseline}. @example isSameBaseline(baseline, baseline) // => true */
function isSameBaseline(expected, actual) {
  if (expected.manifestSha256 !== actual.manifestSha256 || expected.legacy !== actual.legacy) return false;
  const files = Object.entries(expected.ownedFiles);
  return files.length === Object.keys(actual.ownedFiles).length && files.every(([path, hash]) => actual.ownedFiles[path] === hash);
}
/** Rejects a stale candidate before it can overwrite another publisher's newer generation. @example assertBaseline(receipt.baseline, state) */
function assertBaseline(expected, state) {
  const actual = baselineOf(state);
  if (expected === null && actual === null) return;
  if (!expected || !actual || !isSameBaseline(expected, actual))
    throw new Error('The Wiki output changed since this candidate was prepared. Preserve it and inspect --recover (with --stage for a legacy adoption) before preparing again.');
}

/** The refusal of a step that finds a journal at its place, or finds another step's journal written meanwhile: an earlier publication or recovery needs inspection, which --recover does once its process exits. It names the journal by its path alone. Called by {@link requireNoJournal} and {@link startManifestRecovery}. @example journalStandsRefusalOf('/repo/.codebook/wiki.publish-journal.json') // => 'An earlier Wiki publication needs inspection. Run --recover after its process exits: /repo/.codebook/wiki.publish-journal.json' */
const journalStandsRefusalOf = journal => 'An earlier Wiki publication needs inspection. Run --recover after its process exits: ' + journal;

/** Keeps all ordinary entry points out of an unfinished publication transaction: a journal at its name refuses the step. Where the publish lock stands beside it, the journal is most often that of a publish that runs now, past the write of its journal, which it keeps for most of its time: the step is refused with the lock's sentence ({@link publishLockRefusalOf}), which says to wait for that publish, or to run --recover once a stopped one's process exits, so the agent is not sent to recover a live publish; a journal without a lock is a stopped step's, which needs --recover, and one of another project folder is told as that ({@link isJournalOfAnotherPlace}). Called by {@link prepareWikiStage} and {@link publishWiki} with the lock, before a publish takes its own, and by {@link underPublishLock} without it, once this run holds the lock. @param paths - What {@link locations} answered; its lock is looked at only where a journal stands, and is left out under this run's own lock. @param retry - What the lock's sentence asks the agent to run once that publish ends ({@link publishLockRefusalOf}). @throws The refusal of the lock or of the journal, and that of an entry at the journal's name that is no regular file. @example await requireNoJournal(paths) // throws the lock's sentence beside a live publish */
async function requireNoJournal(paths, retry) {
  const { journal, lock } = paths, bytes = await regularBytes(journal, true);
  if (bytes === undefined) return;
  // A journal beside the publish lock is most often a live publish's: the step is sent to wait for it, not to recover it. A lock that cannot be looked at leaves the journal's sentence.
  if (lock !== undefined && await lookAt(lock).catch(() => undefined) !== undefined) throw new Error(publishLockRefusalOf(lock, retry));
  throw new Error(isJournalOfAnotherPlace(bytes, paths) ? movedJournalRefusalOf(journal) : journalStandsRefusalOf(journal));
}

/** Whether a journal beside the Wiki is of another place, as one that came here with a project that was renamed, moved or cloned: the Wiki lies in the project, and the journal names another project, or a Wiki folder in another folder. What it asks for concerns that place, so it is never carried out here. Beside a Wiki outside the project, which several projects may share, such a journal is a neighbour's, whose own recovery needs it. A journal that names another Wiki of this very folder came here by no move, and {@link resumeJournal} refuses it as it is. The extension's `findWikiUpdateStartBlock` draws the same line. Called by {@link requireNoJournal} and {@link openRecovery}. @param bytes - The journal's bytes; undefined where none stands, which is none of another place, as is one that is no JSON. @example isJournalOfAnotherPlace(Buffer.from('{"projectRoot":"/old","output":"/old/.codebook/wiki"}'), { root: '/new', output: '/new/.codebook/wiki', isOutputInProject: true }) // => true */
function isJournalOfAnotherPlace(bytes, { root, output, isOutputInProject }) {
  if (!isOutputInProject) return false;
  let record;
  try { record = JSON.parse(bytes); } catch { return false; }
  return [record?.projectRoot, record?.output].every(path => typeof path === 'string') && (record.projectRoot !== root || dirname(record.output) !== dirname(output));
}

/** The refusal of a step beside a journal of another place ({@link isJournalOfAnotherPlace}). Called by {@link requireNoJournal}. @example movedJournalRefusalOf('/repo/.codebook/wiki.publish-journal.json') // => 'The Wiki publication journal /repo/.codebook/wiki.publish-journal.json was left by a publish in another project folder, so it is not carried out here. Run --recover: …' */
const movedJournalRefusalOf = journal => 'The Wiki publication journal ' + journal + ' was left by a publish in another project folder, so it is not carried out here. Run --recover: it checks the published Wiki by its record and puts that journal aside, beside the Wiki.';

/** Whether the output's parent, and the entries beside the output given with it, still lie where the paths were resolved: their real paths inside the project, and the parent still the folder, by device and inode, it was then. Both are compared as bigints: an NTFS file id may lie above 2^53, where two JavaScript numbers of different ids are equal. A folder that cannot be looked at counts as moved. Called by {@link holdOfPath}. @example await isWhereItWasResolved('/repo/.codebook', parentIdentity, ['/repo/.codebook/wiki.stage-1'], '/repo') // => false once .codebook was swapped for a link */
const isWhereItWasResolved = (parent, identity, entries, root) => Promise.all([stat(parent, { bigint: true }), ...[parent, ...entries].map(path => realpath(path))]).then(
  ([now, ...realPaths]) => realPaths.every(real => isInProject(root, real)) && now.dev === identity.dev && now.ino === identity.ino,
  () => false);

/** A refusal of a step whose path no longer holds, marked so that the preparation and the recovery remove what they wrote ({@link removeWritten}); a publish removes what it wrote for every refusal before its swap. Called by {@link holdOfPath}, {@link makeFolderHeld}, {@link restoreManifestHeld} and {@link candidateHoldOf}. @example throw holdRefusalOf(linkedPathRefusalOf('/repo/.codebook')) */
const holdRefusalOf = sentence => Object.assign(new Error(sentence), { isHoldRefusal: true });

/** Takes the look at the output's parent once the paths are resolved, for a preparation, a publish or a recovery, and answers the check that holds every later write to it: for an output inside the project, the parent and `entries` must still be where they were ({@link isWhereItWasResolved}), or the step is refused with the parent's sentence. The race left: between a check and the write or move after it, such a swap can still lead the write elsewhere; Node's file system has no call that writes relative to a folder it holds open, so no check closes that window. Called by {@link prepareWikiStage}, {@link publishWiki} and {@link recoverWikiPublication}. @returns The check, which resolves when the path still holds and throws otherwise. @example const requirePathHeld = await holdOfPath(paths, [paths.stage]); await requirePathHeld() // throws once .codebook was swapped for a link */
async function holdOfPath(paths, entries) {
  const parent = dirname(paths.output), identity = await stat(parent, { bigint: true });
  return async () => {
    if (!paths.isOutputInProject || await isWhereItWasResolved(parent, identity, entries, paths.root)) return;
    throw holdRefusalOf(linkedPathRefusalOf(parent));
  };
}

/** Whether a status and another status or the record of a written file ({@link writeOwnFile}), all with bigint ids, are of one file: the same device and file id. Called by {@link folderLookOf}, {@link isSameFileAt} and {@link isSameFileId}. @example isSameFile(await stat(a, { bigint: true }), await stat(a, { bigint: true })) // => true */
const isSameFile = (status, other) => status.dev === other.dev && status.ino === other.ino;

/** Takes the look a publish holds each folder of its stage to before it writes into it: the folder's real path must be the stage's real path with the folder's place in it, so no link stands on the way inside the stage, and its device and file id must stay those it had when the step first looked at it: a publish looks at the candidate itself before it takes its lock ({@link requireCandidateHere}), and at each folder in it when it first writes there. Called by {@link publishWiki} and {@link prepareWikiStage} for the candidate, by {@link restoreStoppedCandidate} for the candidate of a stopped publish, and by {@link restoreManifestHeld} for the Wiki folder, once each. @returns The look, which answers whether a folder still holds; a folder that cannot be looked at does not, nor does any folder of a stage whose real path could not be named when the look was taken. @example const isFolderWhereItWas = await folderLookOf('/repo/.codebook/next'); await isFolderWhereItWas('/repo/.codebook/next/pages') // => false once pages was swapped for a link */
async function folderLookOf(stage) {
  const realStage = await realpath(stage).catch(() => undefined), firstSeen = new Map();
  return folder => Promise.all([realpath(folder), stat(folder, { bigint: true })]).then(([real, status]) => {
    if (!firstSeen.has(folder)) firstSeen.set(folder, status);
    // A stage whose real path could not be named when the look was taken has nothing to compare with, so no folder of it holds.
    return realStage !== undefined && real === join(realStage, relative(stage, folder)) && isSameFile(status, firstSeen.get(folder));
  }, () => false);
}

/** Makes a folder of the stage, then holds the output's path ({@link holdOfPath}) and the folder itself ({@link folderLookOf}) before anything is written into it; a refusal removes the folders this mkdir made ({@link removeMadeFolders}). Called by {@link heldWriterOf} for the folder of each page and of each kept manual file, before and after its write, by {@link publishWiki} for the stage before its manifest, its record and the moves, and by {@link writeFilesHeld} for each file of a new candidate, before and after its write. @returns The folders this mkdir made, deepest first. @example await makeFolderHeld('/repo/.codebook/next/pages', requirePathHeld, isFolderWhereItWas) // => ['/repo/.codebook/next/pages'] */
async function makeFolderHeld(folder, requirePathHeld, isFolderWhereItWas) {
  const madeFolders = madeFoldersOf(await mkdir(folder, { recursive: true }), folder);
  try {
    await requirePathHeld();
    if (!(await isFolderWhereItWas(folder))) throw holdRefusalOf(stageRefusalOf(folder));
  } catch (error) { await removeMadeFolders(madeFolders); throw error; }
  return madeFolders;
}

/** Whether the entry at a written file's path, looked at without following it, is a regular file with the device and file id the record names ({@link writeOwnFile}); a look that fails counts as another entry. Called by {@link removeOwnFile} and {@link replaceOwnFileThrough}. @example await isSameFileAt({ path: '/repo/.codebook/next/index.html', dev: 2049n, ino: 131074n }) // => false once a link stands at the path */
const isSameFileAt = file => isSameFileSeenAt(file).catch(() => false);

/** Whether the entry at a written file's path is the file the record names, as {@link isSameFileAt} answers it, except for a look that fails with a system error other than a missing entry, which says nothing of the file and is passed on ({@link noneUnlessFailed}). Called by {@link isSameFileAt} and {@link isStillWrittenSeen}. @throws The failure of the look. @example await isSameFileSeenAt({ path: '/repo/.codebook/next/manual.txt', dev: 2049n, ino: 131077n }) // throws for EACCES */
const isSameFileSeenAt = file => lstat(file.path, { bigint: true }).then(status => status.isFile() && isSameFile(status, file), failure => Boolean(noneUnlessFailed(failure)));

/** Writes a new file a step records as its own through one handle, and answers what {@link removeWritten} needs to tell that file from any other at its path: the SHA-256 digest of the bytes, and the device and file id of the file the handle wrote, as bigints (an NTFS file id may lie above 2^53). The open is exclusive ('wx'): it refuses any entry at the name, a link or a second name of another file included, so the write never lands in a file the step did not make. The bytes are synced to the disk before the close ({@link syncWhereAble}), so a power cut after a step that relies on them, such as a publish's swap, cannot leave the file empty or cut short; a sync that fails counts as a write that failed, and so does a `chmod` or `utimes` of a copy that fails other than as a file system without modes or times fails it ({@link UNSETTABLE_ATTRIBUTE_ERRORS}). Once another process swaps a folder on the path for a link, the path leads to another file, maybe a published file of the same name and bytes, whose identity this is not. A write that fails answers nothing, and neither does a close that fails, since the bytes it handed on may be lost (a full disk or a quota met at the close on a network or synced file system); the file the open made holds part of the bytes at most then, and is removed ({@link removeOwnFile}) before the failure is passed on, so no partial copy is left that no record names (a full disk, a file size limit). A status read that fails leaves nothing that tells the file the open made from a file another process put at its name since, so the path is kept, and the refusal names it for the learner to judge ({@link unreadStatusRefusalOf}). Called by {@link writeFilesHeld}, {@link replaceOwnFile}, {@link replaceOwnFileThrough}, {@link restoreManifestHeld} and {@link writeWholeRecord}, by {@link publishJournalWriterOf} for the side file of a journal, and by {@link heldWriterOf} for each copy of a learner's file, which {@link copyLearnerFiles} hands it. @param attributes - For the copy of a learner's file ({@link copyLearnerFiles}): the `mode` (permission bits), `atime` and `mtime` of the original; the copy is created with the `mode`, so no other user can read a private file while it is copied, narrowed by the umask only (on Windows only the write bit counts, as the read-only attribute, which the handle that made the file may still write through and a removal clears), and takes the exact `mode` and the times after its bytes, except where the file system answers that it keeps no mode or no time ({@link UNSETTABLE_ATTRIBUTE_ERRORS}), when it keeps the mode of its create and the time of its write; none for any other file, which takes the default mode (0o666 less the umask). @returns The file's record: its path, the digest of its bytes, and its `dev` and `ino`. @throws What the open, the write, the `chmod` or `utimes` of a copy (other than an error of {@link UNSETTABLE_ATTRIBUTE_ERRORS}), the sync or the close rejects with, the first of them; `EEXIST` while an entry stands at the name; for a status read that fails, the refusal that names the kept file, with that failure as its cause. @example await writeOwnFile('/repo/.codebook/next/codebook-publication.json', receiptText) // => { path: '/repo/.codebook/next/codebook-publication.json', hash: '…', dev: 2049n, ino: 131074n } */
async function writeOwnFile(path, bytes, attributes) {
  // A copy of a learner's file is created with the original's permission bits (the umask can only narrow them), so a private file is never readable by others while it is copied; any other file takes the default mode.
  const handle = await open(path, 'wx', attributes?.mode);
  let file, failure, hasFailed = false;
  try {
    const { dev, ino } = await handle.stat({ bigint: true });
    file = { path, hash: digest(bytes), dev, ino };
    await handle.writeFile(bytes);
    // The times of a file this write copies are set after the bytes, since a write changes the time, and its mode is set again so the copy has the original's exact bits where the umask narrowed them at the create; a file system that keeps no mode or no time either drops it with no error (Linux FAT and exFAT drop a mode they cannot keep) or answers with an error of {@link UNSETTABLE_ATTRIBUTE_ERRORS} (a volume mounted for another owner, a FUSE file system), and the copy then has the mode the create gave it (the original's bits less the umask, never wider) or the time of its write; any other failure, such as a disk error, fails the copy as a failed write does.
    if (attributes !== undefined) {
      await setWhereAble(handle.chmod(attributes.mode));
      await setWhereAble(handle.utimes(attributes.atime, attributes.mtime));
    }
    // The bytes are on the disk before the step that relies on them: once a publish ends, a power cut must not take a copy of a learner's file whose original went with the prior Wiki.
    await syncWhereAble(() => handle.sync());
  } catch (error) { failure = error; hasFailed = true; }
  // A close that fails may lose bytes the write handed on, so the file counts as not written; the first failure is the one passed on.
  await handle.close().catch(error => { if (!hasFailed) { failure = error; hasFailed = true; } });
  if (!hasFailed) return file;
  // Without the status of the file the open made, the file at the path cannot be proved its own: it is kept and named.
  if (file === undefined) throw new Error(unreadStatusRefusalOf(path, failure), { cause: failure });
  await removeOwnFile(file);
  throw failure;
}

/** The refusal of a write whose status read failed right after its exclusive open made the file ({@link writeOwnFile}): it names the file, which it kept, and the failure. Called by {@link writeOwnFile} and {@link openCopiesList}. @example unreadStatusRefusalOf('/repo/.codebook/next/manual.txt', eioError) // => 'The publisher made /repo/.codebook/next/manual.txt but could not read its status: EIO: i/o error. The file there may be another one now, so it was kept. …' */
const unreadStatusRefusalOf = (path, failure) => 'The publisher made ' + path + ' but could not read its status: ' + failure.message + '. The file there may be another one now, so it was kept. Delete it if it holds nothing of yours, then try again.';

/** The errors with which a system or a file system answers a sync it cannot make, which leaves the file's bytes or the folder's names as they were before the publisher synced anything: Windows opens no folder to sync it, or refuses its sync (`EISDIR`, `EPERM`, `EACCES`, `EINVAL`), and some file systems sync no file or folder (`EINVAL`, `ENOTSUP`, `ENOSYS`). Read by {@link syncWhereAble} and {@link syncFolder}. */
const UNSYNCABLE_ERRORS = ['EISDIR', 'EPERM', 'EACCES', 'EINVAL', 'ENOTSUP', 'ENOSYS'];

/** The errors with which a system or a file system answers the `chmod` or the `utimes` of a copy of a learner's file when it keeps no mode or no time for this user, so the copy keeps the mode its create gave it (the original's bits less the umask) and the time of its write ({@link writeOwnFile}); the error of any other failure, a disk error (`EIO`) above all, fails the copy. Node's `filehandle.chmod` is chmod(2) and `filehandle.utimes` is futimes; on Windows Node sets only the read-only attribute through the handle (libuv `fs__fchmod`), and libuv names the Windows errors as `src/win/error.c` maps them. `EPERM`: chmod(2) and utimensat(2) on Linux, and chmod(2) and utimes(2) on macOS, fail so when this user does not own the file, as on a FAT, exFAT or share volume mounted with another owner for every file (the kernel's vfat `uid` option); libuv maps Windows' `ERROR_ACCESS_DENIED` to it. `EACCES`: utimensat(2) and utimes(2) for a caller that is no owner and may not write, and libuv's `ERROR_CANT_ACCESS_FILE` and `ERROR_ELEVATION_REQUIRED`. `EINVAL`: utimensat(2) for a time value the call refuses, and libuv's `ERROR_INVALID_PARAMETER`. `EISDIR`: libuv maps Windows' `ERROR_INVALID_FUNCTION`, which a file system that lacks the call answers, to it, as for a sync ({@link UNSYNCABLE_ERRORS}). `ENOTSUP`: a file system that says it supports no such call (Node names Linux's `EOPNOTSUPP` this way), and libuv's `ERROR_NOT_SUPPORTED`. `ENOSYS`: a FUSE file system that implements no such call, whose answer the kernel's `fuse_do_setattr` hands on unchanged. Not here: `EIO` (the disk failed; chmod(2) and utimes(2) list it), `EROFS` and `EBADF` (the file was made a moment before through this handle), and the errors of a full disk or a quota. Linux FAT and exFAT drop a mode they cannot keep with no error at all (`fat_setattr`, `exfat_setattr`), so nothing is passed for that. Read by {@link setWhereAble}. */
const UNSETTABLE_ATTRIBUTE_ERRORS = ['EPERM', 'EACCES', 'EINVAL', 'EISDIR', 'ENOTSUP', 'ENOSYS'];

/** Waits for the `chmod` or the `utimes` of a copy of a learner's file, and lets pass the error of a file system that keeps no mode or no time there ({@link UNSETTABLE_ATTRIBUTE_ERRORS}), so the copy keeps the mode its create gave it or the time of its write; any other failure, such as a disk error, is passed on. Called by {@link writeOwnFile} for each of the two, one after the other, so a refusal of one does not hide a disk error of the other. @param setting - The call's promise, as `handle.chmod(mode)`. @throws What the call rejects with, other than an error of {@link UNSETTABLE_ATTRIBUTE_ERRORS}. @example await setWhereAble(handle.chmod(0o750)) */
const setWhereAble = setting => setting.catch(error => { if (!UNSETTABLE_ATTRIBUTE_ERRORS.includes(error.code)) throw error; });

/** Runs a sync of a file or a folder, and lets pass one that the system or the file system cannot make there ({@link UNSYNCABLE_ERRORS}); any other failure, such as a disk error, is passed on. Called by {@link writeOwnFile} for each file it writes, by {@link publishJournalWriterOf} for each line of the list of copies, and by {@link syncFolder}. @param sync - The sync, as `() => handle.sync()`. @throws What the sync rejects with, other than an error of {@link UNSYNCABLE_ERRORS}. @example await syncWhereAble(() => handle.sync()) */
const syncWhereAble = sync => sync().catch(error => { if (!UNSYNCABLE_ERRORS.includes(error.code)) throw error; });

/** Syncs a folder's names to the disk: it is opened read-only and synced, where the platform allows ({@link UNSYNCABLE_ERRORS}; Windows cannot sync a folder), so the names of the files a publish wrote or moved into it survive a power cut after the step that relies on them; the open does not wait ({@link SYNC_WITHOUT_WAITING}), so a FIFO put at the path of a file since it was listed ends the open at once, is refused ({@link syncUnlessFailed} words the refusal for a candidate) and holds no publish for a writer. Called by {@link publishWiki} for the folder that holds the journal and the lock, once the journal has its name and again once the swap moved the Wiki, and for the files and folders of the candidate before the swap ({@link syncCandidate}; a file is opened read-only and synced as a folder is), by {@link restoreManifest} for the folders of a metadata recovery, and by {@link publishJournalWriterOf} once the list of copies has its name. @throws What the open or the sync rejects with, other than an error of {@link UNSYNCABLE_ERRORS}, and an error for an entry that is neither a file nor a folder. @example await syncFolder('/repo/.codebook') */
async function syncFolder(folder) {
  const handle = await open(folder, SYNC_WITHOUT_WAITING).catch(error => { if (UNSYNCABLE_ERRORS.includes(error.code)) return undefined; throw error; });
  // A folder the system does not open, as Windows does not, is not synced.
  if (handle === undefined) return;
  try {
    // A FIFO or another special entry put at the path since the look is no file or folder to sync: the system answers its sync as one it cannot make, which would pass, so it is refused here.
    const status = await handle.stat();
    if (!status.isFile() && !status.isDirectory()) throw new Error('it is no regular file or folder now');
    await syncWhereAble(() => handle.sync());
  } finally { await handle.close().catch(() => undefined); }
}

/** Removes a file the publisher made and no longer needs: the file a failed {@link writeOwnFile} made, which holds part of the bytes at most, the file beside a journal or a claim that {@link writeWholeRecord} gave the record's name, and the file a recovery read the file system's clock from. The path may lead to another file by now, so it is removed only while it is that file, by its device and file id ({@link isSameFileAt}), and no byte of another file is lost. Called by {@link writeOwnFile} once the write or the close failed, by {@link writeWholeRecord} once the record has its name or its write failed, by {@link fileSystemTimeBeside} for the file it read the file system's clock from, by {@link publishJournalWriterOf} for the list of copies and the side file of a journal it removes, and by {@link removeOrphan} for a list of copies a stopped run left. @param file - The record of the file the open made. @example await removeOwnFile({ path: '/repo/.codebook/next/manual.txt', hash: '…', dev: 2049n, ino: 131074n }) */
async function removeOwnFile(file) {
  if (await isSameFileAt(file)) await unlink(file.path).catch(() => undefined);
}

/** Writes a file of the candidate in place of the entry that stands at its name, without following that entry: the entry is removed first, which removes a link itself or one name of a file with several, never what it leads to, then the file is written new ({@link writeOwnFile}), whose exclusive open refuses an entry put there in between. A link put at the name of a rendered page after the publisher listed the candidate therefore leads no write out of the candidate; a stop between the removal and the write leaves the page missing or partial, which the next render writes again. Called by {@link heldWriterOf} for the rendered pages, which {@link writePagesHeld} hands it. @returns The new file's record ({@link writeOwnFile}). @throws What the removal rejects with, other than a missing entry (a folder at the name), and what {@link writeOwnFile} throws. @example await replaceOwnFile('/repo/.codebook/next/index.html', html) // => { path: '/repo/.codebook/next/index.html', hash: '…', dev: 2049n, ino: 131075n } */
async function replaceOwnFile(path, bytes) {
  await unlink(path).catch(error => { if (!isMissing(error)) throw error; });
  return writeOwnFile(path, bytes);
}

/** The file beside a candidate's manifest or record through which a publish puts the finalized one, or the prepared one again, in place ({@link replaceOwnFileThrough}); it carries the id of the publish's journal, so the recovery of a stopped publish knows it ({@link restoreStoppedCandidate}). @example finalizingPathOf('/repo/.codebook/next', '6f1c…', 'codebook-wiki.json') // => '/repo/.codebook/next/.codebook-publish-6f1c…-codebook-wiki.json' */
const finalizingPathOf = (stage, id, name) => join(stage, '.codebook-publish-' + id + '-' + name);

/** The list beside a publish journal, named by the journal's id, of the learner's files whose copy into the candidate began ({@link publishJournalWriterOf}): one line for each, the path as JSON text, appended before that copy begins, so a publish writes one line for each copy and never the list again; it goes with the journal. A line that a stop cut short names a copy that had not begun ({@link pathsOfCopiesList}). @example copiesListPathOf('/repo/.codebook/wiki.publish-journal.json', '6f1c…') // => '/repo/.codebook/wiki.publish-journal.json.copies-6f1c…' */
const copiesListPathOf = (journal, id) => journal + '.copies-' + id;

/** The file beside a publish journal that keeps the candidate's prepared manifest and record ({@link publishJournalOf}), named by the journal's id and by the SHA-256 digest of its bytes, which the journal names too: the journal stays small enough for one write, so a stop never leaves it partial, even where it is written in place ({@link writeWholeRecord}), and the side file, written before the journal at a name no other step writes, holds the bytes the recovery checks by that digest ({@link preparedBytesOf}). One left without its journal is removed by the recovery that ends its run, whatever its bytes ({@link removeLeftoversOfRun}), and by the next publish while its bytes have the digest its name says ({@link removeStrayPreparedFiles}). @example preparedPathOf('/repo/.codebook/wiki.publish-journal.json', '6f1c…', 'ab12…') // => '/repo/.codebook/wiki.publish-journal.json.prepared-6f1c…-ab12…' */
const preparedPathOf = (journal, id, sha256) => journal + '.prepared-' + id + '-' + sha256;

/** The name of a side file of {@link preparedPathOf} after the journal's name and `.prepared-`: the journal's id, then the digest of its bytes. Read by {@link removeStrayPreparedFiles} and {@link removeLeftoversOfRun}. */
const PREPARED_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})-([a-f0-9]{64})$/;

/** Writes a candidate's manifest or record in place of the entry at its name through a new file beside it ({@link writeOwnFile}), which a move then puts at the name ({@link renameRetried}): the move replaces the entry itself, a link or one name of a file with several, never what it leads to, so a link put at the name after the publisher read it leads no write out of the candidate; and a stop of the publish leaves the name with the bytes it had or with the new ones, never without them. A failed move removes the file beside it while it is the one written; a stop before the move leaves it for the recovery ({@link restoreStoppedCandidate}). Called by {@link finalizerOf}, {@link restoreFinalized} and {@link restorePreparedFiles}. @returns The record of the file now at the name ({@link writeOwnFile}). @throws What {@link writeOwnFile} or the last move rejects with. @example await replaceOwnFileThrough('/repo/.codebook/next/.codebook-publish-6f1c…-codebook-wiki.json', '/repo/.codebook/next/codebook-wiki.json', manifestText) // => { path: '/repo/.codebook/next/codebook-wiki.json', hash: '…', dev: 2049n, ino: 131076n } */
async function replaceOwnFileThrough(temporary, path, bytes) {
  const file = await writeOwnFile(temporary, bytes);
  try { await renameRetried(temporary, path); }
  catch (error) { if (await isSameFileAt(file)) await unlink(temporary).catch(() => undefined); throw error; }
  return { ...file, path };
}

/** Whether a file a step wrote is still its own ({@link isStillWrittenSeen}); a look or a read that fails counts as a changed file. Called by {@link removeWritten} and {@link restoreFinalized}. @example await isStillWritten(await writeOwnFile('/repo/.codebook/next/index.html', html)) // => true until the file is edited, removed or a link stands on its path */
const isStillWritten = file => isStillWrittenSeen(file).catch(() => false);

/** Whether a file a step wrote, or one a recovery checked, is still its own: its path names that file, by its device and file id ({@link isSameFileSeenAt}), before and after its bytes are read, and those bytes are the step's, by their SHA-256 digest. The look after the read is what proves the bytes the file's: an editor's save that put a new file at the path while the read went on leaves the read with the bytes it began with, the step's, while the path names the new file. A look or a read that fails with a system error other than a missing file says nothing of the file, so it is passed on ({@link noneUnlessFailed}): {@link removeCopiesStillWritten} stops the recovery on it, and {@link isStillWritten} takes it for a changed file. Called by {@link isStillWritten} and {@link removeCopiesStillWritten}. @throws The failure of a look or of the read. @example await isStillWrittenSeen(copy) // => false once the learner saved the copy; throws for EACCES */
async function isStillWrittenSeen(file) {
  if (!(await isSameFileSeenAt(file))) return false;
  const current = await regularBytes(file.path, true).catch(noneUnlessFailed);
  // The path must still name the file the step wrote once its bytes are read: a file put there during the read is another one.
  return current !== undefined && digest(current) === file.hash && await isSameFileSeenAt(file);
}

/** The handler of a look or a read of a file that fails: a missing entry is none, and so is an entry that is no regular file, which {@link regularBytes} refuses without a system code; any other failure of the system's (`EBUSY`, `EPERM` or `EACCES` while another program holds the file or this user may not read it, `EIO` for a disk error) says nothing of the file, so it is passed on. Called by {@link isOwnRecordAt}, {@link isSameFileSeenAt} and {@link isStillWrittenSeen}. @returns undefined for a missing entry or one that is no regular file. @throws The system's failure. @example await regularBytes('/repo/.codebook/wiki.publish-lock.json', true).catch(noneUnlessFailed) // throws for EIO; => undefined for a folder at that name */
const noneUnlessFailed = failure => {
  if (typeof failure?.code === 'string' && !isMissing(failure)) throw failure;
  return undefined;
};

/** Whether the record a run wrote ({@link writeWholeRecord}), its publish lock or its journal, still stands at its name as that run's: a regular file there, looked at without following a link, holds the run's bytes, by their SHA-256 digest, and those bytes carry the run's random id, which no record of another step holds. The name's device and file id are not compared: a mount that gives each name of a file a file id of its own (sshfs without `use_ino`, CIFS with `noserverino`) answers another id for the record's name than for the file written beside it that the link gave that name ({@link pendingPathOf}). A look or a read that fails with a system error says nothing of the record, so it is not taken for a lost one: it refuses the step with its code ({@link unreadOwnRecordRefusalOf}; the refusal carries the record's path as `unreadRecordPath`, so a step that cannot remove the record afterwards can say so, {@link refusalWithKeptRecordOf}), and the step removes its own records by their bytes, as for every refusal before its swap. Called by {@link takePublishLock} for the lock and by {@link publishJournalWriterOf} for the journal. @param file - The record of the file the name was given ({@link writeWholeRecord}): its path and the digest of its bytes. @param recordName - The record, as the refusal names it. @returns Whether the run's record stands; false for a missing entry, one that is no regular file and one with other bytes. @throws The refusal of a look or a read that failed, with that failure as its cause. @example await isOwnRecordAt({ path: '/repo/.codebook/wiki.publish-lock.json', hash: '…' }, 'Wiki publish lock') // => false once a recovery ended the lock */
async function isOwnRecordAt(file, recordName) {
  const current = await regularBytes(file.path, true).catch(noneUnlessFailed).catch(failure => {
    throw Object.assign(new Error(unreadOwnRecordRefusalOf(recordName, file.path, failure), { cause: failure }), { unreadRecordPath: file.path });
  });
  return current !== undefined && digest(current) === file.hash;
}

/** The refusal of a publish or a preview whose look at its own publish lock or journal failed with a system error when it checked it ({@link isOwnRecordAt}): it names the record by its path alone and gives the system's error code ({@link errorCodeOf}), never the error's message. Called by {@link isOwnRecordAt}. @example unreadOwnRecordRefusalOf('Wiki publish lock', '/repo/.codebook/wiki.publish-lock.json', ebusyError) // => 'The publisher could not look at its Wiki publish lock /repo/.codebook/wiki.publish-lock.json (EBUSY), so the Wiki was not changed. …' */
const unreadOwnRecordRefusalOf = (recordName, path, failure) => 'The publisher could not look at its ' + recordName + ' ' + path + ' (' + errorCodeOf(failure) + '), so the Wiki was not changed. Publish again once the file can be read: another program may hold it open, as a scanner or an indexer can on Windows, or this user may not read it.';

/** Puts back the bytes a candidate's manifest or record had before a refused publish finalized it: the publish's own file at the path ({@link isStillWritten}) takes the prepared bytes again, through the file beside it ({@link replaceOwnFileThrough}), as does a name another writer emptied; an entry another writer put there stays. Called by {@link restoreFinalizedFiles} for every refusal of {@link publishWiki} before its swap, while the path and the candidate hold. @param finalized - The path, the file beside it, the bytes it had as prepared, and the record of the file the publish put there, absent while that did not end. @example await restoreFinalized({ path: '/repo/.codebook/next/codebook-wiki.json', temporary: '/repo/.codebook/next/.codebook-publish-6f1c…-codebook-wiki.json', prepared: manifestBytes, file }) */
async function restoreFinalized({ path, temporary, prepared, file }) {
  if (await lookAt(path) === undefined || file !== undefined && await isStillWritten(file)) await replaceOwnFileThrough(temporary, path, prepared);
}

/** Removes the files a refused step wrote that are still its own, last written first, then the folders it made, each empty ({@link removeMadeFolders}). A file is the step's own while its path names the file the step wrote, by its device and file id ({@link writeOwnFile}), and that file still holds the step's bytes, by their SHA-256 digest; a file whose bytes were edited since, that is gone, or that a link on its path now leads to in its place, such as a published file of the same name and bytes, stays as it is. Digests keep rollback evidence bounded per file without retaining image Buffers. Called by {@link writeFilesHeld} and {@link restoreManifestHeld} when a hold refuses, by {@link prepareWikiStage} for a refusal after the candidate's files are written, by {@link writePagesHeld} for a refused write of a page, and by {@link undoRefusedPublish} for every refusal of a publish before its swap. @example await removeWritten([await writeOwnFile('/repo/.codebook/next/codebook-publication.json', receiptText)], ['/repo/.codebook/next']) */
async function removeWritten(written, folders) {
  for (const file of [...written].reverse()) {
    // Only the file the step wrote, with its bytes: through a folder swapped for a link, the path names another file.
    if (await isStillWritten(file)) await unlink(file.path).catch(() => undefined);
  }
  await removeMadeFolders(folders);
}

/** Writes the files of a step, each new, with the hold of its folder before and after it ({@link makeFolderHeld}); a refused hold removes what the step wrote that is still its own and the folders it made, with `madeBefore` after them ({@link removeWritten}). An asset read failure rolls back completed writes too, but keeps the initial empty stage as preparation did before lazy reads. Ordinary write errors keep the files written before them; the failed write's own partial file is removed ({@link writeOwnFile}). Called by {@link prepareWikiStage} for a new candidate's files. @returns The records of the files written ({@link writeOwnFile}) and the folders made, deepest first, which a later refusal of the step removes ({@link removeWritten}). @example await writeFilesHeld([['/repo/.codebook/next/codebook-publication.json', receiptText]], requirePathHeld, isFolderWhereItWas, ['/repo/.codebook/next']) */
async function writeFilesHeld(files, requirePathHeld, isFolderWhereItWas, madeBefore) {
  const written = [], made = [];
  try {
    for await (const [path, bytes] of files) {
      made.unshift(...(await makeFolderHeld(dirname(path), requirePathHeld, isFolderWhereItWas)));
      written.push(await writeOwnFile(path, bytes));
      // Held after the write too, so a swap during it is seen before the next file.
      await makeFolderHeld(dirname(path), requirePathHeld, isFolderWhereItWas);
    }
  } catch (error) {
    if (error.isHoldRefusal) await removeWritten(written, [...made, ...madeBefore]);
    else if (error.isCandidateReadFailure) await removeWritten(written, made);
    throw error;
  }
  return { written, made };
}

/** Yields the files a new candidate starts with: its receipt, then the prior Wiki's manifest and assets. Each asset is read as a regular file ({@link regularBytes}) only when {@link writeFilesHeld} asks for the next file, after writing the previous one. Called by {@link prepareWikiStage}; no complete asset inventory of Buffers is kept. @example for await (const [path, bytes] of candidateFilesOf('/repo/.codebook/next', receipt, undefined, '/repo/.codebook/wiki')) console.log(path, bytes.length); */
async function* candidateFilesOf(stage, receipt, prior, output) {
  yield [join(stage, RECEIPT), JSON.stringify(receipt)];
  if (!prior) return;
  yield [join(stage, MANIFEST), prior.bytes];
  // Read one image per completed guarded write; earlier image bytes can be released.
  for (const path of prior.manifest.assets) {
    let bytes;
    try { bytes = await regularBytes(join(output, path)); }
    catch (error) { throw Object.assign(error, { isCandidateReadFailure: true }); }
    yield [join(stage, path), bytes];
  }
}

/** The folder of the project, as path segments below its root, that holds one scratch folder for each preparation, for the editor agent's temporary scripts: `.codebook/scratch`, inside the workspace, so the editor asks for no approval of a path outside it, and never indexed by the Wiki. Read by {@link scratchRootOf}. */
const SCRATCH_ROOT_SEGMENTS = ['.codebook', 'scratch'];

/** The permission bits of a run's scratch folder where the system has them: read, write and search for its owner alone (octal 700). Read by {@link makeScratchFolder}. */
const SCRATCH_FOLDER_MODE = 0o700;

/** How many random bytes name a run's scratch folder ({@link newScratchPathOf}): 16, written as 32 lower-case hex digits. */
const SCRATCH_ID_BYTES = 16;

/** The project's folder of scratch folders ({@link SCRATCH_ROOT_SEGMENTS}). Called by {@link newScratchPathOf} and {@link makeScratchFolder}. @example scratchRootOf('/repo') // => '/repo/.codebook/scratch' */
const scratchRootOf = root => join(root, ...SCRATCH_ROOT_SEGMENTS);

/** The path of a new scratch folder for one preparation: in the project's folder of scratch folders, `run-` and 32 lower-case hex digits from {@link SCRATCH_ID_BYTES} random bytes, so each preparation gets a folder of its own, two with the same --stage included, while the folders of earlier runs stand, and the name holds no `:`, which Windows refuses in a name. Called by {@link makeScratchFolder}. @example newScratchPathOf('/repo') // => '/repo/.codebook/scratch/run-3f6c0d2a9b8e4f7a1c5d6e0b2a4f8c91' */
const newScratchPathOf = root => join(scratchRootOf(root), 'run-' + randomBytes(SCRATCH_ID_BYTES).toString('hex'));

/** The refusal of a scratch folder whose path below the project root passes through a link, a file or a folder whose real path leaves the project, for {@link requireOwnScratchFolders}: the publisher makes and removes nothing there. @example scratchPathRefusalOf('/repo/.codebook/scratch') // => 'The Wiki scratch folder lies in the project, but its path passes through a link, a file or a folder that leads out of the project: /repo/.codebook/scratch. …' */
const scratchPathRefusalOf = path => 'The Wiki scratch folder lies in the project, but its path passes through a link, a file or a folder that leads out of the project: ' + path + '. The publisher made and removed nothing there. Replace that entry with a real folder of the project, then run the step again.';

/** The refusal of a preparation whose new scratch folder name holds an entry already (a link, a file or another folder), for {@link makeScratchFolder}: the entry is never shared or removed. @example takenScratchRefusalOf('/repo/.codebook/scratch/run-3f6c…') // => 'The Wiki scratch folder /repo/.codebook/scratch/run-3f6c… already stands as a link, a file or a folder, so nothing was written. …' */
const takenScratchRefusalOf = path => 'The Wiki scratch folder ' + path + ' already stands as a link, a file or a folder, so nothing was written. Leave it as it is and prepare the Wiki again, which names a new scratch folder.';

/** The refusal of a preparation whose new scratch folder no longer stands as a folder once it was made (another process moved or removed it, or put a link or a file in its place), for {@link makeScratchFolder}: its path is never answered, and nothing there is removed. @example lostScratchRefusalOf('/repo/.codebook/scratch/run-3f6c…') // => 'The Wiki scratch folder /repo/.codebook/scratch/run-3f6c… that this preparation made no longer stands there as a folder, so nothing was written. …' */
const lostScratchRefusalOf = path => 'The Wiki scratch folder ' + path + ' that this preparation made no longer stands there as a folder, so nothing was written. The publisher removed nothing there. Prepare the Wiki again, which names a new scratch folder.';

/** How a Wiki folder stands to the project's folder of scratch folders ({@link SCRATCH_ROOT_SEGMENTS}), for {@link requireFolderApartFromScratch}: the folder and the project root are compared in both directions, so the project root and every folder that holds it hold the folder of scratch folders too. Names below the project root are compared without case: macOS and Windows volumes, and Windows drives under WSL, tell no case apart, so `.codebook/Scratch` names the folder of scratch folders there; on a volume that tells case apart this refuses a few more names, which costs the learner only another name. @param path - The folder's absolute path as {@link resolvedNameOf} names it. @param root - The project root's real path. @returns `'is'` for the folder of scratch folders itself, `'lies inside'` for a folder below it, `'holds'` for a folder above it (`.codebook`, the project root, a folder that holds the project), or undefined for a folder apart from it. @example scratchRelationOf('/repo/.codebook', '/repo') // => 'holds' @example scratchRelationOf('/repo/.codebook/scratch-wiki', '/repo') // => undefined */
function scratchRelationOf(path, root) {
  // The project root, and a folder that holds it, hold the folder of scratch folders.
  if (isInProject(path, root)) return 'holds';
  // Any other folder outside the project is apart from it.
  if (!isInProject(root, path)) return undefined;
  const names = relative(root, path).split(sep).map(name => name.toLowerCase()), shared = Math.min(names.length, SCRATCH_ROOT_SEGMENTS.length);
  // A name that differs where both paths have one puts the folder apart from the folder of scratch folders.
  if (names.slice(0, shared).some((name, index) => name !== SCRATCH_ROOT_SEGMENTS[index])) return undefined;
  if (names.length === SCRATCH_ROOT_SEGMENTS.length) return 'is';
  return names.length > SCRATCH_ROOT_SEGMENTS.length ? 'lies inside' : 'holds';
}

/** The refusal of a Wiki output or stage that is the project's folder of scratch folders, lies inside it or holds it: each preparation makes a scratch folder there that Codebook never removes, so the Wiki or its candidate would share a folder with the chat's scripts (a Wiki at `.codebook/scratch` was prepared, then refused at its publish because the preparation's scratch folder stood at its path). Called by {@link requireFolderApartFromScratch}. @param role - `'output'` or `'stage'`. @param path - The folder as {@link resolvedNameOf} names it. @param relation - What {@link scratchRelationOf} answered. @param scratchRoot - The project's folder of scratch folders ({@link scratchRootOf}). @example scratchOverlapRefusalOf('output', '/repo/.codebook', 'holds', '/repo/.codebook/scratch') // => 'The Wiki output /repo/.codebook holds /repo/.codebook/scratch, the folder where each preparation makes a scratch folder …' */
const scratchOverlapRefusalOf = (role, path, relation, scratchRoot) => 'The Wiki ' + role + ' ' + path + ' ' + (relation === 'is' ? 'is' : relation + ' ' + scratchRoot + ',') +
  ' the folder where each preparation makes a scratch folder for the chat’s temporary scripts, which Codebook never removes, so the ' + (role === 'output' ? 'Wiki' : 'candidate') + ' would share a folder with those scripts. Nothing was written. ' +
  (role === 'output' ? 'Choose an output folder that is not .codebook/scratch and neither lies inside it nor holds it, such as .codebook/wiki.' : 'Choose another stage beside the Wiki folder, or leave out --stage, which names a new one.');

/** Refuses one Wiki folder, the output or the stage, that is the project's folder of scratch folders (`.codebook/scratch`), lies inside it or holds it (`.codebook`, the project root): a preparation makes its scratch folder there as its last step, so the Wiki or its candidate would take in the chat's scripts, or the scratch folder would stand at the Wiki's path and refuse its publish. Called by {@link requireApartFromScratch} and {@link requireLocatedApartFromScratch}. @param role - `'output'` or `'stage'`, for the refusal's words. @param path - The folder by the name the step goes on to use ({@link resolvedNameOf}): its parent's real path and its own real name ({@link realNameOf}), so a short name on Windows (`SCRATC~1`) or a name of another case names the folder it stands for, or, below a missing folder, the names as given. @param root - The project root's real path. @throws The refusal that names the folder and why ({@link scratchOverlapRefusalOf}). @example requireFolderApartFromScratch('output', '/repo/.codebook/scratch', '/repo') // throws 'The Wiki output /repo/.codebook/scratch is the folder where each preparation makes a scratch folder …' */
function requireFolderApartFromScratch(role, path, root) {
  const relation = scratchRelationOf(path, root);
  if (relation !== undefined) throw new Error(scratchOverlapRefusalOf(role, path, relation, scratchRootOf(root)));
}

/** Refuses a Wiki output, and a stage where the command line names one, that meets the project's folder of scratch folders ({@link requireFolderApartFromScratch}), by the names the step goes on to use ({@link resolvedNameOf}), before any folder is made, so the refusal makes and removes nothing. An output that is the project root or holds it is left to the refusal {@link locations} words for it. Called by {@link locations} for {@link prepareWikiStage} and {@link publishWiki}, the steps that write a candidate or a Wiki; {@link recoverWikiPublication} refuses none, so it still recovers a publish an earlier version, which allowed such a folder, stopped there. @param root - The project root's real path. @param requested - The output's absolute path as the command line named it. @param stageDirectory - The stage as the command line named it; undefined for a preparation that names none. @throws The refusal that names the first such folder and why. @example await requireApartFromScratch('/repo', '/repo/.codebook/wiki', '/repo/.codebook/scratch') // throws 'The Wiki stage /repo/.codebook/scratch is the folder where each preparation makes a scratch folder …' */
async function requireApartFromScratch(root, requested, stageDirectory) {
  const output = await resolvedNameOf(requested);
  // The project root, and a folder that holds it, are refused as an output by locations, in their own words.
  if (isInProject(output, root)) return;
  requireFolderApartFromScratch('output', output, root);
  // A preparation may name no stage; it then gets one beside the output, which the output's check covers.
  if (stageDirectory !== undefined) requireFolderApartFromScratch('stage', await resolvedNameOf(resolve(stageDirectory)), root);
}

/** Refuses the output, and the stage where there is one, by the names {@link locations} answers for use, that meet the project's folder of scratch folders ({@link requireFolderApartFromScratch}): {@link requireApartFromScratch} decided on names it read before the output's parent was made, and a link on the path that another process retargets into `.codebook/scratch` since then names other folders, so a preparation would answer a candidate there that its publish refuses. This late refusal removes nothing, so folders {@link createParentOf} made stay. Called by {@link locations} for {@link prepareWikiStage} and {@link publishWiki}. @param root - The project root's real path. @param output - The output as {@link outputNamedIn} named it, never the project root or a folder above it. @param stage - The stage as {@link stageBesideOutput} named it; undefined for a preparation that names none. @throws The refusal that names the first such folder and why. @example requireLocatedApartFromScratch('/repo', '/repo/.codebook/scratch/wiki', undefined) // throws 'The Wiki output /repo/.codebook/scratch/wiki lies inside /repo/.codebook/scratch, the folder where each preparation makes a scratch folder …' */
function requireLocatedApartFromScratch(root, output, stage) {
  requireFolderApartFromScratch('output', output, root);
  // A preparation that names no stage gets one beside the output, which the output's check covers.
  if (stage !== undefined) requireFolderApartFromScratch('stage', stage, root);
}

/** Refuses a scratch folder, or the folder of scratch folders, whose path below the project root passes through an entry that is no folder of the project's own ({@link isOwnFolder}): a link, a file, or a folder whose real path leaves the project (a junction on Windows that lstat calls a directory), the rule the folders on the output's path are held to ({@link requireOwnFoldersToOutput}); a missing folder ends the walk, since nothing below it exists yet. Called by {@link makeScratchFolder} before and after each make. @throws The refusal that names the entry ({@link scratchPathRefusalOf}). @example await requireOwnScratchFolders('/repo/.codebook/scratch', '/repo') // throws while .codebook is a link */
async function requireOwnScratchFolders(folder, root) {
  let path = root;
  for (const part of relative(root, folder).split(sep)) {
    path = join(path, part);
    const status = await lookAt(path);
    // Nothing below a missing folder exists yet.
    if (status === undefined) return;
    if (!(await isOwnFolder(path, status, root, true))) throw new Error(scratchPathRefusalOf(path));
  }
}

/** Makes a run's scratch folder for the editor agent's temporary scripts, new and its own, at a name no earlier run has ({@link newScratchPathOf}): the folder of scratch folders first where it is missing, then the scratch folder itself without `recursive`, so an entry at its name refuses the preparation instead of being shared, with its owner's permissions alone ({@link SCRATCH_FOLDER_MODE}); the path is held to the project's own folders before and after each make ({@link requireOwnScratchFolders}), and the new folder must then stand as a folder, no link, before its path is answered. Nothing removes a folder it made, not even its own refusal: an entry at a path the publisher made may be the learner's by then, and the publisher cannot tell, so what stands stays for the learner to look at. Called by {@link scratchFolderFor} once the candidate is written and checked. @returns The scratch folder's path. @throws The refusal of a taken name (marked `isTakenScratch`), of a path through a link, or of a new folder that no longer stands as one ({@link lostScratchRefusalOf}), and what a make rejects with. @example await makeScratchFolder('/repo') // => '/repo/.codebook/scratch/run-3f6c0d2a9b8e4f7a1c5d6e0b2a4f8c91' */
async function makeScratchFolder(root) {
  const scratchRoot = scratchRootOf(root), scratch = newScratchPathOf(root);
  // Checked before anything is made: a missing folder behind a link would otherwise be made outside the project.
  await requireOwnScratchFolders(scratchRoot, root);
  await mkdir(scratchRoot, { recursive: true });
  await requireOwnScratchFolders(scratchRoot, root);
  await mkdir(scratch, { mode: SCRATCH_FOLDER_MODE }).catch(error => { throw error.code === 'EEXIST' ? Object.assign(new Error(takenScratchRefusalOf(scratch), { cause: error }), { isTakenScratch: true }) : error; });
  // The new folder is looked at too: one swapped for a link since it was made is refused, and stays as it is.
  await requireOwnScratchFolders(scratch, root);
  // That walk ends quietly at a missing folder: the path is answered only while a folder stands there.
  const made = await lookAt(scratch);
  if (made === undefined || !isRegularFolder(made)) throw new Error(lostScratchRefusalOf(scratch));
  return scratch;
}

/** Makes a run's scratch folder ({@link makeScratchFolder}), except for a Wiki outside the project whose `.codebook/scratch` cannot be a folder of the project's own (`.codebook` a link, a clone the learner cannot write): an output outside the project is the remedy the refusals of such a project give, so that preparation goes on without a scratch folder, as before the publisher made them, and answers null; a scratch name that another entry holds still refuses it. Called by {@link prepareWikiStage} as its last step that can fail, once the candidate is written and checked. @returns The scratch folder's path, or null. @throws What {@link makeScratchFolder} throws, for an output inside the project, and the refusal of a taken name for any output. @example await scratchFolderFor('/repo', false) // => null while /repo/.codebook is a link */
async function scratchFolderFor(root, isOutputInProject, output) {
  const making = makeScratchFolder(root);
  // Only an output outside the project goes on beside it; a taken name is refused there too, as it names what the learner keeps.
  return isOutputInProject ? making : making.catch(async error => {
    if (error.isTakenScratch) throw error;
    const beside = `${output}.scratch-${randomBytes(SCRATCH_ID_BYTES).toString('hex')}`;
    await mkdir(beside, { mode: SCRATCH_FOLDER_MODE });
    return beside;
  });
}

/** What the answer of a preparation asks for as `planFirst`: a chat prepares before it reads, then plans its pages and writes one script that fills them all, and this is the only answer of the publisher it gets before that script. */
const PLAN_FIRST = 'Understand the code before you plan: what it is for, who uses it, and what happens from start to result. Then plan for somebody who has never seen this project: what must they understand first, and what next? Write each page for that person, what it is for before how it works.';
/** Handles the CLI preparation step before agent edits, retaining current output and an exact recovery baseline, and makes a scratch folder of the run's own for the agent's temporary scripts ({@link makeScratchFolder}), whose path the answer names as `scratch`; a Wiki outside the project whose `.codebook/scratch` cannot be a folder of the project's own gets none, and the answer names `scratch: null` ({@link scratchFolderFor}). The scratch folder is made last, after every other check that can refuse the preparation, so a preparation those checks refuse makes none; a refusal of its make removes the candidate as any other refusal does, and leaves what that make made. Nothing removes the scratch folder or the folders above it: a refusal of the preparation removes only the candidate's files and the folders it made for them, each empty, as before the publisher made scratch folders, and a publish leaves it; the candidate's record names none. An output or a stage that is `.codebook/scratch`, lies inside it or holds it is refused before any folder is made, so that refusal makes and removes nothing ({@link requireApartFromScratch}). @example await prepareWikiStage({ projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' }) // => { stage: '/repo/.codebook/wiki.stage-3f6c…', manifest: '…', output: '/repo/.codebook/wiki', legacyAdopted: false, scratch: '/repo/.codebook/scratch/run-3f6c0d2a9b8e4f7a1c5d6e0b2a4f8c91', planFirst: 'Understand the code before you plan: …' } */
export async function prepareWikiStage({ projectRoot, outputDirectory, stageDirectory, draftDirectory, resume = false, adoptExisting = false, system = SYSTEM_HERE }) {
  const paths = await locations(projectRoot, outputDirectory, stageDirectory, { createParent: true, refuseScratch: true });
  const { root, output } = paths, stage = paths.stage ?? output + '.stage-' + randomUUID();
  // The look at the folder the paths were resolved in, taken now, so a swap on the path before the stage is written is seen ({@link holdOfPath}).
  const requirePathHeld = await holdOfPath(paths, [stage]);
  await requireNoJournal(paths, 'prepare again');
  if (draftDirectory !== undefined && !resume) throw new Error('--draft names a draft to go on with, so --prepare needs --resume beside it.');
  const prior = await inspectOutput(output, root, { allowLegacy: adoptExisting });
  const resumed = resume ? await draftToResume({ root, output, prior, draftDirectory }) : undefined;
  // Read before anything is made, so that a project whose files cannot be listed leaves no folder behind.
  const listed = await projectFilesOf(root, output, system), others = resume ? [] : await openDraftsAt({ root, output, prior });
  await mkdir(stage); // An existing candidate is never overwritten or silently reused.
  // A stage that no longer lies where it was made is refused before anything is written into it, and it and the folders the preparation made for it are removed, each empty.
  await requirePathHeld().catch(async error => { await removeMadeFolders([stage, ...paths.madeFolders]); throw error; });
  const receipt = { schemaVersion: 1, kind: 'candidate', repositoryRoot: root, output, baseline: baselineOf(prior) };
  // Every file of the candidate is written only while the path and the candidate's folders hold; a refusal removes what was written.
  const { written, made } = await writeFilesHeld(candidateFilesOf(stage, receipt, prior, output), requirePathHeld, await folderLookOf(stage), [stage, ...paths.madeFolders]);
  try {
    await requireNoJournal(paths, 'prepare again');
    assertBaseline(receipt.baseline, await inspectOutput(output, root, { allowLegacy: adoptExisting }));
    // The scratch folder comes last, once nothing else can refuse the preparation, so a preparation refused by another check makes none.
    const scratch = await scratchFolderFor(root, paths.isOutputInProject, output);
    const begun = await beginDraft(scratch, { root, output, stage, prior, resumed, listed, system });
    return { stage, manifest: join(stage, MANIFEST), output, legacyAdopted: Boolean(prior && !prior.receipt), scratch, ...begun, ...openDraftsAnswerOf(others), repository: await repositoryAnswerOf(root, listed, system), planFirst: PLAN_FIRST };
  } catch (error) {
    // A publish that began, a Wiki that changed after the candidate was written, a scratch folder that cannot be made as its own, or a draft that cannot be written (a full disk) refuses it: what the preparation wrote and the folders it made for the candidate are removed, each still its own, so the next preparation into the same folder is not refused for it; nothing in .codebook/scratch is touched.
    await removeWritten(written, [...made, stage, ...paths.madeFolders]);
    throw error;
  }
}

/** Where a draft's drawn pages lie, what each source file was known by when the chat may have read it ({@link markOf}), and the whole lists of an answer that names only their beginnings. */
const PREVIEW_FOLDER = 'preview', SOURCE_MARKS = 'sources.json', UPDATE_LISTS = 'update.json', CHANGED_LIST = 'changed-sources.txt';
/** How long a draft has to rest before another chat may go on with it: within this time the chat that writes it may still be thinking. */
const RESTING_DRAFT_MS = 600_000;

/** The open drafts of a Wiki, for what is published now. Called by {@link prepareWikiStage}, {@link draftToResume} and {@link wikiDraftStatus}. */
const openDraftsAt = ({ root, output, prior }) => openDraftsOf(root, output, prior === null ? null : baselineOf(prior).manifestSha256);

/** Names the stopped drafts to a chat that prepares a new one, with the way to go on there. Called by {@link prepareWikiStage}. */
const openDraftsAnswerOf = drafts => drafts.length ? { openDrafts: drafts.map(openDraftAnswerOf) } : {};
const openDraftAnswerOf = ({ draft, written, notWritten, lastWriteMs }) => ({ draft, written: written.length, notWritten: notWritten.length, lastWrite: new Date(lastWriteMs).toISOString(), goOnWith: `--prepare --resume --draft ${draft}` });

/**
 * Finds the draft a new conversation goes on with.
 *
 * Called by {@link prepareWikiStage} for `--resume`, before anything is written.
 *
 * @param paths - The project, the output and what is published there.
 * @returns The newest open draft, or undefined where none is open: the preparation then begins a new one.
 * @throws When the draft was written to a moment ago, since another chat may still write it, or when the named folder is no open draft.
 */
async function draftToResume({ root, output, prior, draftDirectory }) {
  const open = await openDraftsAt({ root, output, prior });
  if (draftDirectory === undefined) {
    const [newest] = open;
    if (newest !== undefined && Date.now() - newest.lastWriteMs < RESTING_DRAFT_MS) throw new Error(`Another chat wrote to the draft ${newest.draft} less than ${RESTING_DRAFT_MS / 60_000} minutes ago, so it may still be at work. If you are that chat, go on in that folder. When that chat has stopped, run this again with --draft ${newest.draft}.`);
    return newest;
  }
  const named = await realpath(resolve(draftDirectory)).catch(() => undefined), found = open.find(state => state.draft === named);
  if (found === undefined) throw new Error(`${draftDirectory} is no open draft of this Wiki${open.length ? `. Open ones: ${open.map(state => state.draft).join(', ')}` : ', and there is none. Run --prepare without --resume'}.`);
  return found;
}

/** The files of the project a draft may read: what Git lists, without the Wiki itself and without files that can hold credentials. Called by {@link prepareWikiStage} and {@link publishWikiDraft}. */
async function projectFilesOf(root, output, system) {
  const { paths, failure } = await repositoryFilesOf(root, system);
  const listed = failure === undefined ? paths : await walkedFilesOf(root, failure);
  return listed.filter(path => !isOwnOutput(path, root, output) && !isCredentialPath(path));
}

/** Folders that hold what tools installed or built, left out where no Git says what belongs to the project. Read by {@link walkedFilesOf}. */
const TOOL_FOLDERS = new Set(['node_modules', 'vendor', 'bower_components', 'dist', 'build', 'out', 'target', 'coverage', '__pycache__', 'venv', 'pods', 'deriveddata']);
/** The most entries that are looked at in a project without Git: some seconds of looking. */
const MAX_WALKED_ENTRIES = 200_000;

/** Lists the files of a project that no Git describes, without hidden folders and those of {@link TOOL_FOLDERS}. Called by {@link projectFilesOf}. @throws When the folder holds more than {@link MAX_WALKED_ENTRIES} entries. */
async function walkedFilesOf(root, failure) {
  const paths = [], folders = [''];
  let entryCount = 0;
  while (folders.length) {
    const folder = folders.pop(), entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
    entryCount += entries.length;
    if (entryCount > MAX_WALKED_ENTRIES) throw new Error(`Git does not tell which files belong to this project (${failure}), and its folder holds more than ${MAX_WALKED_ENTRIES} entries. Open the folder of the project itself, or put it under Git.`);
    const pathOf = ({ name }) => folder === '' ? name : `${folder}/${name}`;
    // One by one: a call takes no more than some ten thousand arguments, and a folder can hold more entries.
    for (const entry of entries) { if (isWalkedFolder(entry)) folders.push(pathOf(entry)); else if (entry.isFile()) paths.push(pathOf(entry)); }
  }
  return paths.sort();
}
const isWalkedFolder = entry => entry.isDirectory() && !entry.name.startsWith('.') && !TOOL_FOLDERS.has(entry.name.toLowerCase());

/** The largest file that a preparation reads whole although nobody has cited it yet: a repository can hold films and archives. */
const MAX_HASHED_BYTES = 1_048_576;

/** Finds a file of the project at its real place. Called for every look at a source file. @returns Its path, its real place in the project and its size, or undefined for a file that is gone, that leads out of the project or that can hold credentials. */
async function projectFileOf(root, path) {
  const place = await realPlaceOf(path, root);
  if (place === undefined || isCredentialPath(place)) return undefined;
  const file = join(root, place), status = await stat(file).catch(() => undefined);
  return status?.isFile() ? { file, place, size: status.size, changedMs: status.mtimeMs } : undefined;
}

/** Reads one file of the project. Called by {@link indexedLinesOf}. @returns Undefined for a file that {@link projectFileOf} does not find. */
async function projectBytesOf(root, path) {
  const found = await projectFileOf(root, path);
  return found && readFile(found.file).catch(() => undefined);
}

/**
 * What a file is known by, so that a later look notices a change: its hash, or for a long one its size and time.
 * Called by {@link sourceMarksOf}, {@link changedSourcesOf} and {@link noteReadAgain}.
 * @param isHashed - Whether a long file is hashed too: the ones an earlier Wiki read are known by their hash.
 * @returns Undefined for a file that is not there.
 * @example await markOf('/repo', 'src/a.ts') // => '9f86d081…'
 */
async function markOf(root, path, isHashed = false) {
  const found = await projectFileOf(root, path);
  if (found === undefined) return undefined;
  if (!isHashed && found.size > MAX_HASHED_BYTES) return `${found.size} bytes, ${found.changedMs}`;
  const bytes = await readFile(found.file).catch(() => undefined);
  return bytes && digest(bytes);
}

/** Notes what each file is known by now, so that a publish notices what changed while the pages were written. Called by {@link beginDraft}. @param indexed - The files the published Wiki read. */
async function sourceMarksOf(root, paths, indexed) {
  const marks = {};
  for (const path of paths) { const mark = await markOf(root, path, indexed.has(path)); if (mark !== undefined) marks[path] = mark; }
  return marks;
}

/** The files that a published Wiki read. Called for every look at what changed since. @example indexedPathsOf(undefined) // => Set {} */
const indexedPathsOf = manifest => new Set((manifest?.includedSources ?? []).map(({ path }) => path));

/** Lists the files a draft may read: those of the project, and those the published Wiki read although Git does not list them, as an ignored file or one of a submodule. The Wiki of another place, as a cloned repository brings one, adds no ignored file ({@link withoutIgnored}): its list is somebody else's, and the file is the learner's. Called by {@link beginDraft}, {@link updateOfDraft} and {@link indexOfDraft}. */
async function draftFilesOf(root, listed, manifest, system) {
  const known = new Set(listed), unlisted = [...indexedPathsOf(manifest)].filter(path => !known.has(path));
  const earlier = unlisted.length && !isSameProjectRoot(manifest.repositoryRoot, root) ? await withoutIgnored(unlisted, root, system) : unlisted;
  const isHere = await Promise.all(earlier.map(async path => await projectFileOf(root, path) !== undefined));
  return [...listed, ...earlier.filter((path, index) => isHere[index])];
}

/** Takes out the files that Git ignores, by itself or by a folder above them. Called by {@link draftFilesOf}. @returns The other files; all of them in a project without Git, where nothing is ignored, and none when Git did not answer, since nobody can tell then. @example await withoutIgnored(['local/settings.txt'], '/repo', SYSTEM_HERE) // => [] while .gitignore names local/ */
async function withoutIgnored(paths, root, system) {
  const { paths: ignored, failure } = await repositoryFilesOf(root, system, ['--others', '--ignored', '--directory']);
  if (failure !== undefined) return failure === NO_REPOSITORY_FAILURE ? paths : [];
  // Git names an ignored folder with a slash at its end, and none of its files.
  const entries = new Set(ignored);
  return paths.filter(path => !entries.has(path) && !foldersAbove(path).some(folder => entries.has(`${folder}/`)));
}

/**
 * Begins the draft of a preparation: an empty one, a copy of a stopped one, or the published Wiki written back.
 *
 * Called by {@link prepareWikiStage} once the scratch folder stands. A stopped draft is copied and stays where it is, so two chats never write into one folder. For an update the hashes are those of the text the Wiki was made from, so that a page over a changed file is not published before somebody read that file again.
 * The record is written last: a preparation that was ended half way leaves a folder that nobody takes for a draft.
 *
 * @returns The answer's part about the draft: its folder, and what goes on or changed.
 */
async function beginDraft(scratch, { root, output, stage, prior, resumed, listed, system }) {
  const draft = join(scratch, DRAFT_FOLDER), files = await draftFilesOf(root, listed, prior?.manifest, system);
  await mkdir(draft);
  // The first Wiki of a project has nothing to compare, so a copy of its draft needs no second look at every file.
  const marks = resumed !== undefined && prior === null ? {} : await sourceMarksOf(root, files, indexedPathsOf(prior?.manifest));
  const { record, answer } = resumed === undefined ? await newDraft(scratch, prior, { root, output, marks, system }) : await copyDraft(resumed, scratch, root);
  const { withoutWords = [] } = record, update = prior === null ? {} : { update: await updateAnswerOf(prior.manifest, { files, marks, scratch, withoutWords, root, system }) };
  const base = { schemaVersion: 1, repositoryRoot: root, output, stage, baseline: prior === null ? null : baselineOf(prior).manifestSha256, folder: await folderNumberOf(scratch), preparedAt: new Date().toISOString() };
  await writeFile(join(scratch, RUN_RECORD), JSON.stringify({ ...base, ...record }, null, 2) + '\n', { flag: 'wx' });
  return { draft, ...answer, ...update };
}

/** Fills a new draft: empty for a first Wiki, with the published pages for an update. Called by {@link beginDraft}. @returns What the record keeps of it, and nothing further to answer. */
async function newDraft(scratch, prior, { root, output, marks, system }) {
  // Also of a file that is gone now: when it comes back as another text, its pages have to be read again.
  const indexed = Object.fromEntries((prior?.manifest.includedSources ?? []).map(({ path, sha256 }) => [path, sha256]));
  const record = prior === null ? {} : await writeBackDraft(join(scratch, DRAFT_FOLDER), prior, { root, output, marks, system });
  await writeFile(join(scratch, SOURCE_MARKS), JSON.stringify({ ...marks, ...indexed }) + '\n', { flag: 'wx' });
  return { record, answer: {} };
}

/** Copies a stopped draft with its notes into a new scratch folder. Called by {@link beginDraft}. @returns What its record says of the published pages, and what the new chat needs to go on: where the old one lies, and the pages written, missing and to be read again. */
async function copyDraft(state, scratch, root) {
  for (const { path, isFolder } of await entriesIn(state.scratch)) {
    if (path === RUN_RECORD || path === PREVIEW_FOLDER || path.startsWith(PREVIEW_FOLDER + sep)) continue;
    if (isFolder) await mkdir(join(scratch, path), { recursive: true });
    else await writeFile(join(scratch, path), await readFile(join(state.scratch, path)));
  }
  const { asPublished, withoutWords } = state.record;
  return { record: { asPublished, withoutWords }, answer: { resumed: { from: state.scratch, ...await progressAnswerOf(state, root) } } };
}

/** Tells how far a draft is, as both the state of a draft and the start of a copy answer it. Called by {@link copyDraft} and {@link wikiDraftStatus}. `rewritten` stands for an update alone: its pages are all there from the beginning. */
async function progressAnswerOf(state, root) {
  const { written, notWritten, planProblem, rewritten } = state;
  return { written, notWritten, ...(planProblem === undefined ? {} : { planProblem }), ...(rewritten === undefined ? {} : { rewritten }), changedSources: named(namedWithPages(await changedSourcesOf(state, root))) };
}

/** Lists the files and folders below a folder, a folder before what it holds, without following a link. Called by {@link copyDraft}. */
async function entriesIn(folder, prefix = '') {
  const lists = await Promise.all((await readdir(join(folder, prefix), { withFileTypes: true })).map(async entry => {
    const path = join(prefix, entry.name);
    return entry.isDirectory() ? [{ path, isFolder: true }, ...await entriesIn(folder, path)] : entry.isFile() ? [{ path, isFolder: false }] : [];
  }));
  return lists.flat();
}

/** The first places of a list and the number of the rest, so that an answer stays short enough to be read. Called for every list of a preparation's answer. @example named(['a', 'b']) // => ['a', 'b'] */
const named = places => places.length > MAX_NAMED_PLACES ? [...places.slice(0, MAX_NAMED_PLACES), `and ${places.length - MAX_NAMED_PLACES} more`] : places;

/** Tells which files that a draft's written pages cite are no longer the text the chat read, each with those pages. Called by {@link publishWikiDraft} and {@link progressAnswerOf}. @returns The pages by file. */
async function changedSourcesOf({ scratch, draft }, root) {
  const known = await knownMarksOf(scratch), pagesByPath = new Map();
  for (const page of (await readDraft(draft)).pages.filter(({ contentHtml }) => contentHtml !== undefined))
    for (const path of citedFilesOf([page], path => Object.hasOwn(known, path), sourceOfLink)) pagesByPath.set(path, [...pagesByPath.get(path) ?? [], page.path]);
  const changed = await Promise.all([...pagesByPath].map(async ([path, pages]) => await markOf(root, path, HASH.test(known[path])) === known[path] ? [] : [[path, pages]]));
  return Object.fromEntries(changed.flat());
}

/** Reads what each source file was known by when the chat may have read it. Called by {@link changedSourcesOf} and {@link noteReadAgain}. @throws When the list cannot be read: without it nobody can say what changed, so nothing is published. */
async function knownMarksOf(scratch) {
  const file = join(scratch, SOURCE_MARKS), known = await readFile(file, 'utf8').then(JSON.parse).catch(() => undefined);
  if (known === null || typeof known !== 'object') throw new Error(`Codebook’s list of the source files of this draft cannot be read (${file}), so nobody can tell which of them changed since. Prepare again without --resume and copy the pages you wrote into the new draft.`);
  return known;
}

/** Writes each file with the pages that cite it. Called for every answer that names changed files. @example namedWithPages({ 'a.ts': ['index.html'] }) // => ['a.ts (cited by index.html)'] */
const namedWithPages = pagesByPath => Object.entries(pagesByPath).map(([path, pages]) => pages.length ? `${path} (cited by ${pages.join(', ')})` : path);

/** How many earlier texts are asked of Git at once. */
const EARLIER_TEXTS_AT_ONCE = 8;

/** Reads the lines of files as a published Wiki knew them: the file here while it has the indexed hash, else Git at the Wiki's revision, but only a text with that hash. Called by {@link writeBackDraft}. */
async function indexedLinesOf(manifest, paths, { root, marks, system }) {
  if (!paths.size) return new Map();
  const readFigureSource = await loadFigureReader(), readEarlier = earlierReaderOf(root, system), indexed = new Map(manifest.includedSources.map(source => [source.path, source.sha256])), lines = new Map();
  const revision = manifest.generated?.revision, waiting = [...paths];
  /** The text of a file that is no longer here as it was; an answer of Git with another hash is another text. */
  const earlierTextOf = async path => { const text = revision === undefined ? undefined : (await readEarlier(revision, path))?.text; return text !== undefined && digest(text) === indexed.get(path) ? text : undefined; };
  const readNext = async () => {
    for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
      const bytes = marks[path] === indexed.get(path) ? await projectBytesOf(root, path) : undefined, text = bytes?.toString('utf8') ?? await earlierTextOf(path);
      if (text !== undefined) lines.set(path, readFigureSource(linesOfText(text), path));
    }
  };
  await Promise.all(Array.from({ length: EARLIER_TEXTS_AT_ONCE }, readNext));
  return lines;
}

/** Cuts a text into its lines; a line end at the end begins no further one. */
const linesOfText = text => { const lines = text.replace(/\r\n/g, '\n').split('\n'); return lines.at(-1) === '' ? lines.slice(0, -1) : lines; };

/**
 * Writes the published Wiki into a draft.
 *
 * Called by {@link newDraft} for an update.
 *
 * @returns What the record of the draft keeps: `asPublished`, the hash of each file as it was written back, by which a change is told, and `withoutWords`, the links for whose line no words are known, each with its page.
 */
async function writeBackDraft(draft, prior, { root, output, marks, system }) {
  const { manifest } = prior, lines = await indexedLinesOf(manifest, pathsWithoutWordsOf(manifest, sourceOfLink), { root, marks, system });
  const { files, withoutWords } = draftOfWiki(manifest, { sourceOfLink, linesOf: page => gatedSourcesOf(citedPathsOfPage(page, sourceOfLink), lines), textOf: articleTextOf });
  for (const [name, text] of files) { await mkdir(dirname(join(draft, name)), { recursive: true }); await writeFile(join(draft, name), text, { flag: 'wx' }); }
  for (const name of manifest.assets ?? []) { await mkdir(dirname(join(draft, name)), { recursive: true }); await writeFile(join(draft, name), await regularBytes(join(output, name)), { flag: 'wx' }); }
  return { asPublished: await draftHashesOf(draft), withoutWords };
}

/**
 * Tells a chat that updates a Wiki what changed in the project since it was made.
 *
 * It names the whole difference, also what no page cites: an added file or a changed rule can make a page wrong that never named it. A list is cut in the answer; the whole one then stands in a file of the scratch folder.
 * Called by {@link beginDraft} and {@link wikiDraftStatus}.
 *
 * @param manifest - The published manifest.
 * @param options.files - The files a draft may read ({@link draftFilesOf}).
 * @param options.marks - What they are known by ({@link sourceMarksOf}).
 * @param options.scratch - Where whole lists are written.
 * @param options.isAsking - Whether only the state is asked, which writes nothing.
 * @param options.withoutWords - The links for whose line no words are known ({@link writeBackDraft}).
 * @returns The added, changed and removed files, each with the pages that cite it, and the links that need words because their file changed.
 */
async function updateAnswerOf(manifest, { files, marks, scratch, isAsking = false, withoutWords, root, system }) {
  const { changed, removed } = differenceOf(manifest, marks), added = await withoutGenerated(await codeLeftOutOf(manifest, files, root, manifest.indexedKinds), root, system);
  const pagesByPath = pagesByCitedPathOf(manifest), withPages = paths => namedWithPages(Object.fromEntries(paths.map(path => [path, pagesByPath.get(path) ?? []])));
  const moved = new Set([...changed, ...removed]), linksWithoutWords = [...new Set(withoutWords.filter(({ path }) => moved.has(path)).map(({ page, path, line }) => `${page}: ${path}:${line}`))];
  const whole = { added, changed: withPages(changed), removed: withPages(removed), ...(linksWithoutWords.length ? { linksWithoutWords } : {}) };
  const lists = Object.fromEntries(Object.entries(whole).map(([name, list]) => [name, named(list)]));
  return { ...lists, ...await wholeListsOf(whole, join(scratch, UPDATE_LISTS), isAsking), ...(manifest.language === undefined ? { languageMissing: LANGUAGE_MISSING } : {}) };
}
/** What an update's chat is told of a Wiki that an earlier skill wrote without its language. */
const LANGUAGE_MISSING = 'This Wiki does not say in which language it is written. Add it to wiki.json, as "language": "ja", so that browsers and screen readers know.';

/** Tells which files of a Wiki's index are another text now, and which are gone. Called by {@link updateAnswerOf}. @example differenceOf({ includedSources: [{ path: 'a.ts', sha256: 'x' }] }, {}) // => { changed: [], removed: ['a.ts'] } */
function differenceOf({ includedSources }, marks) {
  const pathsOf = isAsked => includedSources.filter(isAsked).map(({ path }) => path);
  return { changed: pathsOf(({ path, sha256 }) => marks[path] !== undefined && marks[path] !== sha256), removed: pathsOf(({ path }) => marks[path] === undefined) };
}

/** Lists the pages of a Wiki that cite each file, once for all files, because reading a page is the longer part. Called by {@link updateAnswerOf}. */
function pagesByCitedPathOf(manifest) {
  const pagesByPath = new Map();
  for (const page of manifest.pages) for (const path of citedPathsOfPage(page, sourceOfLink)) pagesByPath.set(path, [...pagesByPath.get(path) ?? [], page.path]);
  return pagesByPath;
}

/** Gives the whole lists of an answer that names only their beginnings. Called by {@link updateAnswerOf}. @param file - The file they stand in. @param isAsking - Whether only the state is asked: then nothing is written, and a file whose lists are no longer those of now is not named. @returns The place of the file, the lists themselves where the file is outdated, or nothing where every list is whole in the answer. */
async function wholeListsOf(whole, file, isAsking) {
  if (Object.values(whole).every(list => list.length <= MAX_NAMED_PLACES)) return {};
  const text = JSON.stringify(whole, null, 2) + '\n';
  if (!isAsking) await writeFile(file, text);
  else if (await readFile(file, 'utf8').catch(() => undefined) !== text) return { wholeLists: whole };
  return { wholeLists: file };
}

/**
 * Answers how far the open drafts of a Wiki are, and changes nothing.
 *
 * Why: a chat whose context was summarized no longer knows its folder and what it wrote. It asks here and goes on.
 * Called by the command line for `--status`.
 *
 * @returns The open drafts, the one written last first, each with its folder, the written and the missing pages, and the cited files that changed since they were read.
 */
export async function wikiDraftStatus({ projectRoot, outputDirectory, system = SYSTEM_HERE }) {
  const paths = await locations(projectRoot, outputDirectory, undefined).catch(error => { if (isMissing(error)) return undefined; throw error; });
  // Without the folder above the output nothing was ever prepared.
  if (paths === undefined) return { output: resolve(outputDirectory), published: false, drafts: [] };
  const { root, output } = paths, published = await publishedManifestOf(output, root), drafts = [];
  for (const state of await openDraftsOf(root, output, published?.sha256 ?? null)) {
    // A draft whose own files are damaged says so, and hides no other one.
    const { changedSources = [], ...progress } = await progressAnswerOf(state, root).catch(error => ({ written: state.written, notWritten: state.notWritten, problem: error.message }));
    drafts.push({ draft: state.draft, lastWrite: new Date(state.lastWriteMs).toISOString(), ...progress, ...(changedSources.length ? { changedSources } : {}), ...(published === undefined ? {} : { update: await updateOfDraft(state, published.manifest, { root, output, system }) }) });
  }
  return { output, published: published !== undefined, drafts };
}

/** Tells again what changed since the Wiki was made from which a draft was begun. Called by {@link wikiDraftStatus}. */
async function updateOfDraft({ record, scratch }, manifest, { root, output, system }) {
  const files = await draftFilesOf(root, await projectFilesOf(root, output, system), manifest, system), marks = await sourceMarksOf(root, files, indexedPathsOf(manifest));
  return updateAnswerOf(manifest, { files, marks, scratch, isAsking: true, withoutWords: record.withoutWords ?? [], root, system });
}

/** Reads the manifest that is published now, as its record keeps it. It looks at no page, so a Wiki whose files somebody changed is read too. Called by {@link wikiDraftStatus} and {@link manifestOfDraft}. @returns The manifest with the hash that a draft names as its baseline, or undefined where no Wiki is published. */
async function publishedManifestOf(output, root) {
  const receipt = await readPublishedRecord(output, root, output);
  if (!receipt) await requireLegacyOfProject(output, root);
  const bytes = receipt ? Buffer.from(receipt.manifestText) : await regularBytes(join(output, MANIFEST), true);
  return bytes && { manifest: parsePublishedManifest(bytes, receipt, root).manifest, sha256: digest(bytes) };
}

/** The most folders and documents that a preparation names; the rest is a number. */
const MAX_NAMED_PLACES = 40;
/** The most endings of further files that a preparation names. */
const MAX_NAMED_ENDINGS = 12;

/** What the publisher and a running update keep beside a Wiki, behind the Wiki's own name: a file of the project whose name only begins like the Wiki's (`wiki.ts` beside `wiki`) is source. The extension's `isPublisherFileBesideOutput` draws the same line. */
const KEPT_BESIDE = /^\.(?:stage-|previous-|scratch-|publish-journal\.json|publish-lock\.json|update-run\.json)/;

/** Tells whether a file belongs to the Wiki itself: its output, a candidate or a kept version beside it. Such a file is no source. Called by {@link sourcesOf}. @example isOwnOutput('wiki.stage-3f6c/index.html', '/repo', '/repo/wiki') // => true */
function isOwnOutput(path, root, output) {
  const place = relative(root, output).split(sep).join('/');
  return place !== '' && !place.startsWith('../') && (path === place || path.startsWith(`${place}/`) || path.startsWith(place) && KEPT_BESIDE.test(path.slice(place.length)));
}

/** Picks the files of a project that a Wiki counts as its source: code, documents and the kinds a draft cites, without generated and closed ones. Called by {@link publishWikiDraft} and {@link repositoryAnswerOf}. */
const sourcesAmong = async (listed, root, { excludedPaths = [], kinds = DOCUMENT_EXTENSIONS, system }) => withoutGenerated(await codeLeftOutOf({ includedSources: [], excludedPaths }, listed, root, kinds), root, system);

/** Shows a chat the repository at a glance: where most code lies, and which documents it has. It asks for nothing. Called by {@link prepareWikiStage}. */
async function repositoryAnswerOf(root, listed, system) {
  const sources = await sourcesAmong(listed, root, { system });
  const isDocument = path => DOCUMENT_EXTENSIONS.includes(extname(path).toLowerCase()), known = new Set(sources), code = sources.filter(path => !isDocument(path));
  const folders = countedBy(code, path => path.split('/').slice(0, -1).slice(0, 2).join('/') || ROOT_FOLDER), documents = sources.filter(isDocument).sort((one, other) => one.split('/').length - other.split('/').length || one.localeCompare(other));
  // Of a language Codebook does not know as code nothing is counted above, so the other kinds of file are told by their endings.
  const endings = countedBy(listed.filter(path => extname(path) !== '' && !known.has(path)), path => extname(path).toLowerCase());
  return {
    codeFiles: code.length, folders: folders.slice(0, MAX_NAMED_PLACES).map(([folder, files]) => ({ folder, files })), ...moreOf('moreFolders', folders),
    ...(endings.length ? { otherFiles: Object.fromEntries(endings.slice(0, MAX_NAMED_ENDINGS)) } : {}), documents: documents.slice(0, MAX_NAMED_PLACES), ...moreOf('moreDocuments', documents),
  };
}
/** Counts paths by a name they are given, the most frequent first. Called by {@link repositoryAnswerOf}. @example countedBy(['a.ts', 'b.ts'], extname) // => [['.ts', 2]] */
function countedBy(paths, nameOf) {
  const counts = new Map();
  for (const path of paths) counts.set(nameOf(path), (counts.get(nameOf(path)) ?? 0) + 1);
  return [...counts].sort(([one, first], [other, second]) => second - first || one.localeCompare(other));
}
/** The number of the places that an answer does not name, or nothing. Called by {@link repositoryAnswerOf}. */
const moreOf = (field, places) => places.length > MAX_NAMED_PLACES ? { [field]: places.length - MAX_NAMED_PLACES } : {};

/** The file beside a journal, a recovery claim or a publish lock through which {@link writeWholeRecord} gives the record its name, named by the record's id, so the recovery that ends the record's run knows it ({@link removeLeftoversOfRun}). @example pendingPathOf('/repo/.codebook/wiki.publish-lock.json', '6f1c…') // => '/repo/.codebook/wiki.publish-lock.json.pending-6f1c…' */
const pendingPathOf = (path, id) => path + '.pending-' + id;

/** Writes a journal or a recovery claim whole under its name, and only while no entry stands there: the bytes go into a new file beside it first, named by the record's id ({@link pendingPathOf}, {@link writeOwnFile}), which a hard link then gives the name, so a stop at any point leaves the name with no file or with the whole record, never with an empty or a partial one that no recovery can read; the link refuses an entry at the name (`EEXIST`), as the exclusive create did before, so the journal still keeps a second publish or recovery out. A move would not: it puts the record in place of a journal that another step wrote meanwhile. A file system that cannot link (FAT and exFAT volumes, some network shares) gets the record by an exclusive create at its name ({@link writeOwnFile}), as the extension's own storage lock does there; a stop between that create and its write leaves a journal without a byte, which a later recovery ends ({@link endUnwrittenJournal}). The file beside the name is removed once the record has its name or its write failed, while it is still the file written ({@link removeOwnFile}); one whose status read failed is kept, as the refusal that names it says ({@link writeOwnFile}); a stop before that leaves it, a file that nothing reads, which the recovery that ends the record's run removes with it ({@link removeLeftoversOfRun}), or, where no recovery ends it by its id, once the record's owner is judged gone or, for a file a stop cut short, once it has stood for the grace ({@link removeOrphansBeside}). Called by {@link publishJournalWriterOf} and {@link startManifestRecovery} for their journal, by {@link claimRecovery} for its claim, and by {@link takePublishLock} for the publish lock; the lock and the publish's journal keep the record it answers, whose digest tells their own bytes at the name later ({@link isOwnRecordAt}). @param id - The record's id, which the file beside it is named by. @returns The record of the file the name was given ({@link writeOwnFile}): the file written beside it, which the link gave the name, or the one created in place. @throws `EEXIST` while an entry stands at the name, what the write rejects with, and the refusal that names a kept file whose status read failed. @example await writeWholeRecord('/repo/.codebook/wiki.publish-journal.json', journalText, record.id) */
async function writeWholeRecord(path, bytes, id) {
  // A file beside the name whose write failed is handled by its writer: removed when it is the one written, kept and named when its status could not be read.
  const pending = await writeOwnFile(pendingPathOf(path, id), bytes);
  try {
    // The link gives the name the very file written beside it, whose record is the record's then.
    return await link(pending.path, path).then(() => ({ ...pending, path }), error => {
      if (error.code === 'EEXIST') throw error;
      // A file system without hard links cannot give a written file a second name: the record is created in place there.
      return writeOwnFile(path, bytes);
    });
  } finally { await removeOwnFile(pending); }
}

/** Parses a journal or a recovery claim that a stopped step left, or a Wiki manifest, any of which a cloned repository may carry: text that is no JSON, or JSON that is no object, is refused with the fixed sentence given, the parser's error as its cause, so no text of the record reaches the agent (the parser's message quotes the record's start). @param refusalOfSyntax - Words the refusal of a text that is no JSON from that text, without repeating any of it ({@link manifestSyntaxRefusalOf} for a manifest); the fixed sentence when absent. @returns The record. @throws The refusal. Called by {@link resumeJournal}, {@link stoppedClaimAt}, {@link endStoppedLock} and {@link parseManifest}. @example parseRecordOf(Buffer.from('null'), 'The Wiki recovery claim is invalid; it was preserved.') // throws: The Wiki recovery claim is invalid; it was preserved. */
function parseRecordOf(bytes, refusal, refusalOfSyntax = () => refusal) {
  let record;
  try { record = JSON.parse(bytes); } catch (cause) { throw new Error(refusalOfSyntax(String(bytes)), { cause }); }
  if (record === null || typeof record !== 'object' || Array.isArray(record)) throw new Error(refusal);
  return record;
}

/** Removes only the journal, claim, publish lock or side file bytes owned by the completing operation: the file at the path must hold those bytes, or it is kept and the step refused ({@link ownershipRefusalOf}). @param remove - The removal, `unlink` unless named: the release of the publish lock, the publish's removal of its journal and the recovery's removals of the journal and the lock try it again while it fails with an error that passes ({@link unlinkRetried}). @example await removeOwnedRecord(path, bytes) */
async function removeOwnedRecord(path, bytes, remove = unlink) {
  const current = await regularBytes(path, true);
  if (!current || !current.equals(Buffer.from(bytes))) throw new Error(ownershipRefusalOf(path));
  // A record that another step removed between the check and the removal is no longer this step's to remove: the same refusal, with the system's error as its cause.
  await remove(path).catch(cause => { throw isMissing(cause) ? new Error(ownershipRefusalOf(path), { cause }) : cause; });
}

/** The refusal of a removal of a journal, a claim, a publish lock or a side file that no longer holds the bytes of the step that removes it; the record is kept. Called by {@link removeOwnedRecord} and {@link releaseClaims}. @example ownershipRefusalOf('/repo/.codebook/wiki.publish-journal.json') // => 'Publication ownership changed; the recovery record was preserved: /repo/.codebook/wiki.publish-journal.json' */
const ownershipRefusalOf = path => 'Publication ownership changed; the recovery record was preserved: ' + path;

/** The refusal of a candidate that holds a file its manifest does not list ({@link readCandidateManifest}). It has three cases. (1) A stray at a path that the published Wiki owns (its record, checked by {@link inspectOutput}, lists the path) is a rendering the agent dropped from the manifest, so it gets the plain sentence, which tells the agent to delete it from the stage: the copy sentence would have the agent write into an owned page, which the next publish refuses as changed. (2) A stray at a path that the published Wiki does not own, where a file of the same name stands in the Wiki folder, is a copy of a learner's file, so it gets the copy sentence. A recovery of a stopped publish keeps such a copy in the candidate when it changed after the recovery checked it, because the learner saved it, and answers it in `changedFilesKept` ({@link changedFilesKeptOf}); the copy may hold the learner's newest text, so the sentence does not tell the agent to delete it but to show it to the learner first. (3) Any other stray, with no file of the same name in the Wiki folder, is the agent's to delete or to list, and gets the plain sentence too. Called by {@link readCandidateManifest}. @param stray - The file's path in the candidate. @param output - The Wiki folder, where the file of the same name is looked for. @param root - The project's root, for the Wiki's record. @returns The sentence. @example await strayFileRefusalOf('manual.txt', '/repo/.codebook/wiki', '/repo') // => 'The staged Wiki contains a copy of the learner’s file outside its published manifest: manual.txt. Nothing was written. …' */
async function strayFileRefusalOf(stray, output, root) {
  // A look that fails says nothing of the file, so the plain sentence stays.
  const inWiki = await lookAt(join(output, stray)).catch(() => undefined);
  // The paths the published Wiki owns, from its checked record; a Wiki that cannot be inspected owns none here (the publish refuses it in its own words after this).
  const publishedOwned = inWiki?.isFile() ? (await inspectOutput(output, root, { allowLegacy: true }).catch(() => undefined))?.owned : undefined;
  if (inWiki?.isFile() && !publishedOwned?.has(stray)) return 'The staged Wiki contains a copy of the learner’s file outside its published manifest: ' + stray + '. Nothing was written. A recovery that kept it (its answer lists it in changedFilesKept) kept it because it changed after the recovery checked it, so it may hold what the learner saved: do not delete it yet. Show it to the learner; once they agree, put what they want to keep into the file of the same name in the Wiki folder, delete this copy from the stage, then publish again.';
  return 'The staged Wiki contains a file outside its published manifest: ' + stray + ". Nothing was written. Delete it from the stage, or list it among the manifest's pages or assets, then publish again.";
}

/** Reads a candidate's manifest and refuses a candidate that holds a file its manifest does not list, named so the step that removes it is clear, or an asset that is no raster image, before anything is rendered or written. Called by {@link publishWiki}. @returns The manifest's bytes, the manifest and the paths it owns. @throws The refusal of the stray file or of the asset. @example await readCandidateManifest('/repo/.codebook/next', '/repo') // => { bytes, manifest, owned } */
async function readCandidateManifest(stage, root, output) {
  const bytes = await regularBytes(join(stage, MANIFEST)), { manifest, owned } = parseManifest(bytes, root);
  const files = await listFiles(stage);
  // A file of the stage the manifest does not list is named, so the step that removes it is clear.
  const stray = files.find(path => ![MANIFEST, RECEIPT].includes(path) && !owned.has(path));
  if (stray !== undefined) throw new Error(await strayFileRefusalOf(stray, output, root));
  // An asset is a raster image or nothing; checked before anything is rendered or written.
  for (const path of manifest.assets) await requireRasterAsset(stage, path);
  return { bytes, manifest, owned };
}

/** Reads a candidate's record ({@link readCandidateReceipt}) and refuses a candidate that was not prepared for this output, or a finalized one whose manifest changed. Called by {@link publishWiki} after the pages are rendered. @returns The record's bytes, kept to put them back after a refusal, and the record. @throws The refusal of an unprepared or changed candidate. @example await readCandidateRecord('/repo/.codebook/next', '/repo', '/repo/.codebook/wiki', manifestBytes) // => { receiptBytes, receipt } */
async function readCandidateRecord(stage, root, output, bytes) {
  const receiptBytes = await regularBytes(join(stage, RECEIPT), true), receipt = receiptBytes === undefined ? undefined : readCandidateReceipt(receiptBytes, root);
  if (!receipt || receipt.output !== output) throw new Error('Use --prepare before editing a Wiki candidate for this output.');
  if (receipt.kind === 'published' && digest(bytes) !== receipt.manifestSha256) throw new Error('A previously finalized candidate changed. Preserve it and use --prepare again.');
  return { receiptBytes, receipt };
}

/** The held write of a publish into its candidate: the folder of the file is made and held before the write ({@link makeFolderHeld}), and held after it too, as the preparation's writes are, so a swap during the last page write is seen before a preview returns, and one of a page's own folder before the publish goes on. Each file is recorded in `written`, each folder made in `made`, for {@link removeWritten}. Called by {@link publishWiki}. @returns The write, given a path, its bytes, and the writer: {@link replaceOwnFile} for a page, which takes the place of the entry at its name, or {@link writeOwnFile} for a copy of a learner's file, which is new. @example await heldWriterOf(requirePathHeld, isFolderWhereItWas, written, made)('/repo/.codebook/next/index.html', html, replaceOwnFile) */
function heldWriterOf(requirePathHeld, isFolderWhereItWas, written, made) {
  return async (path, content, write) => {
    made.unshift(...(await makeFolderHeld(dirname(path), requirePathHeld, isFolderWhereItWas)));
    written.push(await write(path, content));
    await makeFolderHeld(dirname(path), requirePathHeld, isFolderWhereItWas);
  };
}

/** Writes the rendered pages into the candidate, each held ({@link heldWriterOf}); a refusal removes the pages written that are still the publish's own and the folders it made ({@link removeWritten}). Called by {@link publishWiki}, for a preview as for a publish. @example await writePagesHeld(rendered, '/repo/.codebook/next', writeHeld, written, made) */
async function writePagesHeld(rendered, stage, writeHeld, written, made) {
  try { for (const [path, html] of rendered) await writeHeld(join(stage, path), html, replaceOwnFile); }
  catch (error) { await removeWritten(written, made); throw error; }
}

/** The text of a candidate's finalized manifest: the manifest with the SHA-256 digest of each owned file of the candidate, which the manifest takes as its `ownedFiles`. Called by {@link publishWiki}. @example await finalizedManifestTextOf(manifest, owned, '/repo/.codebook/next') // => '{\n  "schemaVersion": 1, …' */
async function finalizedManifestTextOf(manifest, owned, stage) {
  const ownedFiles = Object.create(null);
  for (const path of owned) ownedFiles[path] = digest(await regularBytes(join(stage, path)));
  manifest.ownedFiles = ownedFiles;
  return manifestTextOf(manifest, ownedFiles);
}

/** The largest manifest or publication record the extension reads, in bytes (64 MiB): its `WIKI_METADATA_FILE_LIMIT_BYTES`, which a test holds equal to this number, since a skill script imports nothing of the extension. */
const METADATA_FILE_LIMIT_BYTES = 67_108_864;
/**
 * Refuses a Wiki whose finished manifest or publication record would be larger than the extension reads, so no publish ends in a Wiki that no reader opens and no update can start from.
 * Called by {@link publishWiki} for a preview and a publish, before the lock is taken and anything is written. Both files are measured as they will stand: a digest has the same length whatever it is, so each is a row of zeros here. The record holds the manifest's text a second time, and the prior Wiki's beside it, so it is the larger one. A line end counts as two bytes, as a Windows checkout may hold it.
 * @param manifest - The candidate's manifest.
 * @param owned - The paths of its owned files.
 * @param receipt - The candidate's prepared record.
 * @throws Naming the file, its size and what to do.
 * @example requireReadableMetadata(manifest, owned, receipt) // returns
 */
function requireReadableMetadata(manifest, owned, receipt) {
  const digestOfAnyFile = '0'.repeat(64);
  const manifestText = manifestTextOf(manifest, Object.fromEntries([...owned].map(path => [path, digestOfAnyFile])));
  const recordText = finalizedRecordTextOf(receipt, digestOfAnyFile, manifestText);
  for (const [name, text] of [[MANIFEST, manifestText], [RECEIPT, recordText]]) {
    const bytes = Buffer.byteLength(text, 'utf8') + (text.match(/\n/g)?.length ?? 0);
    if (bytes > METADATA_FILE_LIMIT_BYTES) throw new Error(`The finished ${name} of this Wiki would hold ${bytes} bytes, more than the ${METADATA_FILE_LIMIT_BYTES} bytes (64 MiB) Codebook reads, so nothing was written. Shorten the largest pages and figures, or leave out pages, then run this step again.`);
  }
}
/** The text of a finished manifest: the manifest with the digest of each owned file. Called by {@link finalizedManifestTextOf} and, for its size, by {@link requireReadableMetadata}. @example manifestTextOf({ schemaVersion: 1 }, {}) // => '{\n  "schemaVersion": 1,\n  "ownedFiles": {}\n}\n' */
const manifestTextOf = (manifest, ownedFiles) => JSON.stringify({ ...manifest, ownedFiles }, null, 2) + '\n';
/** The text of a finished publication record: the prepared one with the published manifest and its digest. Called by {@link publishJournalOf} and, for its size, by {@link requireReadableMetadata}. @example finalizedRecordTextOf({ kind: 'prepared' }, digest(text), text) // => '{"kind":"published","manifestSha256":"…","manifestText":"…"}' */
const finalizedRecordTextOf = (receipt, manifestSha256, manifestText) => JSON.stringify({ ...receipt, kind: 'published', manifestSha256, manifestText });

/** The journal of a publish, with the backup name of the prior Wiki, the text of the candidate's finalized record, and the text of the file beside the journal that keeps the candidate's prepared manifest and record ({@link preparedPathOf}), which the journal names by its SHA-256 digest (`prepared.sha256`), so the recovery of a publish stopped after it finalized them puts them back ({@link restoreStoppedCandidate}) and the journal stays small. The journal names its owner as `system` tells it ({@link ownerHere}), and names in `learnerCopies` the learner's files whose copy into the candidate began when it was written: none, as the list beside it names each copy that begins later ({@link publishJournalWriterOf}), while the field itself tells this journal from one of an earlier version, which named no copies ({@link copiesBegunOf}). Its id is the id of the publish lock the publish holds ({@link takePublishLock}), so the recovery of a stopped publish ends that lock with the journal ({@link endLockOfRun}). Called by {@link publishWiki} before it writes the journal. @returns The journal's record, the backup's path (none without a prior Wiki), the finalized record's text and the side file's text. @example await publishJournalOf(paths, prior, receipt, manifestText, manifestBytes, receiptBytes, SYSTEM_HERE, lock.id) // => { record: { projectRoot: '/repo', …, operation: 'publish', …, prepared: { sha256: '…' }, learnerCopies: [] }, backup: '/repo/.codebook/wiki.previous-…', finalizedReceiptText: '{…}', preparedText: '{"manifest":"…","receipt":"…"}' } */
async function publishJournalOf({ root, output, stage }, prior, receipt, manifestText, bytes, receiptBytes, system, id) {
  const backup = prior ? output + '.previous-' + randomUUID() : undefined;
  const manifestSha256 = digest(manifestText), finalizedReceiptText = finalizedRecordTextOf(receipt, manifestSha256, manifestText);
  const preparedText = JSON.stringify({ manifest: bytes.toString('base64'), receipt: receiptBytes.toString('base64') });
  const record = { projectRoot: root, output, stage, backup, pid: process.pid, owner: await ownerHere(system), id, operation: 'publish', manifestSha256, priorManifestSha256: prior ? digest(prior.bytes) : undefined, priorLegacy: receipt.baseline?.legacy === true,
    finalizedReceiptSha256: digest(finalizedReceiptText), prepared: { sha256: digest(preparedText) }, learnerCopies: [] };
  return { record, backup, finalizedReceiptText, preparedText };
}

/** The refusal of a step as it stands once a record of its own could not be removed after it: the step's refusal first, whose words stay, then a sentence that names the record by its path alone and the failure of its removal by its code ({@link errorCodeOf}), says that the record stays and refuses the next publish, and sends the agent to --recover; the removal's failure is the cause. Without it a refusal that says to publish again is wrong while the record stays, and the raw error of the removal would replace the refusal. Called by {@link publishWiki} for the journal, by {@link takePublishLock} and {@link underPublishLock} for the lock. @param refusal - The step's own refusal. @param recordName - The record, as the refusal names it. @param removalFailure - What the removal rejected with. @returns The refusal to throw. @example refusalWithKeptRecordOf(refusal, 'Wiki publish lock', '/repo/.codebook/wiki.publish-lock.json', ebusyError).message // => 'The publisher could not look at its Wiki publish lock … Publish again once the file can be read: … The publisher could not remove its Wiki publish lock /repo/.codebook/wiki.publish-lock.json (EBUSY), so it stays and refuses the next publish. Run --recover once the file can be removed, then publish again.' */
const refusalWithKeptRecordOf = (refusal, recordName, path, removalFailure) => Object.assign(new Error(refusal.message + ' The publisher could not remove its ' + recordName + ' ' + path + ' (' + errorCodeOf(removalFailure) + '), so it stays and refuses the next publish. Run --recover once the file can be removed, then publish again.', { cause: removalFailure }), marksOf(refusal));

/** The marks a step's refusal carries for the readers further out: `unreadRecordPath` ({@link isOwnRecordAt}, read by {@link takePublishLock} and {@link underPublishLock}) and the flags {@link holdRefusalOf}, {@link writeFilesHeld}, {@link publishWiki} and {@link restoreManifestHeld} set. A refusal that {@link refusalWithKeptRecordOf} makes anew carries them, so a journal that cannot be removed does not hide from the lock's check that a failed look at the lock caused the refusal. Called by {@link refusalWithKeptRecordOf}. @param refusal - The refusal whose marks are read. @returns The marks it holds, none for a mark it lacks. @example marksOf(Object.assign(new Error('x'), { unreadRecordPath: '/repo/.codebook/wiki.publish-lock.json' })) // => { unreadRecordPath: '/repo/.codebook/wiki.publish-lock.json' } */
const marksOf = refusal => Object.fromEntries(REFUSAL_MARKS.filter(mark => refusal[mark] !== undefined).map(mark => [mark, refusal[mark]]));

/** The journal of a publish and the files beside it, as the publish writes them: `write` puts the side file that keeps the candidate's prepared manifest and record in place first ({@link preparedPathOf}), new and whole, at a name no other step writes, then the journal that names its digest ({@link writeWholeRecord}), small enough for one write; a refused journal removes the side file again. Each copy of a learner's file into the candidate is named before the copy begins ({@link copyLearnerFiles}): the path is appended as one line to the list of copies beside the journal ({@link copiesListPathOf}), which the first copy creates, exclusive and without following a link, once the output's path holds ({@link openCopiesList}), and every later line goes through the handle of that create, so no line follows a link put at the list's name since; the list's name and each line are synced to the disk before the copy it names begins ({@link syncFolder}, {@link syncWhereAble}); the journal is written once. A stop at any point leaves a list whose whole lines name every copy that began, so the recovery removes only what such a copy left ({@link learnerCopiesIn}). Called by {@link publishWiki} for the journal it writes. @param preparedText - The side file's text ({@link publishJournalOf}). @returns The journal's bytes, by which the publish removes the journal, `write`, `requireHeld`, which refuses once the journal's name no longer holds the bytes `write` wrote ({@link isOwnRecordAt}, {@link lostJournalRefusalOf}), and with the system's code where its look fails ({@link unreadOwnRecordRefusalOf}): on a file system without hard links the journal is created at its name and written after ({@link writeWholeRecord}), and a recovery may end it, empty, past the grace ({@link endUnwrittenJournal}), `recordCopyBegun`, which names one more copy, `closeCopiesList`, which closes the list once the copies are made, and `remove`, which removes the list and the side file, each while it is the file created ({@link removeOwnFile}), and then the journal ({@link removeOwnedRecord}), tried again while a scanner or an indexer on Windows holds it ({@link unlinkRetried}), unless `requireHeld` found it no longer this publish's; a list or a side file whose removal fails stays for a later step, which removes it once no journal names it: the sweep for the list ({@link removeOrphansBeside}), the next publish for the side file ({@link removeStrayPreparedFiles}). @throws What the side file's write, the journal's, the list's create or an append rejects with; the list is removed with the journal then. @example const journalNow = publishJournalWriterOf(record, preparedText, '/repo/.codebook/wiki.publish-journal.json', requirePathHeld); await journalNow.write(); await journalNow.recordCopyBegun('manual.txt'); await journalNow.closeCopiesList(); await journalNow.remove() */
function publishJournalWriterOf(record, preparedText, journal, requirePathHeld) {
  const copiesList = copiesListPathOf(journal, record.id);
  // The list as it was created, with the handle its lines go through; none before the first copy. The side file and the journal as they were written, and whether a check found the journal no longer this publish's.
  let list, preparedFile, journalFile, isJournalLost = false;
  const journalNow = { bytes: JSON.stringify(record) };
  journalNow.write = async () => {
    await requirePathHeld();
    preparedFile = await writeOwnFile(preparedPathOf(journal, record.id, record.prepared.sha256), preparedText);
    // A journal that another step wrote first keeps this publish out, and the side file goes with the refusal.
    journalFile = await writeWholeRecord(journal, journalNow.bytes, record.id).catch(async error => { await removeOwnFile(preparedFile); throw error; });
  };
  // On a file system without hard links the journal stood empty between its create and its write, which a recovery takes past the grace for a stopped step's and ends: the publish goes on only while the journal's name holds its bytes. A look that fails refuses with its code before the journal counts as lost, so the journal, still this publish's, goes with that refusal.
  journalNow.requireHeld = async () => {
    if (await isOwnRecordAt(journalFile, 'Wiki publication journal')) return;
    isJournalLost = true;
    throw new Error(lostJournalRefusalOf(journal));
  };
  journalNow.recordCopyBegun = async path => {
    if (list === undefined) {
      await requirePathHeld();
      list = await openCopiesList(copiesList);
      // The list's name is on the disk before the first copy it names begins.
      await syncFolder(dirname(copiesList));
    }
    await list.handle.writeFile(JSON.stringify(path) + '\n');
    // So is each line, before the copy it names begins.
    await syncWhereAble(() => list.handle.sync());
  };
  // A close that fails may lose the lines it was handed, so it fails the publish, as the close of a written file does ({@link writeOwnFile}).
  journalNow.closeCopiesList = async () => {
    const handle = list?.handle;
    if (list !== undefined) list.handle = undefined;
    await handle?.close();
  };
  // The list and the side file go first: the journal keeps every other step out until the end.
  journalNow.remove = async () => {
    await journalNow.closeCopiesList().catch(() => undefined);
    if (list !== undefined) await removeOwnFile(list.file);
    if (preparedFile !== undefined) await removeOwnFile(preparedFile);
    // A journal another step ended or replaced is not this publish's to remove.
    if (!isJournalLost) await removeOwnedRecord(journal, journalNow.bytes, unlinkRetried);
  };
  return journalNow;
}

/** Creates the list of copies beside a publish journal ({@link copiesListPathOf}) to append to: the open is exclusive ('ax'), so it refuses any entry at the name, a link included, and every line goes to the end of the file it made. Called by {@link publishJournalWriterOf} before the first copy. @returns The record of the file made, by its device and file id, which {@link removeOwnFile} removes it by, and the handle. @throws What the open rejects with; for a status read that fails, the refusal that names the kept file ({@link unreadStatusRefusalOf}). @example await openCopiesList('/repo/.codebook/wiki.publish-journal.json.copies-6f1c…') // => { file: { path: '…', dev: 2049n, ino: 131080n }, handle: <FileHandle> } */
async function openCopiesList(path) {
  const handle = await open(path, 'ax');
  try {
    const { dev, ino } = await handle.stat({ bigint: true });
    return { file: { path, dev, ino }, handle };
  } catch (failure) {
    await handle.close().catch(() => undefined);
    // Without its status the file cannot be told from one another process put at its name since: it is kept and named.
    throw new Error(unreadStatusRefusalOf(path, failure), { cause: failure });
  }
}

/** The finalizing write of a candidate's manifest or record: each entry, the path with the file beside it ({@link finalizingPathOf}) and the bytes it had as prepared, is recorded in `finalized` before the write ({@link replaceOwnFileThrough}), so every refusal before the swap puts the prepared bytes back ({@link restoreFinalized}) and a refused publish leaves no finalized candidate that refuses the learner's next edit. Called by {@link publishWiki}. @returns The write, given the name, the finalized text and the prepared bytes. @example await finalizerOf('/repo/.codebook/next', journalId, finalized)('codebook-wiki.json', manifestText, manifestBytes) */
function finalizerOf(stage, id, finalized) {
  return async (name, text, prepared) => {
    const entry = { path: join(stage, name), temporary: finalizingPathOf(stage, id, name), prepared };
    finalized.push(entry);
    entry.file = await replaceOwnFileThrough(entry.temporary, entry.path, text);
  };
}

/** The learner's files of a Wiki: its files that its manifest does not list, other than its manifest and its record; none without a Wiki. Called by {@link publishWiki}, {@link requireLearnerFilesUnchanged} and {@link learnerCopiesIn}. @example learnerFilesOf(wiki) // => ['manual.txt'] */
const learnerFilesOf = wiki => wiki ? wiki.files.filter(path => ![MANIFEST, RECEIPT].includes(path) && !wiki.owned.has(path)) : [];

/** Reads a regular file of the prior Wiki through one handle and answers its bytes with the status of that same file, taken from the handle before the bytes are read: the look at the path refuses a link and a special file as {@link regularBytes} does, and the handle's status must be that look's file (the same device and file id), so a link or another file put at the path between the look and the open is refused and not read, and a FIFO put there is refused too: the open does not wait for a writer ({@link readRegularFile}); the mode and the times come from the file whose bytes were read, never from a second look at the path, which a swap or a save in between would change. Called by {@link copyLearnerFiles}. @param path - The file's path in the Wiki folder. @returns The bytes and the handle's status (its mode and its access and modification times). @throws The refusal of an entry that is no regular file, or that is not the file the look found, and what the look or the read rejects with. @example await readLearnerFile('/repo/.codebook/wiki/manual.sh') // => { bytes: <Buffer …>, status: Stats { mode: 33256, … } } */
async function readLearnerFile(path) {
  const looked = await lstat(path, { bigint: true });
  if (!looked.isFile()) throw new Error('Wiki publication requires a regular file: ' + path);
  // A file that is not the one the look found was put at the path since: its bytes are not read.
  return readRegularFile(path, 'A manual Wiki file changed during publication: ' + path, looked);
}

/** Builds the test of whether a learner's file stands where the update has an owned file or folder, with lookups in place of a scan of the owned paths for each file: the path itself is owned, a folder above the path is owned (an owned file where the learner's file needs a folder), or the path is a folder above an owned path (a learner's file where the update needs a folder). The folders above the owned paths are collected once. Called by {@link copyLearnerFiles}. @param owned - The paths the update owns. @returns The test, given a learner's path. @example conflictsWithOwnedOf(new Set(['pages/notes.html']))('pages') // => true */
function conflictsWithOwnedOf(owned) {
  const ownedFolders = new Set();
  for (const ownedPath of owned) for (let slash = ownedPath.indexOf('/'); slash !== -1; slash = ownedPath.indexOf('/', slash + 1)) ownedFolders.add(ownedPath.slice(0, slash));
  return path => {
    if (owned.has(path) || ownedFolders.has(path)) return true;
    // A folder above the learner's file that the update owns as a file.
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) if (owned.has(path.slice(0, slash))) return true;
    return false;
  };
}

/** Copies the learner's files of the prior Wiki into the candidate, each held and new ({@link heldWriterOf}, {@link writeOwnFile}), after refusing one that stands where the update has an owned file or folder; each copy is created with the permission bits of its original and keeps them and the times of its original ({@link writeOwnFile}), so a private file is never readable by others while it is copied; the journal names each copy before it begins (`recordCopyBegun`, {@link publishJournalWriterOf}), and the list of copies is closed once they are made, or once a copy is refused. Called by {@link publishWiki}. @returns The SHA-256 digest of each copy's bytes, by path, for {@link requireLearnerFilesUnchanged}. @throws The refusal of a conflicting file. @example await copyLearnerFiles(['manual.txt'], owned, '/repo/.codebook/wiki', '/repo/.codebook/next', writeHeld, journalNow) // => { 'manual.txt': '…' } */
async function copyLearnerFiles(manual, owned, output, stage, writeHeld, journalNow) {
  const manualHashes = Object.create(null), conflictsWithOwned = conflictsWithOwnedOf(owned);
  try {
    for (const path of manual) {
      if (conflictsWithOwned(path))
        throw new Error('A manual Wiki file conflicts with the update: ' + path);
      // The bytes and the status are of one file, read through one handle ({@link readLearnerFile}).
      const { bytes: content, status: original } = await readLearnerFile(join(output, path));
      manualHashes[path] = digest(content);
      // The journal names the copy before its file exists, so the recovery tells a part it left from a file the learner put there.
      await journalNow.recordCopyBegun(path);
      // The copy is created with the original's permission bits (not a setuid, setgid or sticky bit) and keeps them and its times, so a script of the learner's still runs, a note keeps its date and a private file is never readable by others while it is copied.
      await writeHeld(join(stage, path), content, (copyPath, bytes) => writeOwnFile(copyPath, bytes, { mode: Number(original.mode) & COPIED_MODE_BITS, atime: original.atime, mtime: original.mtime }));
    }
  } catch (error) {
    // The refusal of a copy is the one reported; the list is removed with the journal.
    await journalNow.closeCopiesList().catch(() => undefined);
    throw error;
  }
  await journalNow.closeCopiesList();
  return manualHashes;
}

/** Refuses a publish whose learner's files changed while it copied them: another number of them, or one whose bytes differ from its copy. Called by {@link publishWiki} at its recheck before the swap. @throws The refusal of the change. @example await requireLearnerFilesUnchanged(current, ['manual.txt'], manualHashes, '/repo/.codebook/wiki') */
async function requireLearnerFilesUnchanged(current, manual, manualHashes, output) {
  const currentManual = learnerFilesOf(current);
  if (currentManual.length !== manual.length) throw new Error('Manual Wiki files changed during publication; output was preserved.');
  for (const path of currentManual) if (manualHashes[path] !== digest(await regularBytes(join(output, path)))) throw new Error('A manual Wiki file changed during publication: ' + path);
}

/** Undoes a publish refused before its swap. The prior Wiki goes back first, so the time without a Wiki folder does not grow with what the publish wrote into the candidate. The candidate is not moved before the swap, so what this publish wrote still stands where it wrote it; a refusal of any kind removes it ({@link removeWritten}). The candidate's prepared manifest and record are put back ({@link restoreFinalizedFiles}) only while the path and the candidate hold; a refused hold leaves the finalized ones, which publish again unchanged, and the publish's own refusal is the one reported. Called by {@link publishWiki}. @param refusal - The publish's own refusal, which the undo answers. @returns The failure of the undo, which keeps the journal for --recover: that of a move back that failed, or else that of a restore that failed, with the publish's own refusal kept in its message and its cause ({@link undoFailureOf}); undefined otherwise. @example await undoRefusedPublish({ output, stage, backup, movedOld: true, written, made, finalized, requirePathHeld, isFolderWhereItWas, refusal }) // => undefined */
async function undoRefusedPublish({ output, stage, backup, movedOld, written, made, finalized, requirePathHeld, isFolderWhereItWas, refusal }) {
  const moveBackFailure = movedOld ? await renameRetried(backup, output).then(() => undefined, cause => new Error('Publication failed; the prior Wiki remains at ' + backup + '. Run --recover.', { cause })) : undefined;
  await removeWritten(written, made);
  const restoreFailure = finalized.length > 0 && await requirePathHeld().then(() => isFolderWhereItWas(stage), () => false) ? await restoreFinalizedFiles(finalized, stage) : undefined;
  return undoFailureOf(refusal, moveBackFailure ?? restoreFailure);
}

/** The failure of the undo of a refused publish ({@link undoRefusedPublish}) as the publish answers it: the undo's sentence, which says what --recover must do, then the publish's own refusal, which started the undo; its cause holds both, the refusal first and then the undo's failure with its own cause. Called by {@link undoRefusedPublish}. @returns The answer; undefined when the undo did not fail. @example undoFailureOf(exdevError, moveBackFailure).message // => "Publication failed; the prior Wiki remains at /repo/.codebook/wiki.previous-…. Run --recover. The publish was refused first: EXDEV: cross-device link not permitted, rename …" */
const undoFailureOf = (refusal, failure) => failure && new Error(failure.message + ' The publish was refused first: ' + refusal.message, { cause: new AggregateError([refusal, failure], 'The publish’s refusal, then the failure of its undo') });

/** Puts the prepared bytes back in each candidate file a refused publish finalized ({@link restoreFinalized}), each tried whatever became of the one before. A restore that fails leaves the candidate's manifest and record a pair that may not publish again: the prepared manifest beside a record marked published for the finalized one, which the next publish refuses as a changed finalized candidate. So the failure is answered, and the publish keeps its journal, which still holds the prepared bytes, for --recover to put them back ({@link restoreStoppedCandidate}). Called by {@link undoRefusedPublish} while the path and the candidate hold. @returns The refusal that names the candidate and the first failure, with that failure as its cause; undefined when every file was put back. @example await restoreFinalizedFiles(finalized, '/repo/.codebook/next') // => undefined */
async function restoreFinalizedFiles(finalized, stage) {
  let failure;
  for (const entry of finalized) await restoreFinalized(entry).catch(error => { failure ??= error; });
  return failure === undefined ? undefined : new Error('Publication failed; the candidate’s prepared manifest and record could not be put back in ' + stage + ': ' + failure.message + '. Run --recover.', { cause: failure });
}

/**
 * The chapter tree a `--render-only` preview answers: one line per section, then one line per page indented under its `parent`, with the page's title, path and the top-level folders its `sources` cite ({@link citedFolderCountsOf}).
 * Why: the printed tree shows the agent which page stands below which before it publishes. The publisher judges nothing.
 * Called by {@link publishWiki} for a `--render-only` run, after {@link renderWikiPages} validated every `parent`.
 * @param manifest - The candidate's manifest, its pages already validated (parents exist, lie in the same section and form no cycle).
 * @returns The lines, sections in the order their first page appears and pages in manifest order.
 * @example chapterTreeOf({ pages: [{ path: 'app.html', title: 'App', section: 'Web', sources: [{ path: 'src/main.ts', line: 1 }] }] }) // => ['Section: Web', '  App (app.html): src 1']
 */
export function chapterTreeOf(manifest) {
  const lines = [];
  for (const section of new Set(manifest.pages.map(page => page.section))) {
    lines.push(`Section: ${section}`);
    appendChapterLines(manifest.pages.filter(page => page.section === section), undefined, 1, lines);
  }
  return lines;
}
/** Appends the pages whose `parent` is the given path (undefined for the section's top pages), each followed by its own children one level deeper. Called by {@link chapterTreeOf}. @example appendChapterLines(pages, undefined, 1, lines) */
function appendChapterLines(sectionPages, parent, depth, lines) {
  for (const page of sectionPages.filter(candidate => (candidate.parent ?? undefined) === parent)) {
    lines.push(`${'  '.repeat(depth)}${page.title} (${page.path}): ${citedFolderCountsOf(page)}`);
    appendChapterLines(sectionPages, page.path, depth + 1, lines);
  }
}
/** How many distinct files a page's `sources` cite in each top-level folder, most first, a file at the root counting as {@link ROOT_FOLDER}. Called by {@link appendChapterLines}. @example citedFolderCountsOf({ sources: [{ path: 'lib/a.ts' }, { path: 'lib/b.ts' }, { path: 'src/c.ts' }] }) // => 'lib 2, src 1' */
function citedFolderCountsOf(page) {
  const counts = new Map();
  for (const path of new Set((page.sources ?? []).map(source => source.path))) {
    const folder = path.includes('/') ? path.slice(0, path.indexOf('/')) : ROOT_FOLDER;
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].sort(([first, firstCount], [second, secondCount]) => secondCount - firstCount || first.localeCompare(second)).map(([folder, count]) => `${folder} ${count}`).join(', ') || 'no cited sources';
}
/** How many paths of code left out the publisher's answer names, and how many bytes of Git's file list it reads. Read by {@link codeLeftOutAnswerOf} and {@link repositoryFilesOf}. */
const MAX_NAMED_LEFT_OUT = 40, GIT_LIST_MAX_BYTES = 16 * 1024 * 1024;
/** Whether a real folder lies outside the project: above it, beside it or, on Windows, on another drive, whose folder comes back absolute. Called by {@link gitOnPath}. @example isOutsideProject('/repo', '/usr/bin') // => true */
const isOutsideProject = (root, folder) => {
  const fromRoot = relative(root, folder);
  return fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
};
/** The absolute folders of the system's `PATH`, in order; a relative one would be searched in the current folder. Called by {@link gitOnPath}. @example pathFoldersOf({ platform: 'linux', environment: { PATH: '/usr/bin:bin' } }) // => ['/usr/bin'] */
const pathFoldersOf = system => (system.environment.PATH ?? system.environment.Path ?? '').split(system.platform === 'win32' ? ';' : ':').filter(folder => isAbsolute(folder));
/** What kept Git from listing the repository's files, as the first half of the answer's sentence: the output or the time limit, or any other failure. Called by {@link repositoryFilesOf}. @param failed - What the system's `runWhole` ({@link SYSTEM_HERE}) answered. @example listFailureOf({ error: { killed: true }, stderr: '' }) // => 'Git did not list the repository's files within 3 seconds' */
const listFailureOf = ({ error, stderr }) => {
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return `Git listed more than ${GIT_LIST_MAX_BYTES / 1024 / 1024} MiB of file names`;
  if (error.killed) return `Git did not list the repository's files within ${START_QUERY_TIMEOUT_MS / 1000} seconds`;
  return /not a git repository/i.test(stderr) ? NO_REPOSITORY_FAILURE : "Git could not list the repository's files";
};
/** What {@link listFailureOf} answers where no Git describes the project. Read by {@link withoutIgnored}. */
const NO_REPOSITORY_FAILURE = 'This project is in no Git repository';
/** Asks Git for files of the repository, the tracked and new ones unless others are named. Git runs without the repository's fsmonitor program and without fetching missing objects, which could start a program its configuration names, and in the C locale, whose words {@link listFailureOf} reads. The names are kept as Git wrote them: one may begin or end with a space. Called by {@link projectFilesOf}, {@link codeLeftOutAnswerOf} and {@link withoutIgnored}. @param kinds - Which files Git lists, as options of its `ls-files`. @returns `{ paths }` or `{ failure }` with what kept Git from it. @example await repositoryFilesOf('/repo', SYSTEM_HERE) // => { paths: ['a.ts', 'Sources/Bar.swift'] } */
async function repositoryFilesOf(root, system, kinds = ['--cached', '--others']) {
  const git = await gitOnPath(root, system);
  if (git === undefined) return { failure: 'Git was not found on PATH' };
  const listing = await system.runWhole(git, ['-C', root, '-c', 'core.fsmonitor=false', 'ls-files', ...kinds, '--exclude-standard', '-z'], { ...system.environment, GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }, GIT_LIST_MAX_BYTES);
  if (!listing.error) return { paths: listing.stdout.split('\0').filter(Boolean) };
  return { failure: listFailureOf(listing) };
}
/** Takes out the files that the project's own Git attributes call generated (`linguist-generated`), as the extension's freshness check does. Called by {@link codeLeftOutAnswerOf}. @returns The other files; all of them when Git does not answer, since the answer then names one too many and hides none. @example await withoutGenerated(['src/a.ts', 'src/api.gen.ts'], '/repo', SYSTEM_HERE) // => ['src/a.ts'] */
async function withoutGenerated(paths, root, system) {
  const git = await gitOnPath(root, system);
  if (!paths.length || git === undefined) return paths;
  const answer = await system.runWhole(git, ['-C', root, '-c', 'core.fsmonitor=false', 'check-attr', '-z', '--stdin', 'linguist-generated'], { ...system.environment, GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }, GIT_LIST_MAX_BYTES, paths.join('\0'));
  if (answer.error) return paths;
  // Git answers three items for each path, in order: the path, the attribute and its value.
  const items = answer.stdout.split('\0');
  return paths.filter((path, index) => !['set', 'true'].includes(items[index * 3 + 2]));
}
/** Finds Git in the folders of `PATH` that lie outside the project, by their real place, since a cloned repository could hold a program of that name and `PATH` may name its folder through a link. Called by {@link repositoryFilesOf} and {@link historyRunnerOf}. @returns Its path, or undefined. @example await gitOnPath('/repo', SYSTEM_HERE) // => '/usr/bin/git' */
async function gitOnPath(root, system) {
  const name = system.platform === 'win32' ? 'git.exe' : 'git';
  for (const named of pathFoldersOf(system)) {
    const folder = await realpath(named).catch(() => undefined);
    if (folder === undefined || !isOutsideProject(root, folder)) continue;
    const program = join(folder, name);
    if (await stat(program).then(found => found.isFile(), () => false)) return program;
  }
  return undefined;
}
/** How many bytes an earlier version of a file may have to be shown in a figure, and how many Git may answer to a question about a commit. Read by {@link earlierReaderOf}. */
const EARLIER_FILE_MAX_BYTES = 1024 * 1024, GIT_ANSWER_MAX_BYTES = 64 * 1024;
/** The digits of a commit's hash a sentence names. Read by {@link earlierReaderOf}. */
const NAMED_HASH = 10;
/** The variables that point Git at another repository than the project's; a hook that starts the publisher sets them. Read by {@link historyRunnerOf}. */
const GIT_PLACE_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE'];
/**
 * Makes the runner of the Git commands that read the project's history.
 * Why its own form: it only reads objects (`rev-parse`, `cat-file`, `merge-base`, `ls-tree`), so Git starts no hook, no filter, no external diff and no signature program; it fetches nothing, by any protocol; and it reads the history as it was committed, without replaced objects.
 * Called by {@link earlierReaderOf}.
 * @returns The runner, which answers as the system's `runWhole` does; undefined without Git on `PATH`.
 * @example await (await historyRunnerOf('/repo', SYSTEM_HERE))(['rev-parse', 'HEAD']) // => { error: null, stdout: '3f2a…', stderr: '' }
 */
async function historyRunnerOf(root, system) {
  const git = await gitOnPath(root, system);
  if (git === undefined) return undefined;
  const environment = { ...system.environment, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  for (const name of GIT_PLACE_VARIABLES) delete environment[name];
  return (args, maxBytes = GIT_ANSWER_MAX_BYTES) => system.runWhole(git, ['-C', root, '--no-replace-objects', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], environment, maxBytes);
}
/** Says why Git found no commit. Called by {@link earlierCommitOf}. @example unknownCommitProblemOf('3f2a91c', { stderr: 'fatal: not a git repository' }, false) // => 'this project is in no Git repository, …' */
function unknownCommitProblemOf(commit, { error, stderr }, isShallow) {
  if (error?.killed) return `Git did not answer within ${START_QUERY_TIMEOUT_MS / 1000} seconds.`;
  if (/not a git repository/i.test(stderr)) return 'this project is in no Git repository, so no earlier version can be shown. Explain the code as it is with another pattern.';
  if (/ is ambiguous/i.test(stderr)) return `“${commit}” is the start of more than one hash; write more of its digits.`;
  // Any other failure, such as a repository of another user that Git does not trust, says nothing about the commit.
  if (error && !/Needed a single revision/i.test(stderr)) return 'Git could not read this project’s history.';
  return `this repository holds no commit “${commit}”${isShallow ? '; it is a shallow clone, which has only the newest ones' : ''}. An earlier version is only shown from a commit that is here.`;
}
/** The day a commit was made, in the time zone it names. Called by {@link earlierCommitOf}. @param object - The commit as Git keeps it. @returns The day, or undefined for a commit that names none. @example commitDayOf('tree 1\ncommitter A <a@example.com> 1798248608 +0900\n\nText') // => '2026-12-26' */
function commitDayOf(object) {
  const [, seconds, sign, hours, minutes] = /^committer .* (\d{1,11}) ([+-])(\d\d)(\d\d)$/m.exec(object.split('\n\n')[0]) ?? [];
  if (seconds === undefined) return undefined;
  const offset = (Number(hours) * 60 + Number(minutes)) * 60 * (sign === '-' ? -1 : 1);
  return new Date((Number(seconds) + offset) * 1000).toISOString().slice(0, 10);
}
/** Finds the commit a hash names. Called by {@link earlierCommitOf}. A branch or a tag may be named like a hash, and Git then answers with what that leads to, so the answer has to be the object with this hash; one that is a tag of its own leads to its commit, which never changes either. @returns `hash`, the commit's whole one, or none, and what Git answered. @example await commitNamedBy(git, '3f2a91c') // => { hash: '3f2a91c04e…', answer: { … } } */
async function commitNamedBy(git, name) {
  const answer = await git(['rev-parse', '--verify', `${name}^{commit}`]), hash = answer.stdout.trim();
  if (answer.error || hash.startsWith(name)) return { hash: answer.error ? undefined : hash, answer };
  const itself = await git(['rev-parse', '--verify', name]);
  return { hash: itself.stdout.trim().startsWith(name) ? hash : undefined, answer };
}
/** Whether one commit is an ancestor of another. Called by {@link earlierCommitOf}. @returns Undefined where Git cannot tell, such as within its time. @example await isAncestor(git, '3f2a91c04e…', 'HEAD') // => true */
async function isAncestor(git, one, other) {
  const { error } = await git(['merge-base', '--is-ancestor', one, other]);
  if (!error) return true;
  return error.code === 1 ? false : undefined;
}
/**
 * Finds the commit a record names, and how it stands to the checked-out version: a later one has no earlier text, and one of another branch, such as the last release of an older major version, is shown as that.
 * Called by {@link earlierReaderOf} once for each hash.
 * @returns `commit`, its whole hash, `date`, and `isAside` for a commit the checked-out version does not come from, or `isUnplaced` for one of which nobody knows: the history of a shallow clone is cut, so there “no ancestor” proves nothing, while “an ancestor” does; or `problem` with `isAboutCommit`.
 * @example await earlierCommitOf(git, '3f2a91c') // => { commit: '3f2a91c04e…', date: '2026-11-02', isAside: false, isUnplaced: false }
 */
async function earlierCommitOf(git, commit) {
  const isShallow = async () => (await git(['rev-parse', '--is-shallow-repository'])).stdout.trim() === 'true';
  const { hash, answer } = await commitNamedBy(git, commit);
  if (hash === undefined) return { problem: unknownCommitProblemOf(commit, answer, await isShallow()), isAboutCommit: true };
  const isBefore = await isAncestor(git, hash, 'HEAD');
  if (!isBefore && await isAncestor(git, 'HEAD', hash)) return { problem: `“${commit}” is later than the checked-out version, so it shows no earlier text.`, isAboutCommit: true };
  const isAside = isBefore === false && !await isShallow();
  return { commit: hash, date: commitDayOf((await git(['cat-file', 'commit', hash])).stdout), isAside, isUnplaced: !isBefore && !isAside };
}
/** Says that nothing stood at a path. Called by {@link entryInCommitOf}. A path below a submodule or a link is none of this history, so nobody can say whether a file stood there. @returns `problem`, with `isMissing` where it is sure that no file did. @example await missingProblemOf(git, '3f2a91c04e…', 'src/new.ts') // => { problem: '“src/new.ts” does not stand in 3f2a91c04e. …', isMissing: true } */
async function missingProblemOf(git, commit, path) {
  const at = commit.slice(0, NAMED_HASH), folders = foldersAbove(path);
  const above = folders.length ? await git(['ls-tree', '-z', commit, '--', ...folders]) : { stdout: '' };
  const elsewhere = above.stdout.split('\0').find(entry => /^1[26]0000 /.test(entry));
  if (elsewhere !== undefined) return { problem: `“${elsewhere.split('\t')[1]}” is a submodule or a link in ${at}, so the history of this project does not hold “${path}”. Explain the code as it is with another pattern.` };
  return { problem: `“${path}” does not stand in ${at}. Where the file had another path then, name it in oldPath; a file that is new since then has no earlier version.`, isMissing: true };
}
/** Finds the file at a path of a commit. Called by {@link textInCommitOf}. @returns The hash of its text as `blob`, or `problem`. @example await entryInCommitOf(git, '3f2a91c04e…', 'src/a.ts') // => { blob: '64e8bd8e…' } */
async function entryInCommitOf(git, commit, path) {
  const at = commit.slice(0, NAMED_HASH), listed = await git(['ls-tree', '-z', '-l', commit, '--', path]);
  if (listed.error) return { problem: `Git could not read the files of ${at} here; a partial clone leaves some out.` };
  if (listed.stdout === '') return missingProblemOf(git, commit, path);
  // Git writes “-” for the size of a folder, and “BAD” for that of a text it does not hold, which reading it tells.
  const [, mode, blob, size] = /^(\d+) \w+ ([0-9a-f]+) +(\S+)\t/.exec(listed.stdout) ?? [];
  if (!mode?.startsWith('100')) return { problem: `“${path}” is no file in ${at}.` };
  return Number(size) > EARLIER_FILE_MAX_BYTES ? { problem: `“${path}” has more than ${EARLIER_FILE_MAX_BYTES / 1024 / 1024} MiB in ${at}.` } : { blob };
}
/** The start of what Git holds of a file whose text is kept elsewhere (Git LFS). Read by {@link textInCommitOf}. */
const LFS_POINTER = 'version https://git-lfs.github.com/spec/v1';
/**
 * Reads a file as it stood in a commit.
 * Called by {@link earlierReaderOf}.
 * @param path - The path from the project's root.
 * @returns `text`, or `problem`, with `isMissing` where no file stood at the path.
 * @example await textInCommitOf(git, '3f2a91c04e…', 'src/a.ts') // => { text: 'export const a = 1\n' }
 */
async function textInCommitOf(git, commit, path) {
  const at = commit.slice(0, NAMED_HASH), { blob, ...found } = await entryInCommitOf(git, commit, path);
  if (blob === undefined) return found;
  const { error, stdout } = await git(['cat-file', 'blob', blob], EARLIER_FILE_MAX_BYTES + 1);
  if (error) return { problem: `Git does not hold the text of “${path}” in ${at} here; a partial clone leaves such texts out.` };
  if (stdout.startsWith(LFS_POINTER)) return { problem: `“${path}” is kept in Git LFS, so ${at} holds only a pointer to its text.` };
  return stdout.includes('\0') ? { problem: `“${path}” is no text in ${at}.` } : { text: stdout };
}
/**
 * Makes the reader of earlier versions of the project's files, for the figures that compare two versions.
 * Called by {@link publishWiki}, which passes it to {@link renderWikiPages}. Git is looked for at the first question, so a Wiki without such a figure asks it nothing; each commit and each file is read once.
 * @returns `(commit, path) =>` what the renderer's `readEarlier` answers.
 * @example await earlierReaderOf('/repo', SYSTEM_HERE)('3f2a91c', 'src/a.ts') // => { commit: '3f2a91c04e…', date: '2026-11-02', text: '…' }
 */
function earlierReaderOf(root, system) {
  const known = new Map();
  const once = (name, read) => { if (!known.has(name)) known.set(name, read()); return known.get(name); };
  const read = async (commit, path) => {
    const git = await once('git', () => historyRunnerOf(root, system));
    if (!git) return { problem: 'Git was not found on PATH, so no earlier version can be read.', isAboutCommit: true };
    const found = await once(commit, () => earlierCommitOf(git, commit));
    return found.problem === undefined ? { ...found, ...await textInCommitOf(git, found.commit, path) } : found;
  };
  return (commit, path) => once(`${commit}:${path}`, () => read(commit, path));
}
/**
 * The part of the publisher's answer that names code files of the repository the Wiki neither indexes nor excludes ({@link codeLeftOutOf}), so the agent adds them or excludes them on purpose.
 * Called by {@link publishWiki} for a preview and for a publish. New files count as tracked ones do, since the freshness check counts them too. A Wiki that leaves nothing out answers nothing; when the files could not be listed or looked at, as in a folder without a Git repository, the answer says so, so it does not read as nothing left out. The publish never fails for it.
 * @param manifest - The candidate's manifest, validated.
 * @param root - The canonical project root.
 * @param system - The system the publisher runs on.
 * @returns `{ codeLeftOut: { count, paths } }` with up to {@link MAX_NAMED_LEFT_OUT} paths, `{ codeLeftOutUnchecked }` with the sentence that says why nothing was looked for, or `{}`.
 * @example await codeLeftOutAnswerOf(manifest, '/repo', SYSTEM_HERE) // => { codeLeftOut: { count: 1, paths: ['Sources/Bar.swift'] } }
 */
async function codeLeftOutAnswerOf(manifest, root, system) {
  const uncheckedFor = failure => ({ codeLeftOutUnchecked: `${failure}, so code files that the Wiki leaves out were not looked for.` });
  try {
    const { paths, failure } = await repositoryFilesOf(root, system);
    if (failure !== undefined) return uncheckedFor(failure);
    const leftOut = await withoutGenerated(await codeLeftOutOf(manifest, paths, root), root, system);
    return leftOut.length ? { codeLeftOut: { count: leftOut.length, paths: leftOut.slice(0, MAX_NAMED_LEFT_OUT) } } : {};
  } catch {
    return uncheckedFor("The repository's files could not be looked at");
  }
}
/** Publishes a prepared candidate while retaining exact prior metadata, generated files and manual files, or, with `renderOnly`, writes its pages alone for a preview and answers their chapter tree ({@link chapterTreeOf}). Both answers name the code the Wiki does not index (`codeLeftOut`, {@link codeLeftOutAnswerOf}) and the indexed code no page cites (`notCited`, {@link renderWikiPages}); neither refuses anything. Nothing is written before the publish lock ({@link underPublishLock}), so a second publish or preview of the same Wiki, by another agent or another editor window, is refused before it writes a page, with a sentence that names the lock. A journal that cannot be removed after the swap, after every try ({@link unlinkRetried}), does not fail the publish, whose Wiki stands: the answer names it as `publishJournalKept`, which --recover ends once this process exits. Each file the publish writes is synced before its close ({@link writeOwnFile}), the folder that holds the journal and the lock once the journal has its name, every file and folder of the candidate before the last check of the learner's files and the swap ({@link syncCandidate}; a failed sync keeps the journal), the folder of the Wiki again after it ({@link syncFolder}), and the learner's files in the prior Wiki are compared with their copies after it ({@link manualFilesChangedSince}; the answer names a file saved late as `manualFilesSavedAfterCheck`), so a power cut leaves a journal that a recovery can read wherever it guards a change; that a crash leaves these bytes is the file system's promise, which no test here can show. An output or a stage that is `.codebook/scratch`, lies inside it or holds it is refused before anything is written ({@link requireApartFromScratch}). @param options.system - The system whose process and boot the lock and the journal record of their owner ({@link SYSTEM_HERE}, which the CLI passes). @example await publishWiki({ projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki', stageDirectory: '/repo/.codebook/wiki.stage' }) */
export async function publishWiki({ projectRoot, outputDirectory, stageDirectory, renderOnly = false, isFromDraft = false, system = SYSTEM_HERE }) {
  // The read of the owner the lock and the journal name (PowerShell and reg.exe on Windows, sysctl, ps and ioreg on macOS) starts now and runs beside the rendering.
  ownerHere(system);
  const paths = await locations(projectRoot, outputDirectory, stageDirectory, { refuseScratch: true }), { root, output, stage, journal } = paths;
  if (!stage) throw new Error('The Wiki publisher requires a prepared stage.');
  // Every write below is held to the look the paths were resolved with; the lock and the files beside it lie in the Wiki folder's parent, whose look holds them.
  const requirePathHeld = await holdOfPath(paths, [stage]), requireParentHeld = await holdOfPath(paths, []), isFolderWhereItWas = await folderLookOf(stage);
  // The candidate's look is taken before it is read, so a candidate another publish moved into the Wiki, or one removed, while this one waited for the lock is told under it.
  await isFolderWhereItWas(stage);
  await requireNoJournal(paths);
  const { bytes, manifest, owned } = await readCandidateManifest(stage, root, output);
  // Validate authored content without modifying either the stage or published output.
  const { pages: rendered, notCited } = await renderWikiPages(manifest, { projectRoot: root, outputDirectory: output, readEarlier: earlierReaderOf(root, system) });
  const { receiptBytes, receipt } = await readCandidateRecord(stage, root, output, bytes);
  const inspectPrior = () => inspectOutput(output, root, { allowLegacy: receipt.baseline?.legacy === true });
  let prior = await inspectPrior();
  assertBaseline(receipt.baseline, prior);
  requireReadableMetadata(manifest, owned, receipt);
  // The index of a draft is Codebook's own, so no code file is left out of it.
  const codeAnswer = { ...(isFromDraft ? {} : await codeLeftOutAnswerOf(manifest, root, system)), ...(notCited ? { notCited } : {}) };
  return underPublishLock(paths, requireParentHeld, system, async lock => {
    await requireCandidateHere(stage, isFolderWhereItWas);
    // The pages and the learner's files this publish wrote into the candidate, and the folders it made there: every refusal before the swap removes what is still its own ({@link removeWritten}), so no copy of a learner's file is left to refuse the next publish as a file outside the manifest.
    const written = [], made = [], writeHeld = heldWriterOf(requirePathHeld, isFolderWhereItWas, written, made);
    await writePagesHeld(rendered, stage, writeHeld, written, made);
    // The preview answers the chapter tree, so the agent can look at it before it publishes.
    if (renderOnly) return { stage, renderedPages: rendered.size, chapterTree: chapterTreeOf(manifest), ...codeAnswer };
    const manifestText = await finalizedManifestTextOf(manifest, owned, stage);
    const { record, backup, finalizedReceiptText, preparedText } = await publishJournalOf(paths, prior, receipt, manifestText, bytes, receiptBytes, system, lock.id);
    const journalNow = publishJournalWriterOf(record, preparedText, journal, requirePathHeld);
    await journalNow.write();
    const finalized = [], finalize = finalizerOf(stage, record.id, finalized);
    let movedOld = false, swapped = false;
    try {
      // The journal must be this publish's before anything is copied, finalized or moved, and its name and its side file's on the disk.
      await journalNow.requireHeld();
      await syncFolder(dirname(journal));
      await requirePathHeld();
      prior = await inspectPrior();
      assertBaseline(receipt.baseline, prior);
      const manual = learnerFilesOf(prior), manualHashes = await copyLearnerFiles(manual, owned, output, stage, writeHeld, journalNow);
      await makeFolderHeld(stage, requirePathHeld, isFolderWhereItWas);
      // The manifest and the record take the place of the entries at their names, which a link put there after they were read does not lead out of the candidate, and which a stop never leaves empty.
      await finalize(MANIFEST, manifestText, bytes);
      await finalize(RECEIPT, finalizedReceiptText, receiptBytes);
      // Every file and folder of the candidate, the agent's assets and the folders above them included, is on the disk before the candidate becomes the Wiki; the syncs run before the last check, so a save during them is seen by it.
      await syncCandidate(stage);
      // Recheck after acquiring the journal and copying files; a stale generation cannot win a later swap.
      const current = await inspectPrior();
      assertBaseline(receipt.baseline, current);
      await requireLearnerFilesUnchanged(current, manual, manualHashes, output);
      // The lock and the journal must still be this publish's when the Wiki moves: a recovery may have ended either since.
      await lock.requireHeld();
      await journalNow.requireHeld();
      await makeFolderHeld(stage, requirePathHeld, isFolderWhereItWas);
      if (backup) { await renameRetried(output, backup); movedOld = true; }
      await renameRetried(stage, output);
      swapped = true;
      // The Wiki is updated: the swap's moves are on the disk before the journal that guards them goes, and a journal this publish cannot remove now, after every try, is named in its answer for --recover to end, and fails nothing.
      const journalKept = await syncFolder(dirname(output)).then(() => journalNow.remove()).then(() => ({}), () => ({ publishJournalKept: journal }));
      // A learner's file saved after the last check went into the prior Wiki, now at `backup`: the answer names it instead of counting it preserved.
      const manualAnswer = await manualFilesAnswerOf(manual.length, manualHashes, backup);
      return { output, previousOutput: backup, publishedFiles: owned.size, ...manualAnswer, ...journalKept, ...codeAnswer };
    } catch (error) {
      if (swapped) throw error; // Cleanup failure must not roll back an already usable new generation.
      const undoFailure = await undoRefusedPublish({ output, stage, backup, movedOld, written, made, finalized, requirePathHeld, isFolderWhereItWas, refusal: error });
      if (undoFailure !== undefined) throw undoFailure;
      // A candidate that could not be synced leaves the journal, so the next step is a recovery that looks at the candidate again, not a publish that trusts it.
      if (error.isUnsyncedCandidate) throw error;
      // A journal that cannot be removed stays for --recover; the refusal is still the one the agent needs, and it says so.
      const removalFailure = await journalNow.remove().then(() => undefined, failure => failure);
      throw removalFailure === undefined ? error : refusalWithKeptRecordOf(error, 'Wiki publication journal', journal, removalFailure);
    }
  });
}

/** The part of a publish's answer about the learner's files of the prior Wiki: `preservedManualFiles`, how many of them kept the bytes the publish checked, and `manualFilesSavedAfterCheck`, the paths of those the learner saved after the publish's last check ({@link manualFilesChangedSince}), whose saved bytes went into the prior Wiki and not into the new one; the list is left out where none changed or no prior Wiki was moved aside. Called by {@link publishWiki} once the Wiki moved. @param manualCount - How many learner's files the publish copied into the new Wiki. @param manualHashes - The SHA-256 digest of each learner's file as the publish copied it, by path. @param backup - The folder the prior Wiki was moved to; undefined where there was none. @example await manualFilesAnswerOf(2, { 'notes.md': '…' }, '/repo/.codebook/wiki.previous-4f2c…') // => { preservedManualFiles: 1, manualFilesSavedAfterCheck: ['notes.md'] } after the learner saved notes.md late */
async function manualFilesAnswerOf(manualCount, manualHashes, backup) {
  const changed = !backup ? [] : await manualFilesChangedSince(manualHashes, backup);
  const preservedManualFiles = manualCount - changed.length;
  return changed.length === 0 ? { preservedManualFiles } : { preservedManualFiles, manualFilesSavedAfterCheck: changed };
}

/** The learner's files of the prior Wiki that no longer hold the bytes the publish copied from them: after the swap the prior Wiki lies at `backup`, and an editor that kept the file open, or a save made after the publish's last check, writes there. A file that cannot be read now counts as changed, since nothing says what it holds. Called by {@link publishWiki} once the Wiki moved. @param manualHashes - The SHA-256 digest of each learner's file as the publish copied it, by path. @param backup - The folder the prior Wiki was moved to. @returns The paths whose bytes differ, in the order of `manualHashes`; empty when none changed. @example await manualFilesChangedSince({ 'notes.txt': digest(Buffer.from('a')) }, '/repo/.codebook/wiki.previous-1') // => [] */
async function manualFilesChangedSince(manualHashes, backup) {
  const changed = [];
  for (const [path, copied] of Object.entries(manualHashes)) {
    const isSame = await regularBytes(join(backup, path)).then(bytes => digest(bytes) === copied, () => false);
    if (!isSame) changed.push(path);
  }
  return changed;
}

/** Syncs every file and every folder of a candidate to the disk, folders after what they hold, in the order of their names: the pages and copies the publish wrote, and the assets and folders the agent made while it prepared the candidate, which no write of the publish synced. Called by {@link publishWiki} before the last check of the learner's files and the swap. @param directory - The candidate or a folder in it. @throws An error with `isUnsyncedCandidate`, naming the path, when a sync fails other than as {@link UNSYNCABLE_ERRORS} says a system cannot make it; the cause is the system's error. @example await syncCandidate('/repo/.codebook/next') */
async function syncCandidate(directory) {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : 1);
  for (const entry of entries) {
    const path = join(directory, entry.name);
    // A link or a special file is no part of a candidate the publish accepts; it is not followed here.
    if (entry.isDirectory()) await syncCandidate(path);
    else if (entry.isFile()) await syncUnlessFailed(path);
  }
  await syncUnlessFailed(directory);
}

/** Syncs one file or folder of a candidate ({@link syncFolder}, which opens a file read-only as it opens a folder) and gives a failure the sentence of a candidate that could not be synced. Called by {@link syncCandidate}. @example await syncUnlessFailed('/repo/.codebook/next/assets/flow.png') */
const syncUnlessFailed = path => syncFolder(path).catch(cause => { throw Object.assign(new Error('The candidate could not be synced to the disk before the swap: ' + path + ' (' + cause.message + '). Nothing was moved and the Wiki is as it was, and the publication journal was kept. Run --recover, then prepare a candidate and publish again.', { cause }), { isUnsyncedCandidate: true }); });

/** Refuses a publish or a preview under its lock whose candidate is no longer the folder it read before the lock ({@link folderLookOf}): another publish of the same candidate moved it into the Wiki while this one waited for the lock (on macOS and Windows its owner read may take a while), or it was removed or put in place again. Without it, a path inside the project that names the candidate would be refused as a link on the Wiki's path, and a candidate outside the project would be made again and written into. Called by {@link publishWiki} first under the lock, before anything is written. @throws The refusal, which names the candidate. @example await requireCandidateHere('/repo/.codebook/next', isFolderWhereItWas) // throws once another publish moved the candidate into the Wiki */
async function requireCandidateHere(stage, isFolderWhereItWas) {
  if (!(await isFolderWhereItWas(stage))) throw new Error('The candidate ' + stage + ' was published or removed while this publish waited for the Wiki’s publish lock, so nothing was written. Prepare a new candidate if the Wiki still needs an update.');
}

/** The refusal of a publish or a preview while another run holds the Wiki's publish lock ({@link takePublishLock}), and of a preparation, a publish or a preview beside a journal that stands with the lock ({@link requireNoJournal}): it names the lock by its path alone, never by its text, and sends a stopped run's lock to --recover, which ends it under the gate of its owner ({@link endStoppedLock}). Called by {@link takePublishLock} and {@link requireNoJournal}. @param retry - What the agent runs once that publish ends: `publish again` unless named, `prepare again` for a preparation. @example publishLockRefusalOf('/repo/.codebook/wiki.publish-lock.json') // => 'Another publish of this Wiki holds its publish lock /repo/.codebook/wiki.publish-lock.json, so nothing was written. …' */
const publishLockRefusalOf = (lock, retry = 'publish again') => 'Another publish of this Wiki holds its publish lock ' + lock + ', so nothing was written. Wait until that publish ends, then ' + retry + '; if it was stopped, run --recover once its process exits.';

/** The refusal of a publish whose journal is no longer its own when it checks it (`requireHeld`, {@link publishJournalWriterOf}): a recovery ended it, empty, or another step's journal stands at its name. It names the journal by its path alone, and the publish undoes what it wrote before its swap, as for every refusal there, without removing what stands at the journal's name. Called by {@link publishJournalWriterOf}. @example lostJournalRefusalOf('/repo/.codebook/wiki.publish-journal.json') // => 'The Wiki publication journal /repo/.codebook/wiki.publish-journal.json is no longer this publish’s: … so the Wiki was not changed. …' */
const lostJournalRefusalOf = journal => 'The Wiki publication journal ' + journal + ' is no longer this publish’s: another step ended or replaced it while this publish ran (a --recover takes a journal that stood empty past the grace for a stopped step’s), so the Wiki was not changed. Publish again once no other publish or recovery of this Wiki runs.';

/** The refusal of a publish or a preview whose publish lock is no longer its own when it checks it ({@link takePublishLock}): a recovery ended it, or another run's lock stands at its name. It names the lock by its path alone, and the step undoes what it wrote before its swap, as for every refusal there. Called by {@link takePublishLock}. @example lostPublishLockRefusalOf('/repo/.codebook/wiki.publish-lock.json') // => 'The Wiki publish lock /repo/.codebook/wiki.publish-lock.json is no longer this publish’s: … so the Wiki was not changed. …' */
const lostPublishLockRefusalOf = lock => 'The Wiki publish lock ' + lock + ' is no longer this publish’s: another step ended or replaced it while this publish ran (a --recover takes a lock that stood empty past the grace for a stopped publish’s), so the Wiki was not changed. Publish again once no other publish or recovery of this Wiki runs.';

/** Takes the publish lock of a Wiki, `<output>.publish-lock.json`: a small record of this run's process id, its owner as `system` tells it ({@link ownerHere}) and a random id, written whole and only while no entry stands at its name ({@link writeWholeRecord}), so of two publishes or previews of one Wiki at once, the second is refused before it writes anything ({@link publishLockRefusalOf}). The lock lies beside the Wiki folder, as the journal does, so it is written only while the output's path holds, and a lock written once the path was swapped is removed with the refusal. On a file system without hard links the lock is created at its name and written after ({@link writeWholeRecord}), and a run held between the two past {@link UNWRITTEN_RECORD_GRACE_MS} may find it ended by a recovery, which takes an empty lock for a stopped publish's, while its write went into the removed file: the run goes on only while the lock's name holds this run's bytes ({@link isOwnRecordAt}), checked once it is taken and again before the swap (`requireHeld`), else it stops without changing the Wiki ({@link lostPublishLockRefusalOf}); a look at the lock that fails there refuses with the system's code ({@link unreadOwnRecordRefusalOf}), and at the take this run's lock goes with either refusal, as it does with that of a changed path. Called by {@link underPublishLock}. @returns The lock's id, which the publish's journal takes ({@link publishJournalOf}), `requireHeld`, which refuses once the lock is no longer this run's, and `release`, which removes the lock while it holds this run's bytes ({@link removeOwnedRecord}), tried again while a scanner or an indexer on Windows holds it ({@link unlinkRetried}). @throws The refusal of a lock that stands, of a changed path, of a lock that is no longer this run's, and what the write rejects with. @example const lock = await takePublishLock(paths, requirePathHeld, SYSTEM_HERE); await lock.requireHeld(); await lock.release() */
async function takePublishLock({ lock }, requirePathHeld, system) {
  const id = randomUUID(), bytes = JSON.stringify({ pid: process.pid, owner: await ownerHere(system), id });
  await requirePathHeld();
  const file = await writeWholeRecord(lock, bytes, id).catch(error => { throw error.code === 'EEXIST' ? new Error(publishLockRefusalOf(lock), { cause: error }) : error; });
  // A lock written after a swap of the path lies behind it: it is this run's own, and goes with the refusal.
  await requirePathHeld().catch(async error => { await removeOwnedRecord(lock, bytes).catch(() => undefined); throw error; });
  const requireHeld = async () => { if (!(await isOwnRecordAt(file, PUBLISH_LOCK_NAME))) throw new Error(lostPublishLockRefusalOf(lock)); };
  const release = () => removeOwnedRecord(lock, bytes, unlinkRetried);
  // A lock a recovery ended between its create and its write is no longer this run's: the run stops before it writes anything. A lock of this run's bytes that still stands, as after a look that failed, goes with the refusal.
  await requireHeld().catch(async error => {
    const removalFailure = await release().then(() => undefined, failure => failure);
    // A lock whose look failed and that cannot be removed stays for --recover, which the refusal then names.
    throw removalFailure !== undefined && error.unreadRecordPath === lock ? refusalWithKeptRecordOf(error, PUBLISH_LOCK_NAME, lock, removalFailure) : error;
  });
  return { id, requireHeld, release };
}

/** Runs the writes of a publish or a preview under the Wiki's publish lock ({@link takePublishLock}), from before its first page until after its journal is removed: a journal that another step wrote before the lock was taken refuses the run ({@link requireNoJournal}), and a side file that a stopped publish left beside the journal's name is removed while it is the publisher's own ({@link removeStrayPreparedFiles}), as are the files stopped runs left beside the records ({@link removeOrphansBeside}); the lock is removed once the step ends, also when it is refused, whose own refusal is the one answered; a run stopped meanwhile leaves the lock for --recover ({@link endStoppedLock}). A lock that cannot be removed once the step succeeded, after every try ({@link unlinkRetried}), does not fail the step, whose Wiki or pages stand: the answer names it as `publishLockKept`, which --recover ends once this process exits. Called by {@link publishWiki}. @param step - The writes, given the lock: its id and `requireHeld` ({@link takePublishLock}). @returns What the step answers, with `publishLockKept`, the lock's path, where the lock could not be removed. @throws The refusal of the lock and of a journal, and what the step throws. @example await underPublishLock(paths, requirePathHeld, SYSTEM_HERE, async lock => ({ renderedPages: 1 })) */
async function underPublishLock(paths, requirePathHeld, system, step) {
  const lock = await takePublishLock(paths, requirePathHeld, system);
  let outcome;
  try {
    await requireNoJournal({ ...paths, lock: undefined });
    // Under the lock and without a journal, a side file of a journal is one a stopped publish left; so is a file beside a record whose writer is gone.
    await removeStrayPreparedFiles(paths.journal);
    await removeOrphansBeside(paths, requirePathHeld, { system, goneOwners: [] });
    outcome = await step(lock);
  } catch (error) {
    // A lock this run cannot remove now is ended by --recover; the run's refusal is the one the agent needs, and it names --recover where a failed look at the lock caused it.
    const removalFailure = await lock.release().then(() => undefined, failure => failure);
    throw removalFailure !== undefined && error.unreadRecordPath === paths.lock ? refusalWithKeptRecordOf(error, PUBLISH_LOCK_NAME, paths.lock, removalFailure) : error;
  }
  // The step succeeded: a lock this run cannot remove now is named in its answer, for --recover to end.
  const isReleased = await lock.release().then(() => true, () => false);
  return isReleased ? outcome : { ...outcome, publishLockKept: paths.lock };
}

/** The paths of the copies of the learner's files that a stopped publish made in its candidate: each file of the candidate that the candidate's manifest does not list, at a path whose copy the journal names as begun ({@link copiesBegunOf}), or at any path for a journal of an earlier version, which names no copies, that stands at the place of a learner's file in the Wiki (a file the Wiki's manifest does not list) and that holds the start of that file's bytes or all of them ({@link isStartOf}): a kill while the publish wrote a copy leaves the part written so far, an empty file at the least, and the whole file stays in the Wiki. A file with other bytes, and a file at a path whose copy did not begin, which the learner put there, stay, for the next publish to name. Each copy is answered with the record of the file as it was checked, its device and file id and the digest of its bytes, so its removal holds only while it is that file with those bytes ({@link restoreStoppedCandidate}). Called by {@link restoreStoppedCandidate}. @param wiki - The Wiki that stands in the Wiki folder now, as {@link inspectOutput} read it. @param begun - The paths whose copy the journal names as begun; undefined for a journal of an earlier version, which names none, so every learner's file's place counts, by the bytes alone. @returns The copies, each its path relative to the candidate (`name`) and the record of the file checked (`file`, as {@link writeOwnFile} answers one); none for a candidate without a manifest. @throws What reading the candidate's manifest, listing the candidate or reading a file rejects with, which {@link restoreStoppedCandidate} judges ({@link noneUnlessUnread}). @example await learnerCopiesIn('/repo/.codebook/next', wiki, '/repo/.codebook/wiki', '/repo', new Set(['manual.txt'])) // => [{ name: 'manual.txt', file: { path: '/repo/.codebook/next/manual.txt', hash: '…', dev: 2049n, ino: 131077n } }] */
async function learnerCopiesIn(stage, wiki, output, root, begun) {
  const manifestBytes = await regularBytes(join(stage, MANIFEST), true);
  // A candidate without a manifest cannot tell its own files from copies, and the next publish refuses it for that.
  if (manifestBytes === undefined) return [];
  const { owned } = parseManifest(manifestBytes, root);
  // A journal of an earlier version names no copies: each learner's file may have been copied, and the bytes alone tell a copy.
  const copiedFiles = new Set(learnerFilesOf(wiki).filter(path => begun === undefined || begun.has(path))), copies = [];
  for (const name of await listFiles(stage)) {
    if (owned.has(name) || !copiedFiles.has(name)) continue;
    const { bytes, file } = await regularFileOf(join(stage, name));
    if (isStartOf(bytes, await regularBytes(join(output, name)))) copies.push({ name, file });
  }
  return copies;
}

/** Reads a regular file of a candidate without following a link and without waiting on a FIFO put at the path since the look ({@link readRegularFile}), with the record of the file read: its path, the SHA-256 digest of its bytes, and its device and file id as bigints, the status read before the bytes, so a file put at the path in between is not the one recorded. Called by {@link learnerCopiesIn}. @returns The bytes and the record ({@link writeOwnFile} answers one of the same form). @throws The refusal of an entry that is no regular file, and what the look or the read rejects with. @example await regularFileOf('/repo/.codebook/next/manual.txt') // => { bytes: <Buffer …>, file: { path: '/repo/.codebook/next/manual.txt', hash: '…', dev: 2049n, ino: 131077n } } */
async function regularFileOf(path) {
  const looked = await lstat(path, { bigint: true });
  const refusal = 'Wiki publication requires a regular file: ' + path;
  if (!looked.isFile()) throw new Error(refusal);
  // The bytes and the record come from one handle, which must be the file of the look.
  const { bytes, status } = await readRegularFile(path, refusal, looked);
  return { bytes, file: { path, hash: digest(bytes), dev: status.dev, ino: status.ino } };
}

/** The paths whose copy into the candidate a publish journal names as begun: its `learnerCopies` and the list of copies beside it ({@link copiesListPathOf}, {@link publishJournalWriterOf}), which names none while it is missing or no list of paths, as before the first copy ({@link pathsOfCopiesList}), or while a link, a folder or another entry that is no file stands at its name; a read of it that fails at that moment stops the recovery ({@link noneUnlessUnread}). A journal of an earlier version names no copies, and its publish may have copied each learner's file, so it answers undefined: its recovery takes every file at a learner's file's place whose bytes start that file for a copy ({@link learnerCopiesIn}), the rule before the journal named the copies, as the Wiki keeps the whole file; keeping them would leave a candidate the next publish refuses after an answer of success. Called by {@link restoreStoppedCandidate}. @throws The refusal of a read that failed ({@link unreadRecoveryRefusalOf}). @example await copiesBegunOf({ id: '6f1c…', learnerCopies: [] }, '/repo/.codebook/wiki.publish-journal.json') // => Set { 'manual.txt' } where the list beside the journal holds the line "manual.txt" */
async function copiesBegunOf(record, journal) {
  if (!Array.isArray(record.learnerCopies)) return undefined;
  const listed = isRecordId(record.id) ? await regularBytes(copiesListPathOf(journal, record.id), true).then(pathsOfCopiesList, noneUnlessUnread([])) : [];
  return new Set([...record.learnerCopies, ...listed]);
}

/** The paths a list of copies beside a publish journal names ({@link copiesListPathOf}): one for each whole line, its JSON text; the text after the last line break is a line whose append a stop cut short, whose copy had not begun, and is dropped. A list a cloned repository carries may hold any text: one with a whole line that is no JSON text of a path names nothing, and none of its text is repeated. Called by {@link copiesBegunOf}. @param bytes - The list's bytes; undefined for no list. @returns The paths; none for no list. @example pathsOfCopiesList(Buffer.from('"manual.txt"\n"notes/la')) // => ['manual.txt'] */
function pathsOfCopiesList(bytes) {
  if (bytes === undefined) return [];
  const lines = String(bytes).split('\n');
  lines.pop();
  const paths = lines.map(line => { try { return JSON.parse(line); } catch { return undefined; } });
  return paths.every(path => typeof path === 'string') ? paths : [];
}

/** Whether the bytes of a file are the start of another file's bytes, or all of them: what a copy holds once a kill stopped its write, which goes from the first byte on, or once the write ended. Called by {@link learnerCopiesIn}. @example isStartOf(Buffer.from('The learner ke'), Buffer.from('The learner kept these notes')) // => true */
const isStartOf = (part, whole) => part.length <= whole.length && whole.subarray(0, part.length).equals(part);

/** The prepared manifest and record a publish journal keeps ({@link preparedBytesOf}), by name, for the files whose finalized bytes, by their SHA-256 digest, the journal names: the manifest's `manifestSha256` and the record's `finalizedReceiptSha256`. Called by {@link finalizedFilesIn}. @returns The pairs; none for a journal of an earlier version, which keeps neither, and for one whose kept bytes are missing or not whole. @throws The refusal of a read of the side file that failed ({@link unreadRecoveryRefusalOf}). @example await preparedFilesOf(record, '/repo/.codebook/wiki.publish-journal.json') // => [{ name: 'codebook-wiki.json', finalizedSha256: '…', prepared: <Buffer> }, { name: 'codebook-publication.json', … }] */
async function preparedFilesOf(record, journal) {
  const prepared = HASH.test(record.manifestSha256) && HASH.test(record.finalizedReceiptSha256) ? await preparedBytesOf(record, journal) : undefined;
  if (prepared === undefined) return [];
  return [{ name: MANIFEST, finalizedSha256: record.manifestSha256, prepared: prepared.manifest },
    { name: RECEIPT, finalizedSha256: record.finalizedReceiptSha256, prepared: prepared.receipt }];
}

/** The candidate's prepared manifest and record that a publish journal keeps: in the file beside it that its `prepared.sha256` names ({@link preparedPathOf}), read only when its bytes have that digest, or, for a journal an earlier build of this version wrote, in the journal itself as base64 text. A file a cloned repository carries may hold any text, which is not repeated. Called by {@link preparedFilesOf}. @returns The two files' bytes; undefined where none are kept, where the side file is missing or holds other bytes, and where the kept text is no base64. @throws The refusal of a read of the side file that failed ({@link unreadRecoveryRefusalOf}). @example await preparedBytesOf(record, '/repo/.codebook/wiki.publish-journal.json') // => { manifest: <Buffer>, receipt: <Buffer> } */
async function preparedBytesOf(record, journal) {
  const kept = await keptPreparedOf(record, journal);
  if (!isBase64Text(kept?.manifest) || !isBase64Text(kept?.receipt)) return undefined;
  return { manifest: Buffer.from(kept.manifest, 'base64'), receipt: Buffer.from(kept.receipt, 'base64') };
}

/** The prepared manifest and record a publish journal keeps, as base64 text: in the side file its `prepared.sha256` names ({@link preparedPathOf}), read only when its bytes have that digest, or in the journal itself where it names no side file (a journal an earlier build of this version wrote). Called by {@link preparedBytesOf}. @returns The kept object, which {@link preparedBytesOf} checks; undefined where the side file is missing, is no file, holds other bytes or is no JSON. @throws The refusal of a read of the side file that failed at that moment, which says nothing of its bytes ({@link noneUnlessUnread}). @example await keptPreparedOf(record, '/repo/.codebook/wiki.publish-journal.json') // => { manifest: 'eyJz…', receipt: 'eyJz…' } */
async function keptPreparedOf(record, journal) {
  const kept = record.prepared;
  if (!HASH.test(kept?.sha256) || !isRecordId(record.id)) return kept;
  const bytes = await regularBytes(preparedPathOf(journal, record.id, kept.sha256), true).catch(noneUnlessUnread(undefined));
  // The side file holds the bytes the journal names by their digest, or none count.
  if (bytes === undefined || digest(bytes) !== kept.sha256) return undefined;
  try { return JSON.parse(bytes); } catch { return undefined; }
}

/** Whether a value is base64 text, the form in which a journal keeps a candidate's prepared bytes. Called by {@link preparedBytesOf}. @example isBase64Text('eyJhIjoxfQ==') // => true */
const isBase64Text = text => typeof text === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(text);

/** Removes the side files beside a publish journal's name that keep a candidate's prepared bytes ({@link preparedPathOf}) and whose journal is gone: each one of the publisher's own form whose bytes have the digest its name says, so a file a stop cut short, which the recovery of its run removes ({@link removeLeftoversOfRun}), and any other file stay. Called by {@link underPublishLock} under the lock, where no journal stands, so any side file is a stopped publish's. @example await removeStrayPreparedFiles('/repo/.codebook/wiki.publish-journal.json') */
async function removeStrayPreparedFiles(journal) {
  const folder = dirname(journal), prefix = basename(journal) + '.prepared-';
  for (const name of await readdir(folder).catch(() => [])) {
    const parts = name.startsWith(prefix) ? PREPARED_NAME.exec(name.slice(prefix.length)) : null;
    if (parts === null) continue;
    const path = join(folder, name), bytes = await regularBytes(path, true).catch(() => undefined);
    // Only a whole side file of the publisher's: its bytes have the digest its name says.
    if (bytes !== undefined && digest(bytes) === parts[2]) await removeOwnedRecord(path, bytes).catch(() => undefined);
  }
}

/** The refusal of a recovery whose look at a file a stopped publish left, in its candidate or beside its journal, failed with a system error at that moment (`EACCES` for a file this user may not read, `EBUSY` or `EPERM` while a scanner or an indexer on Windows holds it): it gives the system's error code alone, never the error's message, which names a path the journal may have given. Called by {@link noneUnlessUnread}. @example unreadRecoveryRefusalOf('EACCES') // => 'The recovery could not read a file of the stopped publish (EACCES), so it changed nothing more in its candidate and kept the Wiki publication journal and the files beside it. …' */
const unreadRecoveryRefusalOf = code => 'The recovery could not read a file of the stopped publish (' + code + '), so it changed nothing more in its candidate and kept the Wiki publication journal and the files beside it. Run --recover again once the file can be read: another program may hold it open, as a scanner or an indexer can on Windows, or this user may not read it.';

/** The handler of a failed look of a recovery at a file a stopped publish left ({@link restoreStoppedCandidate}): a failure of the system's, which has an error code, says nothing of the file, so it stops the recovery with the refusal that names that code ({@link unreadRecoveryRefusalOf}), the failure as its cause, and the journal, the list of copies and the side file stay for the next recovery; taken for a changed or missing file, it would have the recovery remove them and leave a candidate that never publishes again. Any other failure is the publisher's own refusal of an entry that is no file of the publish (a link, a folder, a special file, a manifest that is no JSON object), which answers `none`, as before. Called by {@link holdsFinalizedBytes}, {@link keptPreparedOf}, {@link copiesBegunOf}, {@link restoreStoppedCandidate} and {@link removeCopiesStillWritten}. @param none - What a look that met no file of the publish answers. @returns The handler, given the failure. @throws The refusal of a failure of the system's. @example await regularBytes('/repo/.codebook/next/codebook-publication.json', true).catch(noneUnlessUnread(undefined)) // throws the refusal for EACCES */
const noneUnlessUnread = none => failure => {
  if (typeof failure?.code === 'string') throw new Error(unreadRecoveryRefusalOf(errorCodeOf(failure)), { cause: failure });
  return none;
};

/** What a stopped publish left in its candidate: the files beside the manifest and the record, those two as it finalized them, and copies of the learner's files. Called by {@link restoreStoppedCandidate}. */
async function leftInCandidate(record, wiki, { root, output, journal }) {
  const { stage, id } = record;
  // A journal of an earlier version names no id, and its publish wrote no file beside the manifest or the record.
  const hasId = isRecordId(id);
  const finalizing = hasId ? await finalizingFilesIn(stage, id) : [], finalized = hasId ? await finalizedFilesIn(record, stage, journal) : [];
  if (!wiki) return { finalizing, finalized, copies: [] };
  // The list of copies is read before the candidate is looked at: a read of it that fails stops the recovery, whose refusal no look below takes for none.
  const begun = await copiesBegunOf(record, journal);
  // A candidate whose copies cannot be judged, by a link in it or a manifest that is no JSON object, is left for the next publish to name; a read that fails at this moment stops the recovery instead.
  return { finalizing, finalized, copies: await learnerCopiesIn(stage, wiki, output, root, begun).catch(noneUnlessUnread([])) };
}
/** Puts the candidate of a stopped publish back as it was prepared and removes what that publish left there that no next publish accepts as a file of the candidate: the files through which it put the finalized manifest and record in place ({@link finalizingFilesIn}), known by the journal's id; the manifest and the record it finalized, which take the prepared bytes the journal keeps again ({@link finalizedFilesIn}) while they hold the finalized bytes, so the learner's next edit is not refused as a change of a finalized candidate; and what the copies of the learner's files that its journal, or the list beside it, names as begun left ({@link copiesBegunOf}, {@link learnerCopiesIn}), which the Wiki still holds whole. All of it is looked at first, and nothing is written or removed before the candidate is proved this publication's own: a journal a cloned repository carries may name any folder beside the Wiki folder as its stage, another Wiki among them, with the digests of that folder's manifest and record, so only a stage by the name --prepare gives it or the one given with --stage now ({@link isNameableStage}) is changed; another one that holds something to change is refused with {@link UNREPEATED_STAGE_REFUSAL}, every file of it kept, and the journal is kept for a recovery with that --stage. A candidate that is gone, because it became the Wiki, or that is no folder of its own is left; so is any copy in a candidate without a manifest, with a manifest that is no JSON object or that holds a link, and the next publish names what it refuses. A look that fails at that moment (a file this user may not read, one a scanner or an indexer holds on Windows) is no answer, so the recovery stops there, before it changed anything in the candidate, or, at the recheck of a copy just before its removal, before it removed that copy, and keeps the journal, the list of copies and the side file for the next one ({@link noneUnlessUnread}). Each removal and write is held to the output's path ({@link holdOfPath}), to the candidate's folder it lies in ({@link folderLookOf}) and to a stage that is, as the folders stand then, neither the Wiki folder nor the kept prior Wiki under another name ({@link requireStageOfItsOwn}). A copy is removed only while it is still the file that was checked, with the bytes it had then ({@link isStillWrittenSeen}): a learner who saves the copy while the recovery puts the candidate back keeps that save, and the answer names the copy. Called by {@link restoreCandidateOfJournal} for a publish journal, once the prior Wiki, the new one or none stands in the Wiki folder. @param wiki - The Wiki in the Wiki folder, as {@link inspectOutput} read it; null for none. @returns The paths, relative to the candidate, of the copies that changed after they were checked and were kept; none where nothing changed. @throws The refusal of a hold ({@link candidateHoldOf}), that of a stage that names the Wiki folder or the kept prior Wiki among them, that of a stage the recovery cannot prove its own, and that of a look that failed ({@link unreadRecoveryRefusalOf}); the journal is kept then. @example await restoreStoppedCandidate(record, wiki, paths, requirePathHeld) // => [] */
async function restoreStoppedCandidate(record, wiki, paths, requirePathHeld) {
  const { root, output } = paths, stage = record.stage, entry = await lookAt(stage);
  // A candidate that became the Wiki is gone; one that is no folder of its own is not entered, and the next publish refuses it with its sentence.
  if (entry === undefined || !(await isOwnFolder(stage, entry, root, paths.isOutputInProject))) return [];
  // The Wiki folder may stand only now, moved back from its backup name: a stage that names it under another name is refused before each removal and write.
  const requireHeld = candidateHoldOf(requirePathHeld, await folderLookOf(stage), () => requireStageOfItsOwn(record, output));
  const { finalizing, finalized, copies } = await leftInCandidate(record, wiki, paths);
  // A candidate that holds nothing the stopped publish left is as it was prepared, whoever's it is.
  if (finalizing.length + finalized.length + copies.length === 0) return [];
  await requireStageOfItsOwn(record, output);
  // Only a candidate proved this publication's own is changed: a stage by a name of the journal's own may be any folder beside the Wiki folder.
  if (nameableStageOf(record, paths) === undefined) throw new Error(UNREPEATED_STAGE_REFUSAL);
  for (const path of finalizing) { await requireHeld(path); await unlink(path); }
  await restorePreparedFiles(finalized, record.id, stage, requireHeld);
  return removeCopiesStillWritten(copies, requireHeld);
}

/** Removes the copies of the learner's files a stopped publish left in its candidate ({@link learnerCopiesIn}), each held first (`requireHeld`) and only while it is still the file the recovery checked, with the bytes it had then ({@link isStillWrittenSeen}); a copy the learner saved since stays. A look at a copy or a read of it that fails at that moment says nothing of the copy, so it stops the recovery with the refusal that names its code, and the journal, the list of copies and the side file stay for the next recovery ({@link noneUnlessUnread}): taken for the learner's save, it would keep the copy and end the records, and the next publish would refuse the copy as a file outside the manifest. Called by {@link restoreStoppedCandidate}. @param copies - The copies, each its path in the candidate (`name`) and the record of the file checked (`file`). @returns The paths, relative to the candidate, of the copies that changed and were kept. @throws The refusal of a hold, that of a look or a read that failed ({@link unreadRecoveryRefusalOf}), and what a removal rejects with. @example await removeCopiesStillWritten(copies, requireHeld) // => ['manual.txt'] */
async function removeCopiesStillWritten(copies, requireHeld) {
  const changedCopies = [];
  for (const { name, file } of copies) {
    await requireHeld(file.path);
    // A copy that is no longer the file checked, or holds other bytes now, is the learner's save: it stays. A look that fails stops the recovery.
    if (await isStillWrittenSeen(file).catch(noneUnlessUnread(false))) await unlink(file.path);
    else changedCopies.push(name);
  }
  return changedCopies;
}

/** Whether a journal's or a claim's id is a random UUID, as the publisher writes it. Called by {@link restoreStoppedCandidate}, {@link copiesBegunOf}, {@link keptPreparedOf}, {@link isManifestJournal}, {@link isPublishersOwnName}, {@link endStoppedLock}, {@link runRecovery} and {@link wholeRecordOf}. @example isRecordId('6f1c2a7e-…') // => true for a whole UUID */
const isRecordId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);

/** The hold of a file of a stopped publish's candidate: the output's path ({@link holdOfPath}) and the candidate's folder the file lies in ({@link folderLookOf}) must still be where they were, and the candidate must not be the Wiki folder or the kept prior Wiki under another name (`requireStageHere`, {@link requireStageOfItsOwn}). Called by {@link restoreStoppedCandidate}. @returns The check, which resolves while all three hold and throws the refusal of the first that does not. @example await candidateHoldOf(requirePathHeld, isFolderWhereItWas, () => requireStageOfItsOwn(record, output))('/repo/.codebook/next/manual.txt') */
const candidateHoldOf = (requirePathHeld, isFolderWhereItWas, requireStageHere) => async path => {
  await requirePathHeld();
  await requireStageHere();
  if (!(await isFolderWhereItWas(dirname(path)))) throw holdRefusalOf(stageRefusalOf(dirname(path)));
};

/** The files beside a candidate's manifest and record through which a stopped publish was putting the finalized ones in place ({@link finalizingPathOf}), each a regular file; it only looks. Called by {@link restoreStoppedCandidate}, which removes them. @returns Their paths. @example await finalizingFilesIn('/repo/.codebook/next', journalId) // => ['/repo/.codebook/next/.codebook-publish-6f1c…-codebook-wiki.json'] */
async function finalizingFilesIn(stage, id) {
  const files = [];
  for (const name of [MANIFEST, RECEIPT]) if ((await lookAt(finalizingPathOf(stage, id, name)))?.isFile()) files.push(finalizingPathOf(stage, id, name));
  return files;
}

/** Whether a candidate's manifest or record still holds the bytes a stopped publish finalized, by their SHA-256 digest; a missing file does not, nor a link, a folder or another entry that is no file at its name. A read that fails at that moment says nothing of the bytes, so it stops the recovery, which keeps its records for the next one ({@link noneUnlessUnread}): taken for a changed file, it would leave the candidate's manifest and record a pair that never publishes again. Called by {@link finalizedFilesIn} and {@link restorePreparedFiles}. @param file - The pair the journal keeps ({@link preparedFilesOf}). @throws The refusal of a read that failed ({@link unreadRecoveryRefusalOf}). @example await holdsFinalizedBytes('/repo/.codebook/next', { name: 'codebook-wiki.json', finalizedSha256: '…' }) // => true until the learner edits the manifest */
async function holdsFinalizedBytes(stage, { name, finalizedSha256 }) {
  const current = await regularBytes(join(stage, name), true).catch(noneUnlessUnread(undefined));
  return current !== undefined && digest(current) === finalizedSha256;
}

/** The prepared manifest and record a publish journal keeps ({@link preparedFilesOf}) whose files in the candidate still hold the bytes the publish finalized ({@link holdsFinalizedBytes}); it only looks. Called by {@link restoreStoppedCandidate}, which puts them back ({@link restorePreparedFiles}). @returns The pairs. @example await finalizedFilesIn(record, '/repo/.codebook/next', '/repo/.codebook/wiki.publish-journal.json') // => [{ name: 'codebook-wiki.json', finalizedSha256: '…', prepared: <Buffer> }] */
async function finalizedFilesIn(record, stage, journal) {
  const files = [];
  for (const file of await preparedFilesOf(record, journal)) if (await holdsFinalizedBytes(stage, file)) files.push(file);
  return files;
}

/** Puts the prepared manifest and record back in a candidate ({@link finalizedFilesIn}): only a file that still holds the bytes the publish finalized, looked at again just before, takes the prepared bytes again, through the file beside it ({@link replaceOwnFileThrough}); an edit since stays. Called by {@link restoreStoppedCandidate}. @example await restorePreparedFiles(finalized, journalId, '/repo/.codebook/next', requireHeld) */
async function restorePreparedFiles(files, id, stage, requireHeld) {
  for (const file of files) {
    if (!(await holdsFinalizedBytes(stage, file))) continue;
    await requireHeld(join(stage, file.name));
    await replaceOwnFileThrough(finalizingPathOf(stage, id, file.name), join(stage, file.name), file.prepared);
  }
}

/** How far apart two boot times, each the wall clock minus the uptime, may lie and still name one boot of a machine that names its boot by no id (Windows, and a Mac whose boot session could not be read): a correction of the clock moves them. Read by {@link isOfEarlierBootTime}. */
const BOOT_TIME_TOLERANCE_MS = 60_000;
/** How long a query of a process's start (`ps` on macOS, PowerShell on Windows), of the boot session (`sysctl` on macOS) or of the computer's id ({@link machineHere}) may run before it is ended, as may Git's list of the repository's files, and how many bytes a query may print unless its caller names another bound. Read by {@link runBounded}, {@link queryText} and {@link listFailureOf}. */
const START_QUERY_TIMEOUT_MS = 3_000, START_QUERY_MAX_BYTES = 1024;
/** The field of `/proc/<pid>/stat`, counted from the first after the command name, that holds the process's start in clock ticks since the boot (field 22). Read by {@link linuxStartOf}. */
const LINUX_STAT_START_INDEX = 19;

/** Runs a program by its full path, without a shell, bounded in time ({@link START_QUERY_TIMEOUT_MS}) and in output. The `runWhole` of {@link SYSTEM_HERE}, which {@link repositoryFilesOf} runs Git with, since a file's name may begin with a space; {@link queryText} trims its output. @param env - The environment of the program; undefined for this process's. @param maxBytes - How many bytes it may print. @param input - What it reads from its input; it gets none when left out. @returns What it printed, byte for byte, and `error`, null when it ended well: `killed` names the time limit, the code `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` the output limit, and the code `EPERM` a sandbox that forbids the program. @example await runBounded('/usr/bin/git', ['ls-files', '-z'], process.env, 1024) // => { error: null, stdout: ' App.swift\0', stderr: '' } */
const runBounded = (program, args, env, maxBytes, input) => new Promise(resolve => {
  let child;
  try {
    child = execFile(program, args, { env, timeout: START_QUERY_TIMEOUT_MS, maxBuffer: maxBytes, killSignal: 'SIGKILL', windowsHide: true }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  } catch (error) {
    // A sandbox that forbids the program (`ps` in a Codex chat's, on macOS) makes the start throw instead of answering.
    return resolve({ error, stdout: '', stderr: '' });
  }
  if (input === undefined) return;
  // A program that ended early closes its input; its exit tells why.
  child.stdin.on('error', () => {});
  child.stdin.end(input);
});

/** Runs a query program ({@link runBounded}): the runner of {@link SYSTEM_HERE}, which {@link macStartOf}, {@link windowsStartOf}, {@link bootHere}, {@link macMachineIdOf} and {@link windowsMachineIdOf} run their queries with. @param env - The environment of the program; undefined for this process's. @param maxBytes - How many bytes it may print ({@link START_QUERY_MAX_BYTES} unless named). @returns What it printed, trimmed; undefined when it fails, runs too long, prints too much or prints nothing. @example await queryText('/bin/ps', ['-o', 'lstart=', '-p', '4242'], { LC_ALL: 'C', TZ: 'UTC' }) // => 'Mon Oct  5 09:12:33 2026' */
const queryText = async (program, args, env, maxBytes = START_QUERY_MAX_BYTES) => {
  const { error, stdout } = await runBounded(program, args, env, maxBytes);
  return error ? undefined : stdout.trim() || undefined;
};

/** The system the publisher runs on, as the owner judgement asks it about processes, the boot and the computer: its `platform`, which picks the query of a process's start ({@link START_QUERIES}), the boot's form ({@link bootHere}), the space of process ids ({@link processSpaceHere}) and the query of the computer's id ({@link MACHINE_ID_QUERIES}); its `environment`, which names the Windows folder PowerShell and `reg.exe` are started from ({@link windowsStartOf}, {@link windowsMachineIdOf}); `run`, the runner of the bounded queries ({@link queryText}); and `runWhole`, the runner whose output is kept as it was printed ({@link runBounded}). The CLI passes it to the step it runs, and a step called without one asks it too; the publisher's tests name another system with a stand-in runner, so the queries of macOS and Windows run on every system. Read by {@link publishWiki} and {@link recoverWikiPublication}. */
const SYSTEM_HERE = Object.freeze({ platform: process.platform, environment: process.env, run: queryText, runWhole: runBounded });

/** The start of a Linux process: the clock ticks since the boot in `/proc/<pid>/stat`. The query of {@link START_QUERIES} on Linux. @returns `linux:<ticks>`; undefined when the file cannot be read or holds no start. @example await linuxStartOf(process.pid) // => 'linux:16362446' */
async function linuxStartOf(pid) {
  const stat = await readFile('/proc/' + pid + '/stat', 'utf8').catch(() => '');
  // The fields are counted after the last ")": the command name may hold any text.
  const ticks = stat.slice(stat.lastIndexOf(')') + 1).trim().split(' ')[LINUX_STAT_START_INDEX];
  return stat.includes(')') && /^\d+$/.test(ticks ?? '') ? 'linux:' + ticks : undefined;
}

/** The start of a macOS process: what `ps` prints in the C locale and in UTC, so two callers with different ones read the same text, run by the runner of `system` ({@link SYSTEM_HERE}). The query of {@link START_QUERIES} on macOS. @returns `ps:<text>`; undefined for any other answer. @example await macStartOf(4242, SYSTEM_HERE) // => 'ps:Mon Oct  5 09:12:33 2026' */
async function macStartOf(pid, system) {
  const text = await system.run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { LC_ALL: 'C', TZ: 'UTC' });
  return text !== undefined && /^[\x20-\x7e]{1,64}$/.test(text) ? 'ps:' + text : undefined;
}

/** A UTC time in the round-trip form PowerShell's `ToString('o')` prints, with its whole seconds and its fraction as groups; an error text never has it. Read by {@link windowsStartOf}, {@link utcTimeOfWmiCreation} and {@link windowsTicksOf}. */
const WINDOWS_UTC_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/;
/** What the Windows start query prints before a creation time it read from the process table (Win32_Process, by WMI) because PowerShell may not read the process's start. Read by {@link windowsStartCommand} and {@link windowsStartOf}. */
const PROCESS_TABLE_MARK = 'wmi:';
/** A creation time as WMI's DMTF text names it (`yyyymmddHHMMSS.mmmmmm` and the offset from UTC in minutes with its sign, as `20261005181233.123456+540`), with its date and time fields, its microseconds, the offset's sign and the offset as groups; an error text never has it. Read by {@link utcTimeOfWmiCreation}. */
const WMI_CREATION_TIME = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-])(\d{3})$/;
/** How many milliseconds a minute of a UTC offset holds. Read by {@link utcTimeOfWmiCreation}. */
const MS_PER_MINUTE = 60_000;
/** How many digits of a second a Windows start counts (100 ns ticks), and how many such ticks a millisecond has. Read by {@link windowsTicksOf}. */
const WINDOWS_TICK_DIGITS = 7, WINDOWS_TICKS_PER_MS = 10_000n;
/** How many 100 ns ticks the microsecond holds to which the process table names a creation time: a recorded start less than this far from it is that process's. Read by {@link startOfProcessTableTime}. */
const WINDOWS_PROCESS_TABLE_PRECISION_TICKS = 10n;

/** Counts a UTC time in round-trip form ({@link WINDOWS_UTC_TIME}) in 100 ns ticks since the epoch, so two Windows times of different precision can be compared. Called by {@link startOfProcessTableTime}. @returns The ticks; undefined for a text that is no such time. @example windowsTicksOf('2026-10-05T09:12:33.1234567Z') // => 17911915531234567n */
function windowsTicksOf(text) {
  const parts = WINDOWS_UTC_TIME.exec(text), secondsMs = parts ? Date.parse(parts[1] + 'Z') : Number.NaN;
  if (!Number.isFinite(secondsMs)) return undefined;
  return BigInt(secondsMs) * WINDOWS_TICKS_PER_MS + BigInt((parts[2] ?? '').padEnd(WINDOWS_TICK_DIGITS, '0').slice(0, WINDOWS_TICK_DIGITS));
}

/** Converts a creation time of the Windows process table, as WMI names it ({@link WMI_CREATION_TIME}), to the round-trip UTC form of every other Windows start. WMI names the time in local digits with the offset from UTC it used for them, so the time is taken back to UTC by that very offset. Win32_Process's provider (`cimwin32.dll`) sets the time through the WMI provider framework (`CInstance::SetDateTime` of `framedynos.dll`), which asks `WBEMTime::GetLocalOffsetForDate` once for the UTC creation time, adds that offset to it for the digits and prints the same offset, so the digits less the offset are the UTC time also where that offset is wrong for the date. A conversion by the time zone's rules gives the hour that repeats at the end of daylight saving time one offset only, and a process created in the other half of that hour would be named an hour off. The same conversion as the extension's process-start reader. Called by {@link windowsStartOf} for the answer of the query's fallback ({@link windowsStartCommand}). @param creation - The creation time as WMI's DMTF text. @returns The time in UTC to the 100 ns, its last digit `0` (the table names microseconds); undefined for a text of another shape and for a date or a time out of range. @example utcTimeOfWmiCreation('20261025013000.123456+060') // => '2026-10-25T00:30:00.1234560Z', and utcTimeOfWmiCreation('20261025013000.123456+000') // => '2026-10-25T01:30:00.1234560Z' */
function utcTimeOfWmiCreation(creation) {
  const parts = WMI_CREATION_TIME.exec(creation);
  if (!parts) return undefined;
  const [, year, month, day, hour, minute, second, microseconds, sign, offsetMinutes] = parts;
  const digits = year + '-' + month + '-' + day + 'T' + hour + ':' + minute + ':' + second, digitsAsUtcMs = Date.parse(digits + 'Z');
  // A field out of its range (a 13th month, a 30th of February) names no time.
  if (!Number.isFinite(digitsAsUtcMs) || new Date(digitsAsUtcMs).toISOString().slice(0, 19) !== digits) return undefined;
  // The digits are the time at the named offset: UTC lies that many minutes earlier east of Greenwich and later west of it.
  const offsetMs = (sign === '-' ? -1 : 1) * Number(offsetMinutes) * MS_PER_MINUTE;
  const utc = new Date(digitsAsUtcMs - offsetMs).toISOString().slice(0, 19) + '.' + microseconds + '0Z';
  return WINDOWS_UTC_TIME.test(utc) ? utc : undefined;
}

/** Names a process by the creation time the Windows process table gave for it, when PowerShell may not read the process's start. The table names the time to the microsecond, while a recorded start was read to the 100 ns by its own process: a recorded Windows start less than {@link WINDOWS_PROCESS_TABLE_PRECISION_TICKS} ticks from the table's time is that process's and is answered as it is, so {@link processStateOf} finds it equal; any other is answered as the table names it, which no recorded start equals. Called by {@link windowsStartOf}. @param creation - The creation time in round-trip UTC form, as {@link utcTimeOfWmiCreation} converted it. @param expectedStart - The start the journal or the claim records for this process id, if any. @returns `expectedStart` for a Windows start of the same microsecond; `win:<creation>` otherwise. @example startOfProcessTableTime('2026-10-05T09:12:33.1234560Z', 'win:2026-10-05T09:12:33.1234567Z') // => 'win:2026-10-05T09:12:33.1234567Z' */
function startOfProcessTableTime(creation, expectedStart) {
  const creationTicks = windowsTicksOf(creation), expectedTicks = expectedStart?.startsWith('win:') ? windowsTicksOf(expectedStart.slice('win:'.length)) : undefined;
  // Only a Windows start of the same microsecond is confirmed; a start of another form or without a time never is.
  if (creationTicks !== undefined && expectedTicks !== undefined && expectedTicks - creationTicks > -WINDOWS_PROCESS_TABLE_PRECISION_TICKS && expectedTicks - creationTicks < WINDOWS_PROCESS_TABLE_PRECISION_TICKS)
    return expectedStart;
  return 'win:' + creation;
}

/** The PowerShell command that asks when a process was created: the process's start, and where this user may not read it (a process of another user, or one run as administrator), its creation time from the process table (Win32_Process through WMI, `Get-WmiObject` of Windows PowerShell 5.1) behind {@link PROCESS_TABLE_MARK}, in the one bounded query; a process id that names no process ends it with an error before the table is asked. The table's time is printed as WMI's DMTF text, in local digits with the offset from UTC they were written with, and is converted by that offset ({@link utcTimeOfWmiCreation}): PowerShell's own conversion of a local time to UTC takes the offset of the time zone's rules, which give the repeated hour at the end of daylight saving time one offset only. The same command as the extension's process-start reader. Called by {@link windowsStartOf}. @example windowsStartCommand(4242) // => "$process = Get-Process -Id 4242 -ErrorAction Stop; try { … } … 'wmi:' + (Get-WmiObject -Class Win32_Process -Filter 'ProcessId=4242' -ErrorAction Stop).CreationDate }" */
const windowsStartCommand = pid => ['$process = Get-Process -Id ' + pid + ' -ErrorAction Stop', 'try { $start = $process.StartTime } catch { $start = $null }',
  "if ($null -ne $start) { $start.ToUniversalTime().ToString('o') } else { '" + PROCESS_TABLE_MARK + "' + (Get-WmiObject -Class Win32_Process -Filter 'ProcessId=" + pid + "' -ErrorAction Stop).CreationDate }"].join('; ');

/** The Windows folder that the environment of `system` names as the system root (`SystemRoot`, else `windir`), from which PowerShell and `reg.exe` are started by their full paths, never found on the search path. Called by {@link windowsStartOf} and {@link windowsMachineIdOf}. @returns The folder; undefined where neither names a folder of a drive. @example windowsSystemRootOf({ environment: { SystemRoot: 'C:\\Windows' } }) // => 'C:\\Windows' */
const windowsSystemRootOf = system => [system.environment.SystemRoot, system.environment.windir].find(path => /^[A-Za-z]:[\\/]/.test(path ?? ''));

/** The start of a Windows process: the creation time PowerShell prints in UTC ({@link windowsStartCommand}), PowerShell started by its full path under the system root that the environment of `system` names, never found on the search path, and run by the runner of `system` ({@link SYSTEM_HERE}). Where this user may not read the process's start, the process table's creation time answers, converted to UTC by its own offset ({@link utcTimeOfWmiCreation}, {@link startOfProcessTableTime}), so a process id that went to a process of another user does not keep a stopped publish's journal for as long as that process runs. The query of {@link START_QUERIES} on Windows. @param expectedStart - The start a journal or a claim records for this process id, which a creation time of the process table may confirm. @returns `win:<time>`; undefined without a system root and for any other answer. @example await windowsStartOf(4242, SYSTEM_HERE, undefined) // => 'win:2026-10-05T09:12:33.1234567Z' */
async function windowsStartOf(pid, system, expectedStart) {
  const systemRoot = windowsSystemRootOf(system);
  const text = systemRoot === undefined ? undefined : await system.run(win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', windowsStartCommand(pid)]);
  if (text !== undefined && WINDOWS_UTC_TIME.test(text)) return 'win:' + text;
  // A creation time read from the process table names the process to the microsecond only, in WMI's text with its offset from UTC.
  const creation = text?.startsWith(PROCESS_TABLE_MARK) ? utcTimeOfWmiCreation(text.slice(PROCESS_TABLE_MARK.length)) : undefined;
  return creation !== undefined ? startOfProcessTableTime(creation, expectedStart) : undefined;
}

/** The query of a process's start on each system whose starts the publisher reads. Read by {@link processStartOf}. */
const START_QUERIES = { linux: linuxStartOf, darwin: macStartOf, win32: windowsStartOf };

/** When a process began, as its system tells it ({@link START_QUERIES} by the platform of `system`), so that a process id another process took since is told from the process a journal or a claim records. Called by {@link ownerHere} for this process and by {@link processStateOf} for the process that has a recorded id now. @param expectedStart - The start a journal or a claim records for the process id, which a Windows creation time named to the microsecond may confirm ({@link windowsStartOf}). @returns The start with its system's form before a colon (`linux:`, `ps:`, `win:`); undefined when it cannot be read, and on any other system. @example await processStartOf(process.pid, SYSTEM_HERE, undefined) // => 'linux:16362446' */
async function processStartOf(pid, system, expectedStart) {
  return Object.hasOwn(START_QUERIES, system.platform) ? START_QUERIES[system.platform](pid, system, expectedStart) : undefined;
}

/** The program that names macOS's boot session, by its full path, so no program of the current directory or the search path answers instead. Read by {@link bootHere}. */
const MAC_SYSCTL_PATH = '/usr/sbin/sysctl';
/** The boot session's id as `sysctl -n kern.bootsessionuuid` prints it: a UUID. Read by {@link bootHere}. */
const BOOT_SESSION_UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

/** When this machine booted, by the wall clock less the uptime. A sandbox may keep the uptime from the publisher, as a Codex chat's does on macOS; then no time is named, so that no record is ever judged to be of an earlier boot by a guess, and its owner counts as running while its process id lives. Called by {@link bootHere}. @returns Milliseconds since the epoch; undefined where the system refuses. @example bootTimeHere() // => 1790000000000 */
function bootTimeHere() {
  try { return Date.now() - Math.round(uptime() * 1000); } catch { return undefined; }
}

/** The boot of this machine that this process runs under, by the platform of `system`: the kernel's boot id on Linux; on macOS the boot session's id (`kern.bootsessionuuid`, by the runner of `system`, bounded as a start query is), so a Mac that took another host name from the network under one boot is still this machine ({@link placeStateOf}), with the boot time beside it for a record that names no id; elsewhere, and on a Mac whose session cannot be read, the boot time alone, the wall clock minus the uptime, which a correction of the clock moves ({@link BOOT_TIME_TOLERANCE_MS}); nothing where a sandbox keeps both from the publisher ({@link bootTimeHere}). Called by {@link ownerHere}. @example await bootHere(SYSTEM_HERE) // => { id: '0c1d7a52-6f0e-4d3b-9a57-3f6f0a1b2c3d' } on Linux, { id: '8C9E3B1A-4D2F-4E6B-9A71-0F3C2D5E8B14', atMs: 1790000000000 } on macOS, { atMs: 1790000000000 } on Windows */
async function bootHere(system) {
  const atMs = bootTimeHere();
  if (system.platform === 'darwin') {
    const session = await system.run(MAC_SYSCTL_PATH, ['-n', 'kern.bootsessionuuid']);
    return session !== undefined && BOOT_SESSION_UUID.test(session) ? { id: session, atMs } : { atMs };
  }
  // Windows names its boot by no id.
  if (system.platform === 'win32') return { atMs };
  const id = await readFile('/proc/sys/kernel/random/boot_id', 'utf8').then(text => text.trim(), () => '');
  return id ? { id } : { atMs };
}

/** The space of process ids a Linux process records where it may not read its pid namespace (`/proc/self/ns/pid`), and the start of every Linux space, which the namespace's number follows. Read by {@link processSpaceHere} and {@link namesItsSpace}. */
const LINUX_SPACE_WITHOUT_NAMESPACE = 'linux@';

/** Whether a recorded space of process ids names one space: a platform's name does, and so does `linux@` with the number of a pid namespace, while {@link LINUX_SPACE_WITHOUT_NAMESPACE} alone may be any pid namespace of its machine (two containers of one kernel and one host name may each record it), so a record of it is never judged by its process id, also by a recovery that may not read its own namespace either, as the extension judges a Linux start without a namespace ({@link canJudgeOwnerHere}). Called by {@link placeStateOf} and {@link elsewhereRefusalOf}. @example namesItsSpace('linux@') // => false, and namesItsSpace('linux@4026531836') // => true */
const namesItsSpace = space => space !== LINUX_SPACE_WITHOUT_NAMESPACE;

/** The space of process ids this process probes: its system (the platform of `system`), and on Linux its pid namespace, which two containers or two WSL distributions of one kernel do not share; {@link LINUX_SPACE_WITHOUT_NAMESPACE} when the namespace cannot be read, which names no space ({@link namesItsSpace}). Called by {@link ownerHere}. @example await processSpaceHere(SYSTEM_HERE) // => 'linux@4026531836' */
async function processSpaceHere(system) {
  if (system.platform !== 'linux') return system.platform;
  return LINUX_SPACE_WITHOUT_NAMESPACE + (/^pid:\[(\d+)\]$/.exec(await readlink('/proc/self/ns/pid').catch(() => ''))?.[1] ?? '');
}

/** The file a Linux computer keeps its id in, systemd's, the only one read: the copy of D-Bus (`/var/lib/dbus/machine-id`), which a system without systemd may keep alone, is written when a container image that installs D-Bus is built, so every container of that image holds the same one, and two of them with one host name would count as one computer (the owner's D11). A computer without this file names no id, and a record of another boot of it needs the learner's pair once ({@link placeStateOf}). Read by {@link linuxMachineIdOf}. */
const LINUX_MACHINE_ID_PATH = '/etc/machine-id';
/** A Linux computer's id as `machine-id(5)` gives it: 32 hexadecimal digits in lower case, so an empty file and `uninitialized` name none. Read by {@link linuxMachineIdOf}. */
const LINUX_MACHINE_ID = /^[0-9a-f]{32}$/;
/** How many bytes of a Linux computer's id file are read: the id and its line end with room to spare, so a longer file names no id. Read by {@link boundedFileTextOf}. */
const MACHINE_ID_FILE_MAX_BYTES = 64;
/** The program that names a Mac's hardware UUID, by its full path, so no program of the current directory or the search path answers instead. Read by {@link macMachineIdOf}. */
const MAC_IOREG_PATH = '/usr/sbin/ioreg';
/** The line of a Mac's hardware UUID in what `ioreg -rd1 -c IOPlatformExpertDevice` prints, with the UUID as its group. Read by {@link macMachineIdOf}. */
const MAC_PLATFORM_UUID = /^\s*"IOPlatformUUID" = "([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})"$/im;
/** The key of the registry that holds a Windows computer's id (`MachineGuid`), as `reg.exe` names it. Read by {@link windowsMachineIdOf}. */
const WINDOWS_CRYPTOGRAPHY_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Cryptography';
/** The line of a Windows computer's id in what `reg.exe query` prints for it, with the GUID as its group. Read by {@link windowsMachineIdOf}. */
const WINDOWS_MACHINE_GUID = /^\s*MachineGuid\s+REG_SZ\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/im;
/** How many bytes a query of the computer's id may print: `ioreg` prints every property of the Mac's platform device beside its UUID, a few kilobytes. Read by {@link macMachineIdOf} and {@link windowsMachineIdOf}. */
const MACHINE_ID_QUERY_MAX_BYTES = 65_536;
/** What a computer's id is digested behind, so the digest an owner records is this publisher's own and not the id's plain SHA-256: `machine-id(5)` asks that the id itself never leaves the computer, and a journal lies in the project folder, which a commit can publish. Read by {@link machineHere}. */
const MACHINE_DIGEST_CONTEXT = 'codebook-wiki-publisher-owner-machine:';

/** Reads the start of a small file, bounded in time ({@link START_QUERY_TIMEOUT_MS}) and in size ({@link MACHINE_ID_FILE_MAX_BYTES}). Called by {@link linuxMachineIdOf}. @returns The text, trimmed; undefined when it cannot be read in time, is longer than the bound, or holds nothing. @example await boundedFileTextOf('/etc/machine-id') // => 'e58f781eda8c48a988f3936f3ce684c3' */
async function boundedFileTextOf(path) {
  const reading = open(path, 'r').then(async handle => {
    try {
      // One byte past the bound tells a longer file from one of the bound's size.
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(MACHINE_ID_FILE_MAX_BYTES + 1), 0, MACHINE_ID_FILE_MAX_BYTES + 1, 0);
      return bytesRead > MACHINE_ID_FILE_MAX_BYTES ? undefined : buffer.toString('latin1', 0, bytesRead).trim() || undefined;
    } finally { await handle.close(); }
  });
  return Promise.race([reading, delay(START_QUERY_TIMEOUT_MS, undefined, { ref: false })]).catch(() => undefined);
}

/** A Linux computer's id, as {@link LINUX_MACHINE_ID_PATH} holds it ({@link LINUX_MACHINE_ID}). The query of {@link MACHINE_ID_QUERIES} on Linux. @returns The id; undefined where the file holds none (a container without systemd, a system not set up yet). @example await linuxMachineIdOf() // => 'e58f781eda8c48a988f3936f3ce684c3' */
async function linuxMachineIdOf() {
  const text = await boundedFileTextOf(LINUX_MACHINE_ID_PATH);
  return text !== undefined && LINUX_MACHINE_ID.test(text) ? text : undefined;
}

/** A Mac's hardware UUID (`IOPlatformUUID`), as `ioreg` prints it for the platform device, run by the runner of `system` ({@link SYSTEM_HERE}) and bounded as a start query is, with room for every property `ioreg` prints beside it ({@link MACHINE_ID_QUERY_MAX_BYTES}). The query of {@link MACHINE_ID_QUERIES} on macOS. @returns The UUID; undefined for any other answer. @example await macMachineIdOf(SYSTEM_HERE) // => '8C9E3B1A-4D2F-4E6B-9A71-0F3C2D5E8B14' */
async function macMachineIdOf(system) {
  const text = await system.run(MAC_IOREG_PATH, ['-rd1', '-c', 'IOPlatformExpertDevice'], undefined, MACHINE_ID_QUERY_MAX_BYTES);
  return text === undefined ? undefined : MAC_PLATFORM_UUID.exec(text)?.[1];
}

/** A Windows computer's id (`MachineGuid` of {@link WINDOWS_CRYPTOGRAPHY_KEY}, in the registry's 64-bit view), as `reg.exe` prints it, started by its full path under the system root that the environment of `system` names, never found on the search path, and run by the runner of `system` ({@link SYSTEM_HERE}). The query of {@link MACHINE_ID_QUERIES} on Windows. @returns The GUID; undefined without a system root and for any other answer. @example await windowsMachineIdOf(SYSTEM_HERE) // => '3f2504e0-4f89-41d3-9a0c-0305e82c3301' */
async function windowsMachineIdOf(system) {
  const systemRoot = windowsSystemRootOf(system);
  const text = systemRoot === undefined ? undefined : await system.run(win32.join(systemRoot, 'System32', 'reg.exe'),
    ['query', WINDOWS_CRYPTOGRAPHY_KEY, '/v', 'MachineGuid', '/reg:64'], undefined, MACHINE_ID_QUERY_MAX_BYTES);
  return text === undefined ? undefined : WINDOWS_MACHINE_GUID.exec(text)?.[1];
}

/** The query of the computer's id on each system whose id the publisher reads. Read by {@link machineHere}. */
const MACHINE_ID_QUERIES = { linux: linuxMachineIdOf, darwin: macMachineIdOf, win32: windowsMachineIdOf };

/** The digest of this computer's id that an owner records ({@link ownerHere}), by the platform of `system` ({@link MACHINE_ID_QUERIES}): the SHA-256 of the id in lower case behind {@link MACHINE_DIGEST_CONTEXT}, never the id. A computer's id does not follow its host name, so an owner of another boot with this host name is an earlier boot of this computer only where both name this digest ({@link isSameMachine}), an owner that names another digest is never probed here, as another computer's or, under this boot's id, another space's of this one ({@link isOfAnotherMachine}), and an owner of this host name whose boot no id names on both sides is this computer's only where both name this digest ({@link placeStateOf}): another computer may have the same host name, and the first pid namespace of Linux has one number on every machine. Called by {@link ownerHere}. @returns The digest, 64 hexadecimal digits; undefined where the id cannot be read, and on any other system. @example await machineHere(SYSTEM_HERE) // => '4c0f…' (64 digits) */
async function machineHere(system) {
  const id = Object.hasOwn(MACHINE_ID_QUERIES, system.platform) ? await MACHINE_ID_QUERIES[system.platform](system) : undefined;
  return id === undefined ? undefined : digest(MACHINE_DIGEST_CONTEXT + id.toLowerCase());
}

/** The form of the host name an owner records ({@link ownerHostOf}): letters, digits, dots, hyphens and underscores, from a letter or a digit on, at most 253 characters, as a machine's name is in DNS. A refusal names it and the learner passes it back on a command line (`--gone-host`), so no other text may stand in it. Read by {@link ownerHostOf} and {@link isOwnerForm}. */
const OWNER_HOST_FORM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
/** The form of the space of process ids an owner records ({@link processSpaceHere}): `linux@` and the number of a pid namespace, or none where it cannot be read, or the name of another platform. A refusal names it and the learner passes it back (`--gone-space`). Read by {@link isOwnerForm}. */
const OWNER_SPACE_FORM = /^(?:linux@\d{0,20}|[a-z0-9]{1,16})$/;
/** How many characters of a host name outside {@link OWNER_HOST_FORM} its stand-in keeps, and how many hexadecimal digits of the name's SHA-256 follow them. Read by {@link ownerHostOf}. */
const OWNER_HOST_KEPT_CHARACTERS = 64, OWNER_HOST_DIGEST_DIGITS = 12;

/** The host name an owner records for this machine: its name where it is in {@link OWNER_HOST_FORM}, and otherwise a stand-in of that form, made from the name alone, so every process of this machine records the same one. A computer's name may hold a space, an apostrophe or letters of another script, which a recovery refuses in a record. Called by {@link ownerHere}. @param name - The machine's host name, as `node:os` gives it. @returns The name, or `host-`, the name with each run of other characters as `_`, a hyphen and the start of the name's SHA-256. @example ownerHostOf("Ryota's PC") // => 'host-Ryota_s_PC-aabcbfb3906e' */
const ownerHostOf = name => OWNER_HOST_FORM.test(name) ? name
  : 'host-' + name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, OWNER_HOST_KEPT_CHARACTERS) + '-' + digest(name).slice(0, OWNER_HOST_DIGEST_DIGITS);

/** The read of {@link ownerHere}, once per process and system. */
const ownerReadings = new WeakMap();

/** What a journal, a recovery claim or a publish lock of this process records of its owner beside the process id, so a later recovery tells whether that owner can still be at work: the machine's host name in the form a recovery accepts ({@link ownerHostOf}), the space of process ids ({@link processSpaceHere}), the boot ({@link bootHere}), the process's start ({@link processStartOf}) and, where it can be read, the digest of the computer's id ({@link machineHere}), each as `system` tells it ({@link SYSTEM_HERE}). Read once per process and system: {@link publishWiki} and {@link recoverWikiPublication} start the read first, without waiting for it, so its queries run beside their other steps; {@link takePublishLock}, {@link publishJournalOf}, {@link claimRecovery} and {@link manifestJournalOf} wait for it before a lock, a journal or a claim is written, and {@link requireExited} before it judges an owner. @returns The owner, without the process id. @example await ownerHere(SYSTEM_HERE) // => { host: 'workstation', space: 'linux@4026531836', boot: { id: '0c1d…' }, start: 'linux:16362446', machine: '4c0f…' } */
function ownerHere(system) {
  if (!ownerReadings.has(system)) {
    // The space, the boot, the start and the computer's id are read side by side: on macOS and Windows each may start a program.
    const reading = Promise.all([processSpaceHere(system), bootHere(system), processStartOf(process.pid, system, undefined), machineHere(system)])
      .then(([space, boot, start, machine]) => ({ host: ownerHostOf(hostname()), space, boot, start, machine }));
    // A step refused before it waits for the read must not end the process with an unhandled rejection; a step that waits still gets the failure.
    reading.catch(() => undefined);
    ownerReadings.set(system, reading);
  }
  return ownerReadings.get(system);
}

/** Whether a recorded boot is in the form {@link bootHere} gives: a boot id, a boot time, both, or neither where a sandbox kept them from the publisher. Called by {@link isOwnerForm}. @example isBootForm({ atMs: 1790000000000 }) // => true, isBootForm({}) // => true, and isBootForm({ id: 42 }) // => false */
const isBootForm = boot => boot !== null && typeof boot === 'object' && isAbsentOr(boot.id, /(?:)/) && (boot.atMs === undefined || Number.isFinite(boot.atMs));

/** Whether a value is a text of a form. Called by {@link isOwnerForm}. @example isTextOf('ab', /^a/) // => true */
const isTextOf = (value, form) => typeof value === 'string' && form.test(value);
/** Whether a field a record may leave out is absent or in its form. Called by {@link isOwnerForm}. @example isAbsentOr(undefined, /^a/) // => true */
const isAbsentOr = (value, form) => value === undefined || isTextOf(value, form);
/** Whether a recorded owner is in the form {@link ownerHere} writes: a host name of {@link OWNER_HOST_FORM} and a space of {@link OWNER_SPACE_FORM}, which a refusal may name, a boot ({@link isBootForm}), if any, a start and, if any, the digest of the computer's id ({@link machineHere}), 64 hexadecimal digits and nothing else. Called by {@link requireOwnerForm}. @example isOwnerForm({ host: 'workstation', space: 'linux@4026531836', boot: { id: 'boot-1' } }) // => true */
const isOwnerForm = owner => owner !== null && typeof owner === 'object' && isTextOf(owner.host, OWNER_HOST_FORM) && isTextOf(owner.space, OWNER_SPACE_FORM) &&
  isBootForm(owner.boot) && isAbsentOr(owner.start, /(?:)/) && isAbsentOr(owner.machine, HASH);

/** Whether no process has an id here, probed with signal 0: `ESRCH` alone says so; a process of another user that runs answers `EPERM`, which says it exists. Called by {@link ownerStateOf} and {@link processStateOf}. @example isProcessIdFree(process.pid) // => false */
function isProcessIdFree(pid) {
  try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
}

/** Judges the owner a journal or a recovery claim records: `gone` when it cannot be at work any more, `running` while it may run here, `elsewhere` when it ran on another machine, in another space of process ids or in a Linux space that names no pid namespace ({@link namesItsSpace}), which no probe here reaches. A record of an earlier version (0.2.30.0 and before) names its process id alone and is judged by that id here, as then. A record with its owner: one of another host name is of another machine, unless both name one boot id, and so is one that names another digest of the computer's id than this recovery, whatever its boot ({@link isOfAnotherMachine}); another boot, by its boot id, or, where neither names one and the record has no start, by a boot time that lies apart by more than {@link BOOT_TIME_TOLERANCE_MS}, is an earlier boot of this machine, which ended every process of it, only where both name one digest of the computer's id ({@link isSameMachine}), and otherwise of another machine with this host name; one of this host name without a boot id on both sides is of this machine only where both name one digest of the computer's id, and otherwise of another machine with this host name too; a process id no process has is gone; a process id another process has now, which began at another time than the recorded start, is gone too. Called by {@link requireExited}, with the owner `system` tells of this process ({@link ownerHere}). @example await ownerStateOf({ pid: 4242, owner: { host: 'workstation', space: 'linux@4026531836', boot: { id: 'boot-1' }, machine: '4c0f…' } }, { host: 'workstation', space: 'linux@4026531836', boot: { id: 'boot-2' }, machine: '4c0f…' }, SYSTEM_HERE) // => 'gone' */
async function ownerStateOf({ pid, owner }, here, system) {
  if (owner === undefined) return isProcessIdFree(pid) ? 'gone' : 'running';
  return placeStateOf(owner, here) ?? processStateOf(pid, owner, system);
}

/** The state of an owner of this space under no boot id that differs. Called by {@link placeStateOf}. */
function placeStateInOneSpace(owner, here, hasBootIds, isProvenMachine) {
  // Without a boot id on both sides, only one digest of the computer's id on both tells this computer from another one with this host name.
  if (!hasBootIds && !isProvenMachine) return 'elsewhere';
  // A boot time apart is another boot as well, an earlier one of this machine by the digest just compared.
  return isOfEarlierBootTime(owner, here, hasBootIds) ? 'gone' : undefined;
}
/** Whether an owner ran on another computer: under another host name and another boot, or with another digest of the computer's id, whatever its boot, where no process id can be probed here. Called by {@link placeStateOf}. */
const isOnAnotherComputer = (owner, here) => (owner.host !== here.host && !isOfThisBoot(owner, here)) || isOfAnotherMachine(owner, here);
/** Judges a recorded owner by where it ran, before its process id is probed: `elsewhere` for another machine (another host name, unless both name one boot id, {@link isOfThisBoot}, or another digest of the computer's id where both name one, {@link isOfAnotherMachine}), another space of process ids or a space that names none ({@link namesItsSpace}); another boot ({@link isOfEarlierBootTime} where neither names a boot id) is `gone`, an earlier boot of this machine, only where both name one digest of the computer's id ({@link isSameMachine}), and `elsewhere` otherwise: another computer may have this host name, and the first pid namespace of Linux has one number on every machine. Without a boot id on both sides (on Windows, which names its boots by no id, and on a Mac whose boot session could not be read) no boot tells another computer with this host name from this one, so such an owner is this machine's only where both name one digest of the computer's id, and `elsewhere` where one names none: a publisher that could not read the id (a failed `reg.exe` or `ioreg`, a Linux system without `/etc/machine-id`) records none, and a recovery that cannot read it has none to compare, while the process id would be probed here. The digest is compared before any boot, for the same reason. Called by {@link ownerStateOf}. @returns The state; undefined when the owner ran on this computer, under this boot, in this space, and its process id decides ({@link processStateOf}). @example placeStateOf({ host: 'workstation', space: 'linux@1', boot: { id: 'boot-1' } }, { host: 'workstation', space: 'linux@1', boot: { id: 'boot-2' }, machine: '4c0f…' }) // => 'elsewhere' */
function placeStateOf(owner, here) {
  const hasBootIds = [owner, here].every(({ boot }) => boot.id !== undefined), isProvenMachine = isSameMachine(owner, here);
  // A machine is known by its host name, or, under another one, by its exact boot.
  if (isOnAnotherComputer(owner, here)) return 'elsewhere';
  // Another boot id is an earlier boot of this machine only by the digest of its id, whatever space ran under it: a pid namespace gets another number after a restart.
  if (hasBootIds && owner.boot.id !== here.boot.id) return isProvenMachine ? 'gone' : 'elsewhere';
  // A space that names no pid namespace may be any space of this machine, also where this recovery's names none either.
  if (owner.space !== here.space || !namesItsSpace(owner.space)) return 'elsewhere';
  return placeStateInOneSpace(owner, here, hasBootIds, isProvenMachine);
}

/** Whether a recorded owner and this recovery name one boot by its id ({@link bootHere}): both name one, and it is the same, so both ran under one kernel of this computer, whatever their host names, spaces and computer's ids (a second WSL distribution, or a container, keeps an `/etc/machine-id` of its own). Called by {@link placeStateOf} and {@link elsewhereRefusalOf}. @example isOfThisBoot({ boot: { id: 'boot-1' } }, { boot: { id: 'boot-1' } }) // => true, and isOfThisBoot({ boot: { atMs: 0 } }, { boot: { atMs: 0 } }) // => false */
const isOfThisBoot = (owner, here) => owner.boot.id !== undefined && owner.boot.id === here.boot.id;

/** Whether a recorded owner and this recovery name one computer by the digest of its id ({@link machineHere}): both name one, and it is the same. A host name does not tell two computers apart, and a boot id or a boot time that differs is as much another computer's as an earlier boot's. Called by {@link placeStateOf}. @example isSameMachine({ machine: '4c0f…' }, { machine: '4c0f…' }) // => true, and isSameMachine({}, { machine: '4c0f…' }) // => false */
const isSameMachine = (owner, here) => owner.machine !== undefined && owner.machine === here.machine;

/** Whether a recorded owner and this recovery name two computers by the digests of their ids ({@link machineHere}): both name one, and they differ. A record that names none (its publisher could not read the id) or a recovery that cannot read its own is not proved another computer's by it. Called by {@link placeStateOf}, before any boot is compared, and by {@link elsewhereRefusalOf}, whose refusal names the other computer then, unless both name one boot id. @example isOfAnotherMachine({ machine: '0f1e…' }, { machine: '4c0f…' }) // => true, and isOfAnotherMachine({}, { machine: '4c0f…' }) // => false */
const isOfAnotherMachine = (owner, here) => owner.machine !== undefined && here.machine !== undefined && owner.machine !== here.machine;

/** Whether a recorded owner ran under another boot than this recovery: by the boot ids where both name one, else by the boot times of a record without a start ({@link isOfEarlierBootTime}). Called by {@link elsewhereRefusalOf} for an owner judged `elsewhere`, whose refusal says then that another computer may have this host name. @example isOfAnotherBoot({ boot: { id: 'boot-1' } }, { boot: { id: 'boot-2' } }) // => true */
const isOfAnotherBoot = (owner, here) => owner.boot.id !== undefined && here.boot.id !== undefined ? owner.boot.id !== here.boot.id : isOfEarlierBootTime(owner, here, false);

/** Whether a recorded owner without a start ran under another boot by the boot times alone, which lie apart by more than {@link BOOT_TIME_TOLERANCE_MS}: a boot time decides only for a record without a start, since a correction of the clock moves it and a start decides better, and only where neither side names a boot id; that boot is an earlier one of this machine only by the digest of the computer's id ({@link placeStateOf}). Called by {@link placeStateOf} and {@link isOfAnotherBoot}. @example isOfEarlierBootTime({ boot: { atMs: 0 } }, { boot: { atMs: 3600000 } }, false) // => true */
const isOfEarlierBootTime = (owner, here, hasBootIds) => owner.start === undefined && !hasBootIds && Number.isFinite(owner.boot.atMs) && Number.isFinite(here.boot.atMs) &&
  Math.abs(owner.boot.atMs - here.boot.atMs) > BOOT_TIME_TOLERANCE_MS;

/** Judges a recorded owner of this boot and space by its process id: `gone` when no process has the id, or when the process that has it now began at another time than the recorded start, as `system` tells it ({@link processStartOf}); `running` otherwise, also when the start cannot be read. Called by {@link ownerStateOf}. @example await processStateOf(process.pid, { start: 'linux:1' }, SYSTEM_HERE) // => 'gone' */
async function processStateOf(pid, owner, system) {
  if (isProcessIdFree(pid)) return 'gone';
  const liveStart = owner.start === undefined ? undefined : await processStartOf(pid, system, owner.start);
  return liveStart !== undefined && liveStart !== owner.start ? 'gone' : 'running';
}

/** Whether an owner whose place the learner named gone may still run here: it ran on this host name and in this space of process ids, which names a pid namespace, under no other boot and on no other computer than this recovery's, and a live process has its process id and its start ({@link processStateOf}). The place of such an owner is judged `elsewhere` where no boot id is compared and no equal digest of the computer's id is named (as where reg.exe is blocked), because another computer may have the same host name; the pair the refusal names for this computer's own place must still not end a publish that runs here. An owner of another boot or computer cannot be a process here, so it is not probed. Called by {@link requireExited}. @param pid - The recorded process id. @param owner - The recorded owner, in the form {@link ownerHere} writes; undefined for a record of an earlier version, which {@link ownerStateOf} judges by its process id alone. @param here - This recovery's owner ({@link ownerHere}). @param system - The system the start of a live process is read from. @returns True while a live process has the id and the start, or its start cannot be read. @example await isLiveOwnerHere(process.pid, { host: 'devbox', space: 'linux@1', boot: {} }, { host: 'devbox', space: 'linux@1', boot: {} }, SYSTEM_HERE) // => true */
async function isLiveOwnerHere(pid, owner, here, system) {
  if (owner === undefined || owner.host !== here.host || owner.space !== here.space || !namesItsSpace(owner.space)) return false;
  if (isOfAnotherMachine(owner, here) || isOfAnotherBoot(owner, here)) return false;
  return await processStateOf(pid, owner, system) === 'running';
}

/** Refuses recovery while a recorded publisher or recovery process may still own the operation ({@link ownerStateOf}), or when it ran where this recovery cannot look at it, unless the learner confirmed that place gone ({@link isOwnerAt}). Called by {@link resumeJournal} for a journal, by {@link endStoppedLock} for a publish lock, by {@link claimRecovery} for an earlier claim and by {@link isOrphanStopped} for the writer a file beside a record names. @param recorded - The parsed journal or claim, with its `pid` and, from this version on, its `owner`. @param ownerJudgement - The `system` this recovery runs on ({@link SYSTEM_HERE}) and the `goneOwners`, the places the learner named with `--gone-host` and `--gone-space`, one pair for each (none when absent): an owner judged `elsewhere` at one of those host names and spaces counts as gone, unless it ran on this host name and space and a live process has its process id and start ({@link isLiveOwnerHere}); one judged `running` never does. @throws The refusal of an invalid owner, of one that may still run, and of one judged `elsewhere`, worded by why this recovery cannot look at it ({@link elsewhereRefusalOf}). @example await requireExited({ pid: 1 }, { system: SYSTEM_HERE }) // throws: The prior Wiki publisher process 1 may still be running; inspect it before recovery. */
async function requireExited(recorded, { system, goneOwners = [] }) {
  requireOwnerForm(recorded);
  const { pid, owner } = recorded, here = await ownerHere(system);
  const state = await ownerStateOf({ pid, owner }, here, system);
  const isConfirmedGone = state === 'elsewhere' && isOwnerAt(owner, goneOwners);
  // An owner in a place the learner confirmed gone counts as gone, unless it ran on this computer and its process id and start live here now: the options never end an owner that may still run here.
  if (state === 'gone' || isConfirmedGone && !(await isLiveOwnerHere(pid, owner, here, system))) return;
  // Where the learner named places already, the place of this owner is one more pair beside them: a stopped recovery may have run in a second place that cannot come back.
  const wayOut = goneOwners.length === 0 ? '--gone-host and --gone-space set to that host name and space' : 'one more --gone-host and --gone-space pair set to that host name and space, keeping the pairs already named';
  if (state === 'elsewhere' && !isConfirmedGone) throw new Error(elsewhereRefusalOf(pid, owner, here, wayOut));
  throw new Error('The prior Wiki publisher process ' + pid + ' may still be running; inspect it before recovery.');
}

/** Why a recovery cannot look at an owner judged `elsewhere`. Called by {@link elsewhereRefusalOf}. */
function elsewhereReasonOf(owner, here) {
  // No recovery anywhere can look at a process of a space that names no pid namespace, so the learner's confirmation is the only way out.
  if (!namesItsSpace(owner.space)) return 'unread space';
  if (owner.host !== here.host) return 'another place';
  const isOtherMachine = isOfAnotherMachine(owner, here);
  // An owner of this host name whose computer's id has another digest ran on another computer, or on this one before its id changed; under this boot's id it ran in another space of this computer, which the place's sentence names.
  if (isOtherMachine && !isOfThisBoot(owner, here)) return 'another machine';
  // An owner of this host name under another boot that the digest of the computer's id does not prove this machine's may be this computer before a restart or another computer of that name.
  if (isOfAnotherBoot(owner, here)) return 'another boot';
  // An owner of this host name and space without a boot id on both sides is this computer's only by one digest of the computer's id on both, which one side does not name.
  return owner.space === here.space && !isOtherMachine ? 'unproven machine' : 'another place';
}
/** The refusal of an owner judged `elsewhere` ({@link placeStateOf}) that the learner did not confirm gone, by why this recovery cannot look at it, each with the way out for a place that cannot come back: a space that names no pid namespace, which no recovery can look at, so that pair is the only way out; this host name with another digest of the computer's id ({@link isOfAnotherMachine}), another computer's, or this one's before its id changed, unless both name one boot id ({@link isOfThisBoot}): one kernel of this computer runs both, in another space (a second WSL distribution, or a container, that keeps an id of its own), which the place's sentence names; this host name under another boot that the digest does not prove this computer's ({@link isOfAnotherBoot}); this host name and space without a boot id on both sides, where one side names no digest; and otherwise another host name or space, a place of its own. Called by {@link requireExited}. @param wayOut - The options set to the owner's place, as the refusal names them. @returns The refusal's sentence. @example elsewhereRefusalOf(4242, { host: 'devbox', space: 'linux@1', boot: { id: 'boot-1' } }, { host: 'devbox', space: 'linux@2', boot: { id: 'boot-1' } }, '--gone-host and --gone-space set to that host name and space') // => 'The prior Wiki publisher process 4242 ran on "devbox" (linux@1), where this recovery cannot look at it. …' */
function elsewhereRefusalOf(pid, owner, here, wayOut) {
  const why = {
    'unread space': ', a space of process ids whose pid namespace it could not read, where no recovery can look at it. Run --recover here with ' + wayOut + ', only after the learner confirms that no publisher runs there.',
    'another machine': ' on another computer with the same host name: the digest of the computer’s id it records is not this computer’s. If that computer may be publishing this Wiki, run --recover there after it exits. If it cannot come back, or it was this computer before its id changed (a reinstall gives a new one), run --recover here with ' + wayOut + ', only after the learner confirms that no publisher runs there.',
    'another boot': ' under another boot, which this recovery cannot prove was this computer before a restart: another computer may have the same host name. If another computer with this host name may be publishing this Wiki, run --recover there after it exits. Otherwise, or if that computer cannot come back, run --recover here with ' + wayOut + ', only after the learner confirms that no publisher runs there.',
    'unproven machine': ', which this recovery cannot prove was this computer: ' + (owner.machine === undefined ? 'its record names no digest of the computer’s id' : 'this recovery cannot read this computer’s id') + ', and another computer may have the same host name. If a publish of this Wiki may still run on this computer, wait until it exits; if another computer with this host name may be publishing it, run --recover there after it exits. Otherwise, or if that computer cannot come back, run --recover here with ' + wayOut + ', only after the learner confirms that no publisher runs there.',
    'another place': ', where this recovery cannot look at it. Run --recover there after it exits. If that place cannot come back (a rebuilt container, a machine that is gone), run --recover here with ' + wayOut + ', only after the learner confirms that no publisher runs there.',
  };
  return 'The prior Wiki publisher process ' + pid + ' ran on ' + placeOf(owner) + why[elsewhereReasonOf(owner, here)];
}

/** Refuses a journal or a recovery claim whose process id or owner is not in the form this publisher writes ({@link isOwnerForm}), before any refusal names its owner: a journal or a claim a cloned repository carries may name any text as its host name and space, which the agent would read and pass back on a command line. Called by {@link requireExited}, {@link requireGoneOwnersOf} and {@link claimOwnersOf}. @param recorded - The parsed journal or claim. @throws The refusal of an invalid owner. @example requireOwnerForm({ pid: 4242, owner: { host: 'devbox$(touch owned)', space: 'linux@1', boot: { id: 'boot-1' } } }) // throws: The Wiki recovery owner is invalid. */
function requireOwnerForm(recorded) {
  const { pid, owner } = recorded ?? {};
  if (!Number.isSafeInteger(pid) || pid < 1 || owner !== undefined && !isOwnerForm(owner)) throw new Error('The Wiki recovery owner is invalid.');
}

/** The host name and the space of process ids of an owner, as a refusal names them. Called by {@link elsewhereRefusalOf} and {@link goneOwnerRefusalOf}. @example placeOf({ host: 'devbox', space: 'linux@4026531836' }) // => '"devbox" (linux@4026531836)' */
const placeOf = owner => JSON.stringify(owner.host) + ' (' + owner.space + ')';

/** Whether a recorded owner ran at one of the places, each a host name and a space of process ids, that the learner confirmed gone (`--gone-host`, `--gone-space`, one pair for each place). Called by {@link requireExited}, {@link requireGoneOwnersOf} and {@link requireOrphanWritersAt}. @param owner - The owner a journal or a claim records; undefined for a record of an earlier version, which names none and is at no place. @param goneOwners - The places, each `{ host, space }`. @example isOwnerAt({ host: 'devbox', space: 'linux@1', boot: { id: 'boot-1' } }, [{ host: 'devbox', space: 'linux@1' }]) // => true */
const isOwnerAt = (owner, goneOwners) => owner !== undefined && goneOwners.some(place => owner.host === place.host && owner.space === place.space);

/** The refusal of a `--gone-host` and `--gone-space` pair that names no owner's place: another host name or space than those the journal's or the publish lock's owner and the stopped recovery claims of its chain record, or no journal or lock with an owner at all, nor, where neither stands, a writer that a file a stopped run left beside them names ({@link requireOrphanWritersAt}); it names the record that stands. Called by {@link requireGoneOwnersOf}, {@link requireOrphanWritersAt} and {@link endUnwrittenRecord}. @param goneOwner - The place named that no owner records. @param owner - The journal's owner, held to its form; undefined for a journal of an earlier version, which names none, and where no journal stands. @param recordName - The record the owner is read from, as the refusal names it: the Wiki publication journal, or the Wiki publish lock where no journal stands ({@link endStoppedLock}). @param claimOwners - The owners the stopped recovery claims of the journal's chain record, held to their form ({@link claimOwnersOf}); a place the journal's owner names too is named once. @example goneOwnerRefusalOf({ host: 'devbox', space: 'linux@1' }, undefined, []) // => '--gone-host and --gone-space name "devbox" (linux@1), but no Wiki publication journal with an owner stands. …' */
function goneOwnerRefusalOf(goneOwner, owner, claimOwners, recordName = 'Wiki publication journal') {
  const claimPlaces = [...new Set(claimOwners.map(placeOf))].filter(place => owner === undefined || place !== placeOf(owner));
  // A journal of an earlier version names no owner, while a claim beside it may.
  if (owner === undefined && claimPlaces.length === 0) return '--gone-host and --gone-space name ' + placeOf(goneOwner) + ', but no ' + recordName + ' with an owner stands. Nothing was moved. Run --recover without them.';
  return '--gone-host and --gone-space name ' + placeOf(goneOwner) + ', but the ' + recordName + ' names ' + (owner === undefined ? 'no owner' : placeOf(owner)) +
    (claimPlaces.length === 0 ? '' : ' and its stopped recoveries name ' + claimPlaces.join(', ')) + '. Nothing was moved. Name the host name and the space that the refusal of --recover names, or run --recover without them.';
}

/** Refuses a place the learner confirmed gone (`--gone-host`, `--gone-space`, one pair for each place) unless it is the host name and the space of the owner the journal records or of an owner a stopped recovery claim of its chain records ({@link claimOwnersOf}), before any owner is judged, so the options never end a publish or a recovery they do not name; the journal's owner and the claims' are held to their form first ({@link requireOwnerForm}), so the refusal never names an owner of another form; without the options nothing is read or refused here. Called by {@link resumeJournal} for a journal and by {@link endStoppedLock} for a publish lock. @param record - The parsed journal. @param journal - The journal's path, beside which its claims stand. @param bytes - The journal's bytes, whose digest names its first claim. @param goneOwners - The places, each `{ host, space }`; none when absent. @param recordName - The record, as a refusal names it ({@link goneOwnerRefusalOf}); the journal when absent. @throws The refusal of an invalid owner or claim, of claims that form a cycle, and that of {@link goneOwnerRefusalOf}. @example await requireGoneOwnersOf({ pid: 4242, owner: { host: 'devbox', space: 'linux@1', boot: { id: 'boot-1' } } }, journal, bytes, [{ host: 'devbox', space: 'linux@2' }]) // throws where no claim of 'devbox' (linux@2) stands */
async function requireGoneOwnersOf(record, journal, bytes, goneOwners = [], recordName) {
  if (goneOwners.length === 0) return;
  requireOwnerForm(record);
  const claimOwners = await claimOwnersOf(journal, bytes), owners = [record.owner, ...claimOwners];
  const unnamed = goneOwners.find(place => !owners.some(owner => isOwnerAt(owner, [place])));
  if (unnamed !== undefined) throw new Error(goneOwnerRefusalOf(unnamed, record.owner, claimOwners, recordName));
}

/** The refusal of a recovery claim that is no record the publisher writes: no JSON object, or one without a valid id. Read by {@link stoppedClaimAt}. */
const INVALID_CLAIM_REFUSAL = 'The Wiki recovery claim is invalid; it was preserved.';

/** Reads a stopped recovery claim, the exclusive record of an earlier recovery of a journal ({@link claimRecovery}), which must name the id its successor's claim is named by. Called by {@link claimRecovery}, {@link claimOwnersOf} and {@link claimChainOf}. @param optional - Whether a missing claim is answered with undefined instead of refused. @returns The claim's bytes and its record; no record for a claim without a byte, which an earlier version leaves when it stops between the exclusive create of its claim and the write of it; undefined for a missing claim when `optional`. @throws The refusal of a claim that is no JSON object or has no valid id ({@link INVALID_CLAIM_REFUSAL}), and of one that is no regular file; it is preserved. @example await stoppedClaimAt(journal + '.recovery-' + digest(bytes), true) // => { bytes: <Buffer …>, record: { pid: 4242, owner: { host: 'devbox', … }, id: '11111111-1111-4111-8111-111111111111' } } */
async function stoppedClaimAt(path, optional) {
  const bytes = await regularBytes(path, optional);
  if (bytes === undefined) return undefined;
  // A claim without a byte names no owner and no id, so no claim can follow it ({@link endUnwrittenClaim}).
  if (bytes.length === 0) return { bytes, record: undefined };
  const record = parseRecordOf(bytes, INVALID_CLAIM_REFUSAL);
  if (typeof record.id !== 'string' || !/^[a-f0-9-]{36}$/.test(record.id)) throw new Error(INVALID_CLAIM_REFUSAL);
  return { bytes, record };
}

/** The owners the stopped recovery claims of a journal's chain record, in the chain's order, each held to the form {@link ownerHere} writes ({@link requireOwnerForm}) before a refusal may name it; a claim of an earlier version names none, and one without a byte ends the chain. It only reads, so the places the learner confirmed gone are checked before any owner is judged or a claim is written. Called by {@link requireGoneOwnersOf}. @returns The owners the claims name. @throws The refusals of {@link stoppedClaimAt} and of an invalid owner, and that of claims that form a cycle. @example await claimOwnersOf(journal, bytes) // => [{ host: 'devbox', space: 'linux@1', boot: { id: 'boot-1' }, start: 'linux:42' }] */
async function claimOwnersOf(journal, bytes) {
  const owners = [], visited = new Set();
  // The chain runs from the journal's digest through each claim's id, as {@link claimRecovery} walks it, and ends at the first id no claim is named by.
  for (let parent = digest(bytes); !visited.has(parent);) {
    visited.add(parent);
    const claim = await stoppedClaimAt(journal + '.recovery-' + parent, true);
    // A claim without a byte names no owner, and no claim can be named by an id it never wrote: the chain ends there.
    if (claim === undefined || claim.record === undefined) return owners;
    requireOwnerForm(claim.record);
    if (claim.record.owner !== undefined) owners.push(claim.record.owner);
    parent = claim.record.id;
  }
  throw new Error('The Wiki recovery claims form a cycle; all records were preserved.');
}

/** The refusal of a recovery that found the claim of an earlier recovery at its place and then found it gone: another recovery released it meanwhile. It names the claim by its path alone; nothing was moved, and the agent runs --recover again. Called by {@link claimRecovery}. @example releasedClaimRefusalOf('/repo/.codebook/wiki.publish-journal.json.recovery-3f2a…') // => 'Another recovery of this Wiki released its recovery claim /repo/.codebook/wiki.publish-journal.json.recovery-3f2a… while this one read it, so nothing was moved. Run --recover again once no other recovery runs.' */
const releasedClaimRefusalOf = path => 'Another recovery of this Wiki released its recovery claim ' + path + ' while this one read it, so nothing was moved. Run --recover again once no other recovery runs.';

/** Claims stopped recovery attempts of a journal, or of a publish lock ({@link endStoppedLock}), through append-only exclusive records beside it, without unlinking another contender's lock; each claim names its owner as the `system` of `ownerJudgement` tells it ({@link ownerHere}), and an earlier claim ({@link stoppedClaimAt}) is judged by it and by the places the learner confirmed gone ({@link requireExited}); an earlier claim without a byte is ended ({@link endUnwrittenClaim}) and its place claimed. @example await claimRecovery(journal, journalBytes, { system: SYSTEM_HERE }) */
async function claimRecovery(journal, bytes, ownerJudgement) {
  // Journal hash -> exclusive owner -> stopped owner ID -> exclusive successor; a live owner stops traversal.
  const claims = [];
  let parent = digest(bytes);
  for (const visited = new Set([parent]); ;) {
    const path = journal + '.recovery-' + parent, id = randomUUID(), claimBytes = JSON.stringify({ pid: process.pid, owner: await ownerHere(ownerJudgement.system), id });
    try { await writeWholeRecord(path, claimBytes, id); claims.push({ path, bytes: claimBytes }); return claims; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const previous = await stoppedClaimAt(path, false).catch(cause => { throw isMissing(cause) ? new Error(releasedClaimRefusalOf(path), { cause }) : cause; });
    // A claim without a byte has no successor: once it is ended, this recovery claims its place.
    if (previous.record === undefined) { await endUnwrittenClaim(path); continue; }
    await requireExited(previous.record, ownerJudgement);
    claims.push({ path, bytes: previous.bytes });
    parent = previous.record.id;
    if (visited.has(parent)) throw new Error('The Wiki recovery claims form a cycle; all records were preserved.');
    visited.add(parent);
  }
}

/** The refusal of a recovery claim without a byte changed within {@link UNWRITTEN_RECORD_GRACE_MS}, whose recovery may be writing it now. Read by {@link endUnwrittenClaim}. */
const UNWRITTEN_CLAIM_REFUSAL = 'The Wiki recovery claim is empty, and the recovery that created it may be writing it now. Nothing was moved. Run --recover again once that process exits.';

/** Ends a recovery claim without a byte, which an earlier version leaves when it stops between the exclusive create of its claim and the write of it: that version wrote the claim in one call and began its recovery only once the call returned, so such a recovery moved and wrote nothing, and no claim can follow it, as a successor is named by the id it never wrote. It is removed once it has stood unchanged for {@link UNWRITTEN_RECORD_GRACE_MS} ({@link hasStoodUnwritten}), and its place is claimed again by the recovery that ends it; without that, the recovery stays refused for it while the skill forbids deleting a record. Called by {@link claimRecovery}. @throws The refusal of a claim changed within the grace ({@link UNWRITTEN_CLAIM_REFUSAL}), that of a claim whose age cannot be judged ({@link unreadClockRefusalOf}), and that of a claim that got bytes meanwhile ({@link removeOwnedRecord}); the claim is kept then. @example await endUnwrittenClaim('/repo/.codebook/wiki.publish-journal.json.recovery-3f2a…') */
async function endUnwrittenClaim(path) {
  if (!(await hasStoodUnwritten(path, 'Wiki recovery claim'))) throw new Error(UNWRITTEN_CLAIM_REFUSAL);
  await removeOwnedRecord(path, Buffer.alloc(0));
}

/** The files of a legacy Wiki as its adoption's candidate recorded them, unless one changed since. Called by {@link recoveryState}. @throws For a candidate that holds no such record, one whose list is not whole, or a changed file. */
async function legacyBaselineOf(prepared, output, root) {
  const { baseline } = prepared;
  if (prepared.output !== output || !baseline?.legacy) throw new Error('This stage does not retain an inspected legacy Wiki baseline.');
  const bytes = Buffer.from(baseline.manifestText), parsed = parseManifest(bytes, root), files = await listFiles(output);
  if (Object.keys(baseline.ownedFiles).length !== parsed.owned.size) throw new Error('The legacy recovery inventory is incomplete.');
  for (const path of parsed.owned) {
    if (digest(await regularBytes(join(output, path))) !== baseline.ownedFiles[path]) throw new Error('A legacy Wiki file changed after preparation: ' + path);
  }
  return { ...parsed, bytes, files };
}
/** Uses a prepared adoption snapshot only when old output has no published receipt; recovery never bypasses a present record. @example await recoveryState('/repo', '/wiki', '/wiki.stage') */
async function recoveryState(root, output, stageDirectory) {
  if (stageDirectory === undefined || await regularBytes(join(output, RECEIPT), true)) return inspectOutput(output, root, { allowManifestDrift: true });
  const { stage } = await locations(root, output, stageDirectory), { bytes, files, ...parsed } = await legacyBaselineOf(readCandidateReceipt(await regularBytes(join(stage, RECEIPT)), root), output, root);
  return { ...parsed, bytes, actual: await regularBytes(join(output, MANIFEST), true), files, legacyRecovery: true };
}

/** Removes the staging file of a metadata recovery from the Wiki folder while it holds the retained manifest, the bytes the recovery wrote into it ({@link writeStagingManifest}): a file of other bytes may be the learner's, or a write a stop cut short, and stays. Without it the file is left in the Wiki folder where no manifest lists it, and the next publish carries it over as a file of the learner's. Called by {@link endSupersededRestore} and {@link restoreManifest}. @param record - The recovery's journal record. @param requireHeld - The hold of the output's path and folder, checked just before the removal. @example await removeStagingManifest(record, requireHeld) */
async function removeStagingManifest(record, requireHeld) {
  const temporary = await regularBytes(record.temporaryManifest, true).catch(() => undefined);
  if (temporary !== undefined && digest(temporary) === record.manifestSha256) { await requireHeld(); await unlink(record.temporaryManifest); }
}

/** Ends a resumed metadata recovery whose edited manifest the learner changed again after its process stopped: the staging file it wrote in the Wiki folder is removed while it holds the retained manifest ({@link removeStagingManifest}), so no file of the recovery's is left there for the next publish to carry over as the learner's, and the edit it kept beside the Wiki stays. The refusal it answers is marked, so {@link runRecovery} removes the journal and {@link recoverAt} recovers again from the manifest as it is now. Called by {@link requireRecordedEdit}. @returns The marked refusal, to be thrown. @example throw await endSupersededRestore(record, requireHeld) */
async function endSupersededRestore(record, requireHeld) {
  await removeStagingManifest(record, requireHeld);
  return Object.assign(new Error('The altered Wiki manifest changed again after an interrupted recovery; that recovery was ended.'), { isSupersededRestore: true });
}

/** Restores only receipt-verified metadata, retaining altered bytes before the atomic rename; each write goes through `writeHeld`, and the rename waits for `requireHeld` ({@link restoreManifestHeld}). The folder of the kept copy and the Wiki folder are synced ({@link syncFolder}) before the rename, and the Wiki folder again after it, so the journal that the caller removes next never outlives the names it guards. A recovery resumed after its process stopped (`isResumed`) whose edited manifest changed again since is ended ({@link endSupersededRestore}); one that runs from its start refuses such a change, which happened while it ran. @example await restoreManifest(record, paths, writeHeld, requireHeld, false) */
async function restoreManifest(record, paths, writeHeld, requireHeld, isResumed) {
  const { root, output } = paths;
  let state = await recoveryState(root, output, record.sourceStage);
  if (!holdsRetainedGeneration(state, record)) throw new Error('The retained Wiki generation changed; recovery was stopped.');
  // A manifest that is the retained one needs no restore. The rename of an earlier run may stand only in the cache: its folder is on the disk before this run's journal goes. The staging file a stopped run of this recovery left goes first, while it holds the retained manifest.
  if (state.actual && digest(state.actual) === record.manifestSha256) {
    await removeStagingManifest(record, requireHeld);
    await syncFolder(output);
    return;
  }
  await requireRecordedEdit(state, record, requireHeld, isResumed);
  await keepEditedManifest(state, record, writeHeld);
  await writeStagingManifest(state, record, writeHeld);
  // The names of the kept copy (beside the Wiki folder) and of the staging file (in it) are on the disk before the rename that replaces the edit: a power cut must not keep the rename and lose the copy's name.
  await syncFolder(dirname(record.modifiedManifestBackup));
  await syncFolder(output);
  state = await recoveryState(root, output, record.sourceStage);
  if (!holdsRetainedGeneration(state, record) || actualDigestOf(state) !== record.modifiedManifestSha256)
    throw new Error('The Wiki changed before metadata recovery; all files were preserved.');
  await requireHeld();
  await renameRetried(record.temporaryManifest, join(output, MANIFEST));
  // The rename is on the disk before the journal that guards it goes.
  await syncFolder(output);
}

/** Whether a recovery state still holds the generation a metadata recovery journal retains: a record, or a legacy adoption, whose manifest has the journal's SHA-256 digest. Called by {@link restoreManifest} before and after its writes. @example holdsRetainedGeneration(state, record) // => true while the Wiki's record is the one recovered */
const holdsRetainedGeneration = (state, record) => Boolean(state) && Boolean(state.receipt || state.legacyRecovery) && digest(state.bytes) === record.manifestSha256;

/** The SHA-256 digest of the manifest that stands in the Wiki folder in a recovery state, or null for none. Called by {@link restoreManifest} and {@link requireRecordedEdit}. @example actualDigestOf({ actual: undefined }) // => null */
const actualDigestOf = state => state.actual ? digest(state.actual) : null;

/** Refuses a metadata recovery whose edited manifest is no longer the one its journal recorded. An edit after the stopped recovery's process ended is the learner's latest; it is kept by a new recovery, not refused for good ({@link endSupersededRestore}); one while this recovery runs is refused. Called by {@link restoreManifest}. @throws The marked refusal of a superseded recovery, or the refusal of a change during recovery. @example await requireRecordedEdit(state, record, requireHeld, false) */
async function requireRecordedEdit(state, record, requireHeld, isResumed) {
  if (actualDigestOf(state) === record.modifiedManifestSha256) return;
  if (isResumed) throw await endSupersededRestore(record, requireHeld);
  throw new Error('The altered Wiki manifest changed during recovery; it was preserved.');
}

/** Keeps the edited manifest beside the Wiki before the generated one takes its place: a copy kept by an earlier run of this recovery must hold the same bytes, and none is written again then. Called by {@link restoreManifest}. @throws The refusal of a kept copy that differs. @example await keepEditedManifest(state, record, writeHeld) */
async function keepEditedManifest(state, record, writeHeld) {
  if (!state.actual) return;
  const retained = await regularBytes(record.modifiedManifestBackup, true);
  if (retained && !retained.equals(state.actual)) throw new Error('The retained edited manifest conflicts with recovery; it was preserved.');
  if (!retained) await writeHeld(record.modifiedManifestBackup, state.actual);
}

/** Writes the staging file of the retained manifest in the Wiki folder, which the rename then puts in the manifest's place; a staging file an earlier run of this recovery wrote must hold the retained manifest whole, and none is written again then. Called by {@link restoreManifest}. @throws The refusal of an incomplete staging file. @example await writeStagingManifest(state, record, writeHeld) */
async function writeStagingManifest(state, record, writeHeld) {
  const temporary = await regularBytes(record.temporaryManifest, true);
  if (temporary && digest(temporary) !== record.manifestSha256) throw new Error('The recovery staging file is incomplete; inspect it without overwriting it.');
  if (!temporary) await writeHeld(record.temporaryManifest, state.bytes);
}

/** Restores an edited manifest ({@link restoreManifest}) only while the output's path and the Wiki folder hold: each write is held before and after it and the rename before it, by the path ({@link holdOfPath}) and the Wiki folder itself ({@link folderLookOf}), and a refused hold removes what this recovery wrote that is still its own ({@link removeWritten}). Called by {@link recoverManifestJournal}, with whether the journal is one a stopped recovery left (`isResumed`). @example await restoreManifestHeld(record, paths, requirePathHeld, false) */
async function restoreManifestHeld(record, paths, requirePathHeld, isResumed) {
  const isOutputWhereItWas = await folderLookOf(paths.output), written = [];
  const requireHeld = async () => {
    await requirePathHeld();
    if (!(await isOutputWhereItWas(paths.output))) throw holdRefusalOf(outputRefusalOf(paths.output));
  };
  // The hold is taken before and after each write, so a swap during the write is seen before anything else is read or moved.
  const writeHeld = async (path, bytes) => { await requireHeld(); written.push(await writeOwnFile(path, bytes)); await requireHeld(); };
  try { await restoreManifest(record, paths, writeHeld, requireHeld, isResumed); }
  catch (error) { if (error.isHoldRefusal) await removeWritten(written, []); throw error; }
}

/** Recovers stopped swaps or manifest-only drift; altered metadata and manual files remain available. A stopped publish is recovered whatever the published manifest holds now, since the retained manifest of the Wiki's record decides; a manifest edited meanwhile is restored by the next recovery. A stopped metadata recovery whose edited manifest changed again since is ended and recovered once more from the manifest as it is now, so each edit is kept beside the Wiki. A journal without a byte, which names no step, is ended ({@link endUnwrittenJournal}), and then the publish lock beside it, where one stands ({@link endUnwrittenJournalOfRun}). Where no journal stands, a publish lock that a stopped publish or preview left is ended under the gate of its owner ({@link endStoppedLock}); the lock of a run whose journal a recovery ended goes after that journal ({@link endLockOfRun}). Where neither stands and no Wiki was published yet, nothing is recovered, and the sweep alone runs ({@link startManifestRecovery}). A Wiki folder or a stage that meets `.codebook/scratch` is not refused here, as the preparation and the publish refuse it: the recovery writes no new Wiki or candidate, and it must still end a publish that an earlier version, which allowed such a folder, stopped there. @param options.goneOwners - The places, each the host name and the space of process ids (`{ host, space }`), that the learner confirmed gone (`--gone-host`, `--gone-space`, one pair for each place): places that cannot come back, such as a rebuilt container or a machine that is gone, where no publisher or recovery runs; each accepted only when it is the place of the journal's owner, or of the lock's where no journal stands, or of an owner a stopped recovery claim of its chain records ({@link requireGoneOwnersOf}), or, where neither stands, of a writer a file a stopped run left beside them names, which the sweep at the end then removes ({@link requireOrphanWritersAt}), never taken without the learner. @param options.system - The system whose processes and boot the owner of a journal or a claim is judged by ({@link SYSTEM_HERE}, which the CLI passes). @example await recoverWikiPublication({ projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' }) */
export async function recoverWikiPublication({ projectRoot, outputDirectory, stageDirectory, goneOwners = [], system = SYSTEM_HERE }) {
  // The read of this recovery's owner, which judges a journal's or a claim's owner and names its own, starts now and runs beside the steps before them.
  ownerHere(system);
  const paths = await locations(projectRoot, outputDirectory, stageDirectory);
  // Every write and move below is held to the look the paths were resolved with.
  const requirePathHeld = await holdOfPath(paths, []);
  const result = await recoverAt(paths, requirePathHeld, { projectRoot, outputDirectory, stageDirectory, goneOwners, system });
  // Once the recovery ended what it found, what stopped runs left beside the Wiki folder that no record names goes too.
  await removeOrphansBeside(paths, requirePathHeld, { system, goneOwners });
  return result;
}

/** The recovery of {@link recoverWikiPublication} at the paths it resolved: it opens the recovery ({@link openRecovery}), which may end there, recovers by the journal it opened ({@link runRecovery}), and runs once more after a superseded manifest recovery. Called by {@link recoverWikiPublication}. @param options - What {@link recoverWikiPublication} was called with. @returns What the recovery did, as {@link recoverWikiPublication} answers it. @throws The refusals of the steps it takes. @example await recoverAt(paths, requirePathHeld, { projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki', goneOwners: [], system: SYSTEM_HERE }) // => { status: 'published-current', output: '/repo/.codebook/wiki' } */
async function recoverAt(paths, requirePathHeld, { projectRoot, outputDirectory, stageDirectory, goneOwners, system }) {
  const opened = await openRecovery(paths, requirePathHeld, { system, goneOwners }), { journalPutAside } = opened;
  // The ended recovery's journal is gone, so the last one starts from the manifest as it is now and writes a journal of its own: it cannot be superseded in turn.
  const result = opened.result ?? await runRecovery(opened, paths, requirePathHeld) ?? await recoverWikiPublication({ projectRoot, outputDirectory, stageDirectory, system });
  return journalPutAside === undefined ? result : { ...result, journalPutAside };
}

/** Puts a journal of another place ({@link isJournalOfAnotherPlace}) aside under a name of its own beside the Wiki, never removed and never carried out, and goes on with the recovery ({@link openRecovery}), which then ends a lock or restores an edited manifest as without a journal. Before that the published Wiki has to pass by its record ({@link inspectOutput}); where the Wiki folder is missing, the prior Wiki that the journal's publish kept is named first ({@link requireNoPriorWikiOfMovedJournal}). While a publish lock stands, the publish that wrote both has to have exited, and without one the run that wrote the journal where it names this computer ({@link namesThisComputer}): a container may see this very folder under another path. The staging file that a stopped recovery of an edited manifest left in the Wiki folder goes first ({@link removeStagingManifest}), since no later step knows it. Called by {@link openRecovery}. @returns What {@link openRecovery} answers, with the journal's new path as `journalPutAside`; a refusal of the recovery after the move names that path too. @throws The refusal of a Wiki file that does not fit the record, of a kept prior Wiki, of an owner that may still run, of a changed path and of a journal another step changed; the journal stays then. @example await putMovedJournalAside(bytes, paths, requirePathHeld, { system: SYSTEM_HERE, goneOwners: [] }) // => { result: { status: 'published-current', output: '/repo/.codebook/wiki' }, journalPutAside: '/repo/.codebook/wiki.publish-journal.json.moved-6f1c…' } */
async function putMovedJournalAside(bytes, paths, requirePathHeld, ownerJudgement) {
  const { root, output, journal, lock } = paths, record = JSON.parse(bytes), hasLock = await lookAt(lock) !== undefined;
  await requireGoneOwnersOf(record, journal, bytes, ownerJudgement.goneOwners);
  if (hasLock || namesThisComputer(record, await ownerHere(ownerJudgement.system))) await requireExited(record, ownerJudgement);
  const wiki = await inspectOutput(output, root, { allowLegacy: true, allowManifestDrift: true });
  if (wiki === null) await requireNoPriorWikiOfMovedJournal(record, output);
  // The journal names that file at the old place; here its name holds the journal's id, and it goes only while it holds the manifest this Wiki's own record keeps.
  else if (record.operation === 'restore-manifest' && isRecordId(record.id)) await removeStagingManifest({ temporaryManifest: join(output, '.codebook-restore-' + record.id + '.json'), manifestSha256: digest(wiki.bytes) }, requirePathHeld);
  await requirePathHeld();
  const aside = journal + '.moved-' + randomUUID();
  await removeOwnedRecord(journal, bytes, path => renameRetried(path, aside));
  await syncFolder(dirname(journal));
  // A place the learner confirmed gone was the journal's; of the lock after it only the place of the publish that wrote both can be meant.
  const goneOwners = hasLock ? ownerJudgement.goneOwners.filter(place => isOwnerAt(record.owner, [place])) : [];
  const opened = await openRecovery(paths, requirePathHeld, { ...ownerJudgement, goneOwners }).catch(error => {
    throw Object.assign(new Error(error.message + ' Before that, the journal of a publish in another project folder was put aside: ' + aside, { cause: error }), marksOf(error));
  });
  return { ...opened, journalPutAside: aside };
}

/** Whether a journal of another place names a run whose process can be one of this computer: by its host name, its boot or the digest of its computer's id, or, in a journal of an earlier version, by a process id alone. A journal that a clone or a copy brought from another computer names none, and one that names no process at all is none the publisher wrote. Called by {@link putMovedJournalAside} where no lock stands. @example namesThisComputer({ pid: 4242, owner: { host: 'devbox', space: 'linux@1', boot: { id: 'boot-1' } } }, { host: 'workstation', space: 'darwin', boot: { id: 'boot-2' } }) // => false */
const namesThisComputer = ({ pid, owner }, here) => Number.isSafeInteger(pid) && pid > 0 && (owner === undefined || isOwnerForm(owner) && (owner.host === here.host || isOfThisBoot(owner, here) || isSameMachine(owner, here)));

/** Refuses to put a journal of another place aside while the Wiki folder is missing and the folder in which its publish kept the prior Wiki stands beside it: that publish stopped between its two moves, nothing but this journal names that folder, and only the learner can say that this Wiki shall stand here. The folder is known by its name alone, since the journal names it at the old place, and only by a name the publisher gives ({@link isPublishersOwnName}), so the refusal repeats no text of the journal. Called by {@link putMovedJournalAside}. @throws That refusal; the journal stays then. @example await requireNoPriorWikiOfMovedJournal({ backup: '/old/.codebook/wiki.previous-6f1c…' }, '/new/.codebook/wiki') // throws while /new/.codebook/wiki.previous-6f1c… stands */
async function requireNoPriorWikiOfMovedJournal({ backup }, output) {
  // The journal may come from Windows, whose paths this reading splits too.
  const kept = join(dirname(output), win32.basename(String(backup)));
  if (!isPublishersOwnName(kept, output, '.previous-') || !(await lookAt(kept))?.isDirectory()) return;
  throw new Error('The Wiki folder ' + output + ' is missing, and the publication journal beside it was left by a publish in another project folder, so it is not carried out here. That publish kept the prior Wiki and the learner’s files in ' + kept + '. Nothing was moved. Show this to the learner; once they agree, move that folder back to ' + output + ', then run --recover again.');
}

/** Opens a recovery at the paths {@link recoverWikiPublication} resolved: a journal without a byte is ended, and the publish lock beside it after it ({@link endUnwrittenJournalOfRun}), a journal of another place is put aside ({@link putMovedJournalAside}), a journal a stopped step left is taken up ({@link resumeJournal}), a publish lock without a journal is ended under the gate of its owner ({@link endStoppedLock}), or, where the journal of its run stands once its recovery is claimed, that journal is opened instead, places confirmed gone without either are refused unless each is that of a writer a file a stopped run left beside them names ({@link requireOrphanWritersAt}), and otherwise an edited manifest's recovery starts ({@link startManifestRecovery}). Called by {@link recoverAt}. @param ownerJudgement - The system and the places the learner confirmed gone. @returns `{ result }` for a recovery that ended here; otherwise the journal's record and bytes, the claims taken and whether the journal was one a stopped step left (`isResumed`). @throws The refusals of the steps it takes. @example await openRecovery(paths, requirePathHeld, { system: SYSTEM_HERE, goneOwners: [] }) // => { result: { status: 'published-current', output: '/repo/.codebook/wiki' } } */
async function openRecovery(paths, requirePathHeld, ownerJudgement) {
  const found = await regularBytes(paths.journal, true), { goneOwners } = ownerJudgement;
  // A journal without a byte names no step and no owner: its writer stopped between creating and writing it, or is writing it now; a publish lock beside it goes next.
  if (found?.length === 0) return endUnwrittenJournalOfRun(paths, requirePathHeld, ownerJudgement);
  // A journal that came here with a moved project is put aside, and the recovery goes on without it.
  if (isJournalOfAnotherPlace(found, paths)) return putMovedJournalAside(found, paths, requirePathHeld, ownerJudgement);
  // A journal found here is one a stopped publish or recovery left; this recovery writes its own below.
  if (found !== undefined) return { ...await resumeJournal(found, paths, requirePathHeld, ownerJudgement), isResumed: true };
  // Without a journal, a publish lock that a stopped publish or preview left is ended under the gate of its owner.
  const lockBytes = await regularBytes(paths.lock, true);
  if (lockBytes !== undefined) {
    const result = await endStoppedLock(lockBytes, paths, requirePathHeld, ownerJudgement);
    // A journal that came once the lock's recovery was claimed is opened as one a stopped step left.
    return result === undefined ? openRecovery(paths, requirePathHeld, ownerJudgement) : { result };
  }
  // A place confirmed gone names the owner of a journal, of a lock or of their claims; without either it may name only the writer of a file a stopped run left beside them, which the sweep after this recovery ends.
  if (goneOwners.length > 0) await requireOrphanWritersAt(paths, goneOwners);
  return { ...await startManifestRecovery(paths, requirePathHeld, ownerJudgement.system), isResumed: false };
}

/** Recovers by the journal a recovery opened ({@link openRecovery}): while the path holds and the journal is the one claimed, the stopped publish or the edited manifest is recovered ({@link recoverPublishJournal}, {@link recoverManifestJournal}), what the run left beside its journal goes, by the journal's id, before the journal ({@link removeLeftoversOfRun}), the claims are released ({@link releaseClaims}), and the publish lock of that run goes after it ({@link endLockOfRun}), which the answer says. Called by {@link recoverAt}. @param opened - The journal's record and bytes, the claims taken, and whether the journal was one a stopped step left. @returns What the recovery did, for a publish journal with the end of its run's publish lock: `publishLockRemoved: true` once this recovery removed it, `publishLockKept` with its path where its removal failed, nothing where no lock of that run stood; undefined for a superseded manifest recovery, whose journal was removed. @throws The refusal of a changed path or journal, and what the recovery refuses; the journal is kept then. @example await runRecovery(opened, paths, requirePathHeld) // => { status: 'published-or-restored', output: '/repo/.codebook/wiki', previousOutput: undefined } */
async function runRecovery({ record, bytes, claims, isResumed }, paths, requirePathHeld) {
  let completed = false, result;
  try {
    await requirePathHeld();
    if (!(await regularBytes(paths.journal)).equals(bytes)) throw new Error('The Wiki publication journal changed during recovery.');
    result = record.operation === 'restore-manifest' ? await recoverManifestJournal(record, paths, requirePathHeld, isResumed) : await recoverPublishJournal(record, paths, requirePathHeld);
    // What the run left beside its journal goes with it, first, by the journal's id, so none of it is left without its journal.
    if (isRecordId(record.id)) await removeLeftoversOfRun(paths, record.id);
    await removeOwnedRecord(paths.journal, bytes, unlinkRetried);
    completed = true;
  } finally { await releaseClaims(claims, completed); }
  // The publish lock of the run whose journal ended goes after it, and the answer says so; a lock of another run stays for its own recovery.
  if (record.operation !== 'restore-manifest' && isRecordId(record.id)) return { ...result, ...await endLockOfRun(record.id, paths.lock) };
  return result;
}

/** How long a journal, a recovery claim or a publish lock without a byte must have stood unchanged, by the clock of the file system that holds it, before a recovery takes it for one whose writer stopped between the exclusive create and the write ({@link hasStoodUnwritten}): a step that runs is between the two for the time of one small write only; the same grace ends a file a stopped run left beside such a record ({@link removeOrphansBeside}). The grace the extension gives a storage lock left empty. Read by {@link hasStoodUnwritten} and {@link graceJudgeOf}. */
const UNWRITTEN_RECORD_GRACE_MS = 10_000;
/** How many nanoseconds a millisecond holds, for the file times read as bigints. Read by {@link hasStoodUnwritten} and {@link graceJudgeOf}. */
const NS_PER_MS = 1_000_000n;
/** What the publisher writes into the file beside a record that it reads the file system's clock from ({@link fileSystemTimeBeside}): one line break, so the file system stamps a write on it. Read by {@link fileSystemTimeBeside}, by {@link readOrphan}, which reads no larger clock file, and by {@link isOrphanStopped}, which takes a file of these bytes, or of none, for a clock file. */
const CLOCK_FILE_BYTES = '\n';

/** Whether a journal, a recovery claim or a publish lock without a byte has stood unchanged for {@link UNWRITTEN_RECORD_GRACE_MS}, by its last change and by the clock of the file system that stamped it ({@link fileSystemTimeBeside}), never by this computer's: a file server, or the Windows host under a WSL2 window, stamps by its own clock, which this computer's may run minutes ahead of, so a record just created would look old. A younger one may belong to a step that is writing it now. Called by {@link endUnwrittenRecord} and {@link endUnwrittenClaim}. @param recordName - The record, as the refusal of an unread clock names it. @throws Where the file system's clock cannot be read, the refusal that gives the system's reason ({@link unreadClockRefusalOf}); the record is kept. @example await hasStoodUnwritten('/repo/.codebook/wiki.publish-journal.json', 'Wiki publication journal') // => true a minute after an earlier version was stopped between creating and writing it */
const hasStoodUnwritten = async (path, recordName) => {
  const changed = (await lstat(path, { bigint: true })).mtimeNs, now = await fileSystemTimeBeside(path);
  if (now.failure !== undefined) throw new Error(unreadClockRefusalOf(recordName, now.failure));
  return now.time - changed > BigInt(UNWRITTEN_RECORD_GRACE_MS) * NS_PER_MS;
};

/** What {@link unreadClockRefusalOf} says of the clock file for each step of {@link fileSystemTimeBeside} that can fail, the create, the write and the status read, and the advice that fits that step: a create fails for a full disk, a quota or a folder this user may not write; a write of a file just made for a full disk or a disk error; a status read for a disk error, after which the file is kept, as it cannot be told from another one ({@link fileSystemTimeBeside}), until a later recovery removes it ({@link removeOrphansBeside}). Read by {@link unreadClockRefusalOf}. */
const UNREAD_CLOCK_STEPS = {
  created: { happened: 'could not be created beside it', advice: 'Free space there, or give this user write access to that folder, then run --recover again.' },
  written: { happened: 'was created beside it, but could not be written', advice: 'Free space there, or check that volume for errors, then run --recover again.' },
  read: { happened: 'was created and written beside it, but its status could not be read', advice: 'Check that volume for errors, then run --recover again; a later recovery removes that file.' },
};

/** The refusal of a record without a byte whose age cannot be judged, because the file through which the publisher reads the file system's clock could not be created, written or looked at beside it: it says which of those steps failed, with the advice that fits it ({@link UNREAD_CLOCK_STEPS}), and gives the system's error code, never a path or a text the repository holds. Called by {@link hasStoodUnwritten}. @param recordName - The record, as the refusal names it. @param failure - The step that failed (`created`, `written` or `read`) and the system's error code ({@link errorCodeOf}), as {@link fileSystemTimeBeside} answers them. @example unreadClockRefusalOf('Wiki publication journal', { step: 'written', code: 'ENOSPC' }) // => 'The Wiki publication journal is empty, and its age cannot be judged: … was created beside it, but could not be written (ENOSPC). It was kept, and nothing was moved. …' */
const unreadClockRefusalOf = (recordName, { step, code }) => 'The ' + recordName + ' is empty, and its age cannot be judged: the file through which the publisher reads the clock of the file system that holds it ' + UNREAD_CLOCK_STEPS[step].happened + ' (' + code + '). It was kept, and nothing was moved. ' + UNREAD_CLOCK_STEPS[step].advice;

/** The code of a system error, such as `ENOSPC`, as a refusal may give it: only a code of the system's form, never the error's message, which names paths. Called by {@link fileSystemTimeBeside} and {@link noneUnlessUnread}. @example errorCodeOf(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })) // => 'ENOSPC' */
const errorCodeOf = error => typeof error?.code === 'string' && /^E[A-Z0-9]{1,15}$/.test(error.code) ? error.code : 'no error code';

/** The present by the clock of the file system that holds a record: the time it stamps on a file the publisher creates beside the record (`<record>.clock-<uuid>`) and writes ({@link CLOCK_FILE_BYTES}), read through the handle that created it, so another process's cleanup that removes the file right after its create cannot take the time away; the file is removed afterwards while it is still the one created ({@link removeOwnFile}); one a stop leaves is removed by a later recovery or publish once it has stood for the grace ({@link removeOrphansBeside}). Called by {@link hasStoodUnwritten} and {@link graceJudgeOf}. @returns `{ time }`, the time in nanoseconds since the epoch as a bigint; or `{ failure }`, when the file cannot be created, written or looked at: the step that failed first (`created`, `written` or `read`) and the system's error code ({@link errorCodeOf}), for {@link unreadClockRefusalOf}. @example await fileSystemTimeBeside('/repo/.codebook/wiki.publish-journal.json') // => { time: 1790000000123456789n } */
async function fileSystemTimeBeside(path) {
  const clockFile = path + '.clock-' + randomUUID();
  let handle, failure;
  try { handle = await open(clockFile, 'wx'); } catch (error) { return { failure: { step: 'created', code: errorCodeOf(error) } }; }
  await handle.writeFile(CLOCK_FILE_BYTES).catch(error => { failure = { step: 'written', code: errorCodeOf(error) }; });
  // A write that failed is the step the refusal names; the status is read still, so the file can go.
  const status = await handle.stat({ bigint: true }).catch(error => { failure ??= { step: 'read', code: errorCodeOf(error) }; });
  await handle.close().catch(() => undefined);
  // Without its status the file cannot be told from one another process put at its name since: it is kept.
  if (status !== undefined) await removeOwnFile({ path: clockFile, dev: status.dev, ino: status.ino });
  return failure === undefined ? { time: status.mtimeNs } : { failure };
}

/** The refusal of a journal without a byte changed within {@link UNWRITTEN_RECORD_GRACE_MS}, whose step may be writing it now. Read by {@link endUnwrittenJournal}. */
const UNWRITTEN_JOURNAL_REFUSAL = 'The Wiki publication journal is empty, and the step that created it may be writing it now. Nothing was moved. Run --recover again once that process exits.';

/** Ends a journal without a byte ({@link endUnwrittenJournal}), then the publish lock beside it where one stands: a publish on a file system without hard links that stopped between its journal's create and its write left its lock too ({@link writeWholeRecord}), with the side file of its journal, and that lock would refuse every later publish. So the recovery opens again once the journal is gone ({@link openRecovery}), which ends that lock under the gate of its owner ({@link endStoppedLock}), with what its run left beside them, and answers `publish-lock-removed`, as the recovery of a stopped publish's lock does, with `unwrittenJournalRemoved: true` to say that the journal went too; a lock that gate refuses (its owner may still run, or ran where this recovery cannot look) is refused so, the journal ended. Called by {@link openRecovery}. @param ownerJudgement - The system and the places the learner confirmed gone. @returns What {@link openRecovery} answers: `unwritten-journal-removed` where no lock stands; the lock's answer with `unwrittenJournalRemoved: true` where one stood. @throws The refusals of {@link endUnwrittenJournal}, and those of the lock's recovery. @example await endUnwrittenJournalOfRun(paths, requirePathHeld, { system: SYSTEM_HERE, goneOwners: [] }) // => { result: { status: 'publish-lock-removed', output: '/repo/.codebook/wiki' } } */
async function endUnwrittenJournalOfRun(paths, requirePathHeld, ownerJudgement) {
  const result = await endUnwrittenJournal(paths, requirePathHeld, ownerJudgement.goneOwners);
  if (await regularBytes(paths.lock, true) === undefined) return { result };
  // A lock that stands once the journal is gone is ended by its own gate, as where no journal stood; the answer of that end says that the journal was removed too.
  const lockOpened = await openRecovery(paths, requirePathHeld, ownerJudgement);
  return lockOpened.result === undefined ? lockOpened : { result: { ...lockOpened.result, unwrittenJournalRemoved: true } };
}

/** Ends a journal without a byte: one an earlier version leaves when it stops between the exclusive create of its journal and the write of it, which it does before a publish copies, finalizes or moves anything and before a recovery writes anything, and one this version leaves so on a file system that cannot link ({@link writeWholeRecord}). It names no owner and no step, and nothing it guards was changed yet, so it is removed once it has stood unchanged for {@link UNWRITTEN_RECORD_GRACE_MS} ({@link endUnwrittenRecord}), past which no step that runs is still between the two; without that, every preparation and publish would stay refused for it while the skill forbids deleting a journal. One exception: a power cut or a system crash after a publish moved the Wiki folder aside can leave the journal written before that move empty, where the file system kept the move and not the journal's bytes; so a journal past the grace is kept while the Wiki folder is missing and a folder in which a publish keeps the prior Wiki stands beside it, and the refusal names that folder ({@link requireNoUnnamedPriorWiki}). Places confirmed gone are refused, as such a journal names no owner. Called by {@link endUnwrittenJournalOfRun}. @returns `unwritten-journal-removed`. @throws The refusal of places confirmed gone, that of a journal changed within the grace ({@link UNWRITTEN_JOURNAL_REFUSAL}), that of a journal whose age cannot be judged ({@link unreadClockRefusalOf}), that of a missing Wiki folder beside a kept prior Wiki ({@link unnamedPriorWikiRefusalOf}), and that of a changed path. @example await endUnwrittenJournal(paths, requirePathHeld, []) // => { status: 'unwritten-journal-removed', output: '/repo/.codebook/wiki' } */
async function endUnwrittenJournal({ output, journal }, requirePathHeld, goneOwners) {
  await endUnwrittenRecord(journal, UNWRITTEN_JOURNAL_REFUSAL, requirePathHeld, goneOwners, 'Wiki publication journal', () => requireNoUnnamedPriorWiki(output));
  return { status: 'unwritten-journal-removed', output };
}

/** Refuses to end a journal without a byte while the Wiki folder is missing and a folder in which a publish keeps the prior Wiki stands beside it ({@link keptPriorWikisBeside}): a publish moves the Wiki folder there first in its swap, so a power cut or a system crash right after that move can leave the Wiki folder missing and the journal empty, its bytes not yet on the disk, and the prior Wiki and the learner's files then lie in a folder that nothing else names. Ending that journal would leave them so; the refusal names the folder instead ({@link unnamedPriorWikiRefusalOf}). A Wiki folder that stands, or a first Wiki's, beside which no such folder stands, leaves the journal to be ended. Called by {@link endUnwrittenJournal} through {@link endUnwrittenRecord}, once the journal has stood past the grace. @throws That refusal, and what a look rejects with, other than a missing entry; the journal is kept then. @example await requireNoUnnamedPriorWiki('/repo/.codebook/wiki') // throws where the Wiki folder is missing and /repo/.codebook/wiki.previous-6f1c… stands */
async function requireNoUnnamedPriorWiki(output) {
  if (await lookAt(output) !== undefined) return;
  const kept = await keptPriorWikisBeside(output);
  if (kept.length > 0) throw new Error(unnamedPriorWikiRefusalOf(output, kept));
}

/** The refusal of {@link requireNoUnnamedPriorWiki}: it names the Wiki folder and each folder beside it in which a publish keeps the prior Wiki, by the name the publisher gives such a folder alone ({@link keptPriorWikisBeside}), no text of a file, and says what the learner does: move that folder back to the Wiki folder's path, the one that holds the Wiki they want where several stand, and recover again, which then ends the journal. No folder is named the newest: the order of several cannot be told, as a change inside a folder does not change the folder's own time, and the name of a folder holds a random id, so the learner chooses by what each folder holds. @param kept - The paths of those folders, one at least. @example unnamedPriorWikiRefusalOf('/repo/.codebook/wiki', ['/repo/.codebook/wiki.previous-6f1c…']) // => 'The Wiki publication journal is empty, and the Wiki folder /repo/.codebook/wiki is missing, while the folder /repo/.codebook/wiki.previous-6f1c… stands beside it, … move that folder back to /repo/.codebook/wiki, then run --recover again.' */
const unnamedPriorWikiRefusalOf = (output, kept) => 'The Wiki publication journal is empty, and the Wiki folder ' + output + ' is missing, while ' + (kept.length === 1 ? 'the folder ' + kept[0] + ' stands' : 'the folders ' + kept.join(', ') + ' stand') +
  ' beside it, where a publish keeps the prior Wiki and the learner’s files when it replaces the Wiki: a publish stopped by a power cut or a system crash after it moved the Wiki there can leave its journal empty. Nothing was moved, and the journal was kept. Show this to the learner; once they agree, move ' +
  (kept.length === 1 ? 'that folder' : 'the one of those folders that holds the Wiki they want') + ' back to ' + output + ', then run --recover again.' +
  (kept.length === 1 ? '' : ' The publisher cannot tell which of them was the Wiki last, as a change inside a folder does not change the folder’s own time: let the learner choose by what each folder holds.');

/** Ends a journal or a publish lock without a byte once it has stood unchanged for {@link UNWRITTEN_RECORD_GRACE_MS} ({@link hasStoodUnwritten}): it names no owner, so places confirmed gone are refused, and a younger one is refused with the sentence given, as its writer may be writing it now. Called by {@link endUnwrittenJournal} and {@link endStoppedLock}. @param refusal - The refusal of a record changed within the grace. @param recordName - The record, as the refusal of places confirmed gone names it ({@link goneOwnerRefusalOf}). @param requireEndable - What refuses the end of a record past the grace whose step may have changed something although the record is empty ({@link requireNoUnnamedPriorWiki} for a journal); nothing by default. @throws The refusal of places confirmed gone, that refusal, that of a record whose age cannot be judged ({@link unreadClockRefusalOf}), that of `requireEndable`, that of a changed path, and that of a record that got bytes meanwhile ({@link removeOwnedRecord}). @example await endUnwrittenRecord('/repo/.codebook/wiki.publish-lock.json', UNWRITTEN_LOCK_REFUSAL, requirePathHeld, []) */
async function endUnwrittenRecord(path, refusal, requirePathHeld, goneOwners, recordName, requireEndable = async () => undefined) {
  if (goneOwners.length > 0) throw new Error(goneOwnerRefusalOf(goneOwners[0], undefined, [], recordName));
  if (!(await hasStoodUnwritten(path, recordName))) throw new Error(refusal);
  await requireEndable();
  await requirePathHeld();
  await removeOwnedRecord(path, Buffer.alloc(0));
}

/** Removes the claims a recovery took ({@link claimRecovery}) once it ends: all of them, newest first, once it completed; otherwise only its own, the last, and the stopped ancestors stay, since removing them could let a new contender skip an active descendant. Each removal is tried again while a scanner or an indexer on Windows holds the claim ({@link unlinkRetried}). A claim already gone counts as released: once the record a stopped ancestor claim leads to is gone, another recovery's sweep may remove that claim meanwhile ({@link removeOrphansBeside}); only a claim whose bytes changed is refused and kept ({@link ownershipRefusalOf}). A claim left once its record is gone, by a stop before this release or a removal here that failed, goes with a later sweep once its writer is judged gone ({@link removeOrphansBeside}). Called by {@link runRecovery} and {@link endStoppedLock}. @param completed - Whether the recovery completed. @throws The refusal of a claim whose bytes changed, and what the last try of a removal rejects with, other than a missing claim. @example await releaseClaims(claims, true) */
async function releaseClaims(claims, completed) {
  for (const { path, bytes } of completed ? [...claims].reverse() : claims.slice(-1)) {
    const current = await regularBytes(path, true);
    // A claim another step removed meanwhile is released already, also when it goes between this look and the removal.
    if (current === undefined) continue;
    if (!current.equals(Buffer.from(bytes))) throw new Error(ownershipRefusalOf(path));
    await unlinkRetried(path).catch(error => { if (!isMissing(error)) throw error; });
  }
}

/** The publish lock as the refusals of `--gone-host` and `--gone-space` name it ({@link goneOwnerRefusalOf}). Read by {@link endStoppedLock}. */
const PUBLISH_LOCK_NAME = 'Wiki publish lock';

/** The refusal of a publish lock that is no record the publisher writes: no JSON object, or one without a valid id or an owner; a lock a cloned repository carries may hold any text, which is not repeated. Read by {@link endStoppedLock}. */
const INVALID_LOCK_REFUSAL = 'The Wiki publish lock is invalid; it was preserved.';

/** The refusal of a publish lock without a byte changed within {@link UNWRITTEN_RECORD_GRACE_MS}, whose publish may be writing it now. Read by {@link endStoppedLock}. */
const UNWRITTEN_LOCK_REFUSAL = 'The Wiki publish lock is empty, and the publish that created it may be writing it now. Nothing was moved. Run --recover again once that process exits.';

/** Ends the publish lock that a stopped publish or preview left without a journal ({@link takePublishLock}): stopped before its journal, or after the journal was removed, while it wrote the candidate's pages, or a preview. The lock is judged by the gate of a journal: it must be a record the publisher writes ({@link INVALID_LOCK_REFUSAL}, none of its text repeated), each place the learner confirmed gone must be its owner's or that of a stopped recovery claim of it ({@link requireGoneOwnersOf}), its owner must have exited ({@link requireExited}), and the recovery claims it as it claims a journal ({@link claimRecovery}), so two recoveries never end one lock. A lock without a byte, which a publish leaves where links fail when it stops between the lock's create and its write, names no owner and is ended once it has stood for the grace ({@link endUnwrittenRecord}). Nothing in the candidate is changed: a publish writes no copy and finalizes nothing before its journal, and the pages it wrote are written again by the next one; the side file of a journal, whole or cut short, and the files beside the lock and the journal through which they were to get their names, which a publish stopped before or while writing the journal left, go with the lock, by its id ({@link removeLeftoversOfRun}). A journal its publish wrote after the recovery first looked for one, before that publish stopped, names the files beside it that the journal's recovery needs, so the lock's recovery looks for a journal again once it claimed the lock, and leaves the lock and those files to the journal's recovery when one stands ({@link openRecovery}), which ends the lock after the journal ({@link endLockOfRun}). Called by {@link openRecovery} where no journal stood. @param bytes - The lock's bytes. @returns `publish-lock-removed`; undefined where a journal stands once the lock is claimed, whose claim this recovery released. @throws The refusals of an invalid lock, of a place confirmed gone that is not its owner's, of an owner that may still run, of a young lock without a byte and of a changed path; the lock is kept then. @example await endStoppedLock(bytes, paths, requirePathHeld, { system: SYSTEM_HERE, goneOwners: [] }) // => { status: 'publish-lock-removed', output: '/repo/.codebook/wiki' } */
async function endStoppedLock(bytes, paths, requirePathHeld, ownerJudgement) {
  const { lock, output } = paths;
  // A lock without a byte names no owner: its publish stopped between creating and writing it, or is writing it now.
  if (bytes.length === 0) {
    await endUnwrittenRecord(lock, UNWRITTEN_LOCK_REFUSAL, requirePathHeld, ownerJudgement.goneOwners, PUBLISH_LOCK_NAME);
    return { status: 'publish-lock-removed', output };
  }
  const record = parseRecordOf(bytes, INVALID_LOCK_REFUSAL);
  // No earlier version writes a lock, so one without an owner is none of the publisher's.
  if (!isRecordId(record.id) || record.owner === undefined) throw new Error(INVALID_LOCK_REFUSAL);
  await requireGoneOwnersOf(record, lock, bytes, ownerJudgement.goneOwners, PUBLISH_LOCK_NAME);
  await requireExited(record, ownerJudgement);
  await requirePathHeld();
  const claims = await claimRecovery(lock, bytes, ownerJudgement);
  let completed = false, hasJournal = false;
  try {
    await requirePathHeld();
    if (!(await regularBytes(lock)).equals(bytes)) throw new Error('The Wiki publish lock changed during recovery.');
    // A journal the stopped publish wrote after the first look names the files beside it: its recovery goes first, and ends the lock.
    hasJournal = await regularBytes(paths.journal, true) !== undefined;
    if (!hasJournal) {
      // What the stopped publish left beside its lock and its journal goes first, by its id; the lock keeps every other step out until the end.
      await removeLeftoversOfRun(paths, record.id);
      await removeOwnedRecord(lock, bytes, unlinkRetried);
      completed = true;
    }
  } finally { await releaseClaims(claims, completed); }
  return hasJournal ? undefined : { status: 'publish-lock-removed', output };
}

/** The code the answer of {@link endLockOfRun} gives a publish lock that stands and cannot be read, when the failure carries no system code: an entry at the lock's name that is no regular file. Read by {@link endLockOfRun}. */
const UNREADABLE_LOCK_CODE = 'NOT_A_REGULAR_FILE';

/** Removes the publish lock of the run whose journal a recovery ended, known by the id the journal takes from it ({@link publishJournalOf}); a lock of another run, one that is no record the publisher writes, an entry that is no regular file, and a lock whose removal fails after every try ({@link unlinkRetried}) stay, for the next recovery to judge by their own gate ({@link endStoppedLock}). Called by {@link runRecovery} once the journal is removed. @returns What the recovery's answer says of the lock: `{ publishLockRemoved: true }` once it was removed, `{ publishLockKept }` with its path where its removal failed, which one more --recover ends, `{ publishLockKept, publishLockKeptCode }` with the system's code of a failed look or read of a lock that stands ({@link UNREADABLE_LOCK_CODE} for an entry that is no regular file), and nothing where no lock of that run stands. @example await endLockOfRun('6f1c…', '/repo/.codebook/wiki.publish-lock.json') // => { publishLockRemoved: true } */
async function endLockOfRun(id, lock) {
  let bytes;
  // A lock that is missing is no lock of this run to end; one that stands and cannot be read stays, and the answer names it with the system's code, for one more --recover.
  try { bytes = await regularBytes(lock, true); } catch (error) { return { publishLockKept: lock, publishLockKeptCode: typeof error.code === 'string' ? error.code : UNREADABLE_LOCK_CODE }; }
  let held;
  try { held = bytes === undefined ? undefined : JSON.parse(bytes); } catch { held = undefined; }
  // Only the lock of this run is this recovery's to end.
  if (held?.id !== id) return {};
  // A lock this recovery cannot remove now stays for the next one, which ends it by its owner's gate; the Wiki is recovered either way, and the answer names the lock.
  return removeOwnedRecord(lock, bytes, unlinkRetried).then(() => ({ publishLockRemoved: true }), () => ({ publishLockKept: lock }));
}

/** Removes what a stopped run left beside the Wiki folder, by the id of the journal or the publish lock a recovery ends after its owner's gate ({@link requireExited}): the list of copies ({@link copiesListPathOf}), every side file that keeps the candidate's prepared bytes, whole or cut short ({@link preparedPathOf}), and the files beside the journal and the lock through which they were to get their names ({@link pendingPathOf}); the id is random for each run, so no file of another run has it, and the gate proves that the run stopped, so none of them is still written. Each must be a regular file; a link or a folder at its name stays ({@link removeFileOfRun}). Called by {@link runRecovery} and {@link endStoppedLock} before they remove the journal or the lock. @throws What a look or a removal rejects with, other than a missing file; the journal or the lock is kept then, for the next recovery. @example await removeLeftoversOfRun(paths, '6f1c…') */
async function removeLeftoversOfRun({ journal, lock }, id) {
  const folder = dirname(journal), sidePrefix = basename(journal) + '.prepared-';
  const sideFiles = (await readdir(folder)).filter(name => name.startsWith(sidePrefix) && PREPARED_NAME.exec(name.slice(sidePrefix.length))?.[1] === id);
  for (const path of [copiesListPathOf(journal, id), ...sideFiles.map(name => join(folder, name)), pendingPathOf(journal, id), pendingPathOf(lock, id)]) await removeFileOfRun(path);
}

/** Removes a file of a run that a recovery ended, when a regular file stands at its name; a link or a folder there stays, and a link is never followed. Called by {@link removeLeftoversOfRun}. @throws What the look or the removal rejects with, other than a missing file. @example await removeFileOfRun('/repo/.codebook/wiki.publish-journal.json.copies-6f1c…') */
async function removeFileOfRun(path) {
  if ((await lookAt(path))?.isFile()) await unlink(path).catch(error => { if (!isMissing(error)) throw error; });
}

/** The largest file beside a journal, a claim or a lock that {@link readOrphan} reads as a record: such a record is a few hundred bytes since the journal keeps the prepared bytes in a file of their own ({@link preparedPathOf}); a larger file at such a name is none of the publisher's and stays. A list of copies is not read ({@link readOrphan}). */
const PENDING_RECORD_MAX_BYTES = 65_536;

/** What follows the name of a journal or a publish lock in the name of a file a run writes beside it: the claim it belongs to, if any (`.recovery-<digest or id>`), then `.pending-<id>` for the file through which the record gets its name ({@link pendingPathOf}) or `.clock-<uuid>` for the file a recovery reads the file system's clock from ({@link fileSystemTimeBeside}). Read by {@link orphanNamed}. */
const ORPHAN_NAME = /^(?:\.recovery-(?:[a-f0-9]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}))?\.(pending|clock)-([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
/** What follows the name of a journal or a publish lock in the name of a recovery claim of it ({@link claimRecovery}): `.recovery-`, then the SHA-256 digest of the record's bytes for the first claim, or the id of the claim before it. Read by {@link orphanNamed}. */
const CLAIM_NAME = /^\.recovery-(?:[a-f0-9]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
/** What follows the name of a journal in the name of its list of copies ({@link copiesListPathOf}): `.copies-` and the journal's id. Read by {@link orphanNamed}. */
const COPIES_NAME = /^\.copies-([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

/** Removes the files beside the Wiki folder that stopped runs left and that no record a recovery ends names ({@link orphansBeside}): a file through which a journal, a claim or a lock was to get its name, stopped before that link ({@link pendingPathOf}); a clock file of a recovery stopped while it read the file system's clock ({@link fileSystemTimeBeside}); a recovery claim that no journal or lock that stands leads to any more, left by a recovery stopped between the removal of its record and the release of its claims, or whose release failed ({@link releaseClaims}); and a list of copies that no journal or lock that stands names, left by a publish whose removal of it failed ({@link publishJournalWriterOf}). A file that holds a whole record names its own writer, and goes once the owner gate judges that writer gone ({@link requireExited}, with the places the learner confirmed gone); one whose writer may still run, or runs elsewhere, stays. An empty file, or one a stop cut short, names no writer, and goes once it has stood unchanged for {@link UNWRITTEN_RECORD_GRACE_MS} by the file system's clock: a step that runs writes it, links it and removes it in an instant, and reads its clock file through the handle it created it with; so does a list of copies, which a publish appends to only while its journal stands. A claim that is no whole record stays. Only regular files of the publisher's names are read, one at a time, each judged and acted on before the next is read, so the bytes of one file at most are held whatever the number of files, a record of bounded size ({@link PENDING_RECORD_MAX_BYTES}, {@link CLOCK_FILE_BYTES}) and a list not at all, a link is never followed, each removal is held to the output's path and removes only the bytes read, or for a list the file looked at ({@link removeOrphan}), and nothing that fails here fails the step. Called by {@link recoverWikiPublication} once a recovery ended what it found, and by {@link underPublishLock} under the lock. @example await removeOrphansBeside(paths, requirePathHeld, { system: SYSTEM_HERE, goneOwners: [] }) */
async function removeOrphansBeside(paths, requirePathHeld, ownerJudgement) {
  const hasStoodPastGrace = graceJudgeOf(paths.journal);
  // Each file is judged and acted on before the next is read, so a folder of many such files never has their bytes held at once.
  for await (const orphan of orphansBeside(paths)) {
    if (await isOrphanStopped(orphan, ownerJudgement, hasStoodPastGrace)) await requirePathHeld().then(() => removeOrphan(orphan)).catch(() => undefined);
  }
}

/** The files beside the Wiki folder of the names stopped runs leave ({@link orphanNamed}), one at a time, each read without following a link ({@link readOrphan}) only once the caller is done with the one before, and with the writer it names, if any ({@link withWriterOf}): a cloned repository may carry any number of them, so their bytes are never held together. The journal and the lock that stand are read after the folder is listed ({@link standingRunsOf}): a run that runs wrote its record before the list of copies or the claim that it names, so a file listed here that a record that stands names is seen named. Called by {@link removeOrphansBeside} and {@link requireOrphanWritersAt}. @returns The files in turn, each as {@link readOrphan} answers it with `writer` and `isNamedByNoRecord`. @example for await (const orphan of orphansBeside(paths)) … // orphan => { path: '/repo/.codebook/wiki.publish-lock.json.pending-6f1c…', kind: 'pending', id: '6f1c…', status, bytes, writer: { pid: 4242, owner: {…}, id: '6f1c…' }, isNamedByNoRecord: true } */
async function* orphansBeside({ journal, lock }) {
  const folder = dirname(journal), bases = [basename(journal), basename(lock)];
  const names = await readdir(folder).catch(() => []);
  // A record that stands but cannot be read names no file for certain: then no claim or list is taken.
  const standing = await standingRunsOf([journal, lock]).catch(() => undefined);
  for (const name of names) {
    const orphan = await readOrphan(orphanNamed(folder, name, bases));
    if (orphan !== undefined) yield withWriterOf(orphan, standing);
  }
}

/** The ids the journal and the publish lock that stand take, and the claims of their chains, from the claim named by the digest of each one's bytes through each claim's id ({@link claimChainOf}), as {@link claimRecovery} walks them: a claim of such a chain, stopped or not, is kept for that record's recovery, and a list of copies such an id names is a run's that may still append to it. Called by {@link orphansBeside}. @param records - The paths of the journal and of the lock. @returns The ids and the claims' paths. @throws What reading a record or a claim of a chain rejects with, other than a missing one: a record no look can read leaves every claim and list beside it. @example await standingRunsOf(['/repo/.codebook/wiki.publish-journal.json', '/repo/.codebook/wiki.publish-lock.json']) // => { ids: Set { '6f1c…' }, claims: Set { '/repo/.codebook/wiki.publish-lock.json.recovery-3f2a…' } } */
async function standingRunsOf(records) {
  const ids = new Set(), claims = new Set();
  for (const record of records) {
    const bytes = await regularBytes(record, true);
    if (bytes === undefined) continue;
    const id = wholeRecordOf(bytes)?.id;
    if (id !== undefined) ids.add(id);
    for (const claim of await claimChainOf(record, bytes)) claims.add(claim);
  }
  return { ids, claims };
}

/** The paths of the claims of a record's chain ({@link claimRecovery}): the claim named by the digest of the record's bytes, then the one named by each claim's id, up to the first name at which no claim with a record stands, or a name met before. Called by {@link standingRunsOf}. @throws The refusals of {@link stoppedClaimAt}. @example await claimChainOf('/repo/.codebook/wiki.publish-lock.json', lockBytes) // => Set { '/repo/.codebook/wiki.publish-lock.json.recovery-3f2a…' } */
async function claimChainOf(record, bytes) {
  const chain = new Set();
  for (let path = record + '.recovery-' + digest(bytes); !chain.has(path);) {
    chain.add(path);
    const claim = await stoppedClaimAt(path, true);
    // A missing claim or one without a byte ends the chain, as no claim can be named by an id it never wrote.
    if (claim?.record === undefined) break;
    path = record + '.recovery-' + claim.record.id;
  }
  return chain;
}

/** The file beside a journal or a publish lock that a name in their folder names, when the name is one a run gives such a file: a file through which a record gets its name or a clock file ({@link ORPHAN_NAME}), a recovery claim ({@link CLAIM_NAME}), or, beside the journal, a list of copies ({@link COPIES_NAME}). Called by {@link orphansBeside}. @param bases - The names of the journal and the lock, in that order. @returns The file's path, its kind (`pending`, `clock`, `claim` or `copies`) and the id its name says, none for a claim; undefined for any other name. @example orphanNamed('/repo/.codebook', 'wiki.publish-lock.json.pending-6f1c…', ['wiki.publish-journal.json', 'wiki.publish-lock.json']) // => { path: '/repo/.codebook/wiki.publish-lock.json.pending-6f1c…', kind: 'pending', id: '6f1c…' } */
function orphanNamed(folder, name, bases) {
  const base = bases.find(record => name.startsWith(record));
  if (base === undefined) return undefined;
  const rest = name.slice(base.length), path = join(folder, name), parts = ORPHAN_NAME.exec(rest);
  if (parts !== null) return { path, kind: parts[1], id: parts[2] };
  if (CLAIM_NAME.test(rest)) return { path, kind: 'claim' };
  // Only a journal has a list of copies.
  const list = base === bases[0] ? COPIES_NAME.exec(rest) : null;
  return list === null ? undefined : { path, kind: 'copies', id: list[1] };
}

/** Reads a file of {@link orphanNamed} without following a link: only a regular file, and of a record or a clock file only one of the size its kind may have ({@link PENDING_RECORD_MAX_BYTES}, {@link CLOCK_FILE_BYTES}); a list of copies is judged by its status alone, so its bytes are not read, whatever its size. Called by {@link orphansBeside}. @param orphan - The file; undefined for none. @returns The file with its status, its times as bigints, and its bytes, none for a list; undefined for none, for a link, a folder or a larger file, and for one that cannot be looked at or read. @example await readOrphan({ path: '/repo/.codebook/wiki.publish-journal.json.clock-6f1c…', kind: 'clock', id: '6f1c…' }) // => { path: '…', kind: 'clock', id: '6f1c…', status: <BigIntStats>, bytes: <Buffer 0a> } */
async function readOrphan(orphan) {
  const status = orphan === undefined ? undefined : await lstat(orphan.path, { bigint: true }).catch(() => undefined);
  if (!status?.isFile()) return undefined;
  if (orphan.kind === 'copies') return { ...orphan, status };
  if (status.size > BigInt(orphan.kind === 'clock' ? CLOCK_FILE_BYTES.length : PENDING_RECORD_MAX_BYTES)) return undefined;
  const bytes = await regularBytes(orphan.path, true).catch(() => undefined);
  return bytes === undefined ? undefined : { ...orphan, status, bytes };
}

/** A file of {@link readOrphan} with what judges it: whether no journal or lock that stands names it (`isNamedByNoRecord`; never where those could not be read), by its id for a list of copies, by the chains of claims for a claim ({@link standingRunsOf}); and the writer it names (`writer`): the whole record of a file through which a record was to get its name, with the id its name says, or the whole record of a claim that no record that stands leads to, with any id ({@link wholeRecordOf}). Called by {@link orphansBeside}. @param standing - The ids and the claims of the records that stand; undefined where they could not be read. @example withWriterOf(claim, { ids: new Set(), claims: new Set() }) // => { …claim, isNamedByNoRecord: true, writer: { pid: 4242, owner: {…}, id: '…' } } */
function withWriterOf(orphan, standing) {
  const isNamedByNoRecord = standing !== undefined && !(orphan.kind === 'claim' ? standing.claims.has(orphan.path) : standing.ids.has(orphan.id));
  const isWholeRecord = orphan.kind === 'pending' || orphan.kind === 'claim' && isNamedByNoRecord;
  return { ...orphan, isNamedByNoRecord, writer: isWholeRecord ? wholeRecordOf(orphan.bytes, orphan.id) : undefined };
}

/** Whether a file of {@link orphansBeside} was left by a run that stopped: one that names its writer ({@link withWriterOf}) once the owner gate judges that writer gone ({@link requireExited}); an empty file through which a record was to get its name, one a stop cut short, a clock file of the publisher's bytes, and a list of copies that no record that stands names, by their age alone (`hasStoodPastGrace`, {@link graceJudgeOf}); any other file was not, a claim without its writer among them. Called by {@link removeOrphansBeside}. @param ownerJudgement - The system and the places the learner confirmed gone. @example await isOrphanStopped(orphan, { system: SYSTEM_HERE, goneOwners: [] }, graceJudgeOf(journal)) // => true for a file beside the lock whose writer's process is gone */
async function isOrphanStopped({ kind, status, bytes, writer, isNamedByNoRecord }, ownerJudgement, hasStoodPastGrace) {
  if (writer !== undefined) return requireExited(writer, ownerJudgement).then(() => true, () => false);
  if (kind === 'pending') return hasStoodPastGrace(status);
  if (kind === 'clock') return (bytes.length === 0 || bytes.equals(Buffer.from(CLOCK_FILE_BYTES))) && hasStoodPastGrace(status);
  // A publish appends to its list only while its journal stands; one that no record names any more is a stopped run's once it has stood for the grace.
  return kind === 'copies' && isNamedByNoRecord && hasStoodPastGrace(status);
}

/** Removes a file of {@link orphansBeside} that a stopped run left: a record or a clock file only while it holds the bytes read ({@link removeOwnedRecord}), a list of copies only while it is the file looked at, by its device and file id ({@link removeOwnFile}). Called by {@link removeOrphansBeside}. @throws What {@link removeOwnedRecord} rejects with. @example await removeOrphan(orphan) */
const removeOrphan = orphan => orphan.kind === 'copies' ? removeOwnFile({ path: orphan.path, dev: orphan.status.dev, ino: orphan.status.ino }) : removeOwnedRecord(orphan.path, orphan.bytes);

/** Refuses a place the learner confirmed gone (`--gone-host`, `--gone-space`, one pair for each place) where no journal or lock stands, unless it is the place of the writer that a file a stopped run left beside them names ({@link orphansBeside}): a file through which a journal, a lock or a claim was to get its name, or a claim no record leads to any more, which the sweep after the recovery then ends with that pair ({@link removeOrphansBeside}); so a publish killed in a place that cannot come back, just before the link of its lock, leaves no file that no recovery can end. The writers' text reaches no refusal: the refusal names the learner's pair alone. The files are read one at a time, and of each only whether its writer is at one of those places is kept. Called by {@link openRecovery}. @param goneOwners - The places, each `{ host, space }`. @throws The refusal of {@link goneOwnerRefusalOf} for a place that no such writer names. @example await requireOrphanWritersAt(paths, [{ host: 'devbox', space: 'linux@1' }]) // throws where no file beside the Wiki folder names a writer of 'devbox' (linux@1) */
async function requireOrphanWritersAt(paths, goneOwners) {
  const named = new Set();
  // Of each file only the places its writer is at are kept, never its record, so no more than one file's bytes are held.
  for await (const orphan of orphansBeside(paths)) for (const place of goneOwners) if (isOwnerAt(orphan.writer?.owner, [place])) named.add(place);
  const unnamed = goneOwners.find(place => !named.has(place));
  if (unnamed !== undefined) throw new Error(goneOwnerRefusalOf(unnamed, undefined, []));
}

/** The judge of whether a file beside a journal has stood unchanged past {@link UNWRITTEN_RECORD_GRACE_MS} by the clock of the file system that holds it, which is read once, when it is first asked ({@link fileSystemTimeBeside}); where that clock cannot be read, no file has. Called by {@link removeOrphansBeside}. @returns The judge, given a file's status with bigint times. @example await graceJudgeOf('/repo/.codebook/wiki.publish-journal.json')(status) // => true for a file last changed a minute ago */
function graceJudgeOf(journal) {
  let now;
  return async status => {
    now ??= await fileSystemTimeBeside(journal);
    return now.failure === undefined && now.time - status.mtimeNs > BigInt(UNWRITTEN_RECORD_GRACE_MS) * NS_PER_MS;
  };
}

/** The record a file beside a journal, a claim or a lock holds when it is whole, as {@link writeWholeRecord} writes one, and the record of a journal or a lock that stands: a JSON object with a process id and the id given, or, where none is given, any id of the publisher's form ({@link isRecordId}). Called by {@link withWriterOf} and {@link standingRunsOf}. @param id - The id the file's name says; undefined for a claim or a record that stands, whose name says none. @returns The record; undefined for an empty file, one a stop cut short and any other text. @example wholeRecordOf(Buffer.from('{"pid":4242,"owner":{…},"id":"6f1c…"}'), '6f1c…') // => { pid: 4242, owner: {…}, id: '6f1c…' } */
function wholeRecordOf(bytes, id) {
  let record;
  try { record = JSON.parse(bytes); } catch { return undefined; }
  return record !== null && typeof record === 'object' && (id === undefined ? isRecordId(record.id) : record.id === id) && Number.isSafeInteger(record.pid) ? record : undefined;
}

/** Takes up the journal a stopped publish or recovery left: it must name this project and output and a known operation, each place the learner confirmed gone must be its owner's or that of a stopped recovery claim of its chain ({@link requireGoneOwnersOf}), its owner must have exited ({@link requireExited}, by `ownerJudgement`), and the path must hold before the claim ({@link claimRecovery}). Called by {@link openRecovery}. @returns The journal's record and bytes and the claims taken. @throws The refusal of a journal that is no JSON object ({@link parseRecordOf}), of a journal of another output, of a place confirmed gone that is not its owner's, of an owner that may still run and of a changed path. @example await resumeJournal(bytes, paths, requirePathHeld, { system: SYSTEM_HERE }) // => { record: { operation: 'publish', … }, bytes, claims: [{ path, bytes }] } */
async function resumeJournal(bytes, { root, output, journal }, requirePathHeld, ownerJudgement) {
  const record = parseRecordOf(bytes, 'The Wiki publication journal is invalid; it was preserved.');
  if (record?.projectRoot !== root || record.output !== output || !['publish', 'restore-manifest', undefined].includes(record.operation))
    throw new Error('The Wiki publication journal does not identify this output; inspect it without moving files.');
  await requireGoneOwnersOf(record, journal, bytes, ownerJudgement.goneOwners);
  await requireExited(record, ownerJudgement);
  await requirePathHeld();
  return { record, bytes, claims: await claimRecovery(journal, bytes, ownerJudgement) };
}

/** Starts the recovery of an edited manifest when no journal stands: where no Wiki was published yet ({@link isWikiNotYetPublished}), nothing is recovered and the answer is `no-prior-wiki`, so the sweep after this recovery ends what a first publish stopped before its journal left beside the Wiki folder, the files whose writers the places the learner confirmed gone name among them ({@link removeOrphansBeside}); otherwise the retained publication must be there, a manifest that is the retained one needs nothing, and otherwise this recovery's own journal is written ({@link manifestJournalOf}) while the path holds; a journal written after a swap is this recovery's own, and it is removed with the refusal. Called by {@link openRecovery}. @returns `{ result }` before the first Wiki and when the manifest is current; the journal's record and bytes, with no claims, otherwise. @throws The refusal of a Wiki without a retained publication, and of a changed path. @example await startManifestRecovery(paths, requirePathHeld, SYSTEM_HERE) // => { result: { status: 'published-current', output: '/repo/.codebook/wiki' } } */
async function startManifestRecovery(paths, requirePathHeld, system) {
  const { root, output, journal } = paths;
  // Before the first publish no Wiki stands and no manifest can have changed.
  if (await isWikiNotYetPublished(output)) return { result: { status: 'no-prior-wiki', output } };
  const state = await recoveryState(root, output, paths.stage);
  if (!state || !state.receipt && !state.legacyRecovery) throw new Error('No retained Wiki publication is available for recovery.');
  if (state.actual && state.actual.equals(state.bytes)) return { result: { status: 'published-current', output } };
  const record = await manifestJournalOf(state, paths, system), bytes = Buffer.from(JSON.stringify(record));
  await requirePathHeld();
  // A journal that another recovery wrote first keeps this one out (the link refuses an entry at the name), with the sentence of a journal that stands.
  await writeWholeRecord(journal, bytes, record.id).catch(cause => { throw cause.code === 'EEXIST' ? new Error(journalStandsRefusalOf(journal), { cause }) : cause; });
  await requirePathHeld().catch(async error => { await removeOwnedRecord(journal, bytes); throw error; });
  return { record, bytes, claims: [] };
}

/** Whether no Wiki was published at the output yet: no entry stands at the Wiki folder's path, and no folder in which a publish keeps the prior Wiki stands beside it ({@link keptPriorWikisBeside}), as a publish leaves one each time it replaces a Wiki; a Wiki folder missing beside such a folder was moved or removed since, which the recovery of a retained publication refuses. Called by {@link startManifestRecovery}. @example await isWikiNotYetPublished('/repo/.codebook/wiki') // => true before the first publish */
const isWikiNotYetPublished = async output => await lookAt(output) === undefined && (await keptPriorWikisBeside(output)).length === 0;

/** The folders beside the Wiki folder in which publishes keep the prior Wiki and the learner's files ({@link publishJournalOf}), known by the name the publisher gives them alone (`<output>.previous-<uuid>`, {@link isPublishersOwnName}), so a name a cloned repository gives an entry brings no text of its own into an answer; each must be a folder of its own, and a link is never followed. Called by {@link isWikiNotYetPublished} and {@link requireNoUnnamedPriorWiki}. @returns Their paths, sorted; none where the folder that holds the Wiki folder is missing. @throws What listing that folder or a look at an entry rejects with, other than a missing one. @example await keptPriorWikisBeside('/repo/.codebook/wiki') // => ['/repo/.codebook/wiki.previous-6f1c2a7e-…'] */
async function keptPriorWikisBeside(output) {
  const folder = dirname(output), kept = [];
  const names = await readdir(folder).catch(error => { if (isMissing(error)) return []; throw error; });
  for (const name of names.sort()) {
    const path = join(folder, name);
    // Only a folder of the publisher's own name form counts; a link at such a name is no folder of its own.
    if (isPublishersOwnName(path, output, '.previous-') && (await lookAt(path))?.isDirectory()) kept.push(path);
  }
  return kept;
}

/** The journal of a recovery of an edited manifest: the retained manifest's digest, the edited one's (null for a missing manifest), where the edit is kept beside the Wiki and where the staging file goes, by a new id, the prepared stage of a legacy adoption, and its owner as `system` tells it ({@link ownerHere}). Called by {@link startManifestRecovery}. @example await manifestJournalOf(state, paths, SYSTEM_HERE) // => { projectRoot: '/repo', output: '/repo/.codebook/wiki', operation: 'restore-manifest', … } */
async function manifestJournalOf(state, { root, output, stage }, system) {
  const id = randomUUID();
  return { projectRoot: root, output, operation: 'restore-manifest', pid: process.pid, owner: await ownerHere(system), id, manifestSha256: digest(state.bytes),
    modifiedManifestSha256: state.actual ? digest(state.actual) : null,
    modifiedManifestBackup: output + '.modified-manifest-' + id + '.json', temporaryManifest: join(output, '.codebook-restore-' + id + '.json'), sourceStage: state.legacyRecovery ? stage : undefined };
}

/** Whether a metadata recovery journal is whole: the retained manifest's digest, the edited one's or null, its id, and the paths of the kept edit and of the staging file that id names. Called by {@link recoverManifestJournal}. @example isManifestJournal(record, '/repo/.codebook/wiki') // => true for a journal the publisher wrote */
const isManifestJournal = (record, output) => HASH.test(record.manifestSha256) && (record.modifiedManifestSha256 === null || HASH.test(record.modifiedManifestSha256)) &&
  isRecordId(record.id) && record.modifiedManifestBackup === output + '.modified-manifest-' + record.id + '.json' && record.temporaryManifest === join(output, '.codebook-restore-' + record.id + '.json');

/** The refusal of a metadata recovery journal whose prepared stage of a legacy adoption ({@link manifestJournalOf}) is a name the recovery may not take ({@link isNameableStage}): the recovery would read that stage, and the refusal of a read names it. Read by {@link recoverManifestJournal}. */
const UNREAD_SOURCE_STAGE_REFUSAL = 'The prepared stage the Wiki metadata recovery journal names comes from the journal alone, so it was not read and is not repeated here. Nothing was moved, and the journal was kept. Run --recover with --stage set to the candidate you prepared.';

/** Recovers an edited manifest by its journal ({@link restoreManifestHeld}). Called by {@link runRecovery}. @returns `manifest-restored`, with where the edit is kept; undefined for a superseded recovery, which leaves no result: its journal is removed and the recovery runs again. @throws The refusal of an invalid journal, that of a prepared stage named by the journal alone ({@link UNREAD_SOURCE_STAGE_REFUSAL}), and what the restore refuses. @example await recoverManifestJournal(record, paths, requirePathHeld, false) // => { status: 'manifest-restored', output: '/repo/.codebook/wiki', modifiedManifestBackup: '/repo/.codebook/wiki.modified-manifest-….json' } */
async function recoverManifestJournal(record, paths, requirePathHeld, isResumed) {
  const { output } = paths;
  if (!isManifestJournal(record, output)) throw new Error('The Wiki metadata recovery journal is invalid.');
  // The prepared stage of a legacy adoption is read, and a refusal of the file system names it: a stage by a name of the journal's own is not read.
  if (record.sourceStage !== undefined && !isNameableStage(record.sourceStage, paths)) throw new Error(UNREAD_SOURCE_STAGE_REFUSAL);
  return restoreManifestHeld(record, paths, requirePathHeld, isResumed).then(
    () => ({ status: 'manifest-restored', output, modifiedManifestBackup: record.modifiedManifestSha256 === null ? undefined : record.modifiedManifestBackup }),
    error => { if (error.isSupersededRestore) return undefined; throw error; });
}

/** Whether a path a publish journal names is an entry of its own directly beside the output, in the normal form the publisher writes it in: a journal a cloned repository carries can name the output's parent followed by `..` or `.`, whose parent folder is the output's too, and the recovery would take the folder it leads to (the project root, the output's parent) for the candidate and remove its files. The resolved path must be the path itself, so no `..`, `.`, doubled or trailing separator stands in it, and its name must be neither empty nor the output's. Called by {@link requirePublishJournal} for the stage and by {@link isSiblingBackup}. @example isSiblingPath('/repo/.codebook/..', '/repo/.codebook/wiki') // => false */
const isSiblingPath = (path, output) => typeof path === 'string' && resolve(path) === path && basename(path) !== '' && dirname(path) === dirname(output) && path !== output;

/** Whether a publish journal names no backup, or a backup beside the output in its normal form ({@link isSiblingPath}) under the name the publisher gives it ({@link isPublishersOwnName}): the backup is named in the recovery's answer and refusals, so a journal a cloned repository carries brings no text of its own into them. Called by {@link requirePublishJournal}. @example isSiblingBackup('/repo/.codebook/wiki.previous-6f1c2a7e-…', '/repo/.codebook/wiki') // => true */
const isSiblingBackup = (backup, output) => backup === undefined || isSiblingPath(backup, output) && isPublishersOwnName(backup, output, '.previous-');

/** Whether a path is a name the publisher gives an entry beside the output by itself: the output's path, the kind (`.previous-` for the kept prior Wiki, `.stage-` for the candidate --prepare names without --stage) and a random UUID ({@link isRecordId}), so it holds no text but the output's own and hex. Called by {@link isSiblingBackup} and {@link isNameableStage}. @example isPublishersOwnName('/repo/.codebook/wiki.stage-6f1c2a7e-…', '/repo/.codebook/wiki', '.stage-') // => true */
const isPublishersOwnName = (path, output, kind) => path.startsWith(output + kind) && isRecordId(path.slice((output + kind).length));

/** Whether a stage a journal names holds no text of the journal's own, so the recovery may read it and name it to the agent: the name --prepare gives a candidate ({@link isPublishersOwnName}), or the stage the caller gave with --stage now; an agent's own name is not, to a recovery not given it again. Called by {@link nameableStageOf} for a publish journal's candidate and by {@link recoverManifestJournal} for a metadata recovery journal's prepared stage. @example isNameableStage('/repo/.codebook/next $(touch x)', { output: '/repo/.codebook/wiki', stage: undefined }) // => false */
const isNameableStage = (stage, paths) => typeof stage === 'string' && (stage === paths.stage || isPublishersOwnName(stage, paths.output, '.stage-'));

/** The stage of a publish journal as the recovery may name it to the agent ({@link isNameableStage}); undefined otherwise. Called by {@link recoverPublishJournal}, {@link restoreCandidateOfJournal} and {@link restoreStoppedCandidate}, whose gate refuses a candidate that holds what a stopped publish left and that it may not name, before it changes anything in it. @example nameableStageOf({ stage: '/repo/.codebook/next $(touch x)' }, { output: '/repo/.codebook/wiki', stage: undefined }) // => undefined */
const nameableStageOf = (record, paths) => isNameableStage(record.stage, paths) ? record.stage : undefined;

/** The refusal of a recovery that did not put back the candidate a journal names by a name the recovery may not take or repeat ({@link isNameableStage}): one that holds something a stopped publish may have left ({@link restoreStoppedCandidate}), or whose look failed with a refusal that names it ({@link restoreCandidateOfJournal}). Nothing in the candidate was changed and the journal is kept; the agent is sent to the recovery with the --stage it prepared, and, where that cannot match because the journal names another folder (a journal a cloned repository carries), to the learner, so no run of the same command answers the same sentence for good. Read by {@link restoreStoppedCandidate} and {@link restoreCandidateOfJournal}. */
const UNREPEATED_STAGE_REFUSAL = 'The candidate the Wiki publication journal names was not put back as prepared, and the journal was kept. Its name comes from the journal alone, so it is not repeated here, and nothing in it was changed. Run --recover with --stage set to the candidate you prepared. If that gives this answer again, the journal does not name your candidate: show the journal to the learner, and do not delete it.';

/** Puts back the candidate of a stopped publish ({@link restoreStoppedCandidate}) and answers its refusal without the candidate's name where the recovery may not name it ({@link nameableStageOf}) and the refusal holds the candidate's path, as a refusal of the file system or of a hold does for the path of a file or a folder in it: the refusal is then {@link UNREPEATED_STAGE_REFUSAL}, with the one it replaces as its cause, so no text of the journal's reaches the agent. The path is matched whole, not the candidate's name alone: a fixed refusal of the publisher's own, such as {@link SIBLING_JOURNAL_REFUSAL}, may hold a word that is also the candidate's name (`Wiki`), and it passes unchanged, so the agent is not sent round to a --stage that cannot match. Called by {@link recoverPublishJournal}, {@link keepCurrentWiki} and {@link restorePriorWiki}. @returns The paths of the copies that changed after they were checked and were kept ({@link restoreStoppedCandidate}). @throws The refusal, or the one that names no candidate. @example await restoreCandidateOfJournal(record, wiki, paths, requirePathHeld) */
const restoreCandidateOfJournal = (record, wiki, paths, requirePathHeld) => restoreStoppedCandidate(record, wiki, paths, requirePathHeld).catch(error => {
  throw nameableStageOf(record, paths) === undefined && String(error?.message).includes(record.stage) ? new Error(UNREPEATED_STAGE_REFUSAL, { cause: error }) : error;
});

/** Whether a publish journal names the generations it moves: the new manifest's digest, whether the prior Wiki was adopted as legacy and, with a backup, the prior manifest's digest. Called by {@link requirePublishJournal}. @example namesGenerations({ manifestSha256: '…', priorLegacy: false }) // => true for a journal without a backup */
const namesGenerations = record => HASH.test(record.manifestSha256) && typeof record.priorLegacy === 'boolean' && (record.backup === undefined || HASH.test(record.priorManifestSha256));

/** Whether a publish journal's stage is, on this file system, the Wiki folder or the kept prior Wiki under another name: a file system that ignores the case of names (macOS, Windows), or that takes a short name or a name with a trailing dot for the same entry (Windows), gives one folder several names beside the output, and the recovery would take the Wiki for the candidate and remove the learner's files from it, each the same bytes as itself. The stage is one of them by device and file id ({@link isSameFileId}), or by its real path, which `realpath` names as `realpath.native` does: in the case, the long name and the form without a trailing dot that the folder has on macOS and Windows, so a volume that answers a file id of 0 for every entry (some SMB and FAT volumes) is judged too. Called by {@link requireStageOfItsOwn}. @example await isOtherNameOfAGeneration('/repo/.codebook/WIKI', '/repo/.codebook/wiki', undefined) // => true where names of another case name one folder */
async function isOtherNameOfAGeneration(stage, output, backup) {
  const [stageLook, ...generationLooks] = await Promise.all([stage, output, backup].map(entryLookOf));
  return generationLooks.some(look => isSameFileId(stageLook.status, look.status) || stageLook.real !== undefined && stageLook.real === look.real);
}

/** How the file system names an entry: its status, read without following it and with bigint ids, and its real path; each undefined where it cannot be read, as for a missing entry, and both for no path. Called by {@link isOtherNameOfAGeneration}. @example await entryLookOf('/repo/.codebook/WIKI') // => { status: <BigIntStats>, real: '/repo/.codebook/wiki' } where names of another case name one folder */
const entryLookOf = async path => path === undefined ? {} : { status: await lstat(path, { bigint: true }).catch(() => undefined), real: await realpath(path).catch(() => undefined) };

/** Whether two statuses, both read, name one file by a file id that tells: the same device and file id ({@link isSameFile}), the id not 0, which some volumes answer for every entry. Called by {@link isOtherNameOfAGeneration}. @example isSameFileId({ dev: 1n, ino: 0n }, { dev: 1n, ino: 0n }) // => false */
const isSameFileId = (status, other) => status !== undefined && other !== undefined && status.ino !== 0n && isSameFile(status, other);

/** The refusal of a publish journal that names no sibling stage or backup of its own. Read by {@link requirePublishJournal} and {@link requireStageOfItsOwn}. */
const SIBLING_JOURNAL_REFUSAL = 'The Wiki publication journal does not identify a sibling stage/backup.';

/** Refuses a publish journal whose stage is, as the folders stand now, the Wiki folder or the kept prior Wiki under another name ({@link isOtherNameOfAGeneration}). Called by {@link requirePublishJournal} before anything the journal names is read or moved, and by {@link restoreStoppedCandidate} before each removal and write in the candidate, since a Wiki folder that was missing at the first check may stand by then, moved back from its backup name ({@link restorePriorWiki}). @throws The refusal of {@link SIBLING_JOURNAL_REFUSAL}; the journal is preserved. @example await requireStageOfItsOwn({ stage: '/repo/.codebook/WIKI', backup: undefined }, '/repo/.codebook/wiki') // throws where names of another case name one folder */
async function requireStageOfItsOwn(record, output) {
  if (await isOtherNameOfAGeneration(record.stage, output, record.backup)) throw new Error(SIBLING_JOURNAL_REFUSAL);
}

/** Refuses a publish journal that names no sibling stage or backup, a stage that is the Wiki folder or the kept prior Wiki under another name ({@link requireStageOfItsOwn}), or, for this version's publish, not the generations it moves. Called by {@link recoverPublishJournal} before anything the journal names is read or moved. @throws The refusal of the journal; it is preserved. @example await requirePublishJournal(record, '/repo/.codebook/wiki') */
async function requirePublishJournal(record, output) {
  if (!isSiblingPath(record.stage, output) || !isSiblingBackup(record.backup, output)) throw new Error(SIBLING_JOURNAL_REFUSAL);
  await requireStageOfItsOwn(record, output);
  if (record.operation === 'publish' && !namesGenerations(record)) throw new Error('The Wiki publication journal is missing generation identity; it was preserved.');
}

/** The part of a recovery's answer that names the copies of the learner's files in the candidate that changed after the recovery checked them and were kept ({@link restoreStoppedCandidate}), by their paths in the candidate, without their bytes; nothing where none was kept, so the answer stays as it was. Called by {@link recoverPublishJournal}, {@link keepCurrentWiki} and {@link restorePriorWiki}. @example changedFilesKeptOf(['manual.txt']) // => { changedFilesKept: ['manual.txt'] } */
const changedFilesKeptOf = changedCopies => changedCopies.length > 0 ? { changedFilesKept: changedCopies } : {};

/** Recovers a stopped publish by its journal: the Wiki that stands is kept ({@link keepCurrentWiki}), else the kept prior Wiki is moved back ({@link restorePriorWiki}), else there was none and the candidate is reported where the recovery may name it ({@link nameableStageOf}). The record's retained manifest decides which generation stands; an edit of the published manifest since is left to the next recovery. Called by {@link runRecovery}. @returns `published-or-restored`, `previous-restored` or `no-prior-wiki`, the last with the stage only where the recovery may name it; each with `changedFilesKept` where copies of the learner's files changed while the candidate was put back and were kept ({@link changedFilesKeptOf}). @throws The refusal of an invalid journal, and what the steps refuse. @example await recoverPublishJournal(record, paths, requirePathHeld) // => { status: 'no-prior-wiki', stage: '/repo/.codebook/next' } */
async function recoverPublishJournal(record, paths, requirePathHeld) {
  const { root, output } = paths;
  await requirePublishJournal(record, output);
  const current = await inspectOutput(output, root, { allowLegacy: record.operation === undefined || record.priorLegacy === true, allowManifestDrift: true });
  if (current) return keepCurrentWiki(record, current, paths, requirePathHeld);
  if (record.backup) return restorePriorWiki(record, paths, requirePathHeld);
  const changedCopies = await restoreCandidateOfJournal(record, null, paths, requirePathHeld);
  return { status: 'no-prior-wiki', stage: nameableStageOf(record, paths), ...changedFilesKeptOf(changedCopies) };
}

/** Keeps the Wiki that stands after a stopped publish: for this version's publish it must be the prior or the new generation, and the new one must have its record. What the stopped publish left in its candidate goes ({@link restoreCandidateOfJournal}) whichever generation stands: the manifest's digest cannot tell them apart for a candidate byte-identical to the Wiki (prepared and published without an edit), and a candidate that became the Wiki is gone, which that step leaves at once. Called by {@link recoverPublishJournal}. @returns `published-or-restored`, with the backup the journal names and the kept changed copies ({@link changedFilesKeptOf}). @throws The refusal of a Wiki of neither generation, and of a new one without its record. @example await keepCurrentWiki(record, current, paths, requirePathHeld) // => { status: 'published-or-restored', output: '/repo/.codebook/wiki', previousOutput: undefined } */
async function keepCurrentWiki(record, current, paths, requirePathHeld) {
  const isPublish = record.operation === 'publish', isNewGeneration = digest(current.bytes) === record.manifestSha256;
  if (isPublish && ![record.manifestSha256, record.priorManifestSha256].includes(digest(current.bytes)))
    throw new Error('The current Wiki does not match the interrupted publication.');
  if (isPublish && isNewGeneration && !current.receipt)
    throw new Error('The newly published Wiki is missing its publication record.');
  const changedCopies = await restoreCandidateOfJournal(record, current, paths, requirePathHeld);
  return { status: 'published-or-restored', output: paths.output, previousOutput: record.backup, ...changedFilesKeptOf(changedCopies) };
}

/** Moves the prior Wiki a stopped publish kept beside the Wiki folder back into its place: it is read and moved there, so it is held to the rule of the output ({@link requireRegularFolder}) and must be the generation the journal names by its record's retained manifest, whatever its manifest holds now (an edit made after the publish's last check is restored by the next recovery, as one of the standing Wiki is); then what the stopped publish left in its candidate goes ({@link restoreCandidateOfJournal}). Called by {@link recoverPublishJournal}. @returns `previous-restored`, with the kept changed copies ({@link changedFilesKeptOf}). @throws The refusal of a kept Wiki that is no folder of its own or of another generation, and of a changed path. @example await restorePriorWiki(record, paths, requirePathHeld) // => { status: 'previous-restored', output: '/repo/.codebook/wiki' } */
async function restorePriorWiki(record, paths, requirePathHeld) {
  const { root, output } = paths;
  await requireRegularFolder(record.backup, root, paths.isOutputInProject, backupRefusalOf);
  // The kept prior Wiki's manifest may have been edited since the publish's last check, as the standing Wiki's may: its record's retained manifest decides, and the next recovery restores the edit.
  const prior = await inspectOutput(record.backup, root, { allowLegacy: true, allowManifestDrift: true, output });
  if (!prior || record.priorManifestSha256 && digest(prior.bytes) !== record.priorManifestSha256) throw new Error('The prior Wiki does not match the publication journal.');
  await requirePathHeld();
  await renameRetried(record.backup, output);
  const changedCopies = await restoreCandidateOfJournal(record, prior, paths, requirePathHeld);
  return { status: 'previous-restored', output, ...changedFilesKeptOf(changedCopies) };
}


/** The words of a page of the plan that is not written yet, in a preview. */
const NOT_WRITTEN = '<p>This page is not written yet.</p>';

/** Reads the source files a draft needs, each once: its hash for the index, and its lines for the citations. A file that cannot be read is left out, and so is a link to a place that the plan leaves out. Called by {@link indexOfDraft}. */
async function readSources(root, paths, { cited, isOpen, readFigureSource }) {
  const hashes = new Map(), lines = new Map();
  for (const path of paths) {
    const found = await projectFileOf(root, path), bytes = found && isOpen(found.place) ? await readFile(found.file).catch(() => undefined) : undefined;
    if (bytes === undefined) continue;
    hashes.set(path, digest(bytes));
    if (cited.has(path)) lines.set(path, readFigureSource(linesOfText(bytes.toString('utf8')), path));
  }
  return { hashes, lines };
}

/** Tells the revision a draft is made from and which files differ from it. Called by {@link manifestOfDraft}. @param indexed - The files of the index, by path. */
async function generatedOf(root, indexed, system) {
  const git = await gitOnPath(root, system), run = args => system.runWhole(git, ['-C', root, '-c', 'core.fsmonitor=false', ...args], { ...system.environment, GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }, GIT_LIST_MAX_BYTES);
  const head = git === undefined ? undefined : await run(['rev-parse', '--verify', 'HEAD']), at = new Date().toISOString();
  if (head === undefined || head.error) return { at, workingTree: 'No Git revision' };
  // Only below the project's own folder: it can be a part of a larger repository.
  const changed = await run(['diff', '--name-only', '--relative', '--no-renames', '-z', 'HEAD', '--', '.']), tracked = await run(['ls-files', '-z', '--', '.']);
  return { revision: head.stdout.trim(), at, workingTree: changed.error || tracked.error ? 'Unknown' : workingTreeOf(changed.stdout.split('\0').filter(Boolean), new Set(tracked.stdout.split('\0')), indexed) };
}

/** Says how the working tree differs from its revision. A file of the index that Git does not track, or ignores, differs too: the revision alone does not give its text. Called by {@link generatedOf}. @example workingTreeOf(['a.ts'], new Set(['a.ts']), new Map([['a.ts', '…'], ['new.ts', '…']])) // => 'Changed: a.ts, new.ts' */
function workingTreeOf(changed, tracked, indexed) {
  const all = [...changed, ...[...indexed.keys()].filter(path => !tracked.has(path))];
  if (!all.length) return 'clean';
  return `Changed: ${all.slice(0, MAX_NAMED_PLACES).join(', ')}${all.length > MAX_NAMED_PLACES ? ` and ${all.length - MAX_NAMED_PLACES} more` : ''}`;
}

/** Takes out of a page what a wrong citation has already been named for, so that the renderer tells what else is wrong with it: links without a line, and figures. Called by {@link publishWikiDraft}. */
function withoutCitations({ diagrams: _diagrams, explainers: _explainers, ...page }) {
  const contentHtml = page.contentHtml.replace(/<figure\s+data-codebook-(?:diagram|explainer)=["'][^"']*["']\s*>\s*<\/figure>/g, '').replace(/\shref=(["'])source:[^]*?\1/g, '');
  return { ...page, contentHtml };
}

/**
 * Publishes the Wiki that a chat has written as a draft, or draws the pages it has written so far.
 *
 * Why: a chat that puts a Wiki together itself first writes a program for it, and most refusals came from such programs. Codebook knows the hashes, the revision, the lines and the addresses, so it fills them in and the chat writes pages.
 * Called by the command line for `--draft`. A preview stands in the scratch folder and never in the candidate, so that a part of the pages can be looked at.
 *
 * @param options.draftDirectory - The draft's folder, as `--prepare` answered it.
 * @param options.renderOnly - Draw the written pages and publish nothing.
 * @returns For a preview its folder, the chapters and the pages that are still missing; for a publish the answer of {@link publishWiki}.
 * @throws All problems of the draft in one refusal.
 */
export async function publishWikiDraft({ projectRoot, outputDirectory, draftDirectory, readAgain = [], renderOnly = false, system = SYSTEM_HERE }) {
  const { root, output } = await locations(projectRoot, outputDirectory, undefined, { refuseScratch: true });
  const { scratch, draftFolder, run } = await draftAt(draftDirectory, root, output);
  const draft = await readDraft(draftFolder), written = draft.pages.filter(page => page.contentHtml !== undefined), missing = draft.pages.filter(page => page.contentHtml === undefined).map(page => page.path);
  if (!written.length) throw new Error(draftRefusalOf([...draft.problems, ...(missing.length ? [`No page is written yet. Write ${missing[0]} into ${draftFolder}, from its first <h2> down.`] : [])]));
  await noteReadAgain(scratch, root, readAgain);
  const problems = [...draft.problems, ...languageProblemsOf(draft, run)], { manifest, images, faulty } = await manifestOfDraft(draft, written, { root, output, system, run, problems });
  await noteNewFiles(scratch, written, manifest);
  // Asked after the files were read for the index: one that is saved in between is noticed here, and one that is saved later by the renderer.
  const changed = namedWithPages(await changedSourcesOf({ scratch, draft: draftFolder }, root));
  if (!renderOnly) problems.push(...await unfinishedPartsOf({ missing, changed, scratch }));
  const drawn = await drawnUnlessRefused(manifest, { problems, faulty, root, output, missing, system });
  if (renderOnly) return { ...await previewOf(manifest, drawn, { scratch, draftFolder, missing }), ...(changed.length ? { changedSources: named(changed) } : {}) };
  const stage = await filledCandidateOf(run, { root, output, draftFolder, manifest, images });
  return publishWiki({ projectRoot: root, outputDirectory: output, stageDirectory: stage, isFromDraft: true, system });
}

/** Draws the written pages before anything is written into the candidate. Called by {@link publishWikiDraft}. @param options.problems - What is wrong with the draft already. @param options.faulty - The pages of which it is. @returns The drawn pages. @throws All of it in one refusal, with what the renderer refuses. */
async function drawnUnlessRefused(manifest, { problems, faulty, ...places }) {
  const pages = manifest.pages.map(page => faulty.has(page.path) ? withoutCitations(page) : page);
  const { refusal, ...drawn } = await drawnOf({ ...manifest, pages }, places).catch(error => ({ refusal: error }));
  // Each problem that the renderer names counts, so that the first line says how many there are.
  if (problems.length) throw new Error(draftRefusalOf([...problems, ...refusal === undefined ? [] : refusal.problems ?? [refusal.message]]));
  if (refusal !== undefined) throw refusal;
  return drawn;
}

/** Tells of a language that is missing or no tag. An update of a Wiki that never named its language is told so by its preparation and not refused. Called by {@link publishWikiDraft}. */
function languageProblemsOf({ language }, { baseline }) {
  const isRight = language === undefined ? baseline !== null : typeof language === 'string' && LANGUAGE_TAG.test(language);
  return isRight ? [] : ['wiki.json needs “language”, the tag of the language you write in, as en, ja or pt-BR.'];
}

/** Tells what keeps a draft from being published although it can be looked at: pages that are not written, and files that changed since they were read. Called by {@link publishWikiDraft}. */
async function unfinishedPartsOf({ missing, changed, scratch }) {
  const problems = missing.length ? [`These pages of wiki.json are not written: ${missing.join(', ')}. Write them, or take them out of wiki.json. To look at the written ones, add --render-only.`] : [];
  if (!changed.length) return problems;
  // A chat that has to read each of them again needs the names of all.
  const list = join(scratch, CHANGED_LIST), isCut = changed.length > MAX_NAMED_PLACES;
  if (isCut) await writeFile(list, changed.join('\n') + '\n');
  return [...problems, `These cited files are no longer the text their pages were written from: ${named(changed).join('; ')}${isCut ? ` (the whole list: ${list})` : ''}. Read each again and correct what is no longer true, also on pages that do not cite it. Then run the same command with --read-again and the file’s path, once for each.`];
}

/** Finds the draft a command names, and Codebook's record of it. Called by {@link publishWikiDraft}. @throws When the folder is no draft of this project and output. */
async function draftAt(draftDirectory, root, output) {
  const draftFolder = await realpath(resolve(draftDirectory)).catch(() => resolve(draftDirectory)), scratch = dirname(draftFolder);
  const run = await ownRecordOf(scratch);
  if (basename(draftFolder) !== DRAFT_FOLDER || run === undefined || !isSameProjectRoot(run.repositoryRoot, root) || run.output !== output) throw new Error(`${draftFolder} is no draft that --prepare made for this project and this output. Name the folder that its answer calls “draft”.`);
  return { draftFolder, scratch, run };
}

/** Finds the name under which a file is listed: on a disk that takes `Src/A.ts` for `src/a.ts` a chat may write either. Called by {@link noteReadAgain}. */
const listedNameOf = (path, known) => Object.hasOwn(known, path) ? path : Object.keys(known).find(name => name.toLowerCase() === path.toLowerCase()) ?? path;

/** Notes the text of cited files that came into the project after the preparation, at the first look at a page that cites them, so that a later change of theirs is noticed as well. Called by {@link publishWikiDraft}. */
async function noteNewFiles(scratch, written, { includedSources }) {
  const known = await knownMarksOf(scratch), hashes = new Map(includedSources.map(({ path, sha256 }) => [path, sha256]));
  const added = [...citedFilesOf(written, path => hashes.has(path) && !Object.hasOwn(known, path), sourceOfLink)];
  if (added.length) await writeMarks(scratch, { ...known, ...Object.fromEntries(added.map(path => [path, hashes.get(path)])) });
}

/** Writes the list of what the source files are known by. It changes its place whole, so a run that ends in between leaves the one before. Called by {@link noteNewFiles} and {@link noteReadAgain}. */
async function writeMarks(scratch, known) {
  const file = join(scratch, SOURCE_MARKS), next = `${file}.next-${randomUUID()}`;
  await writeFile(next, JSON.stringify(known) + '\n', { flag: 'wx' });
  await renameRetried(next, file);
}

/** Notes that the chat read changed files again: their text of now is the one its pages tell of. Called by {@link publishWikiDraft} for `--read-again`. @throws When a named file is none of the project's. */
async function noteReadAgain(scratch, root, paths) {
  if (!paths.length) return;
  const known = await knownMarksOf(scratch);
  for (const named of paths) {
    const path = listedNameOf(relative(root, resolve(root, named)).split(sep).join('/'), known), mark = await markOf(root, path, HASH.test(known[path]));
    if (mark === undefined) throw new Error(`--read-again ${named} names no file of this project that a Wiki can cite.`);
    known[path] = mark;
  }
  await writeMarks(scratch, known);
}

/** Reads the files whose text a draft needs and answers how its pages ask for them. Called by {@link manifestOfDraft}. @returns The hash of each file of the index, and the endings by which the index was made. */
async function indexOfDraft(draft, written, manifest, { root, output, system }) {
  const isOpen = path => !isExcludedPath(path, draft.excludedPaths), files = (await draftFilesOf(root, await projectFilesOf(root, output, system), manifest, system)).filter(isOpen);
  const known = new Set(files), cited = citedFilesOf(written, path => known.has(path), sourceOfLink), earlier = [...indexedPathsOf(manifest)].filter(path => known.has(path));
  // An update reads at least what the Wiki read before it, also a kind of file that no page cites.
  const kinds = [...new Set([...indexedKindsOf([...cited, ...earlier]), ...manifest?.indexedKinds ?? []])].sort();
  const sources = await sourcesAmong(files, root, { excludedPaths: draft.excludedPaths, kinds, system });
  return { ...await readSources(root, new Set([...sources, ...cited, ...earlier]), { cited, isOpen, readFigureSource: cited.size ? await loadFigureReader() : undefined }), kinds };
}

/**
 * Puts the sources of a page behind one gate, as its figures are: a value that one of its files hides is hidden in its other files too, so nothing that Codebook copies from them can show it.
 * Called by {@link manifestOfDraft} for a page of the draft and by {@link writeBackDraft} for a published one. The renderer looks once more at the finished page, with the files that its figures read by themselves.
 * @param paths - The files that the page cites.
 * @param lines - The sources by path, as {@link readSources} and {@link indexedLinesOf} read them.
 * @returns How the page asks for a source: `raw`, `shown`, and whether words repeat a hidden value of any file of the page.
 */
function gatedSourcesOf(paths, lines) {
  const sources = [...paths].filter(path => lines.has(path)).map(path => [path, lines.get(path)]), [[, first] = [], ...others] = sources;
  const gate = first?.gateWith(others.map(([, source]) => source)), repeatsHidden = words => sources.some(([, source]) => source.repeatsHidden(words)) || gate.repeatIn(words) !== undefined;
  const shown = new Map(sources.map(([path, source]) => [path, { raw: source.raw, shown: source.behind(gate).shown, repeatsHidden }]));
  return path => shown.get(path);
}

/** Puts the manifest of a draft together: index, revision, addresses, and a stand-in for each page that is not written yet. Called by {@link publishWikiDraft}. @param options.problems - Takes what is wrong with the pages. @returns The manifest, its images, and the pages of which something is wrong already. */
async function manifestOfDraft(draft, written, { root, output, system, run, problems }) {
  const published = run.baseline === null ? undefined : await publishedManifestOf(output, root), { hashes, lines, kinds } = await indexOfDraft(draft, written, published?.manifest, { root, output, system });
  const addressOf = (path, line) => `vscode://laststance.codebook/source?${String(new URLSearchParams({ root, path, line: String(line), sha256: hashes.get(path) })).replaceAll('+', '%20')}`;
  const indexed = new Map(published?.manifest.includedSources.map(({ path, sha256 }) => [path, sha256])), kept = new Set((run.withoutWords ?? []).map(({ path, line }) => `${path}:${line}`));
  // Such a link stood in the published Wiki, and its file is still the same.
  const isKeptLine = ({ path, line }) => kept.has(`${path}:${line}`) && indexed.get(path) === hashes.get(path);
  const faulty = new Set(), standInSource = [{ path: [...hashes.keys()][0], line: 1 }];
  const drawn = new Map(written.map(page => {
    const before = problems.length, tools = { has: path => hashes.has(path), isKeptLine, sourceOf: gatedSourcesOf(citedFilesOf([page], path => lines.has(path), sourceOfLink), lines), addressOf, textOf: articleTextOf, problems };
    const made = pageOf(page, tools);
    if (problems.length > before) faulty.add(page.path);
    // Without a source of its own a page is refused in any case; the renderer shall tell what else is wrong with it.
    return [page.path, made.sources.length ? made : { ...made, sources: standInSource }];
  }));
  const standIn = page => ({ path: page.path, section: page.section, title: page.title, ...(page.parent === undefined ? {} : { parent: page.parent }), contentHtml: NOT_WRITTEN, sources: standInSource, outline: [] });
  const shown = new Set([...drawn.values()].flatMap(imagesShownBy)), images = draft.images.filter(name => shown.has(name)), generated = await generatedOf(root, hashes, system);
  const manifest = {
    schemaVersion: 1, readerVersion: 2, repositoryRoot: root, generated, ...(draft.language === undefined ? {} : { language: draft.language }),
    includedSources: [...hashes].map(([path, sha256]) => ({ path, sha256 })).sort((one, other) => one.path < other.path ? -1 : 1), indexedKinds: kinds, excludedPaths: draft.excludedPaths,
    // The words of the citations hold for this text alone; a later release knows by this time whether the list is still its own.
    citedAt: generated.at, assets: images, pages: draft.pages.map(page => drawn.get(page.path) ?? standIn(page)),
  };
  return { manifest, images, faulty };
}

/** Lists the images of the Wiki that a page shows or links to, by their paths in it. Called by {@link manifestOfDraft}. @example imagesShownBy({ path: 'guides/a.html', contentHtml: '<img src="my%20shot.png" alt="">' }) // => ['guides/my shot.png'] */
function imagesShownBy({ path, contentHtml }) {
  const paths = [];
  withAttributeValues(contentHtml, (name, value, written) => {
    // Read as the renderer reads it, which refuses a page whose image is not there.
    if (['src', 'href'].includes(name)) paths.push(linkedPathOf(path, browserAddressText(written).split('#', 1)[0]));
    return value;
  });
  return paths;
}

/** Fills the candidate of a draft with its manifest and images, and takes away the images of the Wiki before that no page shows any more. Called by {@link publishWikiDraft}. @returns The candidate's folder. @throws When the candidate is gone, as after its publish. */
async function filledCandidateOf(run, { root, output, draftFolder, manifest, images }) {
  const { stage } = await locations(root, output, run.stage, { refuseScratch: true });
  await requireNoLinkIn(stage, [MANIFEST, ...images]);
  const before = await readFile(join(stage, MANIFEST), 'utf8').then(JSON.parse).catch(() => ({})), gone = (before.assets ?? []).filter(name => safePath(name) && !images.includes(name));
  await requireNoLinkIn(stage, gone);
  if (!(await lookAt(stage))?.isDirectory()) throw new Error('This draft was published already, or its candidate was removed. To change the Wiki, run --prepare: it writes the published pages into a new draft.');
  for (const name of gone) await unlink(join(stage, name)).catch(error => { if (!isMissing(error)) throw error; });
  await writeFile(join(stage, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  for (const name of images) { await mkdir(dirname(join(stage, name)), { recursive: true }); await writeFile(join(stage, name), await readFile(join(draftFolder, name))); }
  return stage;
}

/** Refuses a candidate in which a link stands where a file is written or removed, before anything is: it would reach a file outside. Called by {@link filledCandidateOf}. */
async function requireNoLinkIn(stage, names) {
  for (const name of names) {
    const link = await linkOnWayTo(stage, name);
    if (link !== undefined) throw new Error(`${join(stage, link)} is a link, and Codebook writes through none. Remove the link and publish again.`);
  }
}

/** Draws the pages of a draft. A link to a place on a page that is not written yet is taken for the page. Called by {@link publishWikiDraft}. */
function drawnOf(manifest, { root, output, missing, system }) {
  const absent = new Set(missing), isAbsent = (page, path) => absent.has(join(dirname(page.path), path).split(sep).join('/'));
  const pages = manifest.pages.map(page => ({ ...page, contentHtml: page.contentHtml.replace(/(href=["'])([^"'#:]+)#[^"']*(["'])/g, (link, start, path, end) => isAbsent(page, path) ? `${start}${path}${end}` : link) }));
  return renderWikiPages({ ...manifest, pages }, { projectRoot: root, outputDirectory: output, readEarlier: earlierReaderOf(root, system) });
}

/** Writes the drawn pages of a draft into the scratch folder. Called by {@link publishWikiDraft}. */
async function previewOf(manifest, { pages: rendered, notCited }, { scratch, draftFolder, missing }) {
  const preview = join(scratch, PREVIEW_FOLDER);
  // A page that was taken out of the plan is no longer looked at.
  await rm(preview, { recursive: true, force: true });
  for (const [path, html] of rendered) { await mkdir(dirname(join(preview, path)), { recursive: true }); await writeFile(join(preview, path), html); }
  for (const name of manifest.assets) { await mkdir(dirname(join(preview, name)), { recursive: true }); await writeFile(join(preview, name), await readFile(join(draftFolder, name))); }
  return { preview, writtenPages: rendered.size - missing.length, ...(missing.length ? { notWritten: missing } : {}), chapterTree: chapterTreeOf(manifest), ...(notCited ? { notCited } : {}) };
}


/** What the command line prints for arguments it refuses ({@link commandOf}), with exit code 2. Read by the command line at the end of this file. */
const USAGE = 'Usage: node publish-wiki.mjs --prepare --project ROOT --output WIKI [--resume [--draft DRAFT]] [--stage NEW_STAGE] [--adopt-existing]\n       node publish-wiki.mjs --status --project ROOT --output WIKI\n       node publish-wiki.mjs --project ROOT --output WIKI --draft DRAFT [--render-only] [--read-again FILE]...\n       node publish-wiki.mjs --project ROOT --output WIKI --stage STAGE [--render-only]\n       node publish-wiki.mjs --recover --project ROOT --output WIKI [--stage PREPARED_STAGE] [--gone-host HOST --gone-space SPACE]...';

/** The options each step of the command line takes, as `node:util`'s `parseArgs` reads them: the project, the output and the stage, each once; a flag of the step's own (`--adopt-existing` for `--prepare`, `--render-only` for a publish); and for `--recover` alone the places the learner confirmed gone, one `--gone-host` and `--gone-space` pair for each place. Read by {@link commandOf}. */
const COMMAND_OPTIONS = {
  '--prepare': { project: { type: 'string' }, output: { type: 'string' }, stage: { type: 'string' }, resume: { type: 'boolean' }, draft: { type: 'string' }, 'adopt-existing': { type: 'boolean' } },
  '--status': { project: { type: 'string' }, output: { type: 'string' } },
  publish: { project: { type: 'string' }, output: { type: 'string' }, stage: { type: 'string' }, draft: { type: 'string' }, 'read-again': { type: 'string', multiple: true }, 'render-only': { type: 'boolean' } },
  '--recover': { project: { type: 'string' }, output: { type: 'string' }, stage: { type: 'string' }, 'gone-host': { type: 'string', multiple: true }, 'gone-space': { type: 'string', multiple: true } },
};

/** Reads the arguments after the step's word with `node:util`'s `parseArgs`, strict, as the step's options name them ({@link COMMAND_OPTIONS}): an option of another step, a word that is no option, a value that starts with a dash or that is the next option, and a value given to a flag are refused by `parseArgs` itself; a single option given twice, the end of the options (`--`) and an empty value by the tokens it answers. Called by {@link commandOf}. @returns The values; undefined for arguments it refuses. @example parsedArgumentsOf(['--project', '/repo', '--project', '/repo'], COMMAND_OPTIONS['--recover']) // => undefined */
function parsedArgumentsOf(args, options) {
  let parsed;
  try { parsed = parseArgs({ args, options, strict: true, allowPositionals: false, tokens: true }); } catch { return undefined; }
  const named = parsed.tokens.filter(token => token.kind === 'option');
  // An option that is no pair's is given once: parseArgs keeps the last of two, which would run a step the agent did not write.
  const isRepeated = token => !options[token.name].multiple && named.some(other => other !== token && other.name === token.name);
  const isWhole = parsed.tokens.every(token => token.kind !== 'option-terminator') && !named.some(isRepeated) && Object.values(parsed.values).flat().every(value => value !== '');
  return isWhole ? parsed.values : undefined;
}

/** The function each step of the command line runs ({@link stepOf}): the preparation of a candidate ({@link prepareWikiStage}), its publish or preview ({@link publishWiki}) and the recovery ({@link recoverWikiPublication}). Read by {@link commandOf}. */
const COMMAND_OPERATIONS = { '--prepare': prepareWikiStage, '--status': wikiDraftStatus, publish: publishWiki, '--recover': recoverWikiPublication };

/** The step the command line's first argument names, `--prepare` or `--recover`, or a publish, which names none, with the arguments its options are read from. Called by {@link commandOf}. @param args - The arguments after the script's path. @returns The step and the arguments after its word. @example stepOf(['--recover', '--project', '/repo']) // => { mode: '--recover', rest: ['--project', '/repo'] } */
const stepOf = args => ['--prepare', '--status', '--recover'].includes(args[0]) ? { mode: args[0], rest: args.slice(1) } : { mode: 'publish', rest: args };

/** Whether the options of the command line name what its step needs: the project and the output, and the stage for a publish. Called by {@link commandOf}. @param mode - The step ({@link stepOf}). @param values - The options as {@link parsedArgumentsOf} read them. @example hasRequiredOptions('publish', { project: '/repo', output: '/repo/.codebook/wiki' }) // => false */
const hasRequiredOptions = (mode, values) => Boolean(values.project && values.output && (mode !== 'publish' || Boolean(values.stage) !== Boolean(values.draft)));

/** The places the learner confirmed gone, as the options of the command line name them: the nth `--gone-host` paired with the nth `--gone-space`. Called by {@link commandOf}. @param values - The options as {@link parsedArgumentsOf} read them. @returns One `{ host, space }` for each pair, none without the options; undefined when the two options are not given as often, which the usage refuses. @example goneOwnersOf({ 'gone-host': ['devbox'], 'gone-space': ['linux@4026531836'] }) // => [{ host: 'devbox', space: 'linux@4026531836' }] */
function goneOwnersOf(values) {
  const hosts = values['gone-host'] ?? [], spaces = values['gone-space'] ?? [];
  // Each place confirmed gone has its host name and its space: the nth --gone-host pairs with the nth --gone-space.
  return hosts.length === spaces.length ? hosts.map((host, index) => ({ host, space: spaces[index] })) : undefined;
}

/** Reads the command line: its first argument names the step ({@link stepOf}: `--prepare`, `--recover`, or a publish without one), and the rest its options ({@link parsedArgumentsOf}), which must name what the step needs ({@link hasRequiredOptions}: the project and the output, and the stage for a publish) and as many `--gone-host` as `--gone-space` options, the nth host name paired with the nth space ({@link goneOwnersOf}). Called by the command line at the end of this file. @param args - The arguments after the script's path. @returns The step's function ({@link COMMAND_OPERATIONS}) and the options it is called with, the system the publisher runs on among them ({@link SYSTEM_HERE}); undefined for arguments it refuses, for which the usage is printed. @example commandOf(['--recover', '--project', '/repo', '--output', '/repo/.codebook/wiki']).options.goneOwners // => [] */
function commandOf(args) {
  const { mode, rest } = stepOf(args);
  const values = parsedArgumentsOf(rest, COMMAND_OPTIONS[mode]);
  // Arguments that parseArgs refused, and a step without the project, the output or a publish's stage, get the usage.
  if (values === undefined || !hasRequiredOptions(mode, values)) return undefined;
  const goneOwners = goneOwnersOf(values);
  if (goneOwners === undefined) return undefined;
  return { operation: mode === 'publish' && values.draft !== undefined ? publishWikiDraft : COMMAND_OPERATIONS[mode], options: { projectRoot: values.project, outputDirectory: values.output, stageDirectory: values.stage, draftDirectory: values.draft, resume: values.resume === true, readAgain: values['read-again'] ?? [], adoptExisting: values['adopt-existing'] === true, renderOnly: values['render-only'] === true, goneOwners, system: SYSTEM_HERE } };
}

/** Tells whether this file is the script Node was started with. Node runs a main script by its real path (it resolves links, Windows junctions included), so `import.meta.url` names the target while the path given on the command line may pass through a link; comparing the two as written made the command line do nothing, with exit 0, when started through a linked folder. Both sides are compared by their real paths. Called once by the command line at the end of this file; importing the module (a test, the renderer) starts nothing. @param startedPath - The script path as given to Node (`process.argv[1]`); undefined when Node has none (a REPL, `-e`). @param moduleUrl - The `file:` URL of this module. @returns True when the two name the same file; false when either path cannot be resolved (a missing file counts as no start of the script). @example isStartedAsScript('/linked/skills/publish-wiki.mjs', import.meta.url) // => true when /linked/skills links to this file's folder */
function isStartedAsScript(startedPath, moduleUrl) {
  if (!startedPath) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(resolve(startedPath));
  } catch {
    // A path that cannot be resolved is no start of the script.
    return false;
  }
}

if (isStartedAsScript(process.argv[1], import.meta.url)) {
  const command = commandOf(process.argv.slice(2));
  if (command === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    // The system the publisher runs on is the one its owner judgement asks ({@link SYSTEM_HERE}).
    command.operation(command.options)
      .then(result => console.log(JSON.stringify(result)))
      .catch(error => { console.error(String(error)); process.exitCode = 1; });
  }
}
