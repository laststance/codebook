import type {
  ApiRequestFact,
  ConfiguredObservation,
  ConfiguredStudy,
} from '../../configuredStudySchemas'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import { laravelRepositoryConfigSchema } from '../../repositoryConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { citationContext } from '../../utils/citationContext'

import { createConfiguredStudy } from './createConfiguredStudy'

/** The page's form; line 6 sends it. */
export const LARAVEL_FORM = {
  path: 'resources/js/pages/orders/form.tsx',
  text: [
    "import { useForm } from '@inertiajs/react'",
    '',
    'export default function OrderForm() {',
    "  const form = useForm({ title: '' })",
    '  const save = () => {',
    "    form.post('/orders')",
    '  }',
    '  return <button id="save" onClick={save}>Save the entry</button>',
    '}',
    '',
  ].join('\n'),
}
/** The controller behind it; line 10 stores the entry, line 17 answers the page that the save leads to. */
export const LARAVEL_CONTROLLER = {
  path: 'app/Http/Controllers/OrderController.php',
  text: [
    '<?php',
    '',
    'namespace App\\Http\\Controllers;',
    '',
    'final class OrderController',
    '{',
    '    public function store(OrderRequest $request): RedirectResponse',
    '    {',
    '        $data = $request->validated();',
    '        $order = Order::create($data);',
    '',
    "        return to_route('orders.show', $order);",
    '    }',
    '',
    '    public function show(Order $order): Response',
    '    {',
    "        return Inertia::render('orders/show', ['order' => $order]);",
    '    }',
    '}',
    '',
  ].join('\n'),
}

/** The fact of a pause in PHP: the page's request that this PHP served after the press, and the request's number after it. @example servedByPhp('GET', '/orders/61', 2, 2) */
export function servedByPhp(
  method: string,
  path: string,
  operation = 2,
  requestNumber = 1,
): ApiRequestFact {
  return {
    state: 'attributed',
    method,
    path,
    operation,
    basis: 'server-request',
    requestNumber,
    sentence: `This PHP code ran for the page's ${method} ${path}, sent after operation ${operation} "Save the entry"; Codebook read the request inside PHP before the application began.`,
  }
}

/** What one PHP pause of {@link laravelStudy} shows: its function, its line and its locals as PHP writes them. */
type PhpPause = {
  functionName: string
  line: number
  locals: Record<string, { value: string; type: string }>
}

/** The recorded debugger state of a PHP pause: the paused function with its locals, then a caller below `vendor/`. */
function phpStateOf({
  functionName,
  line,
  locals,
}: PhpPause): ReplayDebugSnapshot {
  const { path, text } = LARAVEL_CONTROLLER
  const names = Object.keys(locals)
  return {
    version: 1,
    frames: [
      {
        name: functionName,
        line,
        column: 1,
        source: { name: path, text, hash: sha256(text), line },
        scopes: [{ name: 'Locals', variables: names.map((_, index) => index) }],
      },
      {
        name: 'Illuminate\\Routing\\Controller->callAction',
        line: 54,
        column: 1,
        recordedLocation: {
          name: 'Controller.php',
          path: 'vendor/laravel/framework/src/Illuminate/Routing/Controller.php',
        },
        scopes: [],
      },
    ],
    variables: names.map((name) => ({ name, ...locals[name]!, children: [] })),
    limitations: ['Values were recorded for the paused function only.'],
  }
}

/** The first PHP pause: the entry is about to be stored. */
const STORE: PhpPause = {
  functionName: 'App\\Http\\Controllers\\OrderController->store',
  line: 10,
  locals: {
    $request: { value: 'App\\Http\\Requests\\OrderRequest', type: 'object' },
    $data: { value: 'array(1)', type: 'array' },
    "$data['title']": { value: "'お茶の時間'", type: 'string' },
  },
}
/** The second one: the page the save leads to asks for the stored entry. */
const SHOW: PhpPause = {
  functionName: 'App\\Http\\Controllers\\OrderController->show',
  line: 17,
  locals: {
    $order: { value: 'App\\Models\\Order', type: 'object' },
    '$order->id': { value: '61', type: 'int' },
  },
}

/**
 * Supplies the inert saved study of a run on a page of a Laravel application: a text and a press, with a pause in the page's own code, one in the PHP that stores the entry and one in the PHP that answers the page behind the redirect.
 * @param options - `configuration` adds fields to the `laravel-dev` configuration; `version` seals the study as another format; `requests` replaces the facts of the two PHP pauses.
 * @returns A decodable format 33 study; no application and no debugger ran for it.
 * @example laravelStudy().observations.map(({ participant }) => participant) // => ['browser', 'server', 'server']
 */
export function laravelStudy(
  options: {
    configuration?: Record<string, unknown>
    version?: ConfiguredStudy['version']
    requests?: readonly [ApiRequestFact, ApiRequestFact]
  } = {},
): ConfiguredStudy {
  const base = createConfiguredStudy()
  const [form, controller] = [LARAVEL_FORM, LARAVEL_CONTROLLER].map(
    ({ path, text }) => ({
      path,
      text,
      hash: sha256(text),
      lineCount: text.split('\n').length,
    }),
  )
  const stopAt = (source: typeof form, line: number, column: number) => ({
    path: source!.path,
    hash: source!.hash,
    line,
    column,
  })
  const inspect = (path: string, mode: 'value' | 'type' = 'value') => ({
    path,
    mode,
    required: true,
  })
  const configuration = laravelRepositoryConfigSchema.parse({
    version: 3,
    adapter: 'laravel-dev',
    book: { bookId: 'orders', revision: 1, nodeId: 'save', anchorIndex: 0 },
    source: stopAt(form, 6, 5),
    participant: 'browser',
    afterOperation: 2,
    entryPath: '/orders/create',
    before: [{ kind: 'visible', selector: '#save' }],
    after: [{ kind: 'visible', selector: 'article' }],
    operations: [
      {
        kind: 'text',
        title: 'Title',
        selector: '#title',
        text: 'お茶の時間',
      },
      { kind: 'click', title: 'Save the entry', selector: '#save' },
    ],
    inspections: [inspect('form.data.title')],
    additionalStops: [
      {
        participant: 'server',
        source: stopAt(controller, 10, 9),
        anchorIndex: 1,
        afterOperation: 2,
        inspections: [inspect("$data['title']"), inspect('$request', 'type')],
      },
      {
        participant: 'server',
        source: stopAt(controller, 17, 9),
        anchorIndex: 1,
        afterOperation: 2,
        inspections: [inspect('$order->id')],
      },
    ],
    ...options.configuration,
  })
  const anchors = [form, controller].map((source) => ({
    path: source!.path,
    hash: source!.hash,
    startLine: 1,
    endLine: source!.lineCount,
  }))
  const itemId = 'repository/orders/save'
  const observe = (
    position: number,
    sessionId: string,
    generation: number,
    elapsedMs: number,
  ) => {
    const id = `${sessionId}:${generation}`
    return {
      id,
      itemId,
      actionId: 'repository-click' as const,
      snapshotUri: `codebook://${base.instanceId}/runs/${base.runId}/snapshots/${encodeURIComponent(id)}`,
      declaredIndex: position,
      executionIndex: position,
      capturedAt: new Date(
        Date.parse(base.createdAt) + elapsedMs,
      ).toISOString(),
      elapsedMs,
      pause: { sessionId, threadId: 1, generation },
      unavailableValues: [],
      interpretations: [],
    }
  }
  const phpPause = (
    position: 1 | 2,
    pause: PhpPause,
    values: ConfiguredObservation['values'],
    apiRequest: ApiRequestFact,
    elapsedMs: number,
  ): ConfiguredObservation => ({
    ...observe(position, 'php-session', position, elapsedMs),
    participant: 'server',
    capturePhase: 'paused-server',
    execution: 'server-action',
    apiRequest,
    source: {
      text: controller!.text,
      hash: controller!.hash,
      line: pause.line,
      column: 1,
      language: 'php',
    },
    values,
    debugger: phpStateOf(pause),
  })
  const [storeRequest, showRequest] = options.requests ?? [
    servedByPhp('POST', '/orders'),
    servedByPhp('GET', '/orders/61', 2, 2),
  ]
  const observations: ConfiguredObservation[] = [
    {
      ...observe(0, 'browser-session', 1, 2_200),
      participant: 'browser',
      capturePhase: 'paused-browser',
      execution: 'browser',
      source: {
        text: form!.text,
        hash: form!.hash,
        line: 6,
        column: 5,
        javascriptHash: sha256('served module'),
        mapHash: sha256('served source map'),
        scriptId: '17',
        scriptUrl: 'http://127.0.0.1:5173/resources/js/pages/orders/form.tsx',
        generated: { line: 12, column: 4 },
        binding: { declaredLine: 6, boundLine: 6, mappedLinesBetween: 0 },
      },
      values: { 'value:form.data.title': 'お茶の時間' },
      debugger: {
        version: 1,
        frames: [
          {
            name: 'save',
            line: 6,
            column: 5,
            source: {
              name: form!.path,
              text: form!.text,
              hash: form!.hash,
              line: 6,
            },
            scopes: [{ name: 'Local', variables: [0] }],
          },
        ],
        variables: [{ name: 'form', value: 'Object', children: [] }],
        limitations: [],
      },
    },
    phpPause(
      1,
      STORE,
      {
        "value:$data['title']": "'お茶の時間'",
        'type:$request': 'App\\Http\\Requests\\OrderRequest',
      },
      storeRequest,
      2_600,
    ),
    phpPause(2, SHOW, { 'value:$order->id': '61' }, showRequest, 3_000),
  ]
  const [before, , after] = base.captures
  return {
    ...base,
    version: options.version ?? 33,
    viteVersion: '8.3.8',
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    descriptor: {
      itemId,
      bookTitle: 'Orders',
      nodeTitle: 'Saving an entry',
      anchors,
      citationContext: citationContext(anchors),
      sources: [form!, controller!],
    },
    operation: {
      ...base.operation!,
      key: 'save',
      continuedPause: observations.at(-1)!.pause,
    },
    operations: [
      {
        index: 1,
        kind: 'text',
        title: 'Title',
        atMs: 1_000,
        state: 'done',
        ack: 'yes',
        valueCheck: 'passed',
        effect: 'dispatched',
      },
      {
        index: 2,
        kind: 'click',
        title: 'Save the entry',
        atMs: 2_000,
        state: 'done',
        ack: 'yes',
        valueCheck: 'n/a',
        effect: 'after-verified',
      },
    ],
    observations,
    captures: [
      before!,
      ...observations.map((observation) => ({
        ...base.captures[1]!,
        phase: observation.capturePhase,
        snapshotId: observation.id,
      })),
      after!,
    ],
  }
}
