import assert from 'node:assert/strict'
import { test } from 'node:test'

import { listedPartOf } from '../utils/listedPartOf'

/** What a figure shows of a cited piece: the version, and `(dev)` for what only development needs. */
function shownOf(
  path: string,
  lines: string[],
  line: number,
  has: string,
): string {
  const listed = listedPartOf(lines, path, { line, has })
  return `${listed?.version ?? '-'}${listed?.isForDevelopment ? ' (dev)' : ''}`
}

// Value: protects=the newcomer who reads what a project is made with; fails_when=a line that names two packages gives the version of the other one, a range is cut to its first number, or a port is shown as a version; why_new=Cycle 0211 (React was shown with the version of Next.js); seam=invented manifests
test('a package.json gives the version of the cited package, whole, and nothing for a number that is none', () => {
  // Arrange
  const lines = [
    '{ "engines": { "node": "24" }, "packageManager": "pnpm@10.2.0+sha512.ab",',
    '  "scripts": { "dev": "next dev --port 3000" },',
    '  "dependencies": { "next": "16.1.0", "react": "19.2.0",',
    '    "tailwind4-kit": "npm:kit@2.1.0",',
    '    "a": ">=18 <20",',
    '    "b": "^18 || ^19",',
    '    "c": "19.0.0-rc-66855b96-20241106",',
    '    "d": "https://registry.example/2024/d-3.1.0.tgz",',
    '    "e": "workspace:*" },',
    '  "devDependencies": { "vitest": "^4.1.0" } }',
  ]
  const versionOf = (line: number, has: string): string =>
    shownOf('package.json', lines, line, has)

  // Act / Assert
  assert.equal(versionOf(1, '"node"'), '24')
  assert.equal(versionOf(1, 'packageManager'), '10.2.0')
  assert.equal(versionOf(2, 'next dev'), '-')
  assert.equal(versionOf(3, '"next"'), '16.1.0')
  assert.equal(versionOf(3, '"react"'), '19.2.0')
  assert.equal(versionOf(4, 'tailwind4-kit'), '2.1.0')
  assert.equal(versionOf(5, '"a"'), '>=18 <20')
  assert.equal(versionOf(6, '"b"'), '^18 || ^19')
  assert.equal(versionOf(7, '"c"'), '19.0.0-rc-66855b96-20241106')
  assert.equal(versionOf(8, '"d"'), '-')
  assert.equal(versionOf(9, '"e"'), '-')
  assert.equal(versionOf(10, 'vitest'), '^4.1.0 (dev)')
})

// Value: protects=the same reader; fails_when=the port of a registry, a platform or a published port is shown as the version of an image; why_new=Cycle 0211; seam=invented files of containers
test('a file of containers gives the tag of an image, and nothing for a port or a platform', () => {
  // Arrange
  const versionOf = (path: string, line: string): string =>
    shownOf(path, [line], 1, line.trim().slice(0, 6))

  // Act / Assert
  assert.equal(versionOf('compose.yaml', '    image: postgres:17'), '17')
  assert.equal(
    versionOf('compose.yaml', '    image: registry.local:5000/shop/api:2.4.1'),
    '2.4.1',
  )
  assert.equal(versionOf('compose.yaml', '      - "5432:5432"'), '-')
  assert.equal(versionOf('compose.yaml', '    replicas: 3'), '-')
  assert.equal(
    versionOf('compose.yaml', '    image: postgres:${PG_VERSION:-17}'),
    '-',
  )
  assert.equal(
    versionOf('Dockerfile', 'FROM --platform=linux/arm/v7 node:24-alpine AS a'),
    '24-alpine',
  )
  assert.equal(versionOf('Dockerfile', 'EXPOSE 5432'), '-')
})

// Value: protects=the learner whose project is written with PHP, Python, Ruby, Rust or Swift; fails_when=a tool of development stands as a part of the running app, or a version of these files is missed; why_new=Cycle 0211 (phpunit of require-dev was not marked); seam=invented manifests
test('the manifests of other languages give versions and tell what is for development', () => {
  // Arrange
  const composer = [
    '{',
    '  "require": { "php": "^8.3" },',
    '  "require-dev": {',
    '    "phpunit/phpunit": "^12.0"',
    '  } }',
  ]
  const cargo = [
    '[dependencies]',
    'tokio = { version = "1.48", features = ["rt"] }',
    '[dev-dependencies]',
    'insta = "1.43"',
    '[profile.release]',
    'opt-level = "3"',
  ]
  const python = [
    '[project]',
    'dependencies = [',
    '  "fastapi>=0.115",',
    ']',
    '[dependency-groups]',
    'dev = [',
    '  "pytest>=8.3,<9"',
    ']',
  ]
  const ruby = [
    "gem 'rails', '~> 8.0'",
    'group :development, :test do',
    "  gem 'rspec', '~> 3.13'",
    'end',
    "gem 'pg', '>= 1.5', '< 2'",
  ]

  // Act / Assert
  assert.equal(shownOf('composer.json', composer, 2, 'php'), '^8.3')
  assert.equal(shownOf('composer.json', composer, 4, 'phpunit'), '^12.0 (dev)')
  assert.equal(shownOf('Cargo.toml', cargo, 2, 'tokio'), '1.48')
  assert.equal(shownOf('Cargo.toml', cargo, 4, 'insta'), '1.43 (dev)')
  assert.equal(shownOf('Cargo.toml', cargo, 6, 'opt-level'), '-')
  assert.equal(shownOf('pyproject.toml', python, 3, 'fastapi'), '>=0.115')
  assert.equal(shownOf('pyproject.toml', python, 7, 'pytest'), '>=8.3,<9 (dev)')
  assert.equal(shownOf('Gemfile', ruby, 1, 'rails'), '~> 8.0')
  assert.equal(shownOf('Gemfile', ruby, 3, 'rspec'), '~> 3.13 (dev)')
  assert.equal(shownOf('Gemfile', ruby, 5, "'pg'"), '>= 1.5, < 2')
  assert.equal(
    shownOf(
      'Package.swift',
      ['.package(url: "https://a.example/swift-nio.git", from: "2.65.0"),'],
      1,
      'swift-nio',
    ),
    'from 2.65.0',
  )
  assert.equal(shownOf('go.mod', ['go 1.25'], 1, 'go 1.25'), '1.25')
  assert.equal(
    shownOf(
      'build.gradle.kts',
      ['testImplementation("org.junit:junit-api:5.11.0")'],
      1,
      'junit',
    ),
    '5.11.0 (dev)',
  )
  assert.equal(
    shownOf('requirements.txt', ['django>=5.0,<6'], 1, 'django'),
    '>=5.0,<6',
  )
  assert.equal(
    shownOf('src/a.ts', ['const VERSION = "1.7"'], 1, 'VERSION'),
    '-',
  )
})
