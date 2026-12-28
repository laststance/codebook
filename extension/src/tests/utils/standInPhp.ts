import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'

import { folderWith } from './folderWith'

/** The answers of the stand-in, each the JSON a PHP gives to one question of `codebook-php-check.php`. */
export type PhpAnswers = {
  installation?: Record<string, unknown>
  /** What a PHP without settings says once it was given an extension's file, by that file. */
  withExtension?: Record<string, Record<string, unknown>>
  settings?: Record<string, unknown>
  'test-file'?: Record<string, unknown>
  'phpunit-script'?: Record<string, unknown>
}

/** A PHP that a run accepts: 8.5.13, with an Xdebug of its own in its extension folder and OPcache built in. */
export function acceptedPhp(folder: string): Required<PhpAnswers> {
  const answer = {
    version: '8.5.13',
    binary: join(folder, 'bin/php'),
    system: process.platform === 'darwin' ? 'Darwin' : 'Linux',
    extensionDirectory: join(folder, 'extensions'),
    xdebugVersion: '',
    xdebugFiles: [],
    hasOpcache: true,
    opcacheFiles: [],
    scanPath: '/etc/php/conf.d',
    canTellScanPath: true,
    disabledFunctions: '',
    reportsDeprecations: true,
    readingSettings: { short_open_tag: '1' },
  }
  return {
    installation: answer,
    withExtension: {
      [join(folder, 'extensions/xdebug.so')]: {
        ...answer,
        xdebugVersion: '3.5.3',
      },
    },
    settings: { settings: [], holding: [] },
    'test-file': {
      classes: [
        {
          name: 'Shop\\Tests\\CartTest',
          isAbstract: false,
          hasParent: true,
          methods: ['testTotal'],
          mayInheritTests: false,
        },
      ],
      pestTests: [],
    },
    'phpunit-script': { unknown: 'no script' },
  }
}

/**
 * Makes a `php` that answers Codebook's questions from files, so a test needs no PHP on the machine. Each start is noted, with its folder and arguments, in `starts`.
 * @param answers - Changes the answers of {@link acceptedPhp}; it gets the stand-in's folder.
 * @returns The stand-in's folder, the `PATH` that leads to it, `at` for a path below the folder, and `answers` to change an answer later.
 */
export async function standInPhp(
  answers: (folder: string) => PhpAnswers = () => ({}),
) {
  const place = await folderWith({
    'extensions/xdebug.so': '',
    starts: '',
  })
  const write = async (given: PhpAnswers): Promise<void> => {
    await mkdir(place.at('answers'), { recursive: true })
    for (const [question, answer] of Object.entries(given)) {
      if (question === 'withExtension') continue
      await writeFile(
        place.at(`answers/${question}`),
        `a line of an extension\ncodebook-php-check:${JSON.stringify(answer)}\n`,
      )
    }
    for (const [file, answer] of Object.entries(given.withExtension ?? {})) {
      const answerFile = place.at(
        `answers/zend_extension=${file.replaceAll('/', '_')}`,
      )
      await writeFile(
        answerFile,
        `codebook-php-check:${JSON.stringify(answer)}\n`,
      )
    }
  }
  await write({ ...acceptedPhp(place.folder), ...answers(place.folder) })
  await mkdir(place.at('bin'), { recursive: true })
  await writeFile(
    place.at('bin/php'),
    `#!/bin/sh
echo "$PWD $*" >> '${place.at('starts')}'
answer=
for word in "$@"; do
  case "$word" in
    zend_extension=*) answer=$(printf %s "$word" | tr / _) ;;
    installation|settings|test-file|phpunit-script) answer=\${answer:-$word} ;;
  esac
done
cat '${place.at('answers')}'/"$answer"
`,
  )
  await chmod(place.at('bin/php'), 0o755)
  return {
    ...place,
    path: [place.at('bin'), '/usr/bin', '/bin'].join(delimiter),
    php: place.at('bin/php'),
    answers: write,
  }
}
