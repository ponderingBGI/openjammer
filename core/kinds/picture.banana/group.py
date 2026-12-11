"""A program a worker starts, in a process group of its own, and the lines
that say how far a job is and why it failed, with the standard library only.

The program runs in a process group of its own, with what it starts, so that
the whole of it can be ended without ending the worker: when its time is up,
when its answer is already clear, and when the engine ends the worker
(SIGTERM). Should the worker be killed outright (the engine's second Ctrl-C
kills the worker's group, not this one), a keeper, a small process outside
both groups, kills the program's group and removes the job's scratch folder.
This file is the same in every kind that uses it.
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

# The keeper of one program's group, run as `python -I -c KEEPER <folder>`
# in a session of its own, so that neither the engine's ending of the
# worker's group nor a Ctrl-C reaches it. It reads lines from the worker:
# "group <number>" once the program's group is there, and "done" when the
# worker has ended the group itself. Should its input end without "done",
# the worker was killed: it kills the group and removes the folder, if it
# was given one (where a copy of a sign-in may be).
KEEPER = r"""
import os, shutil, signal, sys, time
group = None
for line in sys.stdin.buffer:
    word, _, number = line.decode("ascii", "replace").strip().partition(" ")
    if word == "done":
        sys.exit(0)
    if word == "group" and number.isdigit():
        group = int(number)
if group:
    try:
        os.killpg(group, signal.SIGKILL)
    except OSError:
        pass
    until = time.monotonic() + 2
    while time.monotonic() < until:
        try:
            os.killpg(group, 0)
        except OSError:
            break
        time.sleep(0.02)
if sys.argv[1:] and sys.argv[1]:
    shutil.rmtree(sys.argv[1], ignore_errors=True)
"""


def keeper_for(scratch):
    """Start the keeper of a program about to start (see KEEPER): (the
    keeper's process, the end of the pipe the worker writes to), or None
    where there are no process groups or no Python to start."""
    if not hasattr(os, "killpg") or not sys.executable:
        return None
    read, write = os.pipe()
    try:
        with open(os.devnull, "rb") as nothing:
            process = subprocess.Popen(
                [sys.executable, "-I", "-c", KEEPER, scratch or ""], stdin=read, stdout=nothing,
                stderr=nothing, start_new_session=True)
    except (OSError, subprocess.SubprocessError):
        os.close(write)
        return None
    finally:
        os.close(read)
    return process, write


def in_child(parent, keeper):
    """What the program's first process does after it is forked and before
    it becomes the program: ask to be killed with the worker (Linux), tell
    the keeper its group, and end at once if the worker is already gone. So
    the group is known before anything of the program runs, and a worker
    killed even then leaves nothing running."""
    def setup():
        if DIE_WITH_WORKER is not None:
            DIE_WITH_WORKER()
        if keeper is not None:
            os.write(keeper[1], b"group %d\n" % os.getpid())
        if os.getppid() != parent:
            os.kill(os.getpid(), signal.SIGKILL)
    return setup if hasattr(os, "killpg") else None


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
    error output read through pipes. `Group.current` is the one running.
    `scratch`, a folder of the job's, goes with the group should the worker
    be killed."""

    current = None
    # While a program starts, the engine's SIGTERM waits (`ending`) until
    # the program is `current` or did not start: Popen may already have
    # started it when the signal comes, before it gives it back.
    starting = False
    asked = None

    def __init__(self, words, folder, env, scratch=None):
        Group.starting = True
        try:
            self.keeper = keeper_for(scratch)
            try:
                # Read only: a confined worker may not write /dev/null,
                # which subprocess.DEVNULL would open for both.
                with open(os.devnull, "rb") as nothing:
                    self.process = subprocess.Popen(
                        words, cwd=folder, env=env, stdin=nothing,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
                        preexec_fn=in_child(os.getpid(), self.keeper))
            except (OSError, subprocess.SubprocessError) as e:
                self.release()
                raise Failed(f"cannot start {shown(words[0])}: {getattr(e, 'strerror', None) or e}. "
                             "The worker starts only the programs its kind names in 'needs program' "
                             "lines")
            self.group = self.process.pid
            Group.current = self
        finally:
            Group.starting = False
            sign, Group.asked = Group.asked, None
            if sign is not None:
                ending(sign, None)

    def release(self):
        """The group is over, ended here: its keeper leaves it be."""
        keeper = self.__dict__.pop("keeper", None)  # once, from any thread
        if keeper is None:
            return
        process, write = keeper
        try:
            os.write(write, b"done\n")
        except OSError:
            pass
        os.close(write)
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            pass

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
        self.release()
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
            return
        self.release()
        if Group.current is self:
            Group.current = None


# What else to do when the engine ends this worker, after the program is
# ended: such as removing a scratch folder that holds a copy of a sign-in.
LEAVING = []


def ending(sign, _frame):
    """The engine ends this worker: end the program first, then this worker.
    While a program starts, this waits until it has (see `Group.starting`).
    A signal mask could not do that: a signal for the process may come to
    another thread, and Python still runs this on the main one at once."""
    if Group.starting:
        Group.asked = sign
        return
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
