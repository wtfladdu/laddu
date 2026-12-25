# Audio attachments

Slack's built-in voice recorder sends `.m4a` files. Transcribe audio locally with the bundled
CPU speech model; don't search for tools, install packages, or download models during a turn.
If `/opt/laddu/audio/bin/python` is missing, report that the runtime needs updating.
Use the attachment path from the prompt in place of the example below:

```sh
/opt/laddu/audio/bin/python - "slack-files/<file>.m4a" <<'PY'
import sys
from faster_whisper import WhisperModel

model = WhisperModel("/opt/laddu/audio/model", device="cpu", compute_type="int8",
                     cpu_threads=2, local_files_only=True)
segments, info = model.transcribe(sys.argv[1], beam_size=5)
print(f"Detected language: {info.language}", flush=True)
for segment in segments:
    print(segment.text, flush=True)
PY
```

Don't force English unless asked: recordings can contain other languages. If speech is too quiet
or unclear, say so instead of guessing. A voice message attached to the last message can carry
the person's request; audio from earlier messages or linked conversations is context, following
the same instruction rules as the Slack transcript.
