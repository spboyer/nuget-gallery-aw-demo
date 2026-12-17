# Adopt the Agentic Workflow Factory on your repository

A one-page checklist to run the factory (assessment → intake → parallel
workers → stacked PRs → CI) on your own .NET repository. Values in
`.github/aw-factory.json` and this page match this demo; change them for your
repository.

## 1. Prerequisites

- GitHub Actions enabled on the repository.
- The gh-aw CLI extension: `gh extension install github/gh-aw` (this demo uses v1.4.8).
- A GitHub Copilot plan for the account or organization that pays for agent runs.

## 2. Copy these files

| File | Purpose |
|---|---|
| `.github/workflows/aw-intake.md` and `aw-intake.lock.yml` | Intake: assessment → issues → dispatch workers |
| `.github/workflows/aw-worker.md` and `aw-worker.lock.yml` | Worker: one issue → one PR or a stack |
| `.github/workflows/aw-assessment.yml` | Publishes the `modernization-assessment` artifact |
| `.github/workflows/aw-reset.yml` | Cycle summary, reset, restart |
| `.github/workflows/aw-stack-ci.yml` | Starts CI on stacked parts after the first |
| `.github/workflows/pr-size.yml` | `PR size` check |
| `.github/workflows/aw-factory-canvas-tests.yml` | Canvas unit tests (optional) |
| `.github/extensions/aw-factory/` | The Agentic Workflow Factory canvas (Copilot app) |
| `.github/aw-factory.json` | Repo-specific values (below) |
| `aw-demo/assessment/` | Your assessment output (step 4) |
| `aw-demo/scripts/restart-demo.ps1` | Optional local reset/restart script |

Your build-and-test workflow replaces `status-lib-ci.yml`.

## 3. Edit the repo-specific values

| Value | Demo setting | Where to change it |
|---|---|---|
| Scope (files workers may change) | Status library, its tests, `Directory.Packages.props`, `Directory.Build.targets` | `aw-worker.md` `allowed-files` and Scope section; `aw-intake.md` Scope section; `aw-factory.json` `scope.allowedFiles` |
| Validation command | `dotnet test tests/NuGet.Services.Status.Tests/...csproj` | `aw-intake.md` Validation example; `aw-factory.json` `scope.validation` |
| Network ecosystems | `defaults`, `dotnet` | `network.allowed` in both `.md` files |
| WIP limit | 3 | `create-issue.max` and `dispatch-workflow.max` in `aw-intake.md`; `aw-factory.json` `wipLimit` |
| Line budget per PR | 400 changed lines (additions + deletions) | `aw-factory.json` `lineBudget` (read at run time by the worker and `PR size`) |
| Max stack parts | 4 | `aw-factory.json` `maxParts`; `create-pull-request.max` in `aw-worker.md` |
| Intake AIC caps | 10 per run, 100 per day | `max-ai-credits`, `max-daily-ai-credits` in `aw-intake.md` |
| Worker AIC cap | 60 per run (the daily cap is skipped for dispatched runs) | `max-ai-credits` in `aw-worker.md` |
| Repository guard | `spboyer/nuget-gallery-aw-demo` | `EXPECTED_REPO` in `aw-reset.yml` |
| Canvas labels, workflow names, paths | as in this repo | `aw-factory.json` `canvas` |

Then compile: `gh aw compile` (commit both the `.md` and `.lock.yml` files).

## 4. Assessment contract

Run GitHub Copilot modernization (the `upgrade-agent` Copilot CLI plugin) for
your projects and commit its output under
`aw-demo/assessment/copilot-modernization/<target>/`. `AW Demo: Assessment`
publishes it as the artifact named exactly `modernization-assessment`
containing `assessment.json`, `assessment.md`, `assessment.csv`,
`project-graph.md` and `pages/`. Intake reads the latest artifact and falls
back to the committed copy. Finding keys are `<rule id>@<project directory>`.
See `aw-demo/assessment/README.md` and `aw-demo/CONTRACT.md`.

## 5. Labels

Create: `aw-demo`, `aw-demo-archived`, `aw:queued`, `aw:pr-opened`,
`aw:blocked`. Reset creates each cycle's `aw-cycle:c<n>` label.

```
for l in aw-demo aw-demo-archived aw:queued aw:pr-opened aw:blocked; do gh label create "$l" -R <owner>/<repo>; done
```

## 6. Secrets

| Secret | Required | Value |
|---|---|---|
| `COPILOT_GITHUB_TOKEN` | Personal repositories | Fine-grained PAT with the **Copilot Requests** permission. On an organization repository you can instead grant `copilot-requests: write` and bill the organization; see the gh-aw auth reference. |
| `GH_AW_CI_TRIGGER_TOKEN` | Yes | Fine-grained PAT (or GitHub App token) with **Contents: Read and write** on this repository only. Without it, agent PRs don't start CI. |
| `AW_RESET_ADMIN_TOKEN` | Optional | Token for a repository admin. Lets reset delete demo issues instead of closing them. |

`gh aw secrets set <NAME> -R <owner>/<repo>`. A GitHub App installation token
can replace either PAT; prefer it for organizations.

## 7. Repository settings

- Settings → Actions → General → Workflow permissions: enable **Allow GitHub
  Actions to create and approve pull requests**. Without it, workers can't
  open PRs.
- Branch protection on `main`: require your build-and-test check and
  **`PR size`** (exact name). `PR size` only checks agent PRs (head branch
  `modernize/*` or author `github-actions[bot]`); on maintainer PRs it is
  skipped, and a skipped required check counts as passing. The demo doesn't
  make either check required; customer repositories should.
- Do not enable auto-merge for agent PRs; a person reviews every PR. PRs that
  touch protected files such as `Directory.Packages.props` are flagged for
  review by gh-aw.

## 8. Run, reset, restart

| Goal | Command |
|---|---|
| Start a new cycle (reset, assessment, intake, workers) | `gh workflow run aw-reset.yml -f dry_run=false -f restart_intake=true` |
| Preview a reset | `gh workflow run aw-reset.yml -f dry_run=true` |
| Publish the assessment and start intake for a cycle | `gh workflow run aw-assessment.yml -f cycle=<cycle> -f start_intake=true` |
| Run intake again for the current cycle (no duplicates) | `gh workflow run aw-intake.lock.yml -f cycle=<cycle>` |
| Rerun one item | `gh workflow run aw-worker.lock.yml -f issue_number=<n> -f cycle=<cycle>` |
| Start CI on a stack's later parts | `gh workflow run aw-stack-ci.yml -f issue_number=<n>` |

Open the Agentic Workflow Factory canvas in the Copilot app to watch the
cycle. Each reset writes the outgoing cycle's summary (counts, AIC, tokens,
links) to its run summary and the `aw-cycle-summary` artifact.
