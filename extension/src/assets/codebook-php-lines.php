<?php
// Compiles files and runs none of them. Codebook starts it with Xdebug loaded before OPcache, so Xdebug sees each compiled file and
// tells the debugger that listens which of the asked lines hold code. Without a debugger the same happens, unheard.
// It prints one line for each file: whether PHP compiled it, and PHP's own sentence when it did not.

ini_set('display_errors', '0');
// PHP 8.3 and older answer a file they cannot compile with a warning of OPcache's own, which would take the place of PHP's sentence.
set_error_handler(static fn (): bool => true);

foreach (array_slice($argv, 1) as $file) {
    error_clear_last();
    try {
        $isCompiled = opcache_compile_file($file);
        $error = error_get_last();
    } catch (Throwable $thrown) {
        $isCompiled = false;
        $error = ['message' => $thrown->getMessage(), 'line' => $thrown->getLine()];
    }
    echo 'codebook-php-lines ', json_encode([
        'isCompiled' => $isCompiled,
        'message' => $error['message'] ?? null,
        'line' => $error['line'] ?? null,
    ], JSON_INVALID_UTF8_SUBSTITUTE), "\n";
}
