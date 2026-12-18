#!/usr/bin/env bash
# Install the released PR-Agent (lib/pr-agent.env) into <venv> with exactly the
# dependencies upstream locks for that release: its own uv.lock at the release
# tag, exported by the uv version that release requires, installed with
# hashes. Nothing here changes from one PR-Agent release to the next.
#
# A finished install is kept once per runner in its tool cache
# ($RUNNER_TOOL_CACHE/pr-agent/<version>-<key>), the cache that also holds
# the interpreter from setup-python, and <venv> becomes a link to it, so later
# jobs reuse it instead of installing again. The key covers this script,
# pr-agent.env, the exact interpreter and the machine: any change installs
# afresh. Without a tool cache or flock it installs into <venv> directly.
# Run from runner.temp, never a workspace; every Python runs isolated (-I).
# Usage: install-pr-agent.sh <venv>   (uses `python` from actions/setup-python)
set -euo pipefail
venv="${1:?usage: install-pr-agent.sh <venv>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
version="$(sed -n 's/^pr_agent_version=//p' "$here/pr-agent.env")"

build() {
  local target="$1" lock uv_spec
  lock="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pr-agent-lock.XXXXXX")"
  # Upstream's lock and project file at the release tag.
  for file in pyproject.toml uv.lock; do
    curl -fsSL --retry 3 -o "$lock/$file" \
      "https://raw.githubusercontent.com/The-PR-Agent/pr-agent/refs/tags/v$version/$file"
  done
  uv_spec="$(python -I -c 'import sys, tomllib; print(tomllib.load(open(sys.argv[1], "rb"))["tool"]["uv"]["required-version"])' "$lock/pyproject.toml")"
  python -I -m venv --clear "$lock/uv"
  "$lock/uv/bin/python" -I -m pip install --disable-pip-version-check --quiet "uv$uv_spec"
  "$lock/uv/bin/uv" export --no-config --project "$lock" --frozen --no-dev --no-emit-project \
    --format requirements-txt --quiet -o "$lock/requirements.txt"

  python -I -m venv --clear "$target"
  "$target/bin/python" -I -m pip install --disable-pip-version-check --quiet --require-hashes -r "$lock/requirements.txt"
  "$target/bin/python" -I -m pip install --disable-pip-version-check --quiet --no-deps "pr-agent==$version"
  "$target/bin/python" -I -m pip check --disable-pip-version-check
  # Evidence keys name the exact lock installed (lib/pr-agent-run.mjs).
  sha256sum "$lock/uv.lock" | cut -d' ' -f1 >"$target/pr-agent-uv-lock.sha256"
  rm -rf "$lock"
  echo "pr-agent $version installed with upstream's uv.lock (sha256 $(cat "$target/pr-agent-uv-lock.sha256"))"
}

# A cached install counts only when it finished and still holds this release.
usable() {
  [ -f "$1/.complete" ] && [ -s "$1/pr-agent-uv-lock.sha256" ] &&
    "$1/bin/python" -I -c 'import sys, importlib.metadata as m; sys.exit(m.version("pr-agent") != sys.argv[1])' "$version" 2>/dev/null
}

root="${RUNNER_TOOL_CACHE:-}"
if [ -z "$root" ] || ! command -v flock >/dev/null || ! mkdir -p "$root/pr-agent" 2>/dev/null; then
  rm -rf "$venv"
  build "$venv"
  exit 0
fi

key="$(
  {
    cat "$here/pr-agent.env" "$here/install-pr-agent.sh"
    python -I -c 'import os, platform, sys; print(os.path.realpath(sys.executable), sys.version, platform.machine())'
  } | sha256sum | cut -c1-16
)"
cache="$root/pr-agent/$version-$key"

# One install at a time per key: a concurrent job on the same host waits, then reuses.
exec 9>"$cache.flock"
flock 9
if usable "$cache"; then
  touch "$cache"
  echo "pr-agent $version reused from the runner tool cache (uv.lock sha256 $(cat "$cache/pr-agent-uv-lock.sha256"))"
else
  rm -rf "$cache"
  build "$cache"
  touch "$cache/.complete"
fi
flock -u 9
exec 9>&-

rm -rf "$venv"
ln -s "$cache" "$venv"

# Drop installs no job has used for 14 days.
find "$root/pr-agent" -mindepth 1 -maxdepth 1 -type d -mtime +14 ! -path "$cache" -print0 |
  while IFS= read -r -d '' old; do rm -rf "$old" "$old.flock"; done
