import { relative } from 'node:path'

import type { DbgpFrame } from '../dbgpConnection'
import type { PhpFrame } from '../phpDebugTypes'

import { isInsideFolder } from './isInsideFolder'
import { isPhpDependencyPath } from './isPhpDependencyPath'

/** Xdebug's name of an anonymous class, with its file and lines. */
const ANONYMOUS_CLASS = /\{anonymous-class:.*?:\d+-\d+\}/gs
/** PHP's own name of one: `class@anonymous`, or `Base@anonymous`, a NUL byte, its file and line. */
const ANONYMOUS_CLASS_OF_PHP = /(@anonymous)\0.*?(?=->|::|$)/gs
/** A closure by its file and lines (Xdebug), or by its function and line (PHP 8.4); it can stand in another closure. */
const CLOSURE = /\{closure:.*:(\d+)(?:-\d+)?\}$/s

/**
 * Names a frame as Codebook shows it: a closure by its line, an anonymous class by its kind, and no folder of the learner in either.
 * @example frameNameOf('App\\Cart->{closure:/Users/ada/shop/src/Cart.php:12-14}') // => 'App\\Cart->{closure:12}'
 */
function frameNameOf(where: string): string {
  const name = where
    .replaceAll(ANONYMOUS_CLASS, 'class@anonymous')
    .replaceAll(ANONYMOUS_CLASS_OF_PHP, '$1')
    .replace(CLOSURE, '{closure:$1}')
  // No name of PHP holds a slash, so what is left with one is a file Codebook does not know how to take out.
  return name.includes('/') ? '{unnamed}' : name
}

/**
 * Gives the frames of a stack as Codebook shows them, each with whether its file is the project's own.
 * Called by {@link PhpSessionServer} for every pause.
 * @param stack - What {@link DbgpConnection.stack} gave.
 * @param projectRoot - The project's real folder.
 * @returns One frame for each, in the same order. Code without a file, as PHPUnit's generated doubles, is not the project's own.
 * @example phpFramesOf([{ level: 0, where: 'App\\Cart->total', path: '/shop/src/Cart.php', line: 12 }], '/shop') // => [{ level: 0, name: 'App\\Cart->total', path: '/shop/src/Cart.php', line: 12, isDependency: false }]
 */
export function phpFramesOf(
  stack: readonly DbgpFrame[],
  projectRoot: string,
): PhpFrame[] {
  return stack.map(({ where, ...frame }) => ({
    ...frame,
    name: frameNameOf(where),
    isDependency:
      frame.path === undefined ||
      !isInsideFolder(projectRoot, frame.path) ||
      isPhpDependencyPath(relative(projectRoot, frame.path)),
  }))
}
