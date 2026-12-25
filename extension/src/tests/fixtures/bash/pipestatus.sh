#!/bin/bash
(exit 1) | (exit 2)
echo "two ${PIPESTATUS[*]}" # @stop
(exit 1) | (exit 2) | (exit 3)
echo "three ${PIPESTATUS[*]}" # @stop
(exit 1) | (exit 2) | (exit 3) | (exit 4)
echo "four ${PIPESTATUS[*]}" # @stop
(exit 1) | (exit 2) | (exit 3) | (exit 4) | (exit 5)
echo "five ${PIPESTATUS[*]}" # @stop
(exit 1) | (exit 2) | (exit 3) | (exit 4) | (exit 5) | (exit 6)
echo "six ${PIPESTATUS[*]}" # @stop
(exit 7) | (exit 0)
echo "last $?" # @stop
