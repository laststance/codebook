<?php
/*
 * What Codebook asks the learner's PHP before a test may run: what it is, what the PHPUnit configuration sets,
 * what a test file declares, and which PHPUnit a script of the project starts. It reads files and runs nothing of them.
 * Started by askPhpCheck.ts as `php codebook-php-check.php <question> [<file> ...]`; the answer is one line of JSON
 * behind a marker, because an extension of the learner's may print a line of its own first.
 * The syntax is that of old PHP versions on purpose: a PHP that is too old for a run still has to say so.
 */

function codebook_answer($question, $files)
{
    switch ($question) {
        case 'installation':
            return codebook_installation();
        case 'settings':
            return codebook_settings(array_slice($files, 1), $files[0]);
        case 'test-file':
        case 'phpunit-script':
            // No answer says that PHP could not read the file.
            $text = @file_get_contents($files[0]);
            if (false === $text) {
                return null;
            }

            return 'test-file' === $question ? codebook_test_file($text, $files[0]) : codebook_phpunit_script($text, $files[0]);
    }

    return null;
}

// ---------------------------------------------------------------- installation

function codebook_installation()
{
    $reading = array();
    foreach (array('short_open_tag', 'zend.multibyte', 'zend.script_encoding', 'zend.assertions') as $name) {
        $value = ini_get($name);
        if (false !== $value) {
            $reading[$name] = $value;
        }
    }
    $canTellScanPath = function_exists('phpinfo');

    return array(
        'version' => PHP_VERSION,
        'binary' => PHP_BINARY,
        'system' => defined('PHP_OS_FAMILY') ? PHP_OS_FAMILY : PHP_OS,
        'extensionDirectory' => (string) ini_get('extension_dir'),
        'xdebugVersion' => (string) phpversion('xdebug'),
        'xdebugFiles' => codebook_named_files('xdebug'),
        'hasOpcache' => extension_loaded('Zend OPcache'),
        'opcacheFiles' => codebook_named_files('opcache'),
        'scanPath' => $canTellScanPath ? codebook_scan_path() : '',
        'canTellScanPath' => $canTellScanPath,
        'disabledFunctions' => (string) ini_get('disable_functions'),
        'reportsDeprecations' => 0 !== (error_reporting() & E_DEPRECATED),
        'readingSettings' => (object) $reading,
    );
}

/* The constant PHP_CONFIG_FILE_SCAN_DIR names another folder than the one Laravel Herd's PHP reads. */
function codebook_scan_path()
{
    ob_start();
    phpinfo(INFO_GENERAL);
    $isFound = preg_match('/^Scan this dir for additional \.ini files => (.*)$/m', ob_get_clean(), $found);
    $path = $isFound ? trim($found[1]) : '';

    return '(none)' === $path ? '' : $path;
}

/* What the settings files PHP says it read name as an extension: a word in the file's name, `xdebug` or `opcache`. */
function codebook_named_files($extension)
{
    $files = array_map('trim', explode(',', (string) php_ini_scanned_files()));
    array_unshift($files, (string) php_ini_loaded_file());
    $named = array();
    foreach (array_filter($files) as $file) {
        $text = (string) @file_get_contents($file);
        preg_match_all('/^[ \t]*zend_extension[ \t]*=[ \t]*["\']?([^"\';\r\n]*'.$extension.'[^"\';\r\n]*)/mi', $text, $found);
        $named = array_merge($named, array_map('trim', $found[1]));
    }

    return $named;
}

// ---------------------------------------------------------------- settings

function codebook_settings($files, $testFile)
{
    libxml_use_internal_errors(true);
    $settings = array();
    $holding = array();
    foreach ($files as $file) {
        $document = new DOMDocument();
        $text = @file_get_contents($file);
        if (false === $text || '' === trim($text)) {
            return array('unreadable' => $file, 'why' => false === $text ? 'it could not be opened' : 'it is empty');
        }
        if (!$document->loadXML($text, LIBXML_NONET)) {
            $error = libxml_get_last_error();

            // libxml's own sentence can quote a part of a value.
            return array('unreadable' => $file, 'why' => 'it is no valid XML'.($error ? ' (line '.$error->line.')' : ''));
        }
        $own = codebook_named_elements($document, $file);
        $settings = array_merge($settings, $own);
        $document->documentURI = 'file://'.implode('/', array_map('rawurlencode', explode('/', $file)));
        if (-1 === $document->xinclude(LIBXML_NONET)) {
            return array('unreadable' => $file, 'why' => 'a file that it includes could not be read');
        }
        foreach (codebook_named_elements($document, null) as $setting) {
            if (!in_array(array('file' => $file) + $setting, $own, true)) {
                $settings[] = $setting;
            }
        }
        if (codebook_holds($document, dirname($file), $testFile)) {
            $holding[] = $file;
        }
    }

    return array('settings' => $settings, 'holding' => $holding);
}

/* Whether a test suite of a configuration holds a test's file, by PHPUnit's own rules; a configuration without suites holds every file. */
function codebook_holds($document, $folder, $testFile)
{
    $suites = $document->getElementsByTagName('testsuite');
    foreach ($suites as $suite) {
        $isTaken = array('directory' => false, 'file' => false, 'exclude' => false);
        foreach ($suite->childNodes as $element) {
            if (isset($isTaken[$element->localName]) && codebook_takes($element, $folder, realpath($testFile))) {
                $isTaken[$element->localName] = true;
            }
        }
        // PHPUnit leaves files out of its directories alone: one that a <file> names runs all the same.
        if ($isTaken['file'] || ($isTaken['directory'] && !$isTaken['exclude'])) {
            return true;
        }
    }

    return 0 === $suites->length;
}

/* Whether an element of a suite takes a file: for the PHP that runs, by its name in a <directory>, and by its place. */
function codebook_takes($element, $folder, $file)
{
    $version = $element->getAttribute('phpVersion');
    if ('' !== $version && !version_compare(PHP_VERSION, $version, $element->getAttribute('phpVersionOperator') ?: '>=')) {
        return false;
    }
    if ('directory' === $element->localName) {
        $name = basename($file);
        $prefix = $element->getAttribute('prefix');
        $suffix = $element->hasAttribute('suffix') ? $element->getAttribute('suffix') : 'Test.php';
        if (substr($name, 0, strlen($prefix)) !== $prefix || substr($name, strlen($name) - strlen($suffix)) !== $suffix) {
            return false;
        }
    }
    $path = trim($element->textContent);

    // PHPUnit passes an empty element over.
    return '' !== $path && codebook_is_below($file, '/' === $path[0] ? $path : $folder.'/'.$path);
}

/* Whether a file is what a suite names, or lies below it. PHPUnit takes a pattern of folders there, as in packages/x*, and two stars for any number of folders. */
function codebook_is_below($file, $path)
{
    $at = strpos($path, '**');
    if (false !== $at) {
        $before = substr($path, 0, $at);
        $behind = ltrim(substr($path, $at + 2), '/');

        // No folder for the two stars, or one more, as long as the file lies below it.
        return codebook_is_below($file, $before.$behind)
            || (codebook_is_below($file, $before.'*') && codebook_is_below($file, $before.'*/**'.'/'.$behind));
    }
    foreach (glob($path, GLOB_ONLYDIR) ?: array($path) as $place) {
        $real = realpath($place);
        if (false !== $real && 0 === strpos($file.'/', $real.'/')) {
            return true;
        }
    }

    return false;
}

/* The elements of <php> that have a name; without a file, each says which file it was included from. */
function codebook_named_elements($document, $file)
{
    $xpath = new DOMXPath($document);
    $named = array();
    foreach ($xpath->query('//php/*[@name]') as $element) {
        $named[] = array(
            'file' => null === $file ? rawurldecode(preg_replace('{^file://}', '', (string) $element->baseURI)) : $file,
            'element' => $element->localName,
            'name' => $element->getAttribute('name'),
            'value' => $element->getAttribute('value'),
        );
    }

    return $named;
}

// ---------------------------------------------------------------- test-file

/* A file's tokens without blanks and comments, each as its number (0 for a sign) and its text; empty words stand behind the last one, so a look ahead always finds something. */
function codebook_words($text, $flags = 0)
{
    $words = array();
    foreach (token_get_all($text, $flags) as $token) {
        if (!is_array($token)) {
            $words[] = array(0, $token);
        } elseif (!in_array($token[0], array(T_WHITESPACE, T_COMMENT, T_DOC_COMMENT, T_INLINE_HTML, T_OPEN_TAG, T_CLOSE_TAG), true)) {
            $words[] = array($token[0], $token[1]);
        }
    }

    return array_merge($words, array_fill(0, 4, array(0, '')));
}

/* How a word changes the depth of the braces it stands in; a `{$name}` in a text ends with a plain `}`. */
function codebook_brace($word)
{
    if ('}' === $word[1] && 0 === $word[0]) {
        return -1;
    }

    return ('{' === $word[1] && 0 === $word[0]) || T_CURLY_OPEN === $word[0] || T_DOLLAR_OPEN_CURLY_BRACES === $word[0] ? 1 : 0;
}

function codebook_test_file($text, $file)
{
    try {
        $words = codebook_words($text, TOKEN_PARSE);
    } catch (ParseError $error) {
        return array('syntaxError' => $error->getMessage().' on line '.$error->getLine());
    }
    $scope = array('namespace' => '', 'imports' => array());
    $classes = array();
    $class = null;
    $depth = 0;
    $outside = array();
    foreach (array_slice($words, 0, -4) as $at => $word) {
        if (null === $class) {
            $outside[] = $word;
        }
        $next = $words[$at + 1];
        $before = $at > 0 ? $words[$at - 1] : array(0, '');
        $depth += codebook_brace($word);
        if (null !== $class) {
            // Only what stands in the class itself: a closure or an anonymous class in it lies deeper.
            if ($depth === $class['depth'] && T_FUNCTION === $word[0]) {
                $class['methods'][] = '&' === $next[1] ? $words[$at + 2][1] : $next[1];
            } elseif ($depth === $class['depth'] && T_USE === $word[0]) {
                $class['usesTraits'] = true;
            } elseif ($depth < $class['depth'] && -1 === codebook_brace($word)) {
                $classes[] = codebook_class($class);
                $class = null;
            }
        } elseif (T_NAMESPACE === $word[0]) {
            $scope = array('namespace' => '{' === $next[1] ? '' : $next[1], 'imports' => array());
        } elseif (T_USE === $word[0] && ')' !== $before[1]) {
            $scope['imports'] = codebook_imports($words, $at + 1) + $scope['imports'];
        } elseif (T_CLASS === $word[0] && T_STRING === $next[0] && T_DOUBLE_COLON !== $before[0]) {
            $class = codebook_class_head($words, $at, $scope, $depth);
        }
    }

    return array('classes' => $classes, 'pestTests' => codebook_pest_tests(array_merge($outside, array_slice($words, -4)), $file));
}

/*
 * The tests a file declares with Pest's functions, in its order, from its words outside of classes: the title as the file
 * writes it, or null when the program puts it together, and the titles of the `describe` blocks around it. What stands in
 * the brackets of any other call is no declaration of the file: the body of a test, a hook, the rows of a dataset.
 */
function codebook_pest_tests($words, $file)
{
    $tests = array();
    // One entry for each open bracket: the title of a block in an array of its own, or false.
    $open = array();
    foreach (array_slice($words, 0, -4) as $at => $word) {
        if (0 !== $word[0]) {
            continue;
        }
        if (')' === $word[1]) {
            array_pop($open);
        } elseif ('(' === $word[1]) {
            $function = codebook_called_function($words, $at);
            // `test()` without a title is the running test itself.
            if (in_array($function, array('it', 'test', 'todo', 'arch'), true) && ')' !== $words[$at + 1][1] && !in_array(false, $open, true)) {
                $tests[] = array(
                    'title' => codebook_text_at($words, $at + 1, $file),
                    'isIt' => 'it' === $function,
                    'blocks' => $open ? array_merge(...$open) : array(),
                );
            }
            $open[] = 'describe' === $function ? array(codebook_text_at($words, $at + 1, $file)) : false;
        }
    }

    return $tests;
}

/* The function whose call opens the bracket at a place; null for a method, a new object, a declaration and a bracket of another kind. */
function codebook_called_function($words, $at)
{
    $name = $at > 0 ? $words[$at - 1] : array(0, '');
    $before = $at > 1 ? $words[$at - 2] : array(0, '');
    $isCall = in_array($name[0], array(T_STRING, T_NAME_FULLY_QUALIFIED), true)
        && !in_array($before[0], array(T_FUNCTION, T_OBJECT_OPERATOR, T_NULLSAFE_OBJECT_OPERATOR, T_DOUBLE_COLON, T_NEW), true);

    return $isCall ? ltrim($name[1], '\\') : null;
}

/* The class that begins at a word `class`: its name, whether it is abstract, and what it extends. */
function codebook_class_head($words, $at, $scope, $depth)
{
    $isAbstract = false;
    for ($behind = $at - 1; $behind >= 0 && in_array($words[$behind][0], array(T_ABSTRACT, T_FINAL, T_READONLY), true); --$behind) {
        $isAbstract = $isAbstract || T_ABSTRACT === $words[$behind][0];
    }
    $isChild = T_EXTENDS === $words[$at + 2][0];

    return array(
        'name' => ('' === $scope['namespace'] ? '' : $scope['namespace'].'\\').$words[$at + 1][1],
        'isAbstract' => $isAbstract,
        'parent' => $isChild ? codebook_full_name($words[$at + 3], $scope) : null,
        'methods' => array(),
        'usesTraits' => false,
        'depth' => $depth + 1,
    );
}

function codebook_class($class)
{
    $isPlainTestCase = null !== $class['parent'] && 0 === strcasecmp($class['parent'], 'PHPUnit\Framework\TestCase');

    return array(
        'name' => $class['name'],
        'isAbstract' => $class['isAbstract'],
        'hasParent' => null !== $class['parent'],
        'methods' => $class['methods'],
        'mayInheritTests' => $class['usesTraits'] || (null !== $class['parent'] && !$isPlainTestCase),
    );
}

/* What one `use` statement outside of a class brings in: the short names in small letters, with what they stand for. */
function codebook_imports($words, $at)
{
    $statement = '';
    for (; !in_array($words[$at][1], array(';', ''), true); ++$at) {
        $statement .= T_AS === $words[$at][0] ? ' as ' : (in_array($words[$at][0], array(T_FUNCTION, T_CONST), true) ? 'other ' : $words[$at][1]);
    }
    preg_match('/^([^{]*)(?:\{(.*)\})?$/s', $statement, $parts);
    $names = isset($parts[2]) ? $parts[2] : $parts[1];
    $imports = array();
    foreach (array_filter(explode(',', $names)) as $name) {
        $pair = explode(' as ', $name);
        $full = ltrim((isset($parts[2]) ? $parts[1] : '').$pair[0], '\\');
        $short = isset($pair[1]) ? $pair[1] : substr(strrchr('\\'.$full, '\\'), 1);
        // A function or a constant is no class.
        if (false === strpos($full, 'other ')) {
            $imports[strtolower($short)] = $full;
        }
    }

    return $imports;
}

function codebook_full_name($word, $scope)
{
    $name = $word[1];
    $prefix = '' === $scope['namespace'] ? '' : $scope['namespace'].'\\';
    if ('\\' === $name[0]) {
        return substr($name, 1);
    }
    if (0 === stripos($name, 'namespace\\')) {
        return $prefix.substr($name, 10);
    }
    $steps = explode('\\', $name, 2);
    $first = strtolower($steps[0]);

    return isset($scope['imports'][$first])
        ? $scope['imports'][$first].(isset($steps[1]) ? '\\'.$steps[1] : '')
        : $prefix.$name;
}

// ---------------------------------------------------------------- phpunit-script

/*
 * Which file a project's own script loads PHPUnit from, and what it sets for Symfony's simple-phpunit before. Only what can be
 * told for certain from its text counts: a literal `putenv` that always runs, or runs when the same variable is not set.
 */
function codebook_phpunit_script($text, $file)
{
    $words = codebook_with_folders(codebook_words($text), $file);
    $values = array();
    $included = array();
    $blocks = array();
    $closed = false;
    foreach (array_slice($words, 0, -4) as $at => $word) {
        $name = strtolower(ltrim($word[1], '\\'));
        if (in_array($word[0], array(T_ENDIF, T_ENDFOREACH, T_ENDFOR, T_ENDWHILE, T_ENDSWITCH, T_GOTO, T_EVAL), true)) {
            return array('unknown' => 'its text has a "'.$name.'", which Codebook does not follow');
        }
        if (0 !== codebook_brace($word)) {
            $blocks = codebook_blocks($blocks, $words, $at, $file, $closed);
        } elseif (array_intersect(array('not', 'skipped'), array_filter($blocks))) {
            // What stands in a block that does not run says nothing.
            continue;
        } elseif (in_array($word[0], array(T_REQUIRE, T_REQUIRE_ONCE, T_INCLUDE, T_INCLUDE_ONCE), true)) {
            $included[] = codebook_text_at($words, $at + 1, $file);
        } elseif ('putenv' === $name && '(' === $words[$at + 1][1]) {
            $problem = codebook_note_putenv($values, $words, $at, $blocks, $file);
        } elseif (codebook_names_setting($word)) {
            $problem = codebook_is_read($words, $at) ? null : 'it uses '.trim($word[1], '\'"').' in a way Codebook does not follow';
        }
        if (isset($problem)) {
            return array('unknown' => $problem);
        }
    }
    if (1 !== count($included) || null === $included[0]) {
        return array('unknown' => 'it loads other files than PHPUnit');
    }

    return array('values' => (object) $values, 'included' => $included[0]);
}

/* The words of a script with one text for each folder it names: `__DIR__`, `dirname(__DIR__)`, `dirname(__DIR__, 2)`. */
function codebook_with_folders($words, $file)
{
    $read = array();
    foreach ($words as $word) {
        if (T_DIR === $word[0]) {
            $word = codebook_text_word(dirname((string) realpath($file)));
        } elseif ('DIRECTORY_SEPARATOR' === ltrim($word[1], '\\')) {
            $word = codebook_text_word(DIRECTORY_SEPARATOR);
        }
        $read[] = $word;
        $tail = implode(' ', array_map(function ($part) { return T_CONSTANT_ENCAPSED_STRING === $part[0] ? '""' : ltrim($part[1], '\\'); }, array_slice($read, -6)));
        if (preg_match('/(?:^| )(dirname \( ""(?: , (\d+))? \))$/', $tail, $found)) {
            $length = count(explode(' ', $found[1]));
            $folder = substr($read[count($read) - $length + 2][1], 1, -1);
            array_splice($read, -$length, $length, array(codebook_text_word(dirname($folder, isset($found[2]) ? max(1, (int) $found[2]) : 1))));
        }
    }

    return $read;
}

/* A text as the word it would be in a file. */
function codebook_text_word($text)
{
    return array(T_CONSTANT_ENCAPSED_STRING, "'".$text."'");
}

/* Whether a text of the script names one of the settings that choose the installation, or another configuration of PHPUnit. */
function codebook_names_setting($word)
{
    return in_array($word[0], array(T_CONSTANT_ENCAPSED_STRING, T_ENCAPSED_AND_WHITESPACE, T_STRING), true)
        && 1 === preg_match('/SYMFONY_(?:MAX_)?PHPUNIT_(?:VERSION|DIR|REMOVE|REQUIRE)|^[\'"]?(?:--configuration|-c)/', $word[1]);
}

/* Whether the text at a place is only asked for: `getenv('NAME')`, or the name inside a `putenv` that was read already. */
function codebook_is_read($words, $at)
{
    $call = $at > 1 ? strtolower(ltrim($words[$at - 2][1], '\\')) : '';

    return '(' === $words[$at - 1][1] && ('putenv' === $call || ('getenv' === $call && ')' === $words[$at + 1][1]));
}

/*
 * The open blocks after a brace, each as 'runs', 'not' (its condition does not hold), 'skipped' (an earlier branch ran), the
 * variable it asks for with `if (!getenv('NAME'))`, or false for any other; `closed` keeps the one that ended last, for its `else`.
 */
function codebook_blocks($blocks, $words, $at, $file, &$closed)
{
    if (-1 === codebook_brace($words[$at])) {
        $closed = array_pop($blocks);

        return $blocks;
    }
    for ($begin = $at; $begin > 0 && !in_array($words[$begin - 1][1], array(';', '{', '}'), true); --$begin);
    $head = array_slice($words, $begin, $at - $begin);
    $isElse = array() !== $head && in_array($head[0][0], array(T_ELSE, T_ELSEIF), true);
    if ($isElse && 'not' !== $closed) {
        // What follows a branch that ran is skipped, and what follows one Codebook cannot judge cannot be judged either.
        $blocks[] = in_array($closed, array('runs', 'skipped'), true) ? 'skipped' : false;
    } else {
        $blocks[] = $isElse && T_ELSE === $head[0][0] && 1 === count($head) ? 'runs' : codebook_condition($head, $file);
    }

    return $blocks;
}

/* What is known of the condition before a block: a file that is there or not, the version of this PHP, a variable that is asked for. */
function codebook_condition($head, $file)
{
    $begin = array() !== $head && T_ELSE === $head[0][0] ? 1 : 0;
    if (!isset($head[$begin + 1]) || !in_array($head[$begin][0], array(T_IF, T_ELSEIF), true)) {
        return false;
    }
    // Without the brackets of the `if` itself.
    $words = array_slice($head, $begin + 2, -1);
    $text = implode('', array_map(function ($word) { return ltrim($word[1], '\\'); }, $words));
    if (0 === $begin && preg_match('/^(?:!|false===)getenv\([\'"](\w+)[\'"]\)$/i', $text, $found)) {
        return $found[1];
    }
    if (preg_match('/^PHP_VERSION_ID(>=|<)(\d+)$/', $text, $found)) {
        return ('<' === $found[1]) === (PHP_VERSION_ID < (int) $found[2]) ? 'runs' : 'not';
    }
    $isNegated = isset($words[0]) && '!' === $words[0][1];
    $isOneCall = 1 === count(array_filter($words, function ($word) { return '(' === $word[1]; })) && ')' === $words[count($words) - 1][1];
    if (!$isOneCall || !preg_match('/^!?(?:is_file|file_exists)\(/i', $text)) {
        return false;
    }
    $path = codebook_text_at($words, $isNegated ? 3 : 2, $file);

    return null === $path ? false : (file_exists($path) !== $isNegated ? 'runs' : 'not');
}

/* Takes one `putenv` over into the values; gives the sentence why it cannot. */
function codebook_note_putenv(&$values, $words, $at, $blocks, $file)
{
    $text = codebook_text_at($words, $at + 2, $file);
    $begin = trim($words[$at + 2][1], '\'"');
    $name = strstr(null === $text ? $begin : $text, '=', true);
    if (false === $name) {
        return 'it sets a variable that Codebook cannot name';
    }
    if (!codebook_names_setting(array(T_STRING, $name))) {
        return null;
    }
    $asked = array_filter($blocks, function ($block) { return 'runs' !== $block; });
    $isAlways = array() === array_filter($asked, function ($variable) use ($name) { return $variable !== $name; });
    if (null === $text || !$isAlways || !in_array($at > 0 ? $words[$at - 1][1] : ';', array(';', '{', '}'), true)) {
        return 'it sets '.$name.' in a way Codebook does not follow';
    }
    // The environment of a run names none of them, so a block that asks for one runs until the script itself has set it.
    if (array() === $asked || empty($values[$name])) {
        $values[$name] = substr($text, strlen($name) + 1);
    }

    return null;
}

/* The text of an expression made of literals and `__DIR__` alone; null for any other. */
function codebook_text_at($words, $at, $file)
{
    $isInBrackets = '(' === $words[$at][1];
    $text = '';
    for ($at += $isInBrackets ? 1 : 0; ; $at += 2) {
        if (T_DIR === $words[$at][0]) {
            $text .= dirname((string) realpath($file));
        } elseif (null !== $literal = codebook_literal($words[$at])) {
            $text .= $literal;
        } else {
            return null;
        }
        if ('.' !== $words[$at + 1][1]) {
            return in_array($words[$at + 1][1], array(';', ')', ','), true) ? $text : null;
        }
    }
}

/* What a text without a variable in it stands for; null for another word, and for a character that is written as a number. */
function codebook_literal($word)
{
    if (T_CONSTANT_ENCAPSED_STRING !== $word[0] || !in_array($word[1][0], array('"', "'"), true)) {
        return null;
    }
    $text = substr($word[1], 1, -1);
    if ("'" === $word[1][0]) {
        return strtr($text, array('\\\\' => '\\', "\\'" => "'"));
    }
    $written = array('\\\\' => '\\', '\\"' => '"', '\\$' => '$', '\\n' => "\n", '\\t' => "\t", '\\r' => "\r", '\\v' => "\v", '\\e' => "\e", '\\f' => "\f");

    return preg_match('/^(?:[^\\\\]|\\\\[^0-7xu])*$/', $text) ? strtr($text, $written) : null;
}

$answer = codebook_answer(isset($argv[1]) ? $argv[1] : '', array_slice($argv, 2));
echo "\ncodebook-php-check:", json_encode($answer, defined('JSON_INVALID_UTF8_SUBSTITUTE') ? JSON_INVALID_UTF8_SUBSTITUTE : 0), "\n";
