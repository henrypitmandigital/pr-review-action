#!/usr/bin/env bash
# Install the released PR-Agent (lib/pr-agent.env) into <venv> with exactly the
# dependencies upstream locks for that release: its own uv.lock at the release
# tag, exported by the uv version that release requires, installed with
# hashes. Nothing here changes from one PR-Agent release to the next.
#
# The actions restore <venv> first from the repository's own actions/cache
# entry, keyed by lib/pr-agent-cache-key.sh on this script, pr-agent.env,
# upstream's uv.lock, the exact interpreter and the runner kind. Cache keys are
# visible in logs, so anyone who can write the repository's default-branch
# cache could fill an evicted entry. A restored <venv> is therefore kept only
# when, in this order:
#   - actions/cache reported an exact, complete hit (PR_AGENT_CACHE_HIT=true);
#   - lib/venv-hmac.py, keyed with the caller's OpenRouter key
#     (PR_AGENT_CACHE_SECRET), accepts every file in it, before anything in it
#     runs, so only a job holding that secret can have made it;
#   - it holds this release built from the lock the key named (PR_AGENT_LOCK_SHA).
# Anything else is rebuilt from scratch. With no secret nothing is signed or reused.
# Run from runner.temp, never a workspace; every Python runs isolated (-I).
# Usage: install-pr-agent.sh <venv>   (uses `python` from actions/setup-python)
set -euo pipefail
venv="${1:?usage: install-pr-agent.sh <venv>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
version="$(sed -n 's/^pr_agent_version=//p' "$here/pr-agent.env")"

if [ "${PR_AGENT_CACHE_HIT:-}" = true ] && [ -n "${PR_AGENT_LOCK_SHA:-}" ] &&
  [ -n "${PR_AGENT_CACHE_SECRET:-}" ] &&
  python -I -B "$here/venv-hmac.py" check "$venv" &&
  [ "$(cat "$venv/pr-agent-uv-lock.sha256" 2>/dev/null)" = "$PR_AGENT_LOCK_SHA" ] &&
  "$venv/bin/python" -I -B -c 'import sys, importlib.metadata as m; sys.exit(m.version("pr-agent") != sys.argv[1])' "$version" 2>/dev/null; then
  echo "pr-agent $version restored from the repository's cache (uv.lock sha256 $PR_AGENT_LOCK_SHA, signature checked)"
  exit 0
fi

lock="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pr-agent-lock.XXXXXX")"
trap 'rm -rf "$lock"' EXIT

# Upstream's lock and project file at the release tag.
for file in pyproject.toml uv.lock; do
  curl -fsSL --retry 3 --connect-timeout 10 --max-time 120 -o "$lock/$file" \
    "https://raw.githubusercontent.com/The-PR-Agent/pr-agent/refs/tags/v$version/$file"
done
uv_spec="$(python -I -c 'import sys, tomllib; print(tomllib.load(open(sys.argv[1], "rb"))["tool"]["uv"]["required-version"])' "$lock/pyproject.toml")"
python -I -m venv --clear "$lock/uv"
"$lock/uv/bin/python" -I -m pip install --disable-pip-version-check --quiet "uv$uv_spec"
"$lock/uv/bin/uv" export --no-config --project "$lock" --frozen --no-dev --no-emit-project \
  --format requirements-txt --quiet -o "$lock/requirements.txt"

rm -rf "$venv"
python -I -m venv --clear "$venv"
"$venv/bin/python" -I -m pip install --disable-pip-version-check --quiet --require-hashes -r "$lock/requirements.txt"
"$venv/bin/python" -I -m pip install --disable-pip-version-check --quiet --no-deps "pr-agent==$version"
"$venv/bin/python" -I -m pip check --disable-pip-version-check
# Evidence keys name the exact lock installed (lib/pr-agent-run.mjs).
sha256sum "$lock/uv.lock" | cut -d' ' -f1 >"$venv/pr-agent-uv-lock.sha256"
echo "pr-agent $version installed with upstream's uv.lock (sha256 $(cat "$venv/pr-agent-uv-lock.sha256"))"
# Sign it for later restores, only when it holds the lock its cache key named.
# Nothing may run from <venv> between this and the cache save (or use -B).
if [ -z "${PR_AGENT_CACHE_SECRET:-}" ]; then
  echo "No cache secret: this install is not signed and will not be reused."
elif [ -n "${PR_AGENT_LOCK_SHA:-}" ] && [ "$(cat "$venv/pr-agent-uv-lock.sha256")" != "$PR_AGENT_LOCK_SHA" ]; then
  echo "::warning::upstream's uv.lock for v$version changed during this run; this install is not signed and will not be reused"
else
  python -I -B "$here/venv-hmac.py" sign "$venv"
fi
