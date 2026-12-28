/** Calls that give back what they are given, in another form or as the first value of a variable: `String::from("x")`, `[]byte("x")`, `useState('x')`. */
export const CONVERTING_CALL =
  /^(?:string|str|from|from_static|from_str|new|some|just|ok|of|to_string|to_owned|into|bytes?|as_bytes|encode|encodeutf8|utf8|data|box|arc|rc|lazy|raw|freeze|trim|dedent|usestate|useref|ref|shallowref|signal|writable|state|mutablestateof|text|secretstr|b64encode|btoa|c_str)$/i
/** Calls that give a value to what they are called on, or where there is none: `env::var("API_KEY").unwrap_or("x")`, `getByLabel('Password').fill('x')`. */
export const COMPLETING_CALL =
  /^(?:unwrap_or|unwrap_or_else|or|or_else|orelse|getorelse|default|default_value|withdefault|ifblank|ifempty|value_or|fallback|catch|fill|type|clear|sendkeys|send_keys|typetext)$/i
/** Calls that take a name and its value: `headers.set('x-api-key', 'x')`, `define('API_KEY', 'x')`, `getenv('API_KEY', 'x')`. */
export const PAIR_CALL =
  /^(?:set|put|add|append|insert|define|env|getenv|setenv|putenv|stubenv|get|getstring|getproperty|setproperty|setdefault|header|setheader|addheader|fetch|query|bind|field|string|stringvar|default|cookie|setcookie|setenvironmentvariable|setitem|set_env|set_var|with_env|fill|type)$/i
/** Calls named for what they set: `setPassword('x')`, `with_api_key("x")`. */
export const SETTING_CALL = /^_*(?:set|with|use)(?=[_A-Z])/
/** Calls whose second argument is the key of a signed token: `jwt.sign(payload, 'x')`, `JWT::encode($payload, 'x', 'HS256')`. */
export const SIGNING_CALL =
  /^(?:jwt|jsonwebtoken)\.(?:sign|verify|encode|decode)$/i
/** Words behind which a new expression begins, that nothing before them gives. */
export const EXPRESSION_START =
  /^(?:return|yield|throw|raise|echo|print|puts|await|in|else|then|do|when|from|import|export|assert)$/
/** Words that begin a statement whose head ends with `:` or a brace. */
export const HEAD_START =
  /^(?:if|elif|while|for|with|def|class|except|case|match|switch|lambda|try|finally|struct|enum|interface|impl|trait|extension|protocol|namespace|module|func|fun|fn|function|unless|guard)$/
/** Those of them that begin a function, whose name comes next. */
export const FUNCTION_START = /^(?:def|fn|func|fun|function)$/
/** Words that stand beside a name and are none. */
export const PASSED_WORD =
  /^(?:const|let|var|val|static|final|public|private|protected|readonly|mut|new|not|is|as|typeof|void|override|lazy|async|delete|instanceof|define)$/
/** Words for a text that some languages write behind a name: `var password string = "x"`. */
export const TEXT_TYPE = /^(?:string|str|byte|char|text|varchar)$/i
/** Keys under which an entry carries its name: `{ name: 'API_KEY', value: 'x' }`. */
export const NAME_KEY = /^(?:name|key|id|field|property|header|variable)$/i
/** Keys under which it carries its value, which say nothing themselves. */
export const VALUE_KEY =
  /^(?:value|val|default|defaultvalue|default_value|initialvalue|content|text)$/i
/** Keys that describe an entry and hold none of its secrets. */
export const DESCRIBING_KEY =
  /^(?:name|key|id|title|description|type|kind|label|user|username|required|optional|source|provider|region|url|path|file)$/i
