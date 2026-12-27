import type { NodeServerHistorySink } from '../../nodeServerHistorySink'
import { sha256 } from '../../runtimeSupport/utils/sha256'

/**
 * Wraps a history sink so every stop has a snapshot a replay can show: the test debugger reads no frames, a native session does.
 * Used by the runs of the fixture servers whose saved history a test opens as a replay ({@link severalRequestsRun}).
 * @param sink - The product's sink.
 * @param text - The fixture server's source.
 * @returns A sink that hands every other report on unchanged.
 * @example const history = withPresentableStops(sink, await readFile('server.cjs', 'utf8'))
 */
export function withPresentableStops(
  sink: NodeServerHistorySink,
  text: string,
): NodeServerHistorySink {
  return new Proxy(sink, {
    get(target, name) {
      if (name === 'stop') {
        const stop: NodeServerHistorySink['stop'] = (
          at,
          pause,
          generation,
          read,
          cause,
        ) =>
          target.stop(
            at,
            pause,
            generation,
            {
              ...read,
              column: 1,
              frameName: 'handler',
              snapshot: {
                version: 1,
                frames: [
                  {
                    name: 'handler',
                    line: read.line,
                    column: 1,
                    source: {
                      name: 'server.cjs',
                      text,
                      hash: sha256(text),
                      line: read.line,
                    },
                    scopes: [{ name: 'Local', variables: [0] }],
                  },
                ],
                variables: [
                  { name: 'value', value: '1', type: 'number', children: [] },
                ],
                limitations: [],
              },
            },
            cause,
          )
        return stop
      }
      const member: unknown = Reflect.get(target, name, target)
      return typeof member === 'function' ? member.bind(target) : member
    },
  })
}
