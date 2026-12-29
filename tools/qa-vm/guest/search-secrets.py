#!/usr/bin/env python3
"""Tells whether a secret of the tried repository, or a word that was typed as one, stands in a file that it must not reach.

  search-secrets.py <repository> <folder>... [--word <typed word>]...

Runs in the QA machine after a trial, over the editor's storage and Codebook's. The secrets are the values of the repository's .env
and phpunit files with 8 characters or more. Prints names and files, never a value; exits 1 when one is found, when a file could not
be read and when there was nothing to look for.
Each value is looked for as it is, escaped for JSON, URL-encoded and as Base64, also in gzip files.
"""
import argparse, base64, gzip, json, os, re, sys, urllib.parse
from xml.etree import ElementTree

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('repository')
parser.add_argument('folders', nargs='+')
parser.add_argument('--word', action='append', default=[])
options = parser.parse_args()

values = {f'typed word {number + 1}': word for number, word in enumerate(options.word)}
for name in os.listdir(options.repository):
    path = os.path.join(options.repository, name)
    if not os.path.isfile(path):
        continue
    if name.startswith('.env'):
        # A value in quotes ends at its quote, any other one at a comment.
        found = [(key, double or single or bare) for key, double, single, bare in re.findall(
            r'^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=[ \t]*(?:"([^"]*)"|\'([^\']*)\'|([^\n]*?)(?:\s+#.*)?$)', open(path, errors='replace').read(), re.M)]
    elif name in ('phpunit.xml', 'phpunit.xml.dist'):
        found = [(entry.get('name'), entry.get('value') or '') for entry in ElementTree.parse(path).iter() if entry.tag in ('env', 'server')]
    else:
        continue
    values.update({f'{name}:{key}': value.strip() for key, value in found if len(value.strip()) >= 8})


def forms_of(value):
    escaped = [json.dumps(value, ensure_ascii=ascii)[1:-1] for ascii in (True, False)]
    forms = {value, *escaped, *(text.replace('/', '\\/') for text in escaped), urllib.parse.quote(value, safe=''), urllib.parse.quote_plus(value), base64.b64encode(value.encode()).decode().rstrip('=')}
    if value.startswith('base64:'):
        forms.add(value[7:])
    return [form.encode() for form in forms]


needles = {name: forms_of(value) for name, value in values.items()}
read, skipped, held = 0, 0, {}
for folder in options.folders:
    if not os.path.isdir(folder):
        # A folder that is not there would look like a clean one.
        sys.exit(f'no folder {folder}')
    for parent, _, names in os.walk(folder):
        for name in names:
            path = os.path.join(parent, name)
            try:
                content = open(path, 'rb').read()
            except OSError as error:
                print('not read:', path, error.strerror)
                skipped += 1
                continue
            read += 1
            if content[:2] == b'\x1f\x8b':
                try:
                    content = gzip.decompress(content)
                except (OSError, EOFError):
                    print('not unpacked:', path)
                    skipped += 1
            for secret, forms in needles.items():
                if any(form in content for form in forms):
                    held.setdefault(secret, []).append(path)
print(f'{read} files read, looked for:', ', '.join(sorted(values)) or 'nothing')
for secret, paths in held.items():
    print('HELD', secret, len(paths), 'files, for example', paths[0])
sys.exit(1 if held or skipped or not values else 0)
