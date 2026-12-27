<?php

// Runs one test as PHPUnit does: its data provider first, then the test, in this process or in one of its own.
require __DIR__ . '/TestCase.php';
require __DIR__ . '/total.php';
require __DIR__ . '/CartTest.php';

[, $method, $where] = $argv;
Tests\CartTest::amounts();
if ($where === 'isolated') {
    $child = proc_open([PHP_BINARY, __DIR__ . '/isolated.php', $method], [1 => STDOUT, 2 => STDERR], $pipes);
    exit(proc_close($child));
}
(new Tests\CartTest($method))->run();
