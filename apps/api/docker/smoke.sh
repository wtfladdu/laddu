#!/bin/bash
# Checks an image does what people's containers need, as their user and without a network:
#   docker run --rm -i --network none --cap-drop ALL <image> bash -s <light|desktop> < docker/smoke.sh
# Real files are made and read back, so a missing library shows. CI runs it before publishing.
set -euo pipefail
flavor="${1:?light or desktop}"
cd "$(mktemp -d)"
step() { echo "ok  $*"; }

for agent in codex claude opencode agy; do
	"$agent" --version >version.txt 2>&1 || { cat version.txt; exit 1; }
	step "$agent $(tail -1 version.txt)"
done

ffmpeg -loglevel error -f lavfi -i testsrc=duration=1:size=320x240 -f lavfi -i sine=duration=1 clip.mp4
ffmpeg -loglevel error -i clip.mp4 -frames:v 1 frame.png
ffmpeg -loglevel error -f lavfi -i "flite=text='Hello from the test'" voice.m4a
step "ffmpeg makes and reads video and sound"

magick frame.png -resize 50% small.jpg
printf '# Title\n\nHello **there**.\n' >note.md
for format in docx pptx html; do pandoc note.md -o "note.$format"; done
step "ImageMagick and pandoc"

python3 - <<'PY'
import docx, matplotlib.pyplot as plt, numpy, openpyxl, pandas, pypdf, bs4, requests, yaml
from PIL import Image
from reportlab.pdfgen import canvas

pandas.DataFrame({"n": numpy.arange(3)}).to_excel("sheet.xlsx")
assert pandas.read_excel("sheet.xlsx")["n"].sum() == 3
plt.plot([1, 2, 3]); plt.title("Chart"); plt.savefig("chart.png"); plt.savefig("chart.svg")
page = canvas.Canvas("page.pdf"); page.drawString(72, 700, "Hello PDF"); page.save()
assert "Hello PDF" in pypdf.PdfReader("page.pdf").pages[0].extract_text()
assert docx.Document("note.docx").paragraphs and Image.open("small.jpg").width == 160
PY
pdftotext page.pdf - | grep -q "Hello PDF"
pdftoppm -png page.pdf page
qpdf --check page.pdf >/dev/null
gs -q -dBATCH -dNOPAUSE -sDEVICE=png16m -sOutputFile=gs.png page.pdf
step "spreadsheets, charts, documents and PDFs"

/opt/laddu/audio/bin/python - <<'PY'
from faster_whisper import WhisperModel
model = WhisperModel("/opt/laddu/audio/model", device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)
text = " ".join(part.text for part in model.transcribe("voice.m4a", vad_filter=True)[0])
assert "test" in text.lower(), text
PY
step "speech to text"

tailscale version >/dev/null
command -v ssh dropbear git rg jq sqlite3 >/dev/null
step "ssh, tailscale and the usual commands"

for program in Xvnc startxfce4 xfwm4 chromium xdotool dbus-launch; do
	if [ "$flavor" = light ]; then
		! command -v "$program" >/dev/null || { echo "$program is in the light image"; exit 1; }
	fi
done
if [ "$flavor" = desktop ]; then command -v Xvnc xfwm4 chromium xdotool dbus-launch >/dev/null; fi
step "$flavor: the computer is $([ "$flavor" = light ] && echo left out || echo there)"
gh --version
