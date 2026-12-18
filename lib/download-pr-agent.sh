#!/usr/bin/env bash
# Download the released PR-Agent wheel (lib/pr-agent.env) and unpack it into
# <dir>/src, for lib/compatibility.py to read. Nothing in it is imported or run.
# Run from runner.temp, never a workspace; Python runs isolated (-I).
# Usage: download-pr-agent.sh <dir>
set -euo pipefail
dir="${1:?usage: download-pr-agent.sh <dir>}"
version="$(sed -n 's/^pr_agent_version=//p' "$(dirname "${BASH_SOURCE[0]}")/pr-agent.env")"
rm -rf "$dir" && mkdir -p "$dir/dist"
python3 -I -m pip download --disable-pip-version-check --quiet --no-deps --only-binary=:all: \
  --dest "$dir/dist" "pr-agent==$version"
python3 -I -m zipfile -e "$dir/dist/pr_agent-$version-py3-none-any.whl" "$dir/src"
echo "pr-agent $version wheel unpacked in $dir/src"
