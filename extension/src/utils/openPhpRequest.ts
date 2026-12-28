import { z } from 'zod'

import {
  PAGE_REQUEST_STAMP_HEADER,
  PHP_MASKED_VALUE_MIN_CHARS,
  PHP_REQUEST_BODY_LIMIT_BYTES,
  PHP_REQUEST_SECRET_LIMIT_BYTES,
} from '../constants'
import type { PhpEvaluator } from '../phpDebugTypes'

import { decodePhpBytes } from './decodePhpBytes'

/** A text that a request brought, with the names it stands under: `['user', 'password']` for `user[password]=…`. */
export type PhpRequestText = { names: string[]; text: string }

/** What a PHP is that has run nothing of its program yet. */
export type OpenedPhpRequest = {
  /** What the request carried as its one-time stamp; a claim, until the run that gives the stamps knows it. */
  stamp?: string
  /** `cli-server` for a request of PHP's web server, `cli` for a command that the application started. */
  sapi: string
  /** What the request brought beside it. Only texts between {@link PHP_MASKED_VALUE_MIN_CHARS} characters and {@link PHP_REQUEST_SECRET_LIMIT_BYTES} are among them: nothing else could be a secret that is hidden by its value. */
  brought: {
    /** The cookies, as PHP decoded them. */
    cookies: PhpRequestText[]
    /** The headers, by PHP's names for them: `HTTP_X_API_KEY`, `PHP_AUTH_PW`. */
    headers: PhpRequestText[]
    /** The members of the query, and of a form or a JSON document in the body. */
    members: PhpRequestText[]
  }
}

/** The name under which PHP keeps the header of the stamp. */
const STAMP_KEY = `HTTP_${PAGE_REQUEST_STAMP_HEADER.toUpperCase().replaceAll('-', '_')}`

/**
 * One expression: it reads the stamp and takes it away in the same step, so no statement of the program ever sees it in `$_SERVER`. Laravel makes its request from there.
 * PHP has read the members of a form that came by POST. JSON, and a form that came by PUT or PATCH, the program reads from the body itself; PHP keeps the body, so it reads the same afterwards.
 * Everything travels in Base64, since a header or a cookie can hold bytes that are no text. No warning of PHP reaches the program, and `json_encode` leaves no error behind.
 */
const OPENING_QUESTION = String.raw`(static function (): string {
    $stamp = $_SERVER['${STAMP_KEY}'] ?? null;
    unset($_SERVER['${STAMP_KEY}']);
    \set_error_handler(static fn (): bool => true);
    try {
        $kind = \strtolower((string) ($_SERVER['CONTENT_TYPE'] ?? ''));
        $members = $_POST;
        if ([] === $members && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) <= ${PHP_REQUEST_BODY_LIMIT_BYTES}) {
            if (\str_contains($kind, 'json')) {
                $members = \json_decode((string) \file_get_contents('php://input'), true, 512, \JSON_BIGINT_AS_STRING);
            } elseif (\str_contains($kind, 'x-www-form-urlencoded')) {
                \parse_str((string) \file_get_contents('php://input'), $members);
            }
        }
        $left = ${PHP_REQUEST_BODY_LIMIT_BYTES};
        $textsOf = static function (mixed ...$lists) use (&$left): array {
            $found = [];
            $open = [];
            foreach ($lists as $list) {
                $open[] = [[], $list];
            }
            while ([] !== $open) {
                [$names, $list] = \array_pop($open);
                foreach (\is_array($list) ? $list : [] as $name => $value) {
                    $path = [...$names, \base64_encode((string) $name)];
                    if (\is_array($value)) {
                        $open[] = [$path, $value];
                        continue;
                    }
                    $text = \is_int($value) || \is_string($value) ? (string) $value : '';
                    $size = \strlen($text);
                    if ($size >= ${PHP_MASKED_VALUE_MIN_CHARS} && $size <= ${PHP_REQUEST_SECRET_LIMIT_BYTES} && ($left -= $size) >= 0) {
                        $found[] = ['names' => $path, 'text' => \base64_encode($text)];
                    }
                }
            }

            return $found;
        };
        $headers = [];
        foreach ($_SERVER as $name => $value) {
            if (\str_starts_with($name, 'HTTP_') || \str_starts_with($name, 'PHP_AUTH_')) {
                $headers[$name] = $value;
            }
        }

        return \json_encode(['stamp' => \is_string($stamp) ? \base64_encode($stamp) : null, 'sapi' => \PHP_SAPI, 'cookies' => $textsOf($_COOKIE), 'headers' => $textsOf($headers), 'members' => $textsOf($_GET, $members)]);
    } finally {
        \restore_error_handler();
    }
})()`

const requestTextSchema = z
  .strictObject({ names: z.array(z.base64()), text: z.base64() })
  .transform(({ names, text }) => ({
    names: names.map(decodePhpBytes),
    text: decodePhpBytes(text),
  }))

const openingSchema = z.strictObject({
  stamp: z.base64().nullable(),
  sapi: z.string(),
  cookies: z.array(requestTextSchema),
  headers: z.array(requestTextSchema),
  members: z.array(requestTextSchema),
})

/**
 * Asks a PHP that has just connected whose request it serves and what came with it, and takes the stamp away from its program.
 *
 * Why it exists: Codebook marks each request of the page with a header, and the application must not notice it. PHP waits before its first statement, so this is the one moment at which the header can go. What PHP keeps of the raw request (`getallheaders()`) still has it, so the run hides the stamp as a secret. It is also the moment at which a password and a token still stand under their own names: the program copies them into variables that say nothing.
 * Called by {@link PhpRequestDebugServer} for each connection, once Xdebug sends whole texts: before, it cuts an answer at 1,024 bytes, which the cookies of one Laravel page pass.
 *
 * @param evaluator - The connection.
 * @returns What the request is, and the texts it brought.
 * @throws When PHP answered with something else.
 * @example await openPhpRequest(connection) // => { stamp: 'codebook-request-7f0c…', sapi: 'cli-server', brought: { cookies: [{ names: ['shop-session'], text: 'eyJpdiI6…' }], headers: [], members: [] } }
 */
export async function openPhpRequest(
  evaluator: Pick<PhpEvaluator, 'evaluate'>,
): Promise<OpenedPhpRequest> {
  const { stamp, sapi, ...brought } = openingSchema.parse(
    JSON.parse(await evaluator.evaluate(OPENING_QUESTION)),
  )
  return {
    ...(stamp === null ? {} : { stamp: decodePhpBytes(stamp) }),
    sapi,
    brought,
  }
}
