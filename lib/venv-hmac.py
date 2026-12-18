"""Sign or check an installed PR-Agent virtualenv with the caller's secret.

usage: python -I venv-hmac.py sign|check <venv>

The HMAC-SHA256, keyed with PR_AGENT_CACHE_SECRET from the environment (never
an argument), covers every path under <venv>: its type, permission bits,
symlink target and, for a file, a sha256 of its contents. Only a job holding
the secret can make a virtualenv that `check` accepts, so a cache entry that
anything else wrote is rebuilt rather than run. Runs on setup-python's
interpreter and never imports from <venv>.
"""

import hashlib
import hmac
import os
import stat
import sys

SIGNATURE = "pr-agent-tree.hmac"


def digest(venv: str, secret: bytes) -> str:
    mac = hmac.new(secret, digestmod="sha256")
    entries = []
    for dirpath, dirnames, filenames in os.walk(venv, followlinks=False):
        dirnames.sort()
        for name in sorted(dirnames + filenames):
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, venv)
            if rel == SIGNATURE:
                continue
            entries.append((rel, path))
    for rel, path in sorted(entries):
        info = os.lstat(path)
        mode = stat.S_IMODE(info.st_mode)
        if stat.S_ISLNK(info.st_mode):
            record = f"L {rel} {os.readlink(path)}"
        elif stat.S_ISDIR(info.st_mode):
            record = f"D {rel} {mode:o}"
        elif stat.S_ISREG(info.st_mode):
            content = hashlib.sha256()
            with open(path, "rb") as handle:
                for block in iter(lambda: handle.read(1 << 20), b""):
                    content.update(block)
            record = f"F {rel} {mode:o} {content.hexdigest()}"
        else:
            record = f"O {rel} {info.st_mode:o}"
        mac.update(record.encode("utf-8", "surrogateescape") + b"\n")
    return mac.hexdigest()


def main() -> int:
    action, venv = sys.argv[1], sys.argv[2]
    secret = os.environ.get("PR_AGENT_CACHE_SECRET", "").encode()
    if not secret:
        return 2
    signature = os.path.join(venv, SIGNATURE)
    if action == "sign":
        with open(signature, "w") as handle:
            handle.write(digest(venv, secret))
        return 0
    try:
        with open(signature) as handle:
            expected = handle.read().strip()
    except OSError:
        return 1
    return 0 if hmac.compare_digest(expected, digest(venv, secret)) else 1


if __name__ == "__main__":
    sys.exit(main())
