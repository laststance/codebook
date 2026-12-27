import {
  type PhpTestConfiguration,
  phpTestConfigSchema,
} from '../../phpTestConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { phpTestDeclaration } from './phpTestFixture'

/** The files of the project most tests run; its test calls `total` of `src/Cart.php`. */
export const CART_PROJECT = {
  'composer.json': '{}',
  'src/Cart.php':
    '<?php\nfunction total(array $prices): int\n{\n    $sum = array_sum($prices);\n\n    return $sum;\n}\n',
  'tests/CartTest.php': '<?php // PHP’s answer about it is the stand-in’s\n',
  'vendor/bin/phpunit': '<?php\n',
  'vendor/phpunit/phpunit/src/Runner/Version.php':
    "<?php new VersionId('13.4.8', $path);\n",
}

/** A parsed declaration whose first stop cites a file as it is. */
export function declarationFor(
  stopText: string,
  changes: Record<string, unknown> = {},
): PhpTestConfiguration {
  return phpTestConfigSchema.parse(
    phpTestDeclaration({
      source: {
        path: 'src/Cart.php',
        hash: sha256(stopText),
        line: 6,
        column: 1,
      },
      ...changes,
    }),
  )
}
