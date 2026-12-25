/**
 * Before conversations had folders of their own (runtime/confine), a person's workspace and agent
 * sessions were in their home folder, open to every turn. This moves them, once per home.
 *
 * Files already kept by conversation go to it. The rest don't say where they came from, so they go
 * to the person's own DM, where nobody else reads the answers. So do the sessions: a channel's thread
 * carries on with a new one, from what's in Slack. Logins, keys and skills stay where they are.
 *
 * Runs inside the container before any turn, as laddu. Everything is a rename within the volume, so
 * nothing is copied or lost, and it can stop halfway and start again.
 */

/** In CONTAINER_CONVERSATIONS once a home is done. */
export const MOVED = ".moved"

export const MOVE_FILES = `
import json, os, re, sqlite3, sys
from pathlib import Path

home = Path(sys.argv[1] if len(sys.argv) > 1 else "/laddu")
to = home / ".conversations"
if (to / "${MOVED}").exists():
    sys.exit()

def move(source, target):
    if source.is_dir() and not source.is_symlink() and target.is_dir():
        for entry in list(source.iterdir()):
            move(entry, target / entry.name)
        return
    if not os.path.lexists(source):
        return
    spare = target
    while os.path.lexists(spare):
        spare = spare.with_name(spare.name + ".old")
    spare.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    source.rename(spare)

def inside(folder, keep=()):
    folder = home / folder
    return [entry for entry in folder.iterdir() if entry.name not in keep] if folder.is_dir() else []

for kind in ("slack-files", "slack-outbox"):
    for entry in inside(f"workspace/{kind}"):
        if entry.is_dir() and re.fullmatch(r"dm|other|[CG][A-Z0-9]{8,}", entry.name):
            move(entry, to / entry.name / "workspace" / kind)

dm = to / "dm"
for entry in inside("workspace"):
    move(entry, dm / "workspace" / entry.name)
for entry in inside(".codex", ("auth.json", "skills")):
    move(entry, dm / "codex" / entry.name)
# Codex finds a session by the full path it noted.
for path in (dm / "codex").glob("state_*.sqlite"):
    try:
        with sqlite3.connect(path) as db:
            db.execute("UPDATE threads SET rollout_path = replace(rollout_path, ?, ?)",
                       ("/home/laddu/.codex/", "/laddu/.conversations/dm/codex/"))
    except sqlite3.Error:
        pass  # another version's; a session it can't find starts over from Slack
for entry in inside(".claude", (".credentials.json", "settings.json", "plugins", "skills")):
    move(entry, dm / "claude" / entry.name)
# Claude Code keeps sessions by the folder they were in.
move(dm / "claude/projects/-home-laddu-workspace", dm / "claude/projects/-laddu--conversations-dm-workspace")
# This one says who is signed in, and what they last did in each folder.
settings = home / ".claude.json"
if settings.is_file():
    try:
        kept = json.loads(settings.read_text())
        projects = kept.pop("projects", None)
    except (ValueError, AttributeError):
        projects = None
    if projects:
        old = settings.with_name(".claude.json.old")
        settings.rename(old)
        settings.touch(mode=0o600)
        settings.write_text(json.dumps(kept))
        move(old, dm / "claude" / ".claude.json")
for entry in inside(".gemini", ("config", "antigravity-cli")):
    move(entry, dm / "gemini" / entry.name)
for entry in inside(".gemini/antigravity-cli", ("antigravity-oauth-token",)):
    move(entry, dm / "gemini" / "antigravity-cli" / entry.name)
for entry in inside(".local/share/opencode", ("auth.json",)):
    move(entry, dm / "data" / "opencode" / entry.name)

(to / "${MOVED}").touch()
`
