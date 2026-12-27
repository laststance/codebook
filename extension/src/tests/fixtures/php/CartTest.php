<?php

namespace Tests;

use PHPUnit\Framework\TestCase;

class CartTest extends TestCase
{
    public static function amounts(): array
    {
        return [\Shop\total([1, 2])];
    }

    public function testTotal(): void
    {
        echo 'total ', \Shop\total([3, 4]), "\n";
    }

    public function testForks(): void
    {
        $child = pcntl_fork();
        if ($child === 0) {
            \Shop\total([5]);
            posix_kill(getmypid(), SIGKILL);
        }
        pcntl_waitpid($child, $status);
        echo 'total ', \Shop\total([6]), "\n";
    }

    public function testBreaks(): void
    {
        xdebug_break();
        echo 'total ', \Shop\total([7]), "\n";
    }

    public function testDies(): void
    {
        \Shop\total([8]);
        // SIGKILL; its name would need pcntl.
        posix_kill(getmypid(), 9);
    }

    public function testFails(): void
    {
        \Shop\total([9]);
        exit(1);
    }
}
