# Specialist tools (on demand)

Heavy libraries and native media/PDF utilities aren't baked into the base container. They install
automatically on first use into a shared read-only host cache (`/opt/laddu/tools`) and are reused
instantly afterwards — no root, `apt`, or `pip` needed.

Prefer native Slack blocks (`slack present`, `guide blocks`) for inline charts, tables and cards
unless the person actually needs a downloadable file.

## Native commands (automatic on first use)

Run these directly; the first call installs their bundle automatically:

- Documents: `pandoc` (Markdown to `.docx`, `.pptx`, `.html`)
- PDFs: `pdftotext`, `pdftoppm`, `pdfinfo`, `qpdf`, `gs`
- Media & images: `ffmpeg`, `ffprobe`, `magick`, `convert`
- Audio transcription: `transcribe <file>` (local CPU speech-to-text, `guide audio`)

## Python bundles (`tools python`)

Run Python scripts that need specialist libraries with `tools python <bundle[,bundle...]>`:

- `charts` — `matplotlib` (for PNG/SVG chart files when native Slack charts aren't enough)
- `data` — `pandas`, `numpy`, `openpyxl` (Excel and data analysis)
- `documents` — `python-docx`, `openpyxl`, `reportlab`, `pypdf` (plus `pandoc`)
- `web` — `beautifulsoup4`, `requests`, `PyYAML`

Combine bundles with a comma:

```sh
tools python data,charts - <<'PY'
import pandas as pd, matplotlib.pyplot as plt
...
PY
```

Run `tools list` to see what is already cached, or `tools ensure <bundle>` to pre-warm one.
If a first-time install fails transiently (e.g. network hiccup), retrying the command cleans up and
tries again.
