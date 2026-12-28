import {
  type LaravelConfiguration,
  laravelRepositoryConfigSchema,
} from '../../repositoryConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

/** Where the framework's own files lie. */
const FRAMEWORK = 'vendor/laravel/framework/src/Illuminate/Foundation'

/** Laravel's script behind PHP's web server, in as many words as these tests need: a file of the web root is served, everything else is the application's. */
export const SERVER_SCRIPT = `<?php
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($path !== '/' && file_exists(getcwd().$path)) { return false; }
file_put_contents('php://stdout', '['.date('D M j H:i:s Y').'] '.$_SERVER['REMOTE_ADDR'].':'.$_SERVER['REMOTE_PORT'].' ['.$_SERVER['REQUEST_METHOD']."] URI: $path\\n");
require_once getcwd().'/index.php';
`

/** A Vite that is installed and never started, for a plan that only reads what the project has. */
const INSTALLED_VITE = {
  'node_modules/vite/package.json': JSON.stringify({
    name: 'vite',
    version: '8.3.5',
    type: 'module',
    exports: {
      '.': { import: './index.mjs' },
      './package.json': './package.json',
    },
  }),
  'node_modules/vite/index.mjs': 'export const version = "8.3.5"\n',
}

/** What makes an application one whose pages take their scripts from Vite. */
export const LARAVEL_VITE_FILES = {
  ...INSTALLED_VITE,
  'package.json': JSON.stringify({
    name: 'made-up-shop',
    scripts: { dev: 'vite' },
    devDependencies: { 'laravel-vite-plugin': '^3.1', vite: '^8.0.0' },
  }),
  'resources/views/app.blade.php': "@vite('resources/js/form.tsx')\n",
}

/** The same application without a Vite: its pages load what stands in `public/`. Spread behind {@link LARAVEL_PROJECT}; `undefined` takes a file away. */
export const WITHOUT_VITE = Object.fromEntries(
  Object.keys(LARAVEL_VITE_FILES).map((name) => [name, undefined]),
)

/** The line of an `.env` file without which no page of Laravel answers. */
export const APP_KEY_LINE = `${['APP_KEY', 'a key of a made-up shop'].join('=')}\n`

/** The files by which a folder counts as an installed Laravel application, with a page of its own and a controller behind it. */
export const LARAVEL_PROJECT = {
  ...LARAVEL_VITE_FILES,
  artisan: "#!/usr/bin/env php\n<?php echo 'artisan ran';\n",
  '.env': `APP_NAME=Order\nAPP_URL=http://localhost:8000\n${APP_KEY_LINE}`,
  'vendor/autoload.php': '<?php\n',
  [`${FRAMEWORK}/Application.php`]:
    "<?php\nclass Application\n{\n    const VERSION = '13.41.0';\n}\n",
  [`${FRAMEWORK}/resources/server.php`]: SERVER_SCRIPT,
  'public/index.php': "<?php\nrequire __DIR__.'/../app/OrderController.php';\n",
  'app/OrderController.php':
    '<?php\nfunction store(array $data): string\n{\n    $title = trim($data["title"]);\n\n    return $title;\n}\necho store(["title" => " tea "]);\n',
  'resources/js/form.tsx': 'export const post = () => 1\n',
}

/** Where a PHP stop is declared. */
type PhpStopPlace = { path: string; text: string; line: number }

/** A parsed `laravel-dev` declaration: a stop in the page at the press, and these stops in PHP behind it. */
export function laravelDeclaration(
  phpStops: readonly PhpStopPlace[],
  changes: Record<string, unknown> = {},
): LaravelConfiguration {
  return laravelRepositoryConfigSchema.parse({
    version: 3,
    adapter: 'laravel-dev',
    book: { bookId: 'orders', revision: 1, nodeId: 'save', anchorIndex: 0 },
    source: {
      path: 'resources/js/form.tsx',
      hash: sha256(LARAVEL_PROJECT['resources/js/form.tsx']),
      line: 1,
      column: 14,
    },
    participant: 'browser',
    afterOperation: 1,
    entryPath: '/orders/create',
    before: [{ kind: 'visible', selector: 'form' }],
    after: [{ kind: 'visible', selector: 'article' }],
    operations: [{ kind: 'click', title: 'Save the entry', selector: '#save' }],
    inspections: [{ path: 'title', mode: 'value', required: true }],
    additionalStops: phpStops.map(({ path, text, line }) => ({
      participant: 'server',
      source: { path, hash: sha256(text), line, column: 1 },
      anchorIndex: 1,
      inspections: [{ path: "$data['title']", mode: 'value', required: true }],
      afterOperation: 1,
    })),
    ...changes,
  })
}

/** The stop most tests declare: the last statement of the controller. */
export const CONTROLLER_STOP: PhpStopPlace = {
  path: 'app/OrderController.php',
  text: LARAVEL_PROJECT['app/OrderController.php'],
  line: 6,
}

/** A script of the project before it is built, whose second line is one statement. */
export const CART_SOURCE =
  'export function total(items) {\n  return items.length\n}\n'

/** What a build makes of {@link CART_SOURCE}, with the address of its map. */
export const BUILT_CART =
  'function total(items){return items.length}\n//# sourceMappingURL=cart-a1.js.map\n'

/** Where the two statements of {@link BUILT_CART} stand in {@link CART_SOURCE}, as the map's first source. */
export const CART_MAPPINGS = 'AAAA,sBACE'

/** A built script of Vite in `public/build`, its map and its manifest. */
export const BUILT_FILES = {
  'resources/js/cart.js': CART_SOURCE,
  'public/build/manifest.json':
    '{"resources/js/cart.js":{"file":"assets/cart-a1.js"}}',
  'public/build/assets/cart-a1.js': BUILT_CART,
  'public/build/assets/cart-a1.js.map': JSON.stringify({
    version: 3,
    sources: ['../../../resources/js/cart.js'],
    sourcesContent: [CART_SOURCE],
    names: [],
    mappings: CART_MAPPINGS,
  }),
}
