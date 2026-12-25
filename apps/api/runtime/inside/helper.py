"""
Runs the bot's small commands in this container without a `docker exec` for each (src/agent/inside.ts).

One stays open per person who's around. A request on stdin is 12 bytes (its number, then the lengths of
what follows), JSON [command, …], and the command's own stdin. The answer on stdout is 16 bytes (number,
exit code, lengths), then what the command wrote to stdout and stderr. An answer numbered 0 says it's
ready.

Every command is its own process, as if started by `docker exec`: one that fails, hangs or changes its
environment can't affect the next. laddu's Python commands run in a copy of this process, which has
Python and their modules loaded already. That's nearly all the time they'd take to start.
"""
import gc
import json
import os
import select
import signal
import struct
import sys
import traceback
import types

# What the commands below import: loaded once here instead of in each.
import argparse, base64, datetime, fcntl, pathlib, re, shlex, shutil, sqlite3, subprocess, tempfile, unicodedata  # noqa: E401,F401

TOOLS = "/opt/laddu/runtime/bin/"
WORKSPACE = os.getcwd()
loaded = {}


def load():
    for name in ("connections", "memory", "recall", "share", "skills"):
        try:
            with open(TOOLS + name, "rb") as file:
                loaded[TOOLS + name] = compile(file.read(), TOOLS + name, "exec")
        except (OSError, SyntaxError):
            pass  # It then runs the ordinary way, and says what's wrong.


def read(count):
    data = bytearray()
    while len(data) < count:
        chunk = os.read(0, min(count - len(data), 1 << 20))
        if not chunk:
            return None
        data += chunk
    return bytes(data)


def write(data):
    view = memoryview(data)
    while view:
        view = view[os.write(1, view):]


def answer(number, code, out=b"", err=b""):
    write(struct.pack(">IiII", number, code, len(out), len(err)) + out + err)


def file_with(data=b""):
    fd = os.memfd_create("laddu", os.MFD_CLOEXEC)
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]
    os.lseek(fd, 0, os.SEEK_SET)
    return fd


def contents(fd):
    try:
        with open(fd, "rb", closefd=True) as file:
            file.seek(0)
            return file.read()
    except OSError:
        return b""


def tool(command):
    """This process as `python3 <tool> …`, from the code already compiled."""
    module = types.ModuleType("__main__")
    module.__file__ = command[0]
    sys.modules["__main__"] = module
    sys.argv = command
    sys.path.insert(0, TOOLS.rstrip("/"))
    try:
        exec(loaded[command[0]], module.__dict__)
        return 0
    except SystemExit as end:
        if end.code is None or isinstance(end.code, int):
            return (end.code or 0) & 0xFF
        print(end.code, file=sys.stderr)
        return 1
    except BaseException:
        traceback.print_exc()
        return 1


def child(command, files):
    """In the new process: never returns."""
    code = 1
    try:
        for target, fd in enumerate(files):
            os.dup2(fd, target)
        # Their workspace may have been put back since this helper started.
        os.chdir(WORKSPACE)
        if command[0] in loaded:
            code = tool(command)
            sys.stdout.flush()
            sys.stderr.flush()
        else:
            for name in ("SIGPIPE", "SIGXFSZ"):
                signal.signal(getattr(signal, name), signal.SIG_DFL)
            os.execvp(command[0], command)
    except FileNotFoundError as error:
        os.write(2, f"{error}\n".encode())
        code = 127
    except BaseException as error:
        os.write(2, f"{error}\n".encode())
    finally:
        os._exit(code)


def main():
    if "LC_CTYPE" in os.environ:
        with open("/proc/self/environ", "rb") as own:
            # Python may add this for itself; commands get the container's environment.
            if b"LC_CTYPE=" not in own.read():
                del os.environ["LC_CTYPE"]
    load()
    # Shared with every copy from here on, instead of copied on the first collection in each.
    gc.collect()
    gc.freeze()
    running = {}
    poll = select.poll()
    poll.register(0, select.POLLIN)
    answer(0, 0)
    reading = True
    while reading or running:
        for fd, _ in poll.poll():
            if fd != 0:
                number, pid, out, err = running.pop(fd)
                poll.unregister(fd)
                os.close(fd)
                code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
                answer(number, code if code >= 0 else 128 - code, contents(out), contents(err))
                continue
            head = read(12)
            body = head and [read(size) for size in struct.unpack(">II", head[4:])]
            if not body or None in body:
                # The bot is done with this helper: finish what's running and end.
                reading = False
                poll.unregister(0)
                continue
            number = struct.unpack(">I", head[:4])[0]
            files = [file_with(body[1]), file_with(), file_with()]
            try:
                pid = os.fork()
            except OSError as error:
                for each in files:
                    os.close(each)
                answer(number, 126, b"", f"error: couldn't start a command: {error}\n".encode())
                continue
            if pid == 0:
                child(json.loads(body[0]), files)
            os.close(files[0])
            watch = os.pidfd_open(pid)
            running[watch] = (number, pid, files[1], files[2])
            poll.register(watch, select.POLLIN)


if __name__ == "__main__":
    main()
