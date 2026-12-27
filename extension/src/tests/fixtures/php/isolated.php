<?php

// What PHPUnit's own template does for a test that runs in a process of its own.
require __DIR__ . '/TestCase.php';
require __DIR__ . '/total.php';
require __DIR__ . '/CartTest.php';

function __phpunit_run_isolated_test(string $method): void
{
    (new Tests\CartTest($method))->run();
}

__phpunit_run_isolated_test($argv[1]);
