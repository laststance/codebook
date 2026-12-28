(static function (string $question, array $locals, ?object $self): string {
    // Codebook's reader of values: one expression, evaluated in a paused PHP. It runs nothing of the program: no getter, no property hook, no __get, no __debugInfo, no destructor.
    // What it changes for its own time is put back by itself, whatever fails: the program's error handler, its collection of garbage (which runs destructors) and its memory limit.
    \set_error_handler(static fn (): bool => true);
    try {
        $collectsGarbage = \gc_enabled();
        if ($collectsGarbage) {
            \gc_disable();
        }
        try {
            // A look near the limit would end the program. What PHP needs to read this code is asked for before (askPhpReader).
            $memoryLimit = \ini_get('memory_limit');
            \ini_set('memory_limit', '-1');
            try {
                return (static function (array $question, array $locals, ?object $self): string {
                    // An error of json_encode without this flag would change what the program's json_last_error() says.
                    $answerOf = static fn (array $answer): string => \json_encode($answer, \JSON_THROW_ON_ERROR | \JSON_INVALID_UTF8_SUBSTITUTE | \JSON_UNESCAPED_SLASHES);
                    $unknownTest = ['kind' => 'failed', 'message' => 'this PHPUnit keeps the name of its running test where Codebook does not know it'];
                    $left = $question['maxValues'];
                    // Room for the largest value is kept free, so the answer never goes beyond its bound.
                    $bytesLeft = $question['maxBytes'] - 4 * ($question['textBytes'] + $question['nameBytes']);
                    $isCut = false;
                    $packed = static function (string $bytes) use (&$bytesLeft): string {
                        $text = \base64_encode($bytes);
                        $bytesLeft -= \strlen($text);

                        return $text;
                    };
                    // An anonymous class is named after its file: `class@anonymous`, then a zero byte and the path.
                    $classOf = static fn (object $value): string => $packed(\substr($value::class, 0, \strcspn($value::class, "\0")));
                    $isAsleep = static fn (object $value): bool => \PHP_VERSION_ID >= 80400 && (new \ReflectionClass($value))->isUninitializedLazyObject($value);
                    // Tells whether the program marks a property of an object with #[\SensitiveParameter]: where it is declared, or at the parameter by which a constructor fills it. PHP copies the mark of such a parameter to its property up to 8.1 only.
                    // A class that declares a property again takes no mark over, and the constructor that runs can be that of any parent. So each class of the object is asked, for as long as it is the same property.
                    $isMarked = static function (\ReflectionProperty $property, object $value): bool {
                        $class = $property->isPrivate() ? $property->getDeclaringClass() : new \ReflectionClass($value);
                        for (; $class && $class->hasProperty($property->name); $class = $class->getParentClass()) {
                            $declared = $class->getProperty($property->name);
                            if ($declared->isPrivate() && $declared->class !== $property->class) {
                                // The private one of a parent class is another property.
                                break;
                            }
                            $constructor = $class->getConstructor();
                            $parameter = null;
                            foreach ($constructor?->class === $class->name ? $constructor->getParameters() : [] as $given) {
                                $parameter = $given->isPromoted() && $given->name === $property->name ? $given : $parameter;
                            }
                            // Where the class has another constructor than the one of its trait that promotes the property, nobody can tell.
                            $isUnknown = null === $parameter && $declared->isPromoted() && $declared->class === $class->name;
                            if ($isUnknown || [] !== $declared->getAttributes('SensitiveParameter') || [] !== ($parameter?->getAttributes('SensitiveParameter') ?? [])) {
                                return true;
                            }
                        }

                        return false;
                    };
                    // What an object holds, in four parts: its members by the exact names PHP keeps, what stands for the properties it has no value for, why the value of a member is withheld (`sensitive` for one that the program marks so, `holder` for each one of an object that only keeps secrets, `property-hook` for one that the program reads through a hook), and why its members are not told.
                    // Nothing may be written into the members: one that is a reference of PHP is still the program's own variable.
                    $contentOf = static function (object $value) use ($isMarked, $question): array {
                        if ($value instanceof \Closure) {
                            $function = new \ReflectionFunction($value);

                            return [['file' => $function->getFileName(), 'line' => $function->getStartLine()], [], [], null];
                        }
                        if ($value instanceof \SimpleXMLElement) {
                            // Up to PHP 8.3 a look at one sets the loop that the program runs over it back to the first element. A copy has a place of its own.
                            $class = new \ReflectionClass($value);

                            return $class->hasMethod('__clone') || $class->hasMethod('__destruct') ? [[], [], [], 'program-code'] : [\get_mangled_object_vars(clone $value), [], [], null];
                        }
                        // What PHP keeps beside the properties and tells only when it is asked.
                        $members = [];
                        $class = new \ReflectionClass($value);
                        try {
                            if ($value instanceof \DateTimeInterface) {
                                $members['date'] = \DateTimeImmutable::createFromInterface($value)->format('Y-m-d H:i:s.u P');
                            } elseif ($value instanceof \DateTimeZone) {
                                $members['timezone'] = (new \ReflectionMethod(\DateTimeZone::class, 'getName'))->invoke($value);
                            } elseif ($value instanceof \SplFixedArray) {
                                $members = (new \ReflectionMethod(\SplFixedArray::class, 'toArray'))->invoke($value);
                            } else {
                                // The storage of ArrayObject, SplObjectStorage and their like is told by PHP's own __debugInfo alone.
                                while ($class && !($class->isInternal() && $class->hasMethod('__debugInfo') && $class->getMethod('__debugInfo')->isInternal())) {
                                    $class = $class->getParentClass();
                                }
                                $members = $class ? $class->getMethod('__debugInfo')->invoke($value) : [];
                            }
                        } catch (\Throwable $error) {
                            // One whose constructor has not run tells nothing. An error from elsewhere is one that a signal of the program threw.
                            if (__FILE__ !== $error->getFile()) {
                                throw $error;
                            }
                        }
                        $members += \get_mangled_object_vars($value);
                        $empty = [];
                        $whyWithheld = [];
                        $isOfPhp = false;
                        $only = null;
                        foreach ($question['secretHolders'] as $holder) {
                            // An object of a class that descends from it counts, too; a class that the program has not loaded is not loaded for this.
                            foreach ($value instanceof $holder ? $members : [] as $name => $_) {
                                $whyWithheld[$name] = 'holder';
                            }
                        }
                        for ($class = new \ReflectionClass($value); $class; $class = $class->getParentClass()) {
                            $isOfPhp = $isOfPhp || $class->isInternal() && 'stdClass' !== $class->name;
                            foreach ($class->getProperties($only) as $property) {
                                if ($property->isStatic()) {
                                    continue;
                                }
                                $name = ($property->isPrivate() ? "\0{$property->class}\0" : ($property->isProtected() ? "\0*\0" : '')).$property->name;
                                // It gives something else than what PHP keeps behind it, or makes the value at the first look.
                                $hasGetHook = \PHP_VERSION_ID >= 80400 && $property->hasHook(\PropertyHookType::Get);
                                if (\array_key_exists($name, $members)) {
                                    if ($hasGetHook || $isMarked($property, $value)) {
                                        $whyWithheld[$name] = $hasGetHook ? 'property-hook' : 'sensitive';
                                    }
                                } elseif ($property->getDeclaringClass()->isInternal()) {
                                    // What a class of PHP itself declares and does not keep, it computes.
                                    $empty[$name] = ['kind' => 'computed'];
                                } elseif ($hasGetHook || \PHP_VERSION_ID >= 80400 && $property->isVirtual()) {
                                    $empty[$name] = ['kind' => 'property-hook'];
                                } elseif ($property->hasType()) {
                                    // One without a type that has no value was taken away.
                                    $empty[$name] = ['kind' => 'uninitialized'];
                                }
                            }
                            // Of a parent class only the private ones are missing yet.
                            $only = \ReflectionProperty::IS_PRIVATE;
                        }

                        return [$members, $empty, $whyWithheld, $isOfPhp && [] === $members && [] === $empty ? 'untold' : null];
                    };
                    // Above the paused frame stand the reader's two functions and the evaluated code.
                    $readerFrames = 3;
                    if ('calls' === $question['kind']) {
                        $calls = [];
                        foreach (\debug_backtrace(\DEBUG_BACKTRACE_IGNORE_ARGS) as $at => $call) {
                            if ($at < $readerFrames) {
                                continue;
                            }
                            $bytesLeft -= 60;
                            if ($bytesLeft <= 0) {
                                return $answerOf(['kind' => 'failed', 'message' => 'the call stack is too long to be compared with that of the debugger']);
                            }
                            $calls[] = ['where' => $packed(($call['class'] ?? '').($call['type'] ?? '').$call['function']), 'line' => $call['line'] ?? 0];
                        }

                        return $answerOf(['kind' => 'calls', 'calls' => $calls, 'xdebugVersion' => (new \ReflectionExtension('xdebug'))->getVersion()]);
                    }
                    if ('test' === $question['kind']) {
                        // The outermost test object is the one PHPUnit runs; the test itself may run another.
                        $case = null;
                        foreach (\debug_backtrace(\DEBUG_BACKTRACE_PROVIDE_OBJECT | \DEBUG_BACKTRACE_IGNORE_ARGS) as $frame) {
                            $case = ($frame['object'] ?? null) instanceof \PHPUnit\Framework\TestCase ? $frame['object'] : $case;
                        }
                        if (null === $case) {
                            return $answerOf(['kind' => 'test']);
                        }
                        $private = "\0PHPUnit\\Framework\\TestCase\0";
                        $kept = \get_mangled_object_vars($case);
                        // Up to PHPUnit 10 the method stands in `name`.
                        $method = $kept[$private.'methodName'] ?? $kept[$private.'name'] ?? '';
                        // Pest 1 runs every test in this one method and keeps its name beside it.
                        $method = '__test' === $method ? $kept["\0".$case::class."\0__description"] ?? $method : $method;
                        if ('' === $method) {
                            // An object that has the property and no name in it runs no test: PHPUnit made it to call a data provider.
                            $places = $kept + $contentOf($case)[1];
                            $isKnown = \array_key_exists($private.'methodName', $places) || \array_key_exists($private.'name', $places);

                            return $answerOf($isKnown ? ['kind' => 'test'] : $unknownTest);
                        }
                        // From PHPUnit 13.4 on the name of the data set stands in an object of its own.
                        $set = $kept[$private.'dataName'] ?? null;
                        $holder = $kept[$private.'dataSet'] ?? null;
                        foreach (\is_object($holder) ? \get_mangled_object_vars($holder) : [] as $name => $part) {
                            $set = \str_ends_with((string) $name, "\0name") ? $part : $set;
                        }
                        if (!\is_string($method) || !\is_string($set) && !\is_int($set)) {
                            return $answerOf($unknownTest);
                        }

                        return $answerOf(['kind' => 'test', 'test' => ['className' => \base64_encode($case::class), 'methodName' => \base64_encode($method)] + ('' === $set ? [] : ['dataSet' => \is_int($set) ? $set : \base64_encode($set)])]);
                    }
                    if ('kept-secrets' === $question['kind']) {
                        // Laravel's container keeps the session once it was started. It is looked at and never asked: the container, a manager and a session would each make what is missing.
                        $container = 'Illuminate\\Container\\Container';
                        $kept = static fn (mixed $holder, string $name): mixed => \is_object($holder) ? (\get_mangled_object_vars($holder)["\0*\0".$name] ?? null) : null;
                        $application = \class_exists($container, false) ? (new \ReflectionProperty($container, 'instance'))->getValue() : null;
                        $drivers = $kept($kept($application, 'instances')['session'] ?? null, 'drivers');
                        $texts = [];
                        foreach (\is_array($drivers) ? $drivers : [] as $store) {
                            foreach ([$kept($store, 'id'), $kept($store, 'attributes')['_token'] ?? null] as $text) {
                                if (\is_string($text) && '' !== $text && \strlen($text) <= $question['nameBytes']) {
                                    $texts[] = $packed($text);
                                }
                            }
                        }

                        return $answerOf(['kind' => 'kept-secrets', 'texts' => $texts]);
                    }
                    // The exact name of a property by its plain one, as the paused code finds it: the private one of the class that code is written in, then the object's own private one, a public one, a protected one, then any private one of a parent.
                    $exactNameOf = static function (object $value, string $plain, ?string $scope, array ...$lists): ?string {
                        foreach (["\0".$scope."\0".$plain, "\0".$value::class."\0".$plain, $plain, "\0*\0".$plain] as $name) {
                            foreach ($lists as $list) {
                                if (\array_key_exists($name, $list)) {
                                    return $name;
                                }
                            }
                        }
                        foreach ($lists as $list) {
                            foreach ($list as $name => $_) {
                                if (\str_ends_with((string) $name, "\0".$plain)) {
                                    return (string) $name;
                                }
                            }
                        }

                        return null;
                    };
                    // The texts of one container that can name a value of it a secret, whatever part of it was asked for. An object can have several properties `name`, one for each of its classes; all of them count.
                    $namingOf = static function (bool $isObject, array $members, mixed $before) use ($packed, $question): object {
                        $isShort = static fn (mixed $text): bool => \is_string($text) && \strlen($text) <= $question['nameBytes'];
                        $names = [];
                        foreach ($isObject ? $members : ['name' => $members['name'] ?? null, 'key' => $members['key'] ?? null] as $exact => $text) {
                            if ($isShort($text) && (\str_ends_with("\0".$exact, "\0name") || \str_ends_with("\0".$exact, "\0key"))) {
                                $names[] = $packed($text);
                            }
                        }

                        return (object) (([] === $names ? [] : ['names' => $names]) + ($isShort($before) ? ['before' => $packed($before)] : []));
                    };
                    $nameOf = static function (int|string $name, bool $isMember) use ($packed, $question): array {
                        // A number that JavaScript cannot hold exactly goes as a text.
                        if (\is_int($name) && !$isMember && $name <= 9007199254740991 && $name >= -9007199254740991) {
                            return ['kind' => 'index', 'index' => $name];
                        }
                        $name = (string) $name;

                        return \strlen($name) > $question['nameBytes'] ? ['kind' => 'long-key', 'size' => \strlen($name)] : ['kind' => $isMember ? 'member' : 'key', 'name' => $packed($name)];
                    };
                    // A list of arguments in the trace of an exception, or in one that the program made. PHP keeps their names nowhere, so nobody can judge them.
                    $isArguments = static fn (mixed $holder, int|string $name): bool => 'args' === $name && \is_array($holder) && \is_string($holder['function'] ?? null) && \is_array($holder['args']);
                    // Stands for a value that is not sent; its type alone is told.
                    $withheld = static function (string $type = 'SensitiveParameterValue') use (&$left, &$bytesLeft, $packed): array {
                        --$left;
                        $bytesLeft -= 170;

                        return ['kind' => 'withheld', 'type' => $packed($type)];
                    };
                    // Stands for a member by the reason why its value is withheld.
                    $standInFor = static fn (string $why, mixed $member): array => 'property-hook' === $why ? ['kind' => $why] : $withheld('holder' === $why ? \get_debug_type($member) : 'SensitiveParameterValue');
                    // It is handed to itself: a function that keeps itself is garbage that stays in the program.
                    $describe = static function (\Closure $describe, mixed $value, int $depth, int $offset = 0, bool $areArguments = false) use (&$left, &$bytesLeft, &$isCut, $question, $isAsleep, $contentOf, $namingOf, $nameOf, $classOf, $packed, $isArguments, $withheld, $standInFor): array {
                        // PHP's own class for what the program marks as sensitive.
                        if ($value instanceof \SensitiveParameterValue) {
                            return $withheld();
                        }
                        --$left;
                        // The names and signs around a value and its own name.
                        $bytesLeft -= 170;
                        if (null === $value) {
                            return ['kind' => 'null'];
                        }
                        if (\is_bool($value)) {
                            return ['kind' => 'bool', 'value' => $value];
                        }
                        if (\is_int($value) || \is_float($value)) {
                            return ['kind' => \is_int($value) ? 'int' : 'float', 'text' => \is_int($value) ? (string) $value : \var_export($value, true)];
                        }
                        if (\is_string($value)) {
                            $size = \strlen($value);

                            return ['kind' => 'string', 'size' => $size] + ($size <= $question['textBytes'] ? ['bytes' => $packed($value)] : []);
                        }
                        $holder = $value;
                        $empty = [];
                        $whyWithheld = [];
                        if (\is_array($value)) {
                            $node = ['kind' => 'array', 'count' => \count($value)];
                            if ($depth <= 0) {
                                return $node;
                            }
                        } elseif (!\is_object($value)) {
                            return ['kind' => 'resource', 'type' => \get_debug_type($value)];
                        } elseif ($value instanceof \UnitEnum) {
                            return ['kind' => 'enum', 'className' => $classOf($value), 'caseName' => $value->name];
                        } else {
                            $node = ['kind' => 'object', 'className' => $classOf($value)];
                            if ($isAsleep($value)) {
                                return $node + ['isLazy' => true];
                            }
                            if ($depth <= 0) {
                                return $node;
                            }
                            [$value, $empty, $whyWithheld, $untold] = $contentOf($holder);
                            $node['count'] = \count($value) + \count($empty);
                            if (null !== $untold) {
                                $node['untold'] = $untold;
                            }
                        }
                        $node['members'] = [];
                        $at = 0;
                        $before = null;
                        // Walked in place: no list of the keys, however many there are.
                        foreach ([$value, $empty] as $part => $list) {
                            foreach ($list as $name => $member) {
                                if ($at++ < $offset) {
                                    $before = $at === $offset && \is_int($name) ? [$name + 1, $member] : null;
                                    continue;
                                }
                                if ($at === $offset + 1 && null !== $before && $before[0] !== $name) {
                                    $before = null;
                                }
                                if (\count($node['members']) >= $question['page']) {
                                    break 2;
                                }
                                if ($left <= 0 || $bytesLeft <= 0) {
                                    $isCut = true;
                                    break 2;
                                }
                                if ($areArguments) {
                                    $member = $withheld(\get_debug_type($member));
                                } elseif (isset($whyWithheld[$name])) {
                                    $member = $standInFor($whyWithheld[$name], $member);
                                } elseif (0 === $part) {
                                    $member = $describe($describe, $member, $depth - 1, 0, $isArguments($holder, $name));
                                }
                                $isElement = \is_array($holder) || $holder instanceof \SplFixedArray && \is_int($name);
                                $node['members'][] = ['name' => $nameOf($name, !$isElement), 'value' => $member];
                            }
                        }
                        $node['naming'] = $namingOf(\is_object($holder), $value, $before[1] ?? null);

                        return $node;
                    };
                    // The level counts PHP's own calls, which are more than Xdebug's below some generators and closures (placesInPhpTrace). PHP gives the frames with their arguments shared and not copied; those below the asked one only for the paused one.
                    $trace = \debug_backtrace(\DEBUG_BACKTRACE_PROVIDE_OBJECT, 0 === $question['level'] ? 0 : $question['level'] + $readerFrames + 1);
                    $includes = ['include' => 0, 'include_once' => 0, 'require' => 0, 'require_once' => 0];
                    $at = $question['level'] + $readerFrames;
                    // A paused file has the variables of the function that includes it, and that function says which of them are marked.
                    while (0 === $question['level'] && \array_key_exists($trace[$at]['function'] ?? '', $includes)) {
                        ++$at;
                    }
                    $frame = $trace[$at] ?? [];
                    $arguments = $frame['args'] ?? [];
                    $parameters = [];
                    try {
                        $parameters = (isset($frame['class']) ? new \ReflectionMethod($frame['class'], $frame['function']) : new \ReflectionFunction($frame['function'] ?? ''))->getParameters();
                    } catch (\ReflectionException) {
                        // A closure has no name to ask by; an include and the program itself are no functions.
                    }
                    // The variables that the program marks with #[\SensitiveParameter], by their names. In a trace PHP hands their values out wrapped, but not before 8.2, and none that was not passed.
                    // Only their names are kept: a variable that is a reference is the program's own, so nothing may be written over it.
                    $whyWithheld = [];
                    foreach ($parameters as $parameter) {
                        if ([] !== $parameter->getAttributes('SensitiveParameter')) {
                            $whyWithheld[$parameter->name] = 'sensitive';
                        }
                    }
                    if ($question['level'] > 0) {
                        $self = $frame['object'] ?? null;
                        $locals = [];
                        // The path of an included file is no argument of the program's.
                        $isFile = \array_key_exists($frame['function'] ?? 'include', $includes);
                        foreach ($isFile ? [] : $arguments as $position => $argument) {
                            $parameter = $parameters[$position] ?? ([] === $parameters ? null : $parameters[\count($parameters) - 1]);
                            if ($parameter?->isVariadic()) {
                                $locals[$parameter->name][\is_int($position) ? $position - $parameter->getPosition() : $position] = $argument;
                            } else {
                                // One that PHP gives no name is named by its place, which no variable can be.
                                $locals[isset($parameters[$position]) ? $parameter->name : (string) ($position + 1)] = $argument;
                            }
                        }
                    } elseif ([] === $parameters) {
                        // Of a closure nobody can tell which argument was marked, so all of them count; its arguments are its first variables.
                        $isWrapped = false;
                        foreach ($arguments as $argument) {
                            $isWrapped = $isWrapped || $argument instanceof \SensitiveParameterValue;
                        }
                        $position = 0;
                        foreach ($isWrapped ? $locals : [] as $name => $_) {
                            if ($position++ < \count($arguments)) {
                                $whyWithheld[$name] = 'sensitive';
                            }
                        }
                    }
                    // What PHP itself puts among the variables of a script is never read, by a list or by a path.
                    $locals = \array_diff_key($locals, \array_flip($question['superglobals']), ['argv' => 0, 'argc' => 0]);
                    $variables = null === $self ? $locals : ['this' => $self] + $locals;
                    if ('variables' === $question['kind']) {
                        $listed = [];
                        foreach ($variables as $name => $value) {
                            if ($left <= 0 || $bytesLeft <= 0) {
                                $isCut = true;
                                break;
                            }
                            $name = (string) $name;
                            // A name that is cut cannot be judged, so its value stays in the program.
                            $isLong = \strlen($name) > $question['nameBytes'];
                            $listed[] = ['name' => $packed(\substr($name, 0, $question['nameBytes'])), 'value' => $isLong || isset($whyWithheld[$name]) ? $withheld() : $describe($describe, $value, $question['depth'])];
                        }

                        return $answerOf(['kind' => 'variables', 'variables' => $listed, 'isCut' => $isCut]);
                    }
                    $naming = [];
                    $found = null;
                    $value = $variables;
                    $areArguments = false;
                    foreach ($question['path'] as $position => $step) {
                        $isProperty = 'property' === $step['kind'] || 'member' === $step['kind'];
                        $name = 'index' === $step['kind'] ? $step['index'] : \base64_decode($step['name']);
                        $holder = $value;
                        $empty = [];
                        if (\is_object($holder) && ($isProperty || \is_int($name) && $holder instanceof \SplFixedArray)) {
                            if ($isAsleep($holder)) {
                                $found = ['missing' => 'lazy-object'];
                                break;
                            }
                            [$value, $empty, $whyWithheld, $untold] = $contentOf($holder);
                            if (null !== $untold) {
                                $found = ['missing' => $untold];
                                break;
                            }
                            $name = 'property' === $step['kind'] ? $exactNameOf($holder, $name, $frame['class'] ?? null, $value, $empty) : $name;
                        } elseif ($isProperty || !\is_array($holder)) {
                            $found = ['missing' => 'no-such-member'];
                            break;
                        } elseif ($position > 0) {
                            $whyWithheld = [];
                        }
                        if ($position > 0) {
                            $naming[] = $namingOf(\is_object($holder), $value, \is_int($name) && $name > 0 ? ($value[$name - 1] ?? null) : null);
                        }
                        if (null === $name || !\array_key_exists($name, $value) && !\array_key_exists($name, $empty)) {
                            // The class can answer for a name it does not declare, by code of the program that is never run here.
                            $isAnswered = 'property' === $step['kind'] && \is_object($holder) && \method_exists($holder, '__get');
                            $found = ['missing' => $isAnswered ? 'answered-by-code' : 'not-set'];
                            break;
                        }
                        if (!\array_key_exists($name, $value)) {
                            // Behind a property without a value stands nothing.
                            $isLast = $position + 1 === \count($question['path']);
                            $found = $isLast || 'uninitialized' !== $empty[$name]['kind'] ? ['value' => $empty[$name]] : ['missing' => 'no-such-member'];
                            break;
                        }
                        $value = $value[$name];
                        if (isset($whyWithheld[$name])) {
                            $found = ['value' => $standInFor($whyWithheld[$name], $value)];
                            break;
                        }
                        if ($areArguments || $value instanceof \SensitiveParameterValue) {
                            $found = ['value' => $withheld($areArguments ? \get_debug_type($value) : 'SensitiveParameterValue')];
                            break;
                        }
                        // A function can have variables called `$function` and `$args` that are no trace.
                        $areArguments = $position > 0 && $isArguments($holder, $name);
                    }

                    return $answerOf(['kind' => 'value', 'naming' => $naming] + ($found ?? ['value' => $describe($describe, $value, $question['depth'], $question['offset'], $areArguments)]) + ['isCut' => $isCut]);
                })(\json_decode(\base64_decode($question), true, 32, \JSON_THROW_ON_ERROR), $locals, $self);
            } catch (\Throwable $error) {
                // An error from elsewhere was thrown by the program's handler of a signal that arrived during the pause; Xdebug hands it to askPhpReader.
                if (__FILE__ !== $error->getFile()) {
                    throw $error;
                }

                return \json_encode(['kind' => 'failed', 'message' => 'PHP reported '.$error::class.' in line '.$error->getLine().' of Codebook\'s reader'], \JSON_THROW_ON_ERROR);
            } finally {
                // PHP refuses a limit below what is in use; then it stays at what is in use, a little above the program's own.
                if (false === \ini_set('memory_limit', $memoryLimit)) {
                    \ini_set('memory_limit', (string) \memory_get_usage(true));
                }
            }
        } finally {
            if ($collectsGarbage) {
                \gc_enable();
            }
        }
    } finally {
        \restore_error_handler();
    }
})('CODEBOOK_QUESTION', \get_defined_vars(), isset($this) ? $this : null)
