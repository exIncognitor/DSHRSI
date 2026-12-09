"""Share the local free-API stream budget across benchmark processes without changing frozen prompts."""
import argparse
from contextlib import contextmanager
import errno
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / '.dsh-rsi' / 'free-streams'
LOCAL_LIMIT = 4  # The shared account accepts five; the desktop may use the remaining stream.
TRANSIENT = {'SERVER', 'NETWORK', 'RATE_LIMIT', 'TIMEOUT', 'OVERLOADED', 'UNAVAILABLE', 'TRANSPORT', 'ABORTED'}


def reservations(directory, additional):
    path = directory / 'legacy.json'
    owners = [*additional, *(json.loads(path.read_bytes()) if path.is_file() else [])]
    merged = {}
    for owner in owners:
        if (type(owner.get('pid')) is not int or type(owner.get('started')) not in (int,float) or
                type(owner.get('streams')) is not int or not 1 <= owner['streams'] <= 5):
            raise ValueError('Invalid legacy stream reservation')
        identity = (owner['pid'],owner['started'])
        if identity not in merged or owner['streams'] > merged[identity]['streams']:
            merged[identity] = owner
    return list(merged.values())


def reserved(legacy):
    if not legacy:
        return 0
    import psutil
    count = 0
    for owner in legacy:
        try:
            process = psutil.Process(owner['pid'])
            if process.create_time() == owner['started'] and process.is_running():
                count += owner['streams']
        except psutil.NoSuchProcess:
            pass
    return count


def try_lock(stream):
    if os.name == 'nt':
        import msvcrt
        stream.seek(0)
        try:
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                return False
            raise
    else:
        import fcntl
        try:
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
    return True


@contextmanager
def slot(directory=STATE, limit=LOCAL_LIMIT, legacy=(), delay=2):
    # A file descriptor holds one slot for this request, including across independent Python processes.
    # Closing it (also on process exit) releases the OS lock. Earlier jobs only give back reservations.
    directory.mkdir(parents=True, exist_ok=True)
    while True:
        for index in range(reserved(reservations(directory, legacy)), limit):
            with (directory / f'stream-{index}.lock').open('a+b') as stream:
                if try_lock(stream):
                    yield
                    return
        time.sleep(delay)


def failure_code(error):
    if isinstance(error, subprocess.TimeoutExpired):
        return 'TIMEOUT'
    match = re.fullmatch(r'Free DSH inference failed: ([A-Z_]+)(?: \(([^\r\n]*)\))?', str(error).strip(), re.I)
    if not match:
        return None
    code = match[1].upper()
    hint = (match[2] or '').lower()
    if code == 'PI_AI_ERROR':
        if hint in ('reasoning_content','context length'):
            return None
        return {'rate limit':'RATE_LIMIT', 'timeout':'TIMEOUT', 'overload':'OVERLOADED'}.get(hint,code)
    return code if code in TRANSIENT | {'EMPTY_RESPONSE'} else None


def dispatch(payload, label, *, legacy=()):
    """New studies may retry an explicitly diagnosed, undelivered provider request at most three times."""
    from free_inference import _attempt
    for wait in (3, 9, 27, None):
        try:
            with slot(legacy=legacy):
                return _attempt(payload, label)
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            if wait is None or failure_code(error) not in TRANSIENT:
                raise
            time.sleep(wait)
