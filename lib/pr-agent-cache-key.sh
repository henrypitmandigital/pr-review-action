#!/usr/bin/env bash
# Write the actions/cache key for the PR-Agent virtualenv, the sha256 of
# upstream's uv.lock it must hold, the path to cache it under and whether this
# runner can use that path, to $GITHUB_OUTPUT (key=, lock_sha=, path=,
# cacheable=).
# The key covers install-pr-agent.sh, pr-agent.env, upstream's uv.lock at the
# release tag (fetched now, so a moved tag never reuses an old install) and the
# exact interpreter, machine and runner kind (hosted or self-hosted), so any
# change installs afresh.
# actions/cache keeps the path as written in each entry's version and stores
# files relative to the workspace, so the one relative path below names
# runner.temp/pr-agent-venv on every runner whose workspace is
# <work>/<repo>/<repo> and runner.temp <work>/_temp: GitHub-hosted runners and
# each self-hosted pool alike, though their runner.temp differ. An entry saved
# on one pool then restores on another, and the virtualenv still runs there,
# since PR-Agent is only ever started as `<venv>/bin/python -I -m`. Where the
# layout differs, nothing is restored or saved and the install runs as before.
# Run from runner.temp after actions/setup-python; Python runs isolated (-I).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
version="$(sed -n 's/^pr_agent_version=//p' "$here/pr-agent.env")"
lock_sha="$(curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 \
  "https://raw.githubusercontent.com/The-PR-Agent/pr-agent/refs/tags/v$version/uv.lock" | sha256sum | cut -d' ' -f1)"
digest="$(
  {
    cat "$here/pr-agent.env" "$here/install-pr-agent.sh"
    echo "$lock_sha"
    echo "${RUNNER_ENVIRONMENT:-} ${RUNNER_OS:-} ${RUNNER_ARCH:-} ${ImageOS:-}"
    python -I -c 'import os, platform, sys; print(os.path.realpath(sys.executable), sys.version, platform.machine())'
  } | sha256sum | cut -c1-24
)"
cache_path="../../_temp/pr-agent-venv"
cacheable=false
if [ -n "${GITHUB_WORKSPACE:-}" ] && [ -n "${RUNNER_TEMP:-}" ] &&
  [ "$(realpath -m "$GITHUB_WORKSPACE/${cache_path%/*}")" = "$(realpath -m "$RUNNER_TEMP")" ]; then
  cacheable=true
  # actions/cache extracts relative to the workspace, which a job with no
  # checkout may not have created yet.
  mkdir -p "$GITHUB_WORKSPACE"
fi
{
  echo "key=pr-agent-$version-$digest"
  echo "lock_sha=$lock_sha"
  echo "path=$cache_path"
  echo "cacheable=$cacheable"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"
