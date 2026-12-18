# pr-review

Shared PR-Agent review for a set of repositories. A collaborator comments
`/review` on a pull request and PR-Agent posts a review through OpenRouter,
using the repository's owner-accepted baseline reviewer or a cheaper reviewer
that has qualified on that repository's own labelled cases.

Each repository keeps four short workflows and one config directory; every
control lives here, versioned, so all repositories get the same behaviour.

## What it does

| Action | Trigger in the calling repo | Secrets | Purpose |
|---|---|---|---|
| `review` | `issue_comment` (`created`) | `OPENROUTER_API_KEY` | Authorise the commenter, choose the reviewer, run PR-Agent once. |
| `renew` | daily `schedule` + `workflow_dispatch` | `OPENROUTER_API_KEY`, `TYPESAFE_API_KEY` | Every 14 days, research and evaluate a cheaper qualified reviewer. |
| `prepare` | `push` to the default branch, daily `schedule` + `workflow_dispatch` | none | Install PR-Agent and keep it in the repository's Actions cache for `review` (an `issue_comment` run can read that cache but not write it). |
| `checks` | `pull_request` on config changes | none | Validate config, fixtures and `.pr_agent.toml`; free catalog price plan. |
| `calibrate` (optional) | `workflow_dispatch` | both, for `calibrate` mode | `plan`: free list of current candidates and prices. `calibrate`: evaluate the price reference and two production families on the suite within an explicit budget (at most $10). Records evidence in `calibration.json`; never changes the reviewer. |

Controls carried by every repository:

- **Commenter authorisation before any checkout.** Only `/review`, alone or
  followed by exactly the Claude Code attribution footer, from a human with
  write, maintain or admin permission. The permission lookup is bound to the
  comment author's account id (survives login renames) and fails closed. A
  re-run never buys another review.
- **Trusted code only.** The review reads the repository's config from the
  default-branch event commit, never PR code. PR-Agent reads the PR through
  the GitHub API and never executes it.
- **PR-Agent hardening.** No fallback models, retries, model routing, global
  or per-directory settings, auto-approval or automatic tools; inference
  failure fails the job; run details are shown in the review.
- **Cost ceilings.** Every call is priced from a fresh OpenRouter catalog and
  must sit under the repository ceiling, the reviewer's own ceiling and the
  price of the reference model. A repository variable can lower the ceiling,
  never raise it.
- **Reviewer renewal.** An atomic, non-fast-forward claim on an orphan data
  branch (`pr-review-policy`, holding only review records) prevents duplicate
  spend. A challenger replaces the baseline only after passing every case in
  the repository's adjudicated suite; until the suite is marked ready the
  baseline keeps reviewing.

## Onboarding a repository

1. **Allow access (only if you host these actions in a private repository).**
   In the repository holding these actions: Settings → Actions → General →
   Access → "Accessible from repositories owned by the user". Private callers
   cannot use private actions until this is set; public actions need nothing.
2. **Secrets.** Add `OPENROUTER_API_KEY` (and `TYPESAFE_API_KEY` for renewal)
   as repository secrets, or environment secrets if the job uses an
   environment.
3. **Config.** Copy [`examples/config.json`](examples/config.json) to
   `.github/pr-review/config.json` and set `repository`. Fields:

   | Field | Default | Meaning |
   |---|---|---|
   | `repository` | required | `owner/name`; binds fixtures and readiness to this repo. |
   | `max_call_usd` | `0.2` | Repository per-call ceiling. |
   | `state_branch` | `pr-review-policy` | Reviewer data branch. |
   | `baseline.model`, `baseline.created` | required | Owner-accepted OpenRouter model and its exact catalog version. |
   | `baseline.input_tokens` | `32000` | Input budget for the baseline. |
   | `baseline.max_call_usd` | `0.05` | Owner-approved ceiling for this exact baseline. |
   | `baseline.estimated_call_usd` | ceiling | Last known call price; describes a retired baseline during research. |
   | `baseline.reasoning` | `"off"` | `"off"` or `"default"` (use the challenger reasoning budget). |
   | `challenger.max_call_usd` | `0.010112` | Ceiling for automatically researched replacements. |
   | `challenger.input_tokens` / `output_tokens` / `reasoning_tokens` | `32000` / `8192` / `2048` | Evaluated profile; output tokens apply to every review. |

4. **Fixtures (optional until you want renewal to qualify challengers).**
   `.github/pr-review/fixtures/cases.json`, `historical-pool.json` and
   `qualification.json` (`{"schema":1,"repository":"owner/name","ready":true}`
   once the owner has adjudicated them). Without them the baseline reviews and
   renewal records research only.
5. **Optional controls.**
   - `review` and `renew` take `authorize-only: 'true'` for a secret-free job
     that checks the requester before an approval-gated `environment` job; that
     job calls the action again in full, so the requester is re-checked after
     approval.
   - `renew` also accepts `/review-policy` and `/review-policy-resume <run id>`
     PR comments (exact text, write permission). Resuming continues a cycle
     whose trusted run failed before inference and never replays a paid call
     (`actions: read` needed). Dispatch input `resume-run-id` does the same.
   - `renew` takes `package-manager: pnpm` where npm must not be used (pnpm
     must already be on PATH).
6. **Workflows.** Copy the workflow files in [`examples/`](examples/) into
   `.github/workflows/`, replace `OWNER` with the account hosting these
   actions and `COMMIT_SHA` with the full commit SHA you pin. Adjust `runs-on`, `environment` or timeouts as the
   repository's own rules require, but run `prepare` on the same kind of
   runner as `review` (the same `runs-on`, or the same expression where a
   variable picks the runners), or what it caches is never restored.
7. **`.pr_agent.toml` (optional).** Native PR-Agent settings; the `checks`
   action rejects unknown keys and values that disagree with the config.

## PR-Agent runtime

PR-Agent runs natively, with no Docker, exactly as released: each job that needs
it sets up Python with `actions/setup-python` and runs
[`lib/install-pr-agent.sh`](lib/install-pr-agent.sh), which creates a fresh
virtualenv under `runner.temp` (outside the workspace) and installs
`pr-agent==<version>` from PyPI with the dependency set upstream locks for that
release: its `uv.lock` at the release tag, exported by the uv version that
release's `pyproject.toml` requires and installed with `--require-hashes`.
Each repository keeps the finished install in its own `actions/cache` entry,
so jobs restore it in a few seconds instead of installing (30 seconds on a
GitHub-hosted runner, about two minutes on a busy self-hosted one). GitHub
gives `issue_comment` runs read-only cache access, so `/review` never saves:
the `prepare` action, run on `push`, a daily `schedule` and
`workflow_dispatch`, fills the cache and keeps it from expiring.
actions/cache keeps each entry's path as written and refuses a path with
`..`, and each self-hosted pool has its own `runner.temp`, so the entry is
staged under the one workspace path `.pr-agent-cache`: the key script empties
it before any restore, the install script moves a restored virtualenv from
there into `runner.temp` before anything runs it, and copies a fresh install
there only when the run may save. An entry saved on one runner so restores on
every runner of the same kind, and runs from wherever it lands, because
PR-Agent is only started as `<venv>/bin/python -I -m`. "The same kind" means
the same key: GitHub-hosted runners on one image, or self-hosted runners that
share one tool cache (`RUNNER_TOOL_CACHE`) and so one Python build. Self-hosted
runners each with their own tool cache get a key per runner, and `prepare`
fills only its own. The key also changes when GitHub's images update Python,
so for a day or so after an update hosted runs may install afresh. The stage
is removed again at the end of each run, so no second copy of the virtualenv
stays in a self-hosted workspace.
[`lib/pr-agent-cache-key.sh`](lib/pr-agent-cache-key.sh) keys it on the
install script, `lib/pr-agent.env`, upstream's `uv.lock` at the release tag
(fetched each run, so a moved tag never reuses an old install), the exact
interpreter and the runner kind (hosted or self-hosted). The install script
keeps a restored virtualenv only after an exact, complete cache hit that holds
this release built from that lock; anything else is rebuilt.

Who can change what a restore runs: GitHub keeps each repository's caches
apart and lets a run read only its own branch's, its pull request's base
branch's and the default branch's, so other repositories and pull request
branches cannot write what the default branch restores. Any job on the default
branch started by `push`, `schedule`, `workflow_dispatch` or another
cache-writing event can write it (`issue_comment`, `pull_request_target` and
`workflow_run` runs only read it), and a cache restore can write files anywhere the
runner user can, not only into the cached path, so no check inside the job can
stand in for that. A restore is therefore trusted exactly as far as every job
on the calling repository's default branch: none of them may run unreviewed
code (for example a dispatched workflow that checks out and runs a commit
before confirming it is on the default branch). On a self-hosted runner the
trust also extends to every job that can run on that host, since such a job
can change a virtualenv before it is saved; after an incident on the host,
delete the repository's caches (`gh cache delete --all`). The same holds for
every other cache those jobs restore. Restoring and saving are best effort; a miss
or a cache outage just installs as before.
`review` then runs `python -I -m pr_agent.servers.github_action_runner`, the
module PR-Agent's own GitHub Action runs, with the same settings as before;
`renew` and `calibrate` run the evaluation observer in the same virtualenv.
The `checks` action reads the released wheel (unpacked, never imported) to
validate `.pr_agent.toml`.

Every Python runs isolated (`-I`) from `runner.temp`, so nothing in a reused
self-hosted workspace can shadow a module, and PR-Agent's config loader, which
walks up from the working directory to a `.git`, never reads a checkout's
`pyproject.toml`.

The PR-Agent version and the Python minor (3.12: tested upstream, preinstalled
on GitHub-hosted runners and in the self-hosted pool's tool cache) are in
[`lib/pr-agent.env`](lib/pr-agent.env); upgrading PR-Agent is a change to
`pr_agent_version` there, and nothing else. Runners need network access to
PyPI, `raw.githubusercontent.com` and, for setup-python's first install of a
Python version, GitHub. Evidence keys name the version, the Python minor and
the sha256 of the installed lock, so any change re-evaluates rather than
reusing earlier evidence.

## Versioning

Callers pin a full commit SHA of this repository; it has no release tags.
Changes land on `main` through pull requests with green CI, and a caller moves
to a new reviewed `main` commit by changing its SHA. Changing reviewer code,
the evaluated profile, the PR-Agent runtime or a repository's fixtures changes
the stored fingerprints, so an existing qualified policy is ignored and the
baseline reviews until the next renewal.

## Development

```sh
npm ci --ignore-scripts
npm test          # node --test against test/example + observer checks
npx biome check .
```
