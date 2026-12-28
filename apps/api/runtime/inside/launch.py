"""
Starts one agent run in this container: `docker exec -i … launch.py`, from the bot (src/agent/launch.ts).

It loads what it needs, then waits on stdin for one message saying what to run: 4 bytes of length,
then JSON {"agent", "args", "env"}. The bot keeps one waiting for people who are around, so their next
turn doesn't wait for `docker exec` and Python. Input closed without a message: nothing to do.

Then it sets the agent up and becomes it (exec), so the rest of stdin and all of stdout are the
agent's own. For every agent:
- the persona (persona.md, plus the git-ignored AGENTS.local.md if the deployment has one) becomes its
  global instructions;
- laddu's commands are linked into ~/.local/bin;
- built-in, team, personal and accepted shared skills are linked where it looks for them (`share`);
- the person's keys (~/.laddu/keys) are in its environment, and a key shared with them as $NAME where
  it applies: worked out for this turn from its channel and written nowhere, so turns running at the
  same time can't swap keys;
- its process is named <agent>[turn=<id>], so Stop ends exactly this run.

Several of one person's turns can start at once, so files are swapped in whole and links are only
touched when they differ.
"""
import contextlib
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
from pathlib import Path

RUNTIME = Path("/opt/laddu/runtime")
PERSONA = Path("/opt/laddu/persona")
PERSONA_LOCAL = Path("/opt/laddu/persona-local")
OPENCODE_PLUGIN = Path("/opt/opencode-plugin")
HOME = Path.home()
KEY_NAME = re.compile(r"[A-Z][A-Z0-9_]*")
# Bash keeps these to itself: in the environment they'd change how every script the agent runs works.
SHELL_OWN = {"BASHOPTS", "BASH_VERSINFO", "EUID", "PPID", "SHELLOPTS", "UID"}


def load_share(name="share"):
    loader = importlib.machinery.SourceFileLoader(name, str(RUNTIME / "bin" / name))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    loader.exec_module(module)
    return module


share = load_share()


def read(count):
    data = b""
    # Never a byte more than asked: what follows belongs to the agent.
    while len(data) < count:
        chunk = os.read(0, count - len(data))
        if not chunk:
            return None
        data += chunk
    return data


def text_of(path):
    # Whatever bytes are in there come out the same in write_whole().
    return path.read_text(errors="surrogateescape")


def write_whole(path, text):
    """Swapped in whole, and only when it changed: another of their turns may be reading it."""
    try:
        if not path.is_symlink() and text_of(path) == text:
            return
    except OSError:
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temp.write_text(text, errors="surrogateescape")
    temp.replace(path)


def link(source, target):
    try:
        if os.readlink(target) == str(source):
            return
    except OSError:
        pass
    temp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    temp.unlink(missing_ok=True)
    temp.symlink_to(source)
    try:
        temp.replace(target)
    except IsADirectoryError:
        # A folder of their own by that name stays.
        temp.unlink()


def notes():
    return PERSONA_LOCAL if PERSONA_LOCAL.is_dir() else PERSONA


def persona():
    text = text_of(RUNTIME / "persona.md")
    plugin = Path("/opt/laddu/shared/plugins/instructions.md")
    if plugin.is_file():
        text += "\n\n" + text_of(plugin)
    local = notes() / "AGENTS.local.md"
    return f"{text}\n\n{text_of(local)}" if local.is_file() else text


def link_commands():
    folder = HOME / ".local" / "bin"
    folder.mkdir(parents=True, exist_ok=True)
    for name in os.listdir(RUNTIME / "bin"):
        if not name.startswith("."):
            link(RUNTIME / "bin" / name, folder / name)


def link_skill_folders():
    """The whole built-in and team folders, for agents that look for skills in folders of folders."""
    folder = HOME / ".agents" / "skills"
    folder.mkdir(parents=True, exist_ok=True)
    for name, source in (("laddu", PERSONA / "skills"), ("team", notes() / "skills.local")):
        if source.is_dir():
            link(source, folder / name)
        else:
            with contextlib.suppress(IsADirectoryError, PermissionError):
                (folder / name).unlink(missing_ok=True)


def link_skills(folder, own=None, codex=False):
    try:
        return share.link_skills(folder, own, codex)
    except OSError as error:
        sys.exit(f"error: couldn't set up skills: {error}")


def key_file(path):
    # As "$(cat file)" gives it: without the line break most editors leave at the end.
    return Path(path).read_bytes().replace(b"\0", b"").rstrip(b"\n")


def export_keys():
    """Their own keys, then the ones shared with them; returns the names exported."""
    names = []
    folder = HOME / ".laddu" / "keys"
    for path in sorted(folder.iterdir()) if folder.is_dir() else []:
        if KEY_NAME.fullmatch(path.name) and path.name not in SHELL_OWN:
            with contextlib.suppress(OSError):
                os.environb[path.name.encode()] = key_file(path)
                names.append(path.name)
    for name, path in share.chosen_keys():
        if not KEY_NAME.fullmatch(name) or name in SHELL_OWN:
            continue
        try:
            if path:
                os.environb[name.encode()] = key_file(path)
                names.append(name)
                continue
        except OSError as error:
            # They picked this very key for this turn: never go on with another.
            if os.environ.get("LADDU_KEY_CHOICE"):
                sys.exit(f"The selected shared key can't be read ({error.strerror}). Choose again.")
        os.environ.pop(name, None)
        names = [other for other in names if other != name]
    return list(dict.fromkeys(names))


def in_workspace():
    os.chdir(Path(os.environ.get("LADDU_WORKSPACE", HOME / "workspace")))
    os.environ["PWD"] = str(Path(os.environ.get("LADDU_WORKSPACE", HOME / "workspace")))


def own_path():
    os.environ["PATH"] = f"{HOME}/.local/bin:{os.environ['PATH']}"


def provider_dir():
    raw = os.environ.get("LADDU_PROVIDER_DIR", "")
    if raw:
        path = Path(raw)
        if path.is_dir():
            return path
    return None


def prepend_path(*folders):
    parts = [str(folder) for folder in folders if folder.is_dir()]
    if parts:
        os.environ["PATH"] = f"{':'.join(parts)}:{os.environ['PATH']}"


def codex(args):
    home = Path(os.environ["CODEX_HOME"])
    write_whole(home / "AGENTS.md", persona())
    export_keys()
    link_commands()
    own_path()
    link_skill_folders()
    config = text_of(RUNTIME / "config.toml")
    with contextlib.suppress(OSError):
        config += text_of(HOME / ".laddu" / "mcp.toml")
    try:
        disabled = share.link_skills(HOME / ".agents" / "skills" / "shared", codex=True)
        config += share.disabled_config(disabled)
    except OSError as error:
        # Codex works without the shared ones.
        print(f"error: couldn't set up skills: {error}", file=sys.stderr)
    write_whole(home / "config.toml", config)
    if not os.environ.get("RUST_LOG"):
        os.environ["RUST_LOG"] = "error,codex_core::responses_retry=warn"
    pdir = provider_dir()
    if pdir:
        prepend_path(pdir / "bin", pdir / "codex-path")
        become("codex", args, str(pdir / "bin" / "codex"))
    become("codex", args)


def claude(args):
    config = Path(os.environ.get("CLAUDE_CONFIG_DIR", HOME / ".claude"))
    for folder in (config / "skills", Path(os.environ["CODEX_HOME"]) / "skills", HOME / ".laddu"):
        folder.mkdir(parents=True, exist_ok=True)
    write_whole(config / "CLAUDE.md", persona())
    link_commands()
    own_path()
    export_keys()
    link_skills(config / "skills", own="all")
    if not (HOME / ".laddu" / "claude-mcp.json").is_file():
        subprocess.run([RUNTIME / "bin" / "connections", "sync"], check=True, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL)
    # Links it opens open full screen in Chromium on their laddu computer.
    browser = HOME / ".laddu" / "browser"
    write_whole(browser, '#!/bin/sh\nsetsid desktop exec chromium --app="$1" >/dev/null 2>&1 &\n'
                         "(sleep 3; desktop exec wmctrl -r Claude -b add,fullscreen) >/dev/null 2>&1 &\n")
    browser.chmod(0o755)
    in_workspace()
    os.environ["BROWSER"] = os.environ.get("LADDU_BROWSER") or (str(browser) if (RUNTIME / "bin" / "desktop").exists() else "true")
    # laddu has a memory of its own.
    os.environ["CLAUDE_CODE_DISABLE_AUTO_MEMORY"] = "1"
    os.environ["DISABLE_AUTOUPDATER"] = "1"
    pdir = provider_dir()
    if pdir:
        prepend_path(pdir / "bin")
        become("claude", args, str(pdir / "bin" / "claude"))
    become("claude", args)


def agy(args):
    config = Path(os.environ.get("LADDU_GEMINI_DIR", HOME / ".gemini"))
    for folder in (config / "config" / "skills", config / "antigravity-cli",
                   Path(os.environ["CODEX_HOME"]) / "skills", HOME / ".laddu"):
        folder.mkdir(parents=True, exist_ok=True)
    write_whole(config / "AGENTS.md", persona())
    link_commands()
    own_path()
    names = export_keys()
    link_skills(config / "config" / "skills", own="all")
    # An older version kept MCP servers, keys included, in a file every turn shared.
    old, shared_config = HOME / ".laddu" / "agy-mcp.json", config / "config" / "mcp_config.json"
    if shared_config.is_symlink() and os.readlink(shared_config) == str(old):
        shared_config.unlink(missing_ok=True)
    old.unlink(missing_ok=True)
    in_workspace()
    os.environ["BROWSER"] = "true"
    pdir = provider_dir()
    if pdir:
        prepend_path(pdir / "bin")
    if args[:1] == ["acp"] and args[1:2] != ["--login"] and os.environ.get("LADDU_CALLER") and has_mcp():
        # Gives this turn a private MCP configuration with the keys chosen for it.
        command = str(RUNTIME / "bin" / "connections")
        run(command, [command, "agy-run", *(part for name in names for part in ("--key", name)), *args])
    if "LADDU_GEMINI_DIR" in os.environ:
        args = [*args, "--gemini-dir", str(config)]
    if pdir:
        become("agy", args, str(pdir / "bin" / "agy"))
    become("agy", args)


def has_mcp():
    for path in (HOME / ".laddu" / "connections.json", HOME / ".laddu" / "plugins-mcp.json"):
        with contextlib.suppress(OSError, ValueError, AttributeError):
            data = json.loads(path.read_text())
            if data.get("mcp") if path.name == "connections.json" else data:
                return True
    return False


def opencode(args):
    config = HOME / ".config" / "opencode"
    for folder in (config, Path(os.environ["CODEX_HOME"]) / "skills"):
        folder.mkdir(parents=True, exist_ok=True)
    write_whole(config / "AGENTS.md", persona())
    link_commands()
    link_skill_folders()
    link_skills(config / "skills", own="personal")
    export_keys()
    pdir = provider_dir()
    link_opencode_plugin(config, (pdir / "plugin") if pdir and (pdir / "plugin").is_dir() else OPENCODE_PLUGIN)
    servers = HOME / ".laddu" / "opencode.json"
    if servers.is_file():
        os.environ["OPENCODE_CONFIG"] = str(servers)
    in_workspace()
    own_path()
    for name in ("OPENCODE_ENABLE_EXA", "OPENCODE_DISABLE_AUTOUPDATE", "OPENCODE_DISABLE_CLAUDE_CODE",
                 "OPENCODE_DISABLE_LSP_DOWNLOAD"):
        os.environ[name] = "1"
    if pdir:
        prepend_path(pdir / "bin")
        become("opencode", args, str(pdir / "bin" / "opencode"))
    become("opencode", args)


def link_opencode_plugin(config, plugin_dir=OPENCODE_PLUGIN):
    """
    OpenCode installs this package for itself when it's missing or another version, which takes
    minutes and gigabytes of memory, so the preinstalled copy is linked in. Left alone if they have
    packages of their own there, or when unavailable.
    """
    if not plugin_dir.is_dir():
        return

    def packages(folder):
        try:
            return json.loads((folder / "package.json").read_text()).get("dependencies") or {}
        except (OSError, ValueError, AttributeError):
            return {}

    name = "@opencode-ai/plugin"
    has, ours = packages(config), packages(plugin_dir)
    if (config / "package.json").is_file() and len(has) != 1:
        return
    modules = config / "node_modules"
    if modules.exists() and has.get(name) == ours.get(name):
        return
    if modules.is_symlink() or not modules.is_dir():
        modules.unlink(missing_ok=True)
    else:
        shutil.rmtree(modules)
    for file in ("package.json", "package-lock.json", "bun.lock"):
        src = plugin_dir / file
        if src.is_file():
            shutil.copyfile(src, config / file)
    link(plugin_dir / "node_modules", modules)


def become(agent, args, binary=None):
    run(binary or agent, [f"{agent}[turn={os.environ.get('LADDU_TURN', '')}]", *args])


def run(file, command):
    sys.stderr.flush()
    # Python ignores these, and what it ignores stays ignored in the program it becomes.
    for name in ("SIGPIPE", "SIGXFSZ"):
        signal.signal(getattr(signal, name), signal.SIG_DFL)
    os.execvp(file, command)


AGENTS = {"codex": codex, "claude": claude, "agy": agy, "opencode": opencode}


def main():
    with open("/proc/self/environ", "rb") as own:
        # Python may add this for itself; the agent gets the container's environment.
        if b"LC_CTYPE=" not in own.read():
            os.environ.pop("LC_CTYPE", None)
    size = read(4)
    message = size and read(struct.unpack(">I", size)[0])
    if not message:
        return
    asked = json.loads(message)
    os.environ.update(asked["env"])
    load_share("confine").confine()
    subprocess.run([RUNTIME / "bin" / "plugins", "link"], check=True, stdin=subprocess.DEVNULL)
    try:
        AGENTS[asked["agent"]](asked["args"])
    except OSError as error:
        sys.exit(f"error: couldn't start {asked['agent']}: {error}")


if __name__ == "__main__":
    main()
