import { basename, dirname } from 'node:path'

import { z } from 'zod'

import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import { readJsonInside } from './resolveNextPackage'

/** The packages that fill an HTML file of the project with the application's scripts, so that file alone is no page. */
const TEMPLATE_TOOLS: readonly string[] = [
  'react-scripts',
  '@vue/cli-service',
  '@angular/core',
  '@sveltejs/kit',
  '@rsbuild/core',
  '@rspack/core',
  'html-webpack-plugin',
  'expo',
]

/** The tool whose applications may lie below the folder of the package that declares it (`projects/<name>/src`); every other one fills a file right in its package's folder. */
const TOOL_WITH_NESTED_APPLICATIONS = '@angular/core'

/** Where these tools look for the file they fill, unless a project tells them another place. */
const TEMPLATE_FOLDERS: ReadonlySet<string> = new Set(['public', 'src'])
const TEMPLATE_FILES: ReadonlySet<string> = new Set(['index.html', 'app.html'])

/**
 * Names the tool that fills a page with an application's scripts, from the nearest package.json at or above the page's folder.
 *
 * Why it exists: `public/index.html` of a Create React App or Vue CLI application and `src/index.html` of an Angular or webpack one are files of their own only in name; served as written they show an empty page. Called by {@link judgeStaticPage} for a page that names no script file of its own.
 * @param folder - The page folder's real path.
 * @param entry - The page's file, relative to `folder`.
 * @param repositoryRoot - The opened repository's real root, where the search ends.
 * @returns The package's name; `undefined` for a page that no such tool fills.
 * @example await findPageTemplateTool('/repo/web/public', 'index.html', '/repo') // => 'react-scripts'
 */
export async function findPageTemplateTool(
  folder: string,
  entry: string,
  repositoryRoot: string,
): Promise<string | undefined> {
  if (!TEMPLATE_FILES.has(entry) || !TEMPLATE_FOLDERS.has(basename(folder)))
    return undefined
  let current = folder
  // The nearest manifest decides: one further up belongs to another package.
  for (;;) {
    const manifest = await readJsonInside(current, 'package.json', z.unknown())
    if (manifest !== undefined) {
      const isInPackageFolder = current === dirname(folder)
      return TEMPLATE_TOOLS.find(
        (name) =>
          (isInPackageFolder || name === TOOL_WITH_NESTED_APPLICATIONS) &&
          manifestDeclaresPackage(manifest, name),
      )
    }
    const parent = dirname(current)
    if (current === repositoryRoot || parent === current) return undefined
    current = parent
  }
}
