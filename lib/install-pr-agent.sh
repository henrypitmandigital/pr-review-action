#!/usr/bin/env bash
# Install the released PR-Agent (lib/pr-agent.env) into <venv> with exactly the
# dependencies upstream locks for that release: its own uv.lock at the release
# tag, exported by the uv version that release requires, installed with
# hashes. Nothing here changes from one PR-Agent release to the next.
#
# The actions first restore the repository's own actions/cache entry into a
# stage, which this script moves to <venv>; the entry is keyed by
# lib/pr-agent-cache-key.sh on this script, pr-agent.env, upstream's uv.lock
# and the exact interpreter. A restored <venv> is kept only
# when it holds this release built from that lock (PR_AGENT_LOCK_SHA, from the
# key script) and actions/cache reported an exact, complete hit
# (PR_AGENT_CACHE_HIT=true); anything else is rebuilt from scratch.
# actions/cache restores into a stage in the workspace (PR_AGENT_CACHE_STAGE,
# from the key script); on a hit it is moved to <venv> first and run only from
# there. With PR_AGENT_CACHE_SAVE=true a fresh install is copied to the stage
# for actions/cache to save.
# Run from runner.temp, never a workspace; every Python runs isolated (-I).
# Usage: install-pr-agent.sh <venv>   (uses `python` from actions/setup-python)
set -euo pipefail
venv="${1:?usage: install-pr-agent.sh <venv>}"
version="$(sed -n 's/^pr_agent_version=//p' "$(dirname "${BASH_SOURCE[0]}")/pr-agent.env")"

stage="${PR_AGENT_CACHE_STAGE:-}"
if [ "${PR_AGENT_CACHE_HIT:-}" = true ] && [ -n "$stage" ] && [ -d "$stage" ]; then
  rm -rf "$venv"
  mv "$stage" "$venv"
fi

if [ "${PR_AGENT_CACHE_HIT:-}" = true ] && [ -n "${PR_AGENT_LOCK_SHA:-}" ] &&
  [ "$(cat "$venv/pr-agent-uv-lock.sha256" 2>/dev/null)" = "$PR_AGENT_LOCK_SHA" ] &&
  "$venv/bin/python" -I -c 'import sys, importlib.metadata as m; sys.exit(m.version("pr-agent") != sys.argv[1])' "$version" 2>/dev/null; then
  echo "pr-agent $version restored from the repository's cache (uv.lock sha256 $PR_AGENT_LOCK_SHA)"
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
# If upstream's lock changed since the key script fetched it, this install is
# still sound, but its entry will not match its key's lock, so the next
# restore of it is rebuilt rather than reused.
if [ -n "${PR_AGENT_LOCK_SHA:-}" ] && [ "$(cat "$venv/pr-agent-uv-lock.sha256")" != "$PR_AGENT_LOCK_SHA" ]; then
  echo "::warning::upstream's uv.lock for v$version changed during this run; its cache entry will not be reused"
fi
echo "pr-agent $version installed with upstream's uv.lock (sha256 $(cat "$venv/pr-agent-uv-lock.sha256"))"
if [ "${PR_AGENT_CACHE_SAVE:-}" = true ] && [ -n "$stage" ]; then
  rm -rf "$stage"
  cp -a "$venv" "$stage"
fi
