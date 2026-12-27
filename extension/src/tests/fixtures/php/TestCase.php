<?php

namespace PHPUnit\Framework;

/** What Codebook reads of PHPUnit's own class: the name of the running test. */
abstract class TestCase
{
    public function __construct(private string $methodName)
    {
    }

    public function run(): void
    {
        $this->setUp();
        $this->{$this->methodName}();
    }

    protected function setUp(): void
    {
    }
}
