#!/bin/bash
# Checks the slim base image does what every user container needs, as their user and without a network:
#   docker run --rm -i --network none --cap-drop ALL <image> bash -s <light|desktop> < docker/smoke.sh
# Providers (/opt/laddu/providers) and specialist tools (/opt/laddu/tools) are mounted from host caches
# at runtime rather than baked into the base image.
set -euo pipefail
flavor="${1:?light or desktop}"
cd "$(mktemp -d)"
step() { echo "ok  $*"; }

# Core Python + venv + Pillow (used by `appearance`).
python3 - <<'PY'
import venv
from PIL import Image
Image.new("RGB", (64, 64), (30, 120, 210)).save("avatar.png")
assert Image.open("avatar.png").size == (64, 64)
PY
python3 -m venv --without-pip testvenv
test -x testvenv/bin/python3
step "python3, venv and Pillow (appearance)"

# Verify Claude Code managed settings stay root-owned and readable in the base image.
test -f /etc/claude-code/managed-settings.json
test "$(stat -c '%u' /etc/claude-code/managed-settings.json)" = "0"
step "root-owned Claude managed settings"

# Verify read-only host cache mount points exist.
test -d /opt/laddu/providers
test -d /opt/laddu/tools
step "provider and specialist tool mount points"

# Verify providers and heavy specialist packages are NOT baked into the base image.
for removed_cmd in codex claude opencode agy pandoc pdftotext qpdf gs ffmpeg magick; do
	! command -v "$removed_cmd" >/dev/null || { echo "$removed_cmd should not be baked into the base image"; exit 1; }
done
test ! -d /opt/laddu/audio || { echo "/opt/laddu/audio should not be baked into the base image"; exit 1; }
python3 - <<'PY'
import importlib.util
for mod in ("matplotlib", "pandas", "numpy", "openpyxl", "docx", "reportlab", "pypdf", "bs4", "requests", "yaml", "faster_whisper"):
    assert importlib.util.find_spec(mod) is None, f"{mod} should not be baked into base image"
PY
step "providers and specialist tools excluded from base image"

tailscale version >/dev/null
command -v ssh dropbear git rg jq sqlite3 curl zip unzip >/dev/null
step "ssh, tailscale and the usual commands"

for program in Xvnc startxfce4 xfwm4 chromium xdotool dbus-launch; do
	if [ "$flavor" = light ]; then
		! command -v "$program" >/dev/null || { echo "$program is in the light image"; exit 1; }
	fi
done
if [ "$flavor" = desktop ]; then command -v Xvnc xfwm4 chromium xdotool dbus-launch >/dev/null; fi
step "$flavor: the computer is $([ "$flavor" = light ] && echo left out || echo there)"
gh --version
