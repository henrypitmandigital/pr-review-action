import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const installer = new URL("./install-pr-agent.sh", import.meta.url).pathname;
const version = (
  await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("./pr-agent.env", import.meta.url), "utf8"),
  )
).match(/^pr_agent_version=(.+)$/m)[1];

// A stand-in for a restored virtualenv: bin/python answers the version check
// with the exit code given, and the lock file holds the sha given.
async function restoredVenv(lockSha, pythonExit) {
  const dir = await mkdtemp(join(tmpdir(), "pr-agent-restored-"));
  const venv = join(dir, "venv");
  await mkdir(join(venv, "bin"), { recursive: true });
  await writeFile(join(venv, "bin", "python"), `#!/bin/sh\nexit ${pythonExit}\n`);
  await chmod(join(venv, "bin", "python"), 0o755);
  await writeFile(join(venv, "pr-agent-uv-lock.sha256"), `${lockSha}\n`);
  // Any build attempt fails at once: curl is a stub that exits 7.
  await mkdir(join(dir, "stub"));
  await writeFile(join(dir, "stub", "curl"), "#!/bin/sh\nexit 7\n");
  await chmod(join(dir, "stub", "curl"), 0o755);
  return { dir, venv };
}
const run = (dir, venv, lockSha, hit = "true") =>
  spawnSync("bash", [installer, venv], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      PR_AGENT_LOCK_SHA: lockSha,
      PR_AGENT_CACHE_HIT: hit,
    },
  });

test("a restored virtualenv holding this release from the expected lock is reused", async () => {
  const { dir, venv } = await restoredVenv("abc123", 0);
  const out = run(dir, venv, "abc123");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`pr-agent ${version} restored from the repository's cache`));
  await rm(dir, { recursive: true });
});
for (const [why, sha, expected, exit, hit] of [
  ["built from another lock", "abc123", "def456", 0, "true"],
  ["holding another release", "abc123", "abc123", 1, "true"],
  ["with no expected lock", "abc123", "", 0, "true"],
  ["from a partial or missed restore", "abc123", "abc123", 0, "false"],
])
  test(`a restored virtualenv ${why} is rebuilt, never reused`, async () => {
    const { dir, venv } = await restoredVenv(sha, exit);
    const out = run(dir, venv, expected, hit);
    assert.doesNotMatch(out.stdout, /restored from the repository's cache/);
    assert.notEqual(out.status, 0); // the stub curl stops the rebuild
    await rm(dir, { recursive: true });
  });
