#!/usr/bin/env bash
# Write the actions/cache key for the PR-Agent virtualenv, and the sha256 of
# upstream's uv.lock it must hold, to $GITHUB_OUTPUT (key=, lock_sha=).
# The key covers install-pr-agent.sh, pr-agent.env, upstream's uv.lock at the
# release tag (fetched now, so a moved tag never reuses an old install) and the
# exact interpreter, machine and runner kind (hosted or self-hosted), so any
# change installs afresh. It also mixes in a hash of PR_AGENT_CACHE_SECRET (the
# caller's OpenRouter key): only jobs that hold that secret can compute the key,
# so code that runs in some other default-branch job cannot fill an entry
# before a trusted job does. The secret itself is never printed.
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
    printf '%s' "${PR_AGENT_CACHE_SECRET:-}" | sha256sum
    python -I -c 'import os, platform, sys; print(os.path.realpath(sys.executable), sys.version, platform.machine())'
  } | sha256sum | cut -c1-24
)"
{
  echo "key=pr-agent-$version-$digest"
  echo "lock_sha=$lock_sha"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"
