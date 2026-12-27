<?php
/*
 * What Codebook asks the learner's PHP before a test may run: what it is, what the PHPUnit configuration sets,
 * what a test file declares, and which PHPUnit `./phpunit` wants. It reads files and runs nothing of them.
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
            return codebook_settings($files);
        case 'test-file':
        case 'phpunit-script':
            // No answer says that PHP could not read the file.
            $text = @file_get_contents($files[0]);
            if (false === $text) {
                return null;
            }

            return 'test-file' === $question ? codebook_test_file($text) : codebook_phpunit_script($text, $files[0]);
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

function codebook_settings($files)
{
    libxml_use_internal_errors(true);
    $settings = array();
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
    }

    return array('settings' => $settings);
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

function codebook_test_file($text)
{
    try {
        $words = codebook_words($text, TOKEN_PARSE);
    } catch (ParseError $error) {
        return array('syntaxError' => $error->getMessage().' on line '.$error->getLine());
    }
    $scope = array('namespace' => '', 'imports' => array());
    $classes = array();
    $isPest = false;
    $class = null;
    $depth = 0;
    foreach (array_slice($words, 0, -4) as $at => $word) {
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
        } elseif (codebook_is_pest_call($before, $word, $next)) {
            $isPest = true;
        }
    }

    return array('classes' => $classes, 'hasPestTests' => $isPest);
}

function codebook_is_pest_call($before, $word, $next)
{
    return T_STRING === $word[0] && '(' === $next[1]
        && in_array($word[1], array('it', 'test', 'describe', 'arch', 'uses', 'pest'), true)
        && !in_array($before[0], array(T_FUNCTION, T_OBJECT_OPERATOR, T_NULLSAFE_OBJECT_OPERATOR, T_DOUBLE_COLON, T_NEW), true);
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
 * What a project's `./phpunit` sets for Symfony's simple-phpunit before it starts that one. Only what can be told for certain
 * from its text counts: a literal `putenv` that always runs, or runs when the same variable is not set.
 */
function codebook_phpunit_script($text, $file)
{
    $words = codebook_words($text);
    $values = array();
    $included = array();
    $blocks = array();
    foreach (array_slice($words, 0, -4) as $at => $word) {
        $name = strtolower(ltrim($word[1], '\\'));
        if (in_array($word[0], array(T_ENDIF, T_ENDFOREACH, T_ENDFOR, T_ENDWHILE, T_ENDSWITCH, T_GOTO, T_EVAL), true)) {
            return array('unknown' => 'its text has a "'.$name.'", which Codebook does not follow');
        }
        if (0 !== codebook_brace($word)) {
            $blocks = codebook_blocks($blocks, $words, $at);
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
        return array('unknown' => 'it loads other files than simple-phpunit');
    }

    return array('values' => (object) $values, 'included' => $included[0]);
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

/* The conditions of the open blocks after a brace: the variable a block asks for with `if (!getenv('NAME'))`, or false. */
function codebook_blocks($blocks, $words, $at)
{
    if (-1 === codebook_brace($words[$at])) {
        return array_slice($blocks, 0, -1);
    }
    $head = '';
    for ($behind = $at - 1; $behind >= 0 && !in_array($words[$behind][1], array(';', '{', '}'), true); --$behind) {
        $head = $words[$behind][1].$head;
    }
    $isAsked = preg_match('/^if\((?:!\\\\?getenv\([\'"](\w+)[\'"]\)|false===\\\\?getenv\([\'"](\w+)[\'"]\))\)$/i', $head, $found);
    $blocks[] = $isAsked ? $found[count($found) - 1] : false;

    return $blocks;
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
    $isAlways = array() === array_filter($blocks, function ($asked) use ($name) { return $asked !== $name; });
    if (null === $text || !$isAlways || !in_array($at > 0 ? $words[$at - 1][1] : ';', array(';', '{', '}'), true)) {
        return 'it sets '.$name.' in a way Codebook does not follow';
    }
    // The environment of a run names none of them, so a block that asks for one runs until the script itself has set it.
    if (array() === $blocks || empty($values[$name])) {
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
        } elseif (T_CONSTANT_ENCAPSED_STRING === $words[$at][0] && 0 === preg_match('/[\\\\$]/', $words[$at][1])) {
            $text .= substr($words[$at][1], 1, -1);
        } else {
            return null;
        }
        if ('.' !== $words[$at + 1][1]) {
            return in_array($words[$at + 1][1], array(';', ')'), true) ? $text : null;
        }
    }
}

$answer = codebook_answer(isset($argv[1]) ? $argv[1] : '', array_slice($argv, 2));
echo "\ncodebook-php-check:", json_encode($answer, defined('JSON_INVALID_UTF8_SUBSTITUTE') ? JSON_INVALID_UTF8_SUBSTITUTE : 0), "\n";
