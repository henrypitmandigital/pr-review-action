import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFileSync, rm, writeFile } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const installer = new URL("./install-pr-agent.sh", import.meta.url).pathname;
const signer = new URL("./venv-hmac.py", import.meta.url).pathname;
const version = readFileSync(new URL("./pr-agent.env", import.meta.url), "utf8").match(
  /^pr_agent_version=(.+)$/m,
)[1];
const python3 = execFileSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
const fs = {
  chmod: promisify(chmod),
  mkdir: promisify(mkdir),
  mkdtemp: promisify(mkdtemp),
  rm: promisify(rm),
  writeFile: promisify(writeFile),
};

// A stand-in for a restored virtualenv: bin/python answers the version check
// with the exit code given, and the lock file holds the sha given. It is
// signed with `signedWith`, if given. Any rebuild fails at once: curl is a
// stub that exits 7.
async function restoredVenv(lockSha, pythonExit, signedWith) {
  const dir = await fs.mkdtemp(join(tmpdir(), "pr-agent-restored-"));
  const venv = join(dir, "venv");
  await fs.mkdir(join(venv, "bin"), { recursive: true });
  await fs.writeFile(join(venv, "bin", "python"), `#!/bin/sh\nexit ${pythonExit}\n`);
  await fs.chmod(join(venv, "bin", "python"), 0o755);
  await fs.writeFile(join(venv, "pr-agent-uv-lock.sha256"), `${lockSha}\n`);
  await fs.mkdir(join(dir, "stub"));
  await fs.writeFile(join(dir, "stub", "curl"), "#!/bin/sh\nexit 7\n");
  await fs.chmod(join(dir, "stub", "curl"), 0o755);
  await fs.writeFile(join(dir, "stub", "python"), `#!/bin/sh\nexec ${python3} "$@"\n`);
  await fs.chmod(join(dir, "stub", "python"), 0o755);
  if (signedWith)
    execFileSync(python3, ["-I", "-B", signer, "sign", venv], {
      env: { PR_AGENT_CACHE_SECRET: signedWith },
    });
  return { dir, venv };
}
const run = (dir, venv, { lockSha = "abc123", hit = "true", secret = "s3cret" } = {}) =>
  spawnSync("bash", [installer, venv], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      PR_AGENT_LOCK_SHA: lockSha,
      PR_AGENT_CACHE_HIT: hit,
      PR_AGENT_CACHE_SECRET: secret,
    },
  });
const reused = /restored from the repository's cache/;

test("a signed, complete restore of this release from the expected lock is reused", async () => {
  const { dir, venv } = await restoredVenv("abc123", 0, "s3cret");
  const out = run(dir, venv);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`pr-agent ${version} restored from the repository's cache`));
  await fs.rm(dir, { recursive: true });
});
for (const [why, signedWith, lockSha, exit, options, tamper] of [
  ["built from another lock", "s3cret", "abc123", 0, { lockSha: "def456" }],
  ["holding another release", "s3cret", "abc123", 1, {}],
  ["from a partial or missed restore", "s3cret", "abc123", 0, { hit: "false" }],
  ["that nobody signed", undefined, "abc123", 0, {}],
  ["signed with another secret", "not-the-secret", "abc123", 0, {}],
  ["when this job holds no secret", "s3cret", "abc123", 0, { secret: "" }],
  ["with a file added after signing", "s3cret", "abc123", 0, {}, "lib/zz.pth"],
  ["with a file changed after signing", "s3cret", "abc123", 0, {}, "bin/python"],
])
  test(`a restored virtualenv ${why} is rebuilt, never reused`, async () => {
    const { dir, venv } = await restoredVenv(lockSha, exit, signedWith);
    if (tamper) {
      await fs.mkdir(join(venv, "lib"), { recursive: true });
      await fs.writeFile(join(venv, tamper), "#!/bin/sh\nexit 0\n");
    }
    const out = run(dir, venv, options);
    assert.doesNotMatch(out.stdout, reused);
    assert.notEqual(out.status, 0); // the stub curl stops the rebuild
    await fs.rm(dir, { recursive: true });
  });
