import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PhpValueReader } from '../phpValueReader'

import { atPhpStop, skipBelow } from './utils/phpAtStop'
import { phpMaskOf } from './utils/phpMaskOf'
import { rowsBelow, rowsOf, valuesAt } from './utils/phpReadings'

/** The classes of Laravel as they keep the key and the session, and code of an application that has both at hand. */
const PROGRAM = `<?php
namespace Illuminate\\Encryption {
    class Encrypter {
        protected $previousKeys = [];
        public function __construct(protected string $key, protected string $cipher = 'aes-256-cbc') {}
    }
}
namespace Illuminate\\Session {
    class Store {
        protected $attributes = [];
        protected $started = true;
        public function __construct(protected string $name, protected string $id) { $this->attributes = ['cart' => ['tea' => 2]]; }
    }
    class EncryptedStore extends Store { public ?object $encrypter = null; }
}
namespace App {
    final class SessionOfTheShop extends \\Illuminate\\Session\\Store { private string $seal = 'wax'; }
    final class Store { public function __construct(public string $id, public string $key) {} }
    final class Middleware {
        public function __construct(protected \\Illuminate\\Encryption\\Encrypter $encrypter, public int $tries = 3) {}
        public function handle(\\Illuminate\\Session\\Store $current, \\Illuminate\\Session\\Store $own, Store $shelf): void {
            $done = true; // @stop
        }
    }
    (new Middleware(new \\Illuminate\\Encryption\\Encrypter('sixteen bytes ok')))->handle(
        new \\Illuminate\\Session\\EncryptedStore('shop-session', 'ObXSegB8Cp2EmxtgxZq3'),
        new SessionOfTheShop('shop-session', 'ObXSegB8Cp2EmxtgxZq3'),
        new Store('shelf 7', 'left'),
    );
}
`

// Value: protects=the learner's session and the application's key, which Laravel keeps under names that say nothing (\`id\`, \`key\`): no way into the two objects shows a value, declared or opened, at any step of a path; fails_when=one member shows, or one of a class that descends from them, or an object of the application with the same short name is hidden, too; no_claim=the same texts elsewhere, which only their value or their name can tell
test(
  'no member of Laravel’s encrypter and of its session shows a value',
  { skip: skipBelow() },
  async () => {
    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': PROGRAM },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask: phpMaskOf() })
        const [encrypter] = (await (await reader.scopes(0))[0]!.read())
          .filter(({ name }) => name === '$this')
          .map(({ open }) => open)
        return {
          current: await rowsBelow(reader, '$current'),
          own: (await rowsBelow(reader, '$own')).toSorted(),
          shelf: await rowsBelow(reader, '$shelf'),
          opened: rowsOf(
            (await (await encrypter!())[0]!.open?.())?.toSorted(
              (left, right) => (left.name < right.name ? -1 : 1),
            ) ?? [],
          ),
          declared: await valuesAt(reader, [
            '$current->id',
            "$current->attributes['cart']['tea']",
            '$own->id',
            '$own->seal',
            '$this->encrypter->key',
            '$this->encrypter',
            '$this->tries',
          ]),
        }
      },
    )

    // Assert
    assert.equal(output, '')
    assert.deepEqual(read, [
      {
        current: [
          'attributes:protected = [masked]',
          'started:protected = [masked]',
          'name:protected = [masked]',
          'id:protected = [masked]',
          'encrypter = [masked]',
        ],
        own: [
          'attributes:protected = [masked]',
          'id:protected = [masked]',
          'name:protected = [masked]',
          'seal:private = [masked]',
          'started:protected = [masked]',
        ],
        shelf: ["id = 'shelf 7'", "key = 'left'"],
        opened: [
          'cipher:protected = [masked]',
          'key:protected = [masked]',
          'previousKeys:protected = [masked]',
        ],
        declared: [
          '$current->id = [masked]',
          "$current->attributes['cart']['tea'] = [masked]",
          '$own->id = [masked]',
          '$own->seal = [masked]',
          '$this->encrypter->key = [masked]',
          '$this->encrypter = Illuminate\\Encryption\\Encrypter',
          '$this->tries = 3',
        ],
      },
    ])
  },
)
