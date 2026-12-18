#!/usr/bin/env bash
# Write the actions/cache key for the PR-Agent virtualenv, the sha256 of
# upstream's uv.lock it must hold, where actions/cache keeps it and whether this
# run may save it, to $GITHUB_OUTPUT (key=, lock_sha=, path=, stage=, save=).
# The key covers install-pr-agent.sh, pr-agent.env, upstream's uv.lock at the
# release tag (fetched now, so a moved tag never reuses an old install) and the
# exact interpreter, machine and runner kind (hosted or self-hosted), so any
# change installs afresh.
# actions/cache keeps the path as written in each entry's version, refuses a
# path with "..", and stores files relative to the workspace. So the entry is
# staged in the workspace under one fixed relative path (path=, stage= is that
# directory), and install-pr-agent.sh moves a restored virtualenv into
# runner.temp before it runs: an entry saved on one runner restores on every
# runner of the same kind, whatever its directories, and still runs there,
# since PR-Agent is only ever started as `<venv>/bin/python -I -m`. The stage
# is emptied here, before any restore, so nothing an earlier job left in a
# self-hosted workspace is taken for the cache.
# save= is true only on events GitHub lets write the default branch's cache;
# issue_comment, pull_request_target and workflow_run runs only read it.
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
cache_path=".pr-agent-cache"
stage="${GITHUB_WORKSPACE:?GITHUB_WORKSPACE is not set}/$cache_path"
rm -rf "$stage"
# actions/cache extracts into the workspace, which a job with no checkout may
# not have created yet.
mkdir -p "$GITHUB_WORKSPACE"
case "${GITHUB_EVENT_NAME:-}" in
  push | schedule | workflow_dispatch | repository_dispatch) save=true ;;
  *) save=false ;;
esac
{
  echo "key=pr-agent-$version-$digest"
  echo "lock_sha=$lock_sha"
  echo "path=$cache_path"
  echo "stage=$stage"
  echo "save=$save"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"
