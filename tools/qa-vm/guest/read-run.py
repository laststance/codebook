#!/usr/bin/env python3
"""Prints the journal of an application run of Codebook: what it dispatched, where it stopped, why it ended.

  read-run.py <Code|Cursor|Devin> [<start of a run id>] [--from <ms>] [--to <ms>] [--all] [--chars <n>]

Runs in the QA machine; without a run id it takes the newest one. Pictures and raw protocol traffic are left out unless --all.
"""
import argparse, glob, json, os

NOISE = ('viewport', 'cdp.screencast', 'cdp.sent', 'cdp.response', 'dap.', 'capture.', 'image.', 'script.', 'screencast', 'recording.frame')
parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('editor', choices=['Code', 'Cursor', 'Devin'])
parser.add_argument('run', nargs='?', default='')
parser.add_argument('--from', dest='start', type=float, default=0)
parser.add_argument('--to', dest='end', type=float, default=float('inf'))
parser.add_argument('--all', action='store_true')
parser.add_argument('--chars', type=int, default=230)
options = parser.parse_args()
user = os.path.expanduser(f'~/Library/Application Support/{options.editor}/User')
journals = [path for base in (user, user + '/profiles/*') for path in glob.glob(base + '/globalStorage/laststance.codebook/agent/**/events.jsonl', recursive=True)]
journals = sorted((path for path in journals if '/' + options.run in path.split('/agent/')[1]), key=os.path.getmtime)
if not journals:
    raise SystemExit('no such run')
print(journals[-1].split('/agent/')[1])
for line in open(journals[-1]):
    event = json.loads(line)
    if options.start <= event['elapsedMs'] <= options.end and (options.all or not event['type'].startswith(NOISE)):
        print(round(event['elapsedMs']), event['type'], json.dumps(event.get('detail'), ensure_ascii=False)[:options.chars])
