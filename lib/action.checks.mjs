import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const action = (name) => readFile(new URL(`../${name}/action.yml`, import.meta.url), "utf8");
const review = await action("review");
const renew = await action("renew");
const checks = await action("checks");
const calibrateAction = await action("calibrate");
const prepare = await action("prepare");
const ci = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const script = (name) => readFile(new URL(`./${name}`, import.meta.url), "utf8");
const installer = await script("install-pr-agent.sh");
const downloader = await script("download-pr-agent.sh");
const keyer = await script("pr-agent-cache-key.sh");
const runFiles = {
  review,
  renew,
  calibrate: calibrateAction,
  prepare,
  checks,
  ci,
  installer,
  downloader,
  keyer,
};
// Each step of an action or workflow, without comments: from one "- name:" or
// "- uses:" to the next.
const steps = (text) => text.replace(/^ *#.*\n/gm, "").split(/\n(?= +- (?:name|uses|run):)/);
// Every Python command line: python, python3 or a virtualenv's bin/python.
const pythonCalls = (text) =>
  [...text.matchAll(/(?:\bpython3?|\/bin\/python"?)[ \t]+(\S+)[^\n]*/g)].map((m) => ({
    line: m[0],
    flag: m[1],
  }));

test("review authorizes before any checkout and checks out only trusted config", () => {
  assert.ok(review.indexOf("authorize.mjs") < review.indexOf("actions/checkout"));
  assert.match(review, /ref: \$\{\{ github.sha \}\}/);
  assert.ok(!/pull_request.head|head_ref|typesafe/i.test(review));
  // The released package runs natively: no Docker action, image or command.
  assert.ok(!/docker|The-PR-Agent\/pr-agent@/i.test(review));
  assert.match(
    review,
    /bash "\$GITHUB_ACTION_PATH\/\.\.\/lib\/install-pr-agent\.sh" "\$PR_AGENT_VENV"/,
  );
  assert.match(review, /python" -I -m pr_agent\.servers\.github_action_runner/);
  assert.match(review, /CONFIG__OUTPUT_RUN_DETAILS: 'true'/);
  // Comment text is never interpolated into scripts.
  assert.ok(!/\$\{\{[^}]*comment/.test(review));
});
test("review runs the selected reviewer's input, output and reasoning profile", () => {
  for (const [key, output] of [
    ["CONFIG__CUSTOM_MODEL_MAX_TOKENS", "input_tokens"],
    ["CONFIG__MAX_MODEL_TOKENS", "input_tokens"],
    ["OPENROUTER__MAX_TOKENS", "output_tokens"],
    ["CONFIG__MAX_OUTPUT_TOKENS", "output_tokens"],
    ["OPENROUTER__REASONING_EFFORT", "reasoning_effort"],
    ["OPENROUTER__REASONING_MAX_TOKENS", "reasoning_tokens"],
    ["CONFIG__MODEL", "model"],
  ])
    assert.match(
      review,
      new RegExp(`${key}: \\$\\{\\{ steps\\.select\\.outputs\\.${output} \\}\\}`),
    );
});
test("review keeps every PR-Agent hardening control", () => {
  for (const line of [
    "CONFIG__FALLBACK_MODELS: '[]'",
    "CONFIG__USE_GLOBAL_SETTINGS_FILE: 'false'",
    "CONFIG__ENABLE_PER_DIRECTORY_SETTINGS: 'false'",
    "CONFIG__ENABLE_AUTO_APPROVAL: 'false'",
    "CONFIG__PROPAGATE_TOOL_ERRORS: 'true'",
    "CONFIG__NUM_RETRIES: '0'",
    "CONFIG__RETRY_SAME_MODEL_ON_TIMEOUT: 'false'",
    "GITHUB_ACTION_CONFIG.AUTO_REVIEW: 'false'",
    "GITHUB_ACTION_CONFIG.AUTO_DESCRIBE: 'false'",
    "GITHUB_ACTION_CONFIG.AUTO_IMPROVE: 'false'",
    "GITHUB_ACTION_CONFIG.HANDLE_PUSH_TRIGGER: 'false'",
    "GITHUB_ACTION_CONFIG.REVIEW_COMMANDS: '[]'",
    "MODEL_ROUTING__ENABLE: 'false'",
  ])
    assert.ok(review.includes(line), line);
});
test("renewal is default-branch only, trusted, and keeps the claim before spend", () => {
  const guard = renew.indexOf("authorizeRenewal");
  assert.ok(guard > 0 && guard < renew.indexOf("actions/checkout"));
  assert.ok(renew.indexOf("default_branch") < guard);
  assert.ok(renew.indexOf("beginRenewal") < renew.indexOf("renewPolicy"));
  assert.match(renew, /ref: \$\{\{ github.sha \}\}/);
  assert.match(renew, /--ignore-scripts/);
  assert.ok(!/pull_request.head|head_ref/.test(renew));
});
test("renew and calibrate install the same released PR-Agent, never a container", () => {
  for (const action of [renew, calibrateAction]) {
    assert.ok(!/docker|pragent\//i.test(action));
    assert.match(
      action,
      /bash "\$GITHUB_ACTION_PATH\/\.\.\/lib\/install-pr-agent\.sh" "\$PR_AGENT_VENV"/,
    );
    assert.match(action, /PR_AGENT_VENV: \$\{\{ runner\.temp \}\}\/pr-agent-venv/);
  }
});
test("the installer takes upstream's own lock for the pinned release, with hashes", () => {
  assert.match(
    installer,
    /raw\.githubusercontent\.com\/The-PR-Agent\/pr-agent\/refs\/tags\/v\$version\/\$file/,
  );
  assert.match(installer, /\["tool"\]\["uv"\]\["required-version"\]/);
  assert.match(
    installer,
    /export --no-config --project "\$lock" --frozen --no-dev --no-emit-project/,
  );
  assert.match(installer, /pip install [^\n]*--require-hashes -r "\$lock\/requirements\.txt"/);
  assert.match(installer, /pip install [^\n]*--no-deps "pr-agent==\$version"/);
  assert.match(installer, /pip check/);
  assert.match(installer, /pr-agent-uv-lock\.sha256/);
  // A build always makes fresh virtualenvs. The only reuse is a restored
  // actions/cache entry that holds this release built from upstream's lock.
  assert.equal(installer.match(/-m venv --clear/g)?.length, 2);
  assert.match(installer, /pr-agent-uv-lock\.sha256" 2>\/dev\/null\)" = "\$PR_AGENT_LOCK_SHA"/);
  assert.match(installer, /\[ "\$\{PR_AGENT_CACHE_HIT:-\}" = true \]/);
  assert.match(installer, /m\.version\("pr-agent"\) != sys\.argv\[1\]/);
  // Only lib/pr-agent.env names a version.
  for (const [name, text] of Object.entries(runFiles))
    assert.ok(!/0\.46\.0|1d01f24/.test(text), name);
});
test("every Python runs isolated (-I or -P), so no workspace module is importable", () => {
  for (const [name, text] of Object.entries(runFiles)) {
    const calls = pythonCalls(text);
    // prepare starts Python only through the shared scripts, checked as installer and keyer.
    assert.ok(calls.length > 0 || name === "prepare", name);
    for (const { line, flag } of calls) assert.match(flag, /^-[IP]/, `${name}: ${line}`);
  }
});
test("installs, preflights and the review run from runner.temp, never the workspace", () => {
  // Python's -m, a venv, pip and PR-Agent's config loader (which walks up from
  // the working directory to a .git and reads pyproject.toml) all look at the
  // working directory, and a self-hosted workspace is reused between jobs.
  const touchesCwd =
    /install-pr-agent\.sh|download-pr-agent\.sh|pr-agent-cache-key\.sh|python3?"? -[IP][A-Z]* -[mc] /;
  let count = 0;
  for (const [name, text] of Object.entries({
    review,
    renew,
    calibrate: calibrateAction,
    checks,
    ci,
  }))
    for (const step of steps(text).filter((s) => touchesCwd.test(s))) {
      count++;
      assert.match(
        step,
        /working-directory: \$\{\{ runner\.temp \}\}/,
        `${name}: ${step.split("\n")[0]}`,
      );
    }
  assert.ok(count >= 8, String(count));
  const reviewStep = steps(review).find((s) => s.includes("pr_agent.servers.github_action_runner"));
  assert.match(reviewStep, /working-directory: \$\{\{ runner\.temp \}\}/);
  // Selection reads the installed lock, so the install comes first.
  assert.ok(review.indexOf("install-pr-agent.sh") < review.indexOf("loadReviewer"));
  assert.match(
    steps(review).find((s) => s.includes("loadReviewer")),
    /PR_AGENT_VENV: \$\{\{ runner\.temp \}\}\/pr-agent-venv/,
  );
});
test("PR-time checks receive no secrets", () => {
  assert.ok(!/secrets\.|api-key|API_KEY/i.test(checks));
});
test("calibration checks branch and dispatcher first, and never writes the policy", () => {
  const guard = calibrateAction.indexOf("getCollaboratorPermissionLevel");
  assert.ok(guard > 0 && guard < calibrateAction.indexOf("actions/checkout"));
  assert.ok(
    calibrateAction.indexOf("default_branch") < calibrateAction.indexOf("actions/checkout"),
  );
  assert.match(calibrateAction, /ref: \$\{\{ github.sha \}\}/);
  assert.ok(!/policy\.json|pull_request.head|head_ref/.test(calibrateAction));
  // Dispatch inputs reach scripts only through environment variables.
  const scripts = calibrateAction
    .split("script: |\n")
    .slice(1)
    .map((block) => block.split(/\n(?! {10})/)[0]);
  assert.equal(scripts.length, 3);
  for (const script of scripts) assert.ok(!script.includes("${{"), script);
});
test("authorize-only stops both actions before any checkout, secret or spend", () => {
  for (const action of [review, renew]) {
    const steps = action.split("\n    - name: ").slice(2);
    for (const step of steps)
      assert.match(
        step,
        /inputs\.authorize-only != 'true'|steps\.claim\.outputs\.due == 'true'/,
        step.split("\n")[0],
      );
  }
});

test("the PR-Agent cache key covers the install, upstream's lock and the interpreter", () => {
  assert.match(keyer, /cat "\$here\/pr-agent\.env" "\$here\/install-pr-agent\.sh"/);
  assert.match(keyer, /refs\/tags\/v\$version\/uv\.lock"/);
  assert.match(keyer, /echo "\$lock_sha"/);
  assert.match(keyer, /\$\{RUNNER_ENVIRONMENT:-\} \$\{RUNNER_OS:-\} \$\{RUNNER_ARCH:-\}/);
  // Keys show in logs: nothing secret goes into one.
  assert.ok(!/SECRET|openrouter/i.test(keyer));
  assert.match(keyer, /os\.path\.realpath\(sys\.executable\), sys\.version, platform\.machine\(\)/);
});
test("each action restores, installs, then saves only on a miss, through the repository's cache", () => {
  const pin = "caa296126883cff596d87d8935842f9db880ef25 # v5.1.0";
  for (const [name, text] of Object.entries({
    review,
    renew,
    calibrate: calibrateAction,
    prepare,
  })) {
    const order = [
      'pr-agent-cache-key.sh"',
      `actions/cache/restore@${pin}`,
      'install-pr-agent.sh" "$PR_AGENT_VENV"',
      `actions/cache/save@${pin}`,
    ].map((s) => text.indexOf(s));
    assert.ok(
      order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])),
      name,
    );
    assert.ok(!/PR_AGENT_CACHE_SECRET/.test(text), name);
    assert.match(
      text,
      /PR_AGENT_LOCK_SHA: \$\{\{ steps\.pr-agent-key\.outputs\.lock_sha \}\}/,
      name,
    );
    assert.match(
      text,
      /PR_AGENT_CACHE_HIT: \$\{\{ steps\.pr-agent-cache\.outputs\.cache-hit \}\}/,
      name,
    );
    assert.match(text, /SEGMENT_DOWNLOAD_TIMEOUT_MINS: '2'/, name);
    assert.match(
      steps(text).find((s) => s.includes("actions/cache/save@")),
      /steps\.pr-agent-cache\.outputs\.cache-hit != 'true'/,
      name,
    );
    assert.ok(!/actions\/cache@|restore-keys/.test(text), name);
    // One relative path in the workspace, the same string on every runner.
    for (const kind of ["restore", "save"]) {
      const step = steps(text).find((s) => s.includes(`actions/cache/${kind}@`));
      assert.match(step, /path: \$\{\{ steps\.pr-agent-key\.outputs\.path \}\}/, `${name} ${kind}`);
    }
    // The install moves a restored stage into runner.temp, and stages a fresh install to save.
    assert.match(
      text,
      /PR_AGENT_CACHE_STAGE: \$\{\{ steps\.pr-agent-key\.outputs\.stage \}\}/,
      name,
    );
    assert.match(text, /PR_AGENT_CACHE_SAVE: \$\{\{ steps\.pr-agent-key\.outputs\.save \}\}/, name);
    // The stage never outlives the run, saved or not.
    const all = steps(text);
    const save = all.findIndex((s) => s.includes("actions/cache/save@"));
    assert.match(all[save + 1], /name: Remove the PR-Agent cache stage/, name);
    assert.match(
      all[save + 1],
      /if: always\(\) && .*steps\.pr-agent-key\.outputs\.stage != ''$/m,
      name,
    );
    assert.match(all[save + 1], /rm -rf "\$PR_AGENT_CACHE_STAGE"/, name);
    // issue_comment, pull_request_target and workflow_run runs can only read the cache.
    assert.match(
      steps(text).find((s) => s.includes("actions/cache/save@")),
      /steps\.pr-agent-key\.outputs\.save == 'true'/,
      name,
    );
    assert.ok(!/runner\.temp \}\}\/pr-agent-venv\n\s+key:/.test(text), name);
  }
  // CI installs fresh every time, then a second job proves the restore.
  const [install, restore] = ci.split("native-pr-agent-restore:");
  assert.ok(
    !install.includes("actions/cache/restore@") && install.includes(`actions/cache/save@${pin}`),
  );
  assert.match(restore, /fail-on-cache-miss: true/);
  assert.match(restore, /runs from another directory/);
  assert.match(restore, /restored from the repository's cache/);
});

test("the cache is staged under one workspace path, emptied before any restore", () => {
  assert.match(keyer, /cache_path="\.pr-agent-cache"/);
  assert.ok(!/cache_path="[^"]*\.\./.test(keyer), "actions/cache refuses a path with ..");
  assert.match(
    keyer,
    /stage="\$\{GITHUB_WORKSPACE:\?GITHUB_WORKSPACE is not set\}\/\$cache_path"\nrm -rf "\$stage"/,
  );
  assert.match(
    keyer,
    /push \| schedule \| workflow_dispatch \| repository_dispatch\) save=true ;;/,
  );
  for (const out of ["key", "lock_sha", "path", "stage", "save"]) {
    assert.match(keyer, new RegExp(`echo "${out}=`), out);
  }
  // A hit is moved out of the workspace before anything runs; only a fresh install is staged to save.
  assert.match(
    installer,
    /\[ "\$\{PR_AGENT_CACHE_HIT:-\}" = true \] && \[ -n "\$stage" \] && \[ -d "\$stage" \]; then\n {2}rm -rf "\$venv"\n {2}mv "\$stage" "\$venv"/,
  );
  assert.ok(
    installer.indexOf('mv "$stage" "$venv"') <
      installer.indexOf("restored from the repository's cache"),
  );
  assert.match(
    installer,
    /if \[ "\$\{PR_AGENT_CACHE_SAVE:-\}" = true \] && \[ -n "\$stage" \]; then\n {2}rm -rf "\$stage"\n {2}cp -a "\$venv" "\$stage"\nfi\n$/,
  );
});

test("prepare fills the cache with no secret, no input and no checkout", () => {
  assert.ok(!/^inputs:/m.test(prepare));
  assert.ok(
    !/secret|token|openrouter|typesafe|actions\/checkout|docker/i.test(
      prepare.replace(/^ *#.*\n/gm, "").replace(/^description:[\s\S]*?\nruns:/m, "runs:"),
    ),
  );
});
