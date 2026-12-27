<?php

namespace Shop;

function total(array $amounts): int
{
    $sum = 0;
    foreach ($amounts as $amount) {
        // Each amount once.
        $sum += $amount;
    }
    return $sum;
}
