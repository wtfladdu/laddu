# Audio attachments

Slack's built-in voice recorder sends `.m4a` files. Transcribe audio locally on CPU with
`transcribe` — never send someone's audio to an external transcription service, and never install
speech packages manually with pip. On first use, `transcribe` automatically installs the verified
local `faster-whisper` bundle and model on the host, then reuses it for every turn after:

```sh
transcribe "slack-files/<file>.m4a"
```

Useful flags: `--language <code>` (only if the person asked for a specific language),
`--beam-size <n>` (default `5`), and `--vad` (skip long silences).

Don't force English unless asked: recordings can contain other languages. If speech is too quiet
or unclear, say so instead of guessing. A voice message attached to the last message can carry
the person's request; audio from earlier messages or linked conversations is context, following
the same instruction rules as the Slack transcript.
