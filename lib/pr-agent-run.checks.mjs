import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluateReview } from "./evaluate.mjs";
import { SelectionError } from "./model-catalog.mjs";
import { EVAL_RUNTIME, PR_AGENT_VERSION, PYTHON_VERSION, runPrAgent } from "./pr-agent-run.mjs";

const spawnNode = (args, options) => spawnSync(process.execPath, args, options);

test("the runtime is the released PR-Agent 0.46.0 from PyPI", () => {
  assert.equal(PR_AGENT_VERSION, "0.46.0");
  assert.equal(PYTHON_VERSION, "3.14");
  assert.equal(EVAL_RUNTIME, "pypi:pr-agent==0.46.0:python-3.14");
});

test("the venv's interpreter runs with the deadline killing it, and no Docker", () => {
  const calls = [];
  const result = runPrAgent(["observer.py"], {
    venv: "/opt/venv",
    env: { A: "1" },
    cwd: "/case",
    spawn: (...args) => {
      calls.push(args);
      return { status: null, signal: "SIGKILL", error: { code: "ETIMEDOUT" } };
    },
  });
  assert.equal(result.error.code, "ETIMEDOUT");
  assert.equal(calls.length, 1);
  const [command, args, options] = calls[0];
  assert.equal(command, "/opt/venv/bin/python");
  assert.deepEqual(args, ["observer.py"]);
  assert.equal(options.killSignal, "SIGKILL");
  assert.equal(options.timeout, 180000);
  assert.equal(options.cwd, "/case");
  assert.deepEqual(options.env, { A: "1" });
  assert.throws(() => runPrAgent([], { venv: "relative" }), /PR_AGENT_VENV/);
});

test("a real deadline kills the process", () => {
  const started = Date.now();
  const result = runPrAgent(["-e", "setInterval(() => {}, 1000)"], {
    venv: "/unused",
    timeout: 500,
    spawn: (_python, args, options) => spawnNode(args, options),
  });
  assert.equal(result.error?.code, "ETIMEDOUT");
  assert.equal(result.signal, "SIGKILL");
  assert.ok(Date.now() - started < 5000);
});

test("evaluateReview runs the observer in the venv with only its own variables", async () => {
  const saved = { ...process.env };
  const temp = await mkdtemp(join(tmpdir(), "pr-review-eval-"));
  Object.assign(process.env, {
    RUNNER_TEMP: temp,
    PR_AGENT_VENV: "/opt/venv",
    OPENROUTER_API_KEY: "test-placeholder",
    GITHUB_TOKEN: "must-not-forward",
    TYPESAFE_API_KEY: "must-not-forward",
    LD_LIBRARY_PATH: "/opt/python/lib",
  });
  try {
    const calls = [];
    const output = await evaluateReview(
      { id: "vendor/model", reasoning_supported: true, temperature_supported: false },
      { id: "case-1", diff: "diff --git a/x b/x\n" },
      "run-1-0-0",
      {
        run: (args, options) => {
          calls.push({ args, options });
          return { status: 1, signal: null };
        },
      },
    );
    const directory = join(temp, "pr-review-evaluation-v2", "run-1-0-0");
    const [{ args, options }] = calls;
    assert.match(args[0], /lib\/observe_review\.py$/);
    assert.deepEqual(args.slice(1), [
      "--diff-file",
      join(directory, "case.diff"),
      "--json-output",
      join(directory, "review.json"),
      "review",
    ]);
    assert.equal(options.cwd, directory);
    assert.equal(options.timeout, 240000);
    assert.equal(await readFile(join(directory, "case.diff"), "utf8"), "diff --git a/x b/x\n");
    assert.equal(options.env.OPENROUTER_API_KEY, "test-placeholder");
    assert.equal(options.env.LD_LIBRARY_PATH, "/opt/python/lib");
    for (const key of ["GITHUB_TOKEN", "TYPESAFE_API_KEY", "RUNNER_TEMP", "PR_AGENT_VENV"])
      assert.equal(options.env[key], undefined, key);
    assert.equal(options.env.PR_REVIEW_DIAGNOSTICS_PATH, join(directory, "diagnostics.json"));
    assert.equal(options.env.CONFIG__MODEL, "openrouter/vendor/model");
    assert.equal(options.env.CONFIG__NUM_RETRIES, "0");
    assert.equal(output.execution, "missing_diagnostics");
    delete process.env.PR_AGENT_VENV;
    await assert.rejects(
      evaluateReview({ id: "m" }, { id: "c", diff: "" }, "x"),
      (error) => error instanceof SelectionError && /native PR-Agent install/.test(error.message),
    );
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(temp, { recursive: true, force: true });
  }
});
