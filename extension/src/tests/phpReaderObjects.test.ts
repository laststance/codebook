import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PhpValueReader } from '../phpValueReader'

import { atPhpStop, PHP_8_4, skipBelow, skipWithout } from './utils/phpAtStop'
import { phpMaskOf } from './utils/phpMaskOf'
import { rowsBelow, rowsOf, valuesAt } from './utils/phpReadings'

const mask = phpMaskOf()

// Value: protects=a declared path into an object whose class and parent class each have a private property of that name, as 26 pairs of classes in Symfony; fails_when=`$this->options` gives the array of the child class while the paused line of the parent reads its own; no_claim=which classes a program has
test(
  'a declared property is the one that the paused code itself reads',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
abstract class AbstractInput {
    private array $options = ['id' => 'title'];
    private int $size;
    protected string $label = 'shared';
    public function toArray(self $other): array {
        $done = true; // @stop
        return $this->options;
    }
    public function part(): void { require __DIR__.'/part.php'; }
}
final class TextInput extends AbstractInput {
    private array $options = ['maxLength' => 80];
    private int $size = 7;
    private string $own = 'child';
    public function child(): void {
        $done = true; // @stop
    }
}
function outside(TextInput $input): void {
    $done = true; // @stop
}
$input = new TextInput();
$input->toArray(new TextInput());
$input->part();
$input->child();
outside($input);
`
    const part = '<?php\n$done = true; // @stop\n'

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program, 'part.php': part },
      (evaluator, [paused]) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const paths: Record<string, string[]> = {
          'AbstractInput->toArray': [
            "$this->options['id']",
            "$this->options['maxLength']",
            "$other->options['id']",
            '$this->size',
            '$this->label',
            '$this->own',
          ],
          require: ["$this->options['id']"],
          'TextInput->child': ["$this->options['maxLength']", '$this->size'],
          outside: ["$input->options['maxLength']"],
        }
        return valuesAt(reader, paths[paused!.where]!)
      },
    )

    // Assert
    assert.deepEqual(read, [
      [
        "$this->options['id'] = 'title'",
        "$this->options['maxLength'] = was not set at this stop",
        "$other->options['id'] = 'title'",
        '$this->size = uninitialized',
        "$this->label = 'shared'",
        "$this->own = 'child'",
      ],
      ["$this->options['id'] = 'title'"],
      ["$this->options['maxLength'] = 80", '$this->size = 7'],
      ["$input->options['maxLength'] = 80"],
    ])
  },
)

// Value: protects=a chat that asks for `$order->id`, as the program itself writes it, reads which path holds the value, to its end, and the program's __get never runs; fails_when=it reads "was not set" and declares a later line, names an array that holds something else under the same key, or a look runs the class's code; no_claim=Eloquent itself, whose arrays these classes copy
test(
  'a name that a model or a request answers by code is told with the path that holds it',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
abstract class Model {
    public $exists = true;
    protected $casts = ['id' => 'integer'];
    protected $attributes = [];
    protected $original = [];
    protected $relations = [];
    public function __construct(array $attributes, array $relations = []) { $this->attributes = $this->original = $attributes; $this->relations = $relations; }
    public function __get(string $name): mixed { echo "asked for $name "; return null; }
}
final class User extends Model {}
final class Order extends Model {}
final class Bag { public function __construct(protected array $parameters) {} }
final class OrderRequest { public $request; public $query; public function __construct() { $this->request = new Bag(['title' => 'tea']); $this->query = new Bag(['page' => '2']); }
    public function __get(string $name): mixed { echo "asked for $name "; return null; } }
final class Plain { public int $size = 1; }
$order = new Order(['id' => 61, 'deleted_at' => null], ['user' => new User(['name' => 'Ada'])]);
$request = new OrderRequest();
$plain = new Plain();
$done = true; // @stop
echo 'over';
`

    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) =>
        valuesAt(new PhpValueReader(evaluator, { mask }), [
          '$order->id',
          '$order->deleted_at',
          '$order->user->exists',
          '$order->user->name',
          '$order->title',
          '$request->title',
          '$request->page',
          '$plain->id',
          '$order->exists',
          "$order->attributes['id']",
        ]),
    )

    // Assert
    const why =
      'could not be read: the object has no such property, and its class answers for one by code of the program (__get), which Codebook does not run'
    const holds = (path: string): string =>
      `${why}; ${path} holds what it answers from, so name that path`
    assert.deepEqual(read, [
      [
        `$order->id = ${holds("$order->attributes['id']")}`,
        `$order->deleted_at = ${holds("$order->attributes['deleted_at']")}`,
        `$order->user->exists = ${holds("$order->relations['user']->exists")}`,
        // The path to it would have four members, and a declaration takes three.
        `$order->user->name = ${why}`,
        `$order->title = ${why}`,
        `$request->title = ${holds("$request->request->parameters['title']")}`,
        `$request->page = ${holds("$request->query->parameters['page']")}`,
        '$plain->id = was not set at this stop',
        '$order->exists = true',
        "$order->attributes['id'] = 61",
      ],
    ])
    assert.equal(output, 'over')
  },
)

// Value: protects=the learner who reads a property with a hook: the program gets what the hook gives and never the value that PHP keeps behind it; fails_when=the kept value, or "uninitialized", stands where the program reads another one, also through a child class that declares the property again, or a property that only a `set` hook guards says nothing of its value; no_claim=what the hook would give
test(
  'a property whose hook answers for it shows no value of its own and says why',
  { skip: skipBelow(PHP_8_4) },
  async () => {
    // Arrange
    const program = `<?php
class Price {
    public int $cents = 100 { get => $this->cents * 2; }
    public string $label { get => $this->label ??= 'tea'; }
    public int $stock = 7 { set => max(0, $value); }
    private int $net = 80 { get => $this->net + 1; }
    protected array $parts = ['tea' => 1] { &get { return $this->parts; } }
}
final class Reduced extends Price { public int $cents = 90; }
$price = new Price();
$reduced = new Reduced();
$actual = $price->cents + $reduced->cents;
$done = true; // @stop
echo $price->cents, ' ', $price->label;
`

    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        return [
          (await rowsBelow(reader, '$price')).toSorted(),
          (await rowsBelow(reader, '$reduced')).toSorted(),
          await valuesAt(reader, [
            '$price->cents',
            '$price->label',
            '$price->stock',
            "$price->parts['tea']",
            '$reduced->cents',
            '$actual',
          ]),
        ]
      },
    )

    // Assert
    const hook = '[computed by a property hook, not run]'
    const why =
      'could not be read: a property hook computes it, and Codebook runs no code of the program'
    assert.deepEqual(read, [
      [
        [
          `cents = ${hook}`,
          `label = ${hook}`,
          `net:private = ${hook}`,
          `parts:protected = ${hook}`,
          'stock = 7',
        ],
        [
          `cents = ${hook}`,
          `label = ${hook}`,
          `net:Price:private = ${hook}`,
          `parts:protected = ${hook}`,
          'stock = 7',
        ],
        [
          `$price->cents = ${why}`,
          `$price->label = ${why}`,
          '$price->stock = 7',
          `$price->parts['tea'] = ${why}`,
          `$reduced->cents = ${why}`,
          '$actual = 380',
        ],
      ],
    ])
    assert.equal(output, '200 tea')
  },
)

// Value: protects=the program's own loop over an XML document: up to PHP 8.3 a look at the list set it back to its first element, so a test repeated an element or never ended; fails_when=the loop gives an element twice after a look at each pause, or the look runs a method of the program; no_claim=loops of PHP 8.4 and later, which no look disturbs
test(
  'a loop over an XML document goes on where it was after each look at the document',
  { skip: skipWithout('SimpleXML') },
  async () => {
    // Arrange
    const program = `<?php
final class Feed extends SimpleXMLElement {
    public function __clone(): void { echo '__clone ran '; }
}
$xml = simplexml_load_string('<shop><item size="1" unit="g">tea</item><item>mug</item><item>pot</item></shop>');
$feed = new Feed('<feed><entry>one</entry></feed>');
$seen = [];
foreach ([$xml->item, $xml->children(), $xml->item[0]->attributes()] as $list) {
    foreach ($list as $element) {
        $seen[] = (string) $element; // @stop
        if (count($seen) > 20) { break 2; }
    }
}
echo implode(',', $seen);
`
    const rows: string[][] = []

    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        rows.push(await rowsBelow(reader, '$xml'))
        // The editor and the replay open every value of a pause.
        const [locals] = await reader.scopes(0)
        for (const { open } of await locals!.read()) await open?.()
        return [
          ...(await rowsBelow(reader, '$feed')),
          ...(await valuesAt(reader, ['$feed->entry', '$xml->item[1]'])),
        ]
      },
    )

    // Assert
    assert.equal(output, 'tea,mug,pot,tea,mug,pot,1,g')
    assert.deepEqual(rows[0], ['item = array(3)'])
    assert.deepEqual(read[0], [
      'not listed = A look into this object would run code of the program: its class has a __clone or __destruct method.',
      '$feed->entry = could not be read: a look into the step before it would run code of the program',
      "$xml->item[1] = 'mug'",
    ])
  },
)

// Value: protects=the learner who opens an object of PHP's own; fails_when=a full SplFixedArray looks empty, an object of which PHP tells nothing looks as if it held nothing, or what PHP computes is laid on a hook of the program; no_claim=every class of PHP
test(
  "an object of PHP's own shows what it holds, or says that PHP does not tell it",
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
final class Slots extends SplFixedArray { public string $label = 'shelf'; }
$fixed = SplFixedArray::fromArray(['tea', ['mug']]);
$slots = new Slots(1);
$zone = new DateTimeZone('Europe/Berlin');
$map = new WeakMap();
$plain = new stdClass();
$class = new ReflectionClass(Slots::class);
$done = true; // @stop
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const fixed = await reader.at('$fixed')
        const [, second] =
          'variable' in fixed ? await fixed.variable.open!() : []
        const rows: Record<string, string[]> = {}
        for (const name of ['fixed', 'slots', 'zone', 'map', 'plain'])
          rows[name] = await rowsBelow(reader, `$${name}`)
        return {
          ...rows,
          below: rowsOf(await second!.open!()),
          paths: await valuesAt(reader, [
            '$fixed[1][0]',
            '$fixed[2]',
            '$map->size',
          ]),
        }
      },
    )

    // Assert
    assert.deepEqual(read, [
      {
        fixed: ["[0] = 'tea'", '[1] = array(1)'],
        slots: ['[0] = null', "label = 'shelf'"],
        zone: ["timezone = 'Europe/Berlin'"],
        map: ['not listed = PHP does not tell what this object holds.'],
        plain: [],
        below: ["[0] = 'mug'"],
        paths: [
          "$fixed[1][0] = 'mug'",
          '$fixed[2] = was not set at this stop',
          '$map->size = could not be read: PHP does not tell what the step before it holds',
        ],
      },
    ])
  },
)

// Value: protects=the learner who reads a property that PHP computes, such as the length of a list of a page's elements; fails_when=it says that a property hook of the program stands there; no_claim=its value
test(
  'a property that PHP itself computes says so',
  { skip: skipWithout('dom') },
  async () => {
    // Arrange
    const program = `<?php
$document = new DOMDocument();
$document->loadXML('<shop><item/></shop>');
$items = $document->getElementsByTagName('item');
$done = true; // @stop
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        return [
          await rowsBelow(reader, '$items'),
          await valuesAt(reader, ['$items->length']),
        ]
      },
    )

    // Assert
    assert.deepEqual(read, [
      [
        ['length = [computed by PHP itself, not read]'],
        [
          '$items->length = could not be read: PHP itself computes it when a program reads it',
        ],
      ],
    ])
  },
)
