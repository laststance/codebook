# Codebook: figures of a saved replay

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

A figure in a saved explanation answers one question with recorded values: how variables change from stop to stop, or what becomes of one value. You write a record that names stops and facts. Codebook reads the values from the recording, draws them and keeps the figure at the replay's playhead: pressing a row moves the application, the source and the debugger there.

**You never write a recorded value.** No field takes one. In `title`, `point`, `label` and `note` say what the recording shows and what it means: why the value turned there, what the program does with it next.

## Choose

1. Write down what somebody who does not know this code would ask of the run. Without a question there is no figure.
2. Take the simplest pattern that answers it. A figure that says no more than its sentence can go: write the sentence.

| The question | Pattern |
| --- | --- |
| How do some values change from stop to stop, and at which stop do they turn? | `trace-table` |
| What happens to one value on its way through the code? | `carry` |
| Which states does a thing go through, and what moves it on? | `state-machine-replay` |
| What do most people expect here, and what did the run do instead? | `place-your-bets` |
| The same code ran under two conditions: where do the ways part? | `scenario-switch` |
| What does a list or an object hold after each of a few calls? | `operation-state-chain` |
| How much goes which way: hits and misses, sent and dropped? | `flow-dots` |
| Who asks whom, in which order? | none: the saved `participants` and `steps` draw it already |

These are all patterns this version draws in a saved replay.

## Start from the draft

The history's own page (`codebook://node-history/<studyId>`, where you read `citableEvents`) holds `figureDraft` when values changed from stop to stop: a `trace-table` without its words. When the answer is about how they change, add `title`, `point` and a `label` for each column, drop what the answer does not need, and send it. When it is about something else, leave it.

## Send a figure

Add `"explainers": [ … ]`, a list of records, to the call that saves the explanation: `codebook_explain_node_history`, beside `content`, or for a browser run `codebook_explain`, beside `learningSummary`. The explanation and its figures are saved together or not at all.

- Leave `explainers` out to keep the figures the replay has; send `[]` to take them away. A list replaces all of them, so send every figure you want to keep. The figures of a replay hold at most 600 values and gaps together. The history's `learning-material` resource gives the saved records, and for a browser run the `explanationUri` of the answer. When the history says `explainersUnreadable`, a save without `explainers` is refused.
- A refusal names every place to correct and what the stop does hold. Correct all of them, then send the whole call again.
- The answer lists under `explainers` what each figure now shows. Read it: does each row prove what `point`, `label` and `note` say? If not, save again with better words.

## What every record has

| Field | Meaning |
| --- | --- |
| `id` | A letter first, then letters, digits, `-` or `_`, at most 48; no other figure of the replay has it |
| `kind` | One of the kinds above |
| `title` | What the figure is about, at most 200 characters |
| `point` | The answer, mostly in one sentence |

`point`, `note` and `question` may have 2,000 characters; a `label` or an `operation` stands beside a value and has room for 200. Text is plain text in the learner's language: no HTML, no Markdown. A field that is not listed here is refused.

**`stop`** is the `sequence` of a recorded stop, from the history's `citableEvents`. In a browser run it is the number of the pause: 1 for the first one the run made, 2 for the second. Write rows and steps in the order of the recording. An output, a request or the end is no stop.

**`fact`** is the path of a value at that stop, as the history's events or the pause's inspection name it. Take it without the `value:` in front: `value:card.origin.x` is `card.origin.x`. The stopped function's own variables count too, with the names the stop's entry lists as `locals`. Copy the name as it stands there: `$1`, `times[0]`, `total (line 12)`. When one name stands for several values, or an inner variable hides the outer one that holds the value, the refusal lists the names that tell them apart: write `item @ Local: poll.id`.

**A gap.** A stop often does not hold a value yet, or no longer, or the value was too long to record. Keep the row and write the gap; the figure then reads “Not recorded at this moment”. A missing value that is not marked is refused, and so is a gap for a value that is recorded.

The examples below are from invented programs. Never copy their stops, paths or words.

## trace-table

One row for each stop, one column for each value.

- `columns`: one or more, each `label` and `fact`. Take only values the answer needs.
- `rows`: two or more, each `stop`, optional `label` (what happens there; Codebook adds the time and the line) and optional `gaps`: the `fact` paths of the columns this stop does not hold.

```json
{ "id": "retries", "kind": "trace-table", "title": "How long each try waits",
  "point": "The wait doubles, so a server that is busy gets more and more time to recover. The third try ends it.",
  "columns": [{ "label": "try", "fact": "tries" }, { "label": "wait", "fact": "delay" }],
  "rows": [
    { "stop": 3, "label": "first failure", "gaps": ["delay"] },
    { "stop": 5, "label": "second failure" },
    { "stop": 8, "label": "gives up" }] }
```

## carry

One value on its way through several steps, and its form at each. The path may change: the value gets another name.

- `steps`: two or more, each `stop`, `fact`, `label` (the place or what happens), optional `note` (what changed there, and why), and `"gap": true` where the stop does not hold the value. At least two steps need a recorded value.

```json
{ "id": "folder", "kind": "carry", "title": "Which folder ~/notes becomes",
  "point": "The program puts in the home folder itself, because the shell leaves a path in quotation marks as it is.",
  "steps": [
    { "stop": 2, "fact": "args.folder", "label": "As it was typed", "note": "Still with ~, which no system call understands." },
    { "stop": 4, "fact": "expanded", "label": "Home folder put in" },
    { "stop": 7, "fact": "root", "label": "Links followed", "note": "The folder that is really read; every path of the output is told from here." }] }
```

## state-machine-replay

One variable whose value is a state, and what moved it on. Codebook draws each recorded value once as a state, and an arrow for each change from one stop to the next.

- `fact`: the variable that holds the state: a number, a name or a text, not an object. A text can be a whole sentence, such as a form's message; Codebook shortens it in the drawing and shows it whole at its stop. Every stop must read one variable: a variable of one function, seen again when the function pauses once more, or one of a block that holds both stops. The same name in another function, block, page or worker is another variable, and the save is refused; take a `trace-table` there.
- `events`: two or more, each `stop` and `label` (what happened just before this stop). Optional `"gap": true` where the stop does not hold it.
- It needs two states at least, because one is a sentence, and takes 16 at most, because the arrows of more run into each other; then take a `trace-table`.
- Leave out no stop at which the variable had another state: the figure says that no other one is recorded between two events, so the save is refused and names the stops to add. A stop that shows nothing new can stay out.
- A stop is one look. Between two stops the thing can pass a state nobody recorded, so never write that it goes “directly” from one to the other.

```json
{ "id": "upload", "kind": "state-machine-replay", "title": "What the upload does when the server is busy",
  "point": "It waits and starts again by itself; the visitor has to do nothing.",
  "fact": "upload.status",
  "events": [
    { "stop": 2, "label": "file is chosen" },
    { "stop": 5, "label": "server answers that it is busy" },
    { "stop": 9, "label": "timer ends" }] }
```

## place-your-bets

One question the reader answers before the recorded value shows. Use it where many people expect something else than what the run did. Codebook puts the recorded value among the `guesses`; after the reader chose, it shows which answer was recorded, `point` as the reason, and the way to that moment.

- `question`: one recorded value answers it.
- `stop` and `fact`: where that value stands: a number, a name or a text of at most 40 characters, not an object.
- `guesses`: one or more other answers, each at most 200 characters. Write what a reader may really think, and a text in quotation marks. When the recorded value is a text, give texts; a text among numbers gives itself away, and the answer to the save says so. Never write the recorded value; a guess that equals it is refused.
- Ask in words that do not hold the answer: the title and the question of the explanation, `title` and `question` stand there before the guess. Give answers of one kind, as four numbers. The run's own result (exit code, verdict, status) is no question, because lists show it. `point` comes after the guess: say why.
- The rest of the explanation waits until the reader has guessed or asks for it, and the replay opens before the answer. So do not write the answer in your message before they have guessed; ask the question there and name the replay.
- The reader's answer is never saved and says nothing about their understanding.

```json
{ "id": "tries", "kind": "place-your-bets", "title": "How often the upload is tried",
  "point": "The setting counts repeats, not tries: two repeats come on top of the first try.",
  "question": "How many tries had the upload made when it gave up?",
  "stop": 9, "fact": "tries", "guesses": ["1", "2"] }
```

## scenario-switch

The same lines of code under two or more conditions, such as the good way and a failure. The reader switches the condition; the lines stay, and Codebook shows which of them the scenario stopped at and with which values. Every scenario must have run in this recording, one after the other.

- `scenarios`: two or more in the order of the recording, each `label` (the condition) and `given`: the `stop` and `fact` of the recorded value that is this condition. The stop is one of the scenario's own. Scenarios with the same `fact` must hold different values of one variable, best read at one line of one function: a page that was loaded again, or a worker, has variables of its own.
- `lines`: one or more, each `label` (what happens there) and `stops`: one entry for each scenario, in their order. All stops of a line stand at one line of one file. Optional `fact` is the value to compare there, and `gaps` lists the stops that do not hold it.
- **`null`** says that the scenario has no stop at this line. When the recording does have one, the refusal names it. The figure reads “No stop was recorded here”: say why in `point`, not that the line can never run.
- At least one line is passed by every scenario, and at least one line or value differs.

```json
{ "id": "settings", "kind": "scenario-switch", "title": "What the command does without a settings file",
  "point": "No file is no error: the command goes on with its own values and writes nothing.",
  "scenarios": [
    { "label": "a settings file is there", "given": { "stop": 3, "fact": "found" } },
    { "label": "there is none", "given": { "stop": 8, "fact": "found" } }],
  "lines": [
    { "label": "looks for the file", "stops": [2, 7], "fact": "folder" },
    { "label": "decides", "stops": [3, 8], "fact": "found" },
    { "label": "reads the file", "stops": [5, null] }] }
```

## operation-state-chain

One thing and what each of a few calls does to it, from top to bottom: state, operation, next state. Take it for a list, an object, a Map or a Set: Codebook shows its recorded members one by one, a Map's entries under their keys, and marks those the state before does not hold so. For one value that turns into another take `carry`.

- `fact`: the variable that holds the thing, the same thing at every stop.
- Codebook marks what is new only where the recording proves one variable: two lines of one function with a name, or of one block. It compares all members when both stops recorded the thing whole, else each member that both stops hold: inspect `state.message` at both. A member that reads alike, as `{…}` does, is compared by what was recorded inside it. The state names what was “Not compared with the state before”: a hidden member, a function, an object that was not recorded whole; do not say of it that a call added or changed nothing.
- `states`: two or more, each `stop`, `operation` (what ran between the state before and this one, as the code calls it; the first state has none), optional `note` (why the thing changed, or why not), and `"gap": true` where the stop does not hold it.
- A stop pauses before its line runs, so cite the stop after the call.
- It shows at most 12 members of a state, and the value as one text when the recording does not hold all of them.

```json
{ "id": "undo", "kind": "operation-state-chain", "title": "What becomes of an undone step",
  "point": "A new step throws the undone ones away, so redo has nothing left to bring back.",
  "fact": "history.steps",
  "states": [
    { "stop": 2 },
    { "stop": 4, "operation": "add('bold')" },
    { "stop": 6, "operation": "undo()", "note": "The step stays in the list; only the place in it moves back." },
    { "stop": 9, "operation": "add('italic')", "note": "It takes the place of the undone step." }] }
```

## flow-dots

How much goes which way, as dots on a line for each way. The dots are in proportion to counts the code itself kept, read at one stop. Never count stops, requests or lines yourself: without recorded counts there is no such figure.

- `stop`: the one stop that holds every count, best after the last of what they count.
- `unit`: what is counted, in the plural, at most 24 characters.
- `ways`: one or more, each `from` and `to` (the parts, at most 24 characters each), `fact` (a whole number of 0 or more) and optional `label`. Each way has a count of its own.
- Codebook chooses how many of the unit one dot stands for, the same for all lines, and says it.

```json
{ "id": "queue", "kind": "flow-dots", "title": "What becomes of the messages",
  "point": "One message in five comes back and is tried again: the worker gives up on a slow address after a second.",
  "stop": 14, "unit": "messages",
  "ways": [
    { "from": "queue", "to": "worker", "fact": "counts.taken" },
    { "from": "worker", "to": "queue", "label": "failed, so it waits again", "fact": "counts.returned" }] }
```
