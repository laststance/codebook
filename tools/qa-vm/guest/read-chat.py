#!/usr/bin/env python3
"""Prints what an editor's chat said and called in its newest session, from the record that the chat itself keeps.

  read-chat.py <copilot|claude|cursor|devin> [<word of the session>] [--last <n>] [--chars <n>]

Runs in the QA machine, for the notes after a trial: the question as it was asked, each tool call, each failure, each text.
The word picks the newest session whose record holds it. --last keeps the last <n> entries (60), --chars cuts each one (600).
"""
import argparse, glob, json, os, shutil, sqlite3, tempfile

HOME = os.path.expanduser('~')


def lines_of(path):
    for line in open(path, errors='replace'):
        try:
            yield json.loads(line)
        except ValueError:
            continue


def newest(pattern, word):
    for path in sorted(glob.glob(HOME + pattern, recursive=True), key=os.path.getmtime, reverse=True):
        if not word or word in path or word in open(path, errors='replace').read():
            return path
    raise SystemExit('no such session')


def text_of(content):
    if isinstance(content, str):
        return content
    return '\n'.join(part.get('text', '') for part in content or [] if isinstance(part, dict))


def copilot(word):
    for event in lines_of(newest('/.copilot/session-state/*/events.jsonl', word)):
        data, kind, time = event.get('data') or {}, event.get('type', ''), event.get('timestamp', '')[11:19]
        if kind == 'tool.execution_start':
            yield time, 'CALL', f"{data.get('toolName')} {json.dumps(data.get('arguments'), ensure_ascii=False)}"
        elif kind == 'tool.execution_complete' and not data.get('success', True):
            yield time, 'FAILED', json.dumps(data.get('error') or data.get('result'), ensure_ascii=False)
        elif kind in ('user.message', 'assistant.message') and data.get('content'):
            yield time, kind.split('.')[0].upper(), text_of(data['content'])


def messages(path):
    for event in lines_of(path):
        message, time = event.get('message') or {}, (event.get('timestamp') or '')[11:19]
        role = (message.get('role') or event.get('role') or '').upper()
        content = message.get('content')
        for part in [{'type': 'text', 'text': content}] if isinstance(content, str) else content or []:
            if part.get('type') == 'text' and part['text'].strip():
                yield time, role, part['text']
            elif part.get('type') == 'tool_use':
                yield time, 'CALL', f"{part.get('name')} {json.dumps(part.get('input'), ensure_ascii=False)}"
            elif part.get('type') == 'tool_result' and part.get('is_error'):
                yield time, 'FAILED', text_of(part.get('content'))


def claude(word):
    return messages(newest('/.claude/projects/*/*.jsonl', word))


def cursor(word):
    # Its record names each call with its arguments; results stand only in the editor's state.vscdb.
    return messages(newest('/.cursor/projects/*/agent-transcripts/**/*.jsonl', word))


def devin(word):
    folder = tempfile.mkdtemp()
    try:
        # A copy with its write-ahead log: the editor holds the database open, and the newest messages stand in the log.
        for suffix in ('', '-wal', '-shm'):
            source = HOME + '/.local/share/devin/cli/sessions.db' + suffix
            if os.path.exists(source):
                shutil.copy(source, folder + '/sessions.db' + suffix)
        database = sqlite3.connect(folder + '/sessions.db')
        session = next((row[0] for row in database.execute('select session_id, chat_message from message_nodes order by rowid desc') if not word or word in row[1]), None)
        if not session:
            raise SystemExit('no such session')
        for (saved,) in database.execute('select chat_message from message_nodes where session_id = ? order by rowid', (session,)):
            message = json.loads(saved)
            if text_of(message.get('content')).strip() and message.get('role') != 'tool':
                yield '', (message.get('role') or '').upper(), text_of(message['content'])
            for call in message.get('tool_calls') or []:
                yield '', 'CALL', json.dumps(call, ensure_ascii=False)
    finally:
        shutil.rmtree(folder)


parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('chat', choices=['copilot', 'claude', 'cursor', 'devin'])
parser.add_argument('word', nargs='?', default='')
parser.add_argument('--last', type=int, default=60)
parser.add_argument('--chars', type=int, default=600)
options = parser.parse_args()
entries = list({'copilot': copilot, 'claude': claude, 'cursor': cursor, 'devin': devin}[options.chat](options.word))
for time, kind, text in entries[-options.last:]:
    print(time, kind, text[:options.chars].replace('\n', ' | '))
print(f'{len(entries)} entries')
