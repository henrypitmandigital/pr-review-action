import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "./config.mjs";
import { SelectionError } from "./model-catalog.mjs";
import { runPrAgent, venvPython } from "./pr-agent-run.mjs";

export const REVIEW_PROFILE = CONFIG.reviewProfile;
// This module's own observer directory (trusted action code, never PR code).
const OBSERVER_DIR = dirname(fileURLToPath(import.meta.url));
export function callEstimate(model, profile = REVIEW_PROFILE) {
  return (
    (profile.inputTokens * model.input_usd_per_million +
      profile.outputTokens * model.output_usd_per_million) /
      1e6 +
    (model.request_usd ?? 0)
  );
}
export function classifyExecution(result, diagnostics, review) {
  if (result.error?.code === "ETIMEDOUT") return "wall_timeout";
  if (result.error) return "runtime_error";
  if (!diagnostics?.coverage?.length || !diagnostics.attempts?.length) return "missing_diagnostics";
  if (diagnostics.coverage.some((c) => c.omitted_files !== 0)) return "incomplete_coverage";
  if (diagnostics.attempts.at(-1).finish_reason === "length") return "completion_limit";
  // Reasoning is a soft provider request. Total completion and price limits
  // govern spending; retain observed overruns as diagnostics, not quality failures.
  if (
    diagnostics.attempts.some(
      (a) => a.error_category === "AuthenticationError" || a.http_status === 401,
    )
  )
    return "authentication";
  if (
    diagnostics.attempts.some((a) => a.error_category === "RateLimitError" || a.http_status === 429)
  )
    return "rate_limit";
  if (diagnostics.attempts.some((a) => a.error_category === "APITimeoutError"))
    return "provider_timeout";
  if (diagnostics.attempts.some((a) => a.http_status === 400)) return "provider_configuration";
  if (result.status !== 0 || !review) return "review_generation_failed";
  return "completed";
}

export async function evaluateReview(
  model,
  fixture,
  index,
  { profile = REVIEW_PROFILE, run = runPrAgent } = {},
) {
  try {
    venvPython();
  } catch {
    throw new SelectionError("Evaluation runtime must be the pinned native PR-Agent install.");
  }
  if (!/^[a-z0-9-]{1,100}$/.test(String(index)))
    throw new SelectionError("Unsafe evaluation identifier.");
  const directory = resolve(
    process.env.RUNNER_TEMP ?? "/tmp",
    "pr-review-evaluation-v2",
    String(index),
  );
  await rm(directory, { recursive: true, force: true });
  await mkdir(join(directory, "home"), { recursive: true });
  await writeFile(resolve(directory, "case.diff"), fixture.diff);
  const configuration = {
    CONFIG__MODEL: `openrouter/${model.id}`,
    CONFIG__FALLBACK_MODELS: "[]",
    CONFIG__CUSTOM_MODEL_MAX_TOKENS: String(profile.inputTokens),
    CONFIG__MAX_MODEL_TOKENS: String(profile.inputTokens),
    CONFIG__MAX_OUTPUT_TOKENS: String(profile.outputTokens),
    OPENROUTER__MAX_TOKENS: String(profile.outputTokens),
    OPENROUTER__REASONING_MAX_TOKENS: String(
      model.reasoning_supported ? profile.reasoningTokens : 0,
    ),
    CONFIG__CUSTOM_REASONING_MODEL: String(!model.temperature_supported),
    CONFIG__NUM_RETRIES: "0",
    CONFIG__RETRY_SAME_MODEL_ON_TIMEOUT: "false",
    CONFIG__AI_TIMEOUT: "90",
    CONFIG__PROPAGATE_TOOL_ERRORS: "true",
    CONFIG__USE_REPO_SETTINGS_FILE: "false",
    CONFIG__USE_GLOBAL_SETTINGS_FILE: "false",
    CONFIG__REPO_CONTEXT_FILES: "[]",
    CONFIG__PUBLISH_OUTPUT_PROGRESS: "false",
    CONFIG__LOG_LEVEL: "ERROR",
    MODEL_ROUTING__ENABLE: "false",
    PR_REVIEWER__ENABLE_LARGE_PR_CHUNKING: "false",
    PR_REVIEWER__ENABLE_REVIEW_LABELS_SECURITY: "false",
    PR_REVIEWER__ENABLE_REVIEW_LABELS_EFFORT: "false",
    PR_REVIEWER__REQUIRE_TICKET_ANALYSIS_REVIEW: "false",
  };
  // Only these reach PR-Agent, as with the former `docker run -e` list: never
  // GITHUB_TOKEN, TYPESAFE_API_KEY or the rest of the runner's environment.
  const env = {
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: join(directory, "home"),
    // setup-python's interpreter finds libpython through this on self-hosted runners.
    ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}),
    // As PR-Agent's own image sets: use litellm's bundled model cost map.
    LITELLM_LOCAL_MODEL_COST_MAP: "True",
    PR_REVIEW_DIAGNOSTICS_PATH: join(directory, "diagnostics.json"),
    ...(process.env.OPENROUTER_API_KEY === undefined
      ? {}
      : { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY }),
    ...configuration,
  };
  const args = [
    join(OBSERVER_DIR, "observe_review.py"),
    "--diff-file",
    join(directory, "case.diff"),
    "--json-output",
    join(directory, "review.json"),
    "review",
  ];
  const start = Date.now();
  const result = run(args, { env, cwd: directory, timeout: 240000 });
  let output, diagnostics;
  try {
    output = JSON.parse(await readFile(resolve(directory, "review.json"), "utf8"));
  } catch {
    /* absent review is classified below */
  }
  try {
    diagnostics = JSON.parse(await readFile(resolve(directory, "diagnostics.json"), "utf8"));
  } catch {
    /* missing audit fails closed */
  }
  return {
    fixture_id: fixture.id,
    execution: classifyExecution(result, diagnostics, output?.review),
    elapsed_ms: Date.now() - start,
    diagnostics,
    review: output?.review ?? null,
    usage: output?.usage ?? null,
  };
}
