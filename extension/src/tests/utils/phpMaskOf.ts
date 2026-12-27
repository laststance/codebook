import type { PhpRunMask } from '../../phpTestRuntimeTypes'

/** A mask that knows some secrets, as a php-test run's own one does. @example phpMaskOf('hunter2').hide('pw hunter2') // => 'pw [masked]' */
export function phpMaskOf(...secrets: string[]): PhpRunMask {
  const hide = (text: string): string =>
    secrets.reduce(
      (hidden, secret) => hidden.replaceAll(secret, '[masked]'),
      text,
    )
  return {
    hide,
    hidePath: (text) => text,
    knownOutput: {
      mask: hide,
      holdback: () => 0,
      onWithheld: () => undefined,
    },
  }
}
