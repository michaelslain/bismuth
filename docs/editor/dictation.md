# Dictation

Dictation types what you say into a note, at the cursor. The speech is turned into words on your own computer, and no sound is kept or sent anywhere.

```text
Option+D                                          start
"We still need a place to stay near the river."   talk; the words appear after each pause
Escape                                            stop
```

The words are ordinary text in the note, so undo, autosave and everything else in the [editor](markdown.md) treat them like typing.

## How do I start and stop dictation?

Put the caret where the words should go, or select text to have them go after it, then do any one of these:

- Right-click and choose `Start dictation`. With nothing selected, the right-click first moves the caret to where you clicked.
- Press the `dictate` keybinding, `Alt+D` by default. Rebind it in `.settings` ([keybindings](../settings/keybindings.md#rebind-a-shortcut)).
- Run `Start dictation` from the command palette. It acts on the note you last had focus in.

The same three stop it, and so does Escape (the `ui-dismiss` keybinding). What you said up to then is still written.

The first time, the system asks whether Bismuth may use the microphone, and the speech model downloads (about 260 MB). You can talk while it downloads: the words are written when it is there.

Dictation works in note editors, not in config files such as `.settings` and not inside a table cell. The iPad app does not have it.

## What does it look like while it listens?

While the microphone is on, the text cursor is a steady bar that grows with your voice, and the [status bar](../settings/status-bar.md) reads `listening [######....] // esc to stop`. A hidden status bar shows for as long as dictation runs.

| Status bar | Meaning |
|---|---|
| `opening the microphone` | The system is opening it, or asking you for permission |
| `listening [######....]` | The microphone is on; the meter is how loud you are |
| `getting the speech model 43%` | The one-time download; what you say is kept until it is done |
| `writing the last words` | The microphone is off and the last phrase is on its way |

If the last words take more than five seconds, the line adds `esc to drop them`, and Escape then gives up on them.

## When do the words appear?

Each phrase is written after you pause for about a second. Speech with no pause is cut at a quiet moment before it reaches 30 seconds.

A phrase goes in where dictation started, after the phrases before it, even if you type or click elsewhere in the note meanwhile. Each phrase is one undo step.

If you close the note or switch to another file in the same tab, dictation stops. A phrase that was still being read then shows in a message with a `copy` button.

## Which language does it write?

`voice.language` in `.settings` is the language you dictate in. By default the speech model listens to each phrase and picks; a code such as `es` is more accurate, above all for short phrases.

```yaml
voice:
  language: es
```

## What can go wrong?

| Message | What to do |
|---|---|
| `bismuth can't use the microphone` | Allow Bismuth under System Settings, Privacy & Security, Microphone, then start again |
| `no microphone found` | Plug one in, or pick one in the system's sound settings |
| `no sound is arriving from the microphone` | The device stopped sending, for example after sleep; start again |
| `speech to text isn't available on this computer` | The speech model needs an Apple silicon Mac, or Windows or Linux on x64 or arm64 |
| `dictation stopped // …` | A phrase could not be read twice in a row; the text after `//` says why |

A spoken name or a rare word can come out spelled another way. Speech under loud background noise is written less accurately.

## How it works

`app/src/voice/dictation.ts` runs one session at a time through `opening`, `listening` and `finishing`. `captureWorklet.ts` opens the microphone and hands over samples, `pcm.ts` brings them to 16 kHz, and `phraseCutter.ts` cuts them at pauses measured against the room's own background level; `bench/dictationPauses.ts` fits its two numbers.

Each phrase goes to `POST /voice/hear`, one request at a time so phrases stay in order. Phrases that queue while the model is busy are joined into one request, up to 30 seconds, so a slow machine does not fall further behind. An empty request at the start gets the model ready.

In core, `core/src/voice/speech.ts` keeps Whisper small in a child process (`speechWorker.ts`, through `@huggingface/transformers`), which exits after an idle spell. The model is stored in `~/.bismuth/models`. `GET /voice/speech` says whether speech can run and how far the download is.

`app/src/editor/dictationSpot.ts` holds the spot in a CodeMirror state field that moves with edits, draws the bar in a layer so it takes no room in the text, and inserts the words. `DictationReadout.tsx` is the status bar's line. App control refuses the `dictate` command (`UI_CONTROL_BLOCKLIST`), so only a person turns on the microphone.

Source: `app/src/voice/*.ts`, `app/src/editor/dictationSpot.ts`, `app/src/shell/DictationReadout.tsx`, `core/src/voice/*.ts`, `core/src/routes/voice.ts`
