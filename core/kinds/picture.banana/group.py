"""A program a worker starts, in a process group of its own, and the lines
that say how far a job is and why it failed, with the standard library only.

The program runs in a process group of its own, with what it starts, so that
the whole of it can be ended without ending the worker: when its time is up,
when its answer is already clear, and when the engine ends the worker
(SIGTERM). Should the worker be killed outright, the system kills the
program's first process (Linux). This file is the same in every kind that
uses it.
"""

import ctypes
import errno
import os
import signal
import subprocess
import sys
import time

from talk import Failed, fail, say

# The longest line the engine reads, its new line included.
LINE = 4096
# How long the program has to stop when it is told to, before it is killed.
GRACE = 5
# The same when the engine is ending this worker, which waits 3 s for it.
GRACE_ENDING = 1


def progress(amount, word):
    """How far the job is, and a word for what it is doing, for the person
    who waits: starting, asking, making, fetching."""
    say(f"progress {amount:.2f} {word}")


def shown(words, longest=100):
    """A value the person gave, echoed in a failure line: at most `longest`
    characters, so that the line says what went wrong whatever was given."""
    return words if len(words) <= longest else words[:longest] + "..."


def failing(reason):
    """Send `fail` with `reason` on one line that fits the engine's limit,
    counted in bytes and cut where a character ends. (The shared `talk.py`
    counts characters; it gets this limit when the other kinds change.)"""
    words = " ".join(str(reason).split()).encode()
    room = LINE - len(b"fail \n")
    if len(words) > room:
        words = words[:room - 3].decode("utf-8", "ignore").encode() + b"..."
    fail(words.decode())


def parent_death_signal():
    """A function that asks the system to kill the calling process when its
    parent ends (Linux's PR_SET_PDEATHSIG), or None where there is none. It
    is looked up here, before a child is forked, and only called in it."""
    if not sys.platform.startswith("linux"):
        return None
    try:
        prctl = ctypes.CDLL(None, use_errno=True).prctl
    except (OSError, AttributeError):
        return None
    prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]
    pdeathsig = 1  # PR_SET_PDEATHSIG
    return lambda: prctl(pdeathsig, signal.SIGKILL, 0, 0, 0)


DIE_WITH_WORKER = parent_death_signal()


def group_alive(group):
    if not hasattr(os, "killpg"):  # Windows: no process groups to look at
        return False
    try:
        os.killpg(group, 0)
    except OSError as e:
        return e.errno == errno.EPERM
    return True


class Group:
    """One program started in a process group of its own, its output and
    error output read through pipes. `Group.current` is the one running."""

    current = None

    def __init__(self, words, folder, env):
        try:
            # Read only: a confined worker may not write /dev/null, which
            # subprocess.DEVNULL would open for both.
            with open(os.devnull, "rb") as nothing:
                self.process = subprocess.Popen(
                    words, cwd=folder, env=env, stdin=nothing,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
                    preexec_fn=DIE_WITH_WORKER)
        except (OSError, subprocess.SubprocessError) as e:
            raise Failed(f"cannot start {shown(words[0])}: {getattr(e, 'strerror', None) or e}. The "
                         "worker starts only the programs its kind names in 'needs program' lines")
        self.group = self.process.pid
        Group.current = self

    def stop(self, grace=GRACE):
        """End the program's whole group: ask it to stop, and kill what is
        left of it after `grace` seconds. The first process ending is not
        taken as the group ending: a wrapper may end and leave the program
        running."""
        self.end_group(signal.SIGTERM)
        until = time.monotonic() + grace
        while time.monotonic() < until:
            # Reaped first, so that a first process that ended is not
            # counted as one of the group still there.
            if self.process.poll() is not None and not group_alive(self.group):
                break
            time.sleep(0.05)
        else:
            self.end_group(getattr(signal, "SIGKILL", signal.SIGTERM))
        try:
            # With a time limit, so that it never waits on a lock that the
            # code this stop interrupted (a signal handler) holds.
            self.process.wait(timeout=grace + 1)
        except subprocess.TimeoutExpired:
            pass
        if Group.current is self:
            Group.current = None

    def end_group(self, sign):
        try:
            if hasattr(os, "killpg"):
                os.killpg(self.group, sign)
            else:  # Windows: its first process only
                self.process.kill()
        except OSError:
            pass

    def finished(self):
        """The first process ended by itself: end what it left running."""
        if group_alive(self.group):
            self.stop()
        elif Group.current is self:
            Group.current = None


# What else to do when the engine ends this worker, after the program is
# ended: such as removing a scratch folder that holds a copy of a sign-in.
LEAVING = []


def ending(sign, _frame):
    """The engine ends this worker: end the program first, then this worker."""
    run = Group.current
    if run is not None:
        run.stop(GRACE_ENDING)
    for leave in list(LEAVING):
        try:
            leave()
        except Exception:
            pass
    os._exit(128 + sign)


signal.signal(signal.SIGTERM, ending)
