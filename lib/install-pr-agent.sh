#!/usr/bin/env bash
# Install the released PR-Agent (lib/pr-agent.env) into <venv> with exactly the
# dependencies upstream locks for that release: its own uv.lock at the release
# tag, exported by the uv version that release requires, installed with
# hashes. Nothing here changes from one PR-Agent release to the next.
# Run from runner.temp, never a workspace; every Python runs isolated (-I).
# Usage: install-pr-agent.sh <venv>   (uses `python` from actions/setup-python)
set -euo pipefail
venv="${1:?usage: install-pr-agent.sh <venv>}"
version="$(sed -n 's/^pr_agent_version=//p' "$(dirname "${BASH_SOURCE[0]}")/pr-agent.env")"
lock="$venv.lock"
rm -rf "$lock" && mkdir -p "$lock"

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

python -I -m venv --clear "$venv"
"$venv/bin/python" -I -m pip install --disable-pip-version-check --quiet --require-hashes -r "$lock/requirements.txt"
"$venv/bin/python" -I -m pip install --disable-pip-version-check --quiet --no-deps "pr-agent==$version"
"$venv/bin/python" -I -m pip check --disable-pip-version-check
# Evidence keys name the exact lock installed (lib/pr-agent-run.mjs).
sha256sum "$lock/uv.lock" | cut -d' ' -f1 >"$venv/pr-agent-uv-lock.sha256"
echo "pr-agent $version installed with upstream's uv.lock (sha256 $(cat "$venv/pr-agent-uv-lock.sha256"))"
