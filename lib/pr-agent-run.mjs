// The released PR-Agent, installed natively: `pip install pr-agent==<version>`
// into a virtualenv (PR_AGENT_VENV) by each action. No container.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const pins = Object.fromEntries(
  readFileSync(new URL("./pr-agent.env", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => /^[a-z_]+=/.test(line))
    .map((line) => line.split("=", 2).map((part) => part.trim())),
);
if (
  !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(pins.pr_agent_version ?? "") ||
  !/^3\.[0-9]+$/.test(pins.python_version ?? "")
)
  throw new Error("Invalid lib/pr-agent.env.");
export const PR_AGENT_VERSION = pins.pr_agent_version;
export const PYTHON_VERSION = pins.python_version;
// Evidence keys name the runtime a review was evaluated on.
export const EVAL_RUNTIME = `pypi:pr-agent==${PR_AGENT_VERSION}:python-${PYTHON_VERSION}`;

export function venvPython(venv = process.env.PR_AGENT_VENV) {
  if (!venv || !isAbsolute(venv)) throw new Error("PR_AGENT_VENV is not set.");
  return join(venv, "bin", "python");
}

// Kill PR-Agent at the deadline, as the former `docker run` wrapper did.
export function runPrAgent(args, { env, cwd, timeout = 180000, venv, spawn = spawnSync } = {}) {
  return spawn(venvPython(venv), args, {
    env,
    cwd,
    timeout,
    killSignal: "SIGKILL",
    maxBuffer: 2000000,
    encoding: "utf8",
  });
}
