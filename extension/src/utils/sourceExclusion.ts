import { extname } from 'node:path'

import { LARAVEL_CACHED_CONFIG } from '../constants'
import { repositoryPathSchema } from '../repositorySchemas'

import { isNamedForSecrets } from './isNamedForSecrets'

/**
 * Files that can hold credentials: environment files, private keys, key stores and the files in which command line tools keep a login. The bundled renderer refuses a Wiki that indexes one (`CREDENTIAL_FILE_NAME` in `render-wiki.mjs`), and a test compares the names.
 */
const CREDENTIAL_FILE_NAME =
  /^(?:\.env(?:[._-].*)?|.+\.env|\.envrc|\.dev\.vars|.*\.(?:pem|key|p12|pfx|jks|keystore|p8|ppk|tfvars)|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\.npmrc|\.netrc|\.pgpass|\.pypirc|\.htpasswd|\.git-credentials|credentials(?:\.json)?)$/i
/** More places in which a tool writes a login or a password as plain text: settings of package managers and cloud clients, folders of environment files, of SSH and of GnuPG, and the state of Terraform. */
const LOGIN_PLACE =
  /(?:^|\/)(?:\.(?:env[^/]*|ssh|gnupg)\/.+|\.(?:aws|kube)\/config|\.docker\/config\.json|\.(?:yarnrc(?:\.yml)?|dockercfg|s3cfg|boto|my\.cnf|sentryclirc|terraformrc|databrickscfg)|_netrc|[^/]*\.tfstate(?:\.backup)?)$/i
/** The languages whose names only the separators judge (`api-secrets.ts`): they often name a file for the secrets it handles (`appSecrets.ts`). The same list as `RUNTIME_CODE_EXTENSIONS` of the renderer. */
const JUDGED_BY_SEPARATORS = /\.(?:[cm]?[jt]s|[jt]sx|rs|vue|svelte|astro)$/i
/** The names package managers give the list of versions they write: `yarn.lock`, `pnpm-lock.yaml`, `packages.lock.json`, `npm-shrinkwrap.json`, `go.sum`. No file with the extension of a language is one, so `src/lock.ts` is source. */
const LOCKFILE_NAME =
  /(?:\.lock|\.lockfile|[.-]lock\.(?:json|ya?ml|hcl)|^npm-shrinkwrap\.json|^go\.(?:work\.)?sum|^package\.resolved)$/
/** Kinds of file that hold no text. The list only keeps a source list short: a file of another kind that is no text is refused when it is read. */
const BINARY_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    '.png .jpg .jpeg .gif .webp .avif .bmp .ico .icns .tif .tiff .heic .psd',
    '.woff .woff2 .ttf .otf .eot',
    '.mp3 .mp4 .m4a .m4v .mov .avi .mkv .webm .wav .ogg .flac',
    '.zip .gz .tgz .bz2 .xz .zst .7z .rar .tar .jar .war .aar .apk .ipa .dmg .phar',
    '.exe .dll .so .dylib .a .o .obj .lib .class .pyc .wasm .node .lockb',
    '.pdf .doc .docx .xls .xlsx .ppt .pptx .sqlite .sqlite3',
  ].flatMap((kind) => kind.split(' ')),
)

/** A folder or a file named for a secret between separators, in every language. The same rule as `SECRET_NAME` of the renderer. */
const NAMED_FOR_SECRETS =
  /(?:^|[-_./])(?:credentials?|secrets?|private[-_]?key)(?:[-_./]|$)/i

/** Tells whether a path is named for a secret or for a login: by its separators in every language, by its words in every file but {@link JUDGED_BY_SEPARATORS}, and by the names tools give such files. {@link LARAVEL_CACHED_CONFIG} is one by its place, since it holds the keys and passwords of the `.env` file. Called by {@link sourceExclusion}. @example isSensitivePath('config/api-secrets.ts') // => true */
function isSensitivePath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return (
    NAMED_FOR_SECRETS.test(path) ||
    /^(?:id_rsa|id_ed25519)(?:\.|$)/i.test(name) ||
    CREDENTIAL_FILE_NAME.test(name) ||
    LOGIN_PLACE.test(path) ||
    (!JUDGED_BY_SEPARATORS.test(path) && isNamedForSecrets(path)) ||
    `/${path}`.toLowerCase().endsWith(`/${LARAVEL_CACHED_CONFIG}`)
  )
}

/**
 * Says from its path alone why a file of the repository is no source a learner reads, so an explanation, a Wiki's question and its freshness check draw the same line.
 *
 * Every other text file is source, whatever its folder or language: Git decides what belongs to the repository, and a tracked `src/build/plan.ts` or `.github/workflows/test.yml` does.
 * Called by {@link RepositorySourceService} for each tracked name, by {@link wikiSourceKindOf} and {@link indexedWikiSourceKindOf}, and by {@link readPagesServerBundle}. What a path cannot tell (a package Composer installed, a file marked as generated, bytes that are no text) its callers look at.
 *
 * @param path - Project-relative path with `/` separators.
 * @returns
 * - `invalid-path` for no path of a repository
 * - `generated-or-dependency` for a package below `node_modules` and for Codebook's own folder, which holds its Wiki
 * - `sensitive-name` for a file that can hold a secret
 * - `lockfile` and `binary` by the file's name
 * - `undefined` for source
 *
 * @example
 * ```ts
 * sourceExclusion('.env') // => 'sensitive-name'
 * sourceExclusion('src/build/plan.ts') // => undefined
 * sourceExclusion('db/schema.sql') // => undefined
 * ```
 */
export function sourceExclusion(path: string): string | undefined {
  if (!repositoryPathSchema.safeParse(path).success) return 'invalid-path'
  const parts = path.split('/')
  if (
    parts[0] === '.codebook' ||
    parts.slice(0, -1).some((part) => part.toLowerCase() === 'node_modules')
  )
    return 'generated-or-dependency'
  if (isSensitivePath(path)) return 'sensitive-name'
  const name = parts.at(-1)!.toLowerCase()
  if (LOCKFILE_NAME.test(name)) return 'lockfile'
  return BINARY_EXTENSIONS.has(extname(name)) ? 'binary' : undefined
}
