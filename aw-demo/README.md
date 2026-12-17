# Agentic Workflow Factory: hello-world demo

The story: a modernization assessment becomes at most three issues. Intake
then starts one worker per issue, and the workers run in parallel, each
opening one tested pull request.

```mermaid
flowchart LR
  A[Copilot modernization<br/>assessment] --> B[AW Demo: Intake]
  B -->|issue 1| C1[AW Worker #1]
  B -->|issue 2| C2[AW Worker #2]
  B -->|issue 3| C3[AW Worker #3]
  C1 & C2 & C3 -->|1 PR or a stack| D[Status library CI + PR size]
  D --> E[Human review]
```

| Piece | Where |
|---|---|
| Component | `src/NuGet.Services.Status` and its tests (248 tests) |
| Assessment | `aw-demo/assessment/` (see its README) |
| Intake workflow | `.github/workflows/aw-intake.md` |
| Worker workflow | `.github/workflows/aw-worker.md` |
| Validation | `.github/workflows/status-lib-ci.yml` and `.github/workflows/pr-size.yml` |
| Reset | `.github/workflows/aw-reset.yml` and `aw-demo/scripts/restart-demo.ps1` |
| Data contract | `aw-demo/CONTRACT.md` (labels, marker, run names, branches) |
| Config | `.github/aw-factory.json` (line budget, WIP, scope, caps, canvas values) |
| Adopt on your repo | `aw-demo/ADOPT.md` (one-page checklist) |
| Canvas | `.github/extensions/aw-factory/` (Copilot app, canvas id `aw-factory`) |

## One-time setup

1. Repository secrets, set with `gh aw secrets set <NAME> -R spboyer/nuget-gallery-aw-demo`:
   - `COPILOT_GITHUB_TOKEN`: fine-grained PAT with the Copilot Requests
     permission. This drives the agent engine; personal repositories can't
     use `copilot-requests: write`.
   - `GH_AW_CI_TRIGGER_TOKEN`: fine-grained PAT with Contents: Read and write
     on this repository only. Without it, agent-created PRs don't start CI.
2. Labels: `aw-demo`, `aw:queued`, `aw:pr-opened`, `aw:blocked`. These
   already exist.

## Run the demo

1. **Assessment.** `AW Demo: Assessment` (`aw-assessment.yml`) publishes the
   committed GitHub Copilot modernization output as the
   `modernization-assessment` artifact and can start intake. Intake reads the
   latest artifact and falls back to the committed copy. To regenerate the
   tool output, run this locally from the repository root and then copy it from
   `.github/upgrades/assessments/net10.0/` into
   `aw-demo/assessment/copilot-modernization/`:
   `copilot --agent=upgrade-agent:upgrade --allow-all-tools --no-ask-user -p "Assess only <projects> for .NET 10"`
2. **Start a cycle.** Run
   `gh workflow run aw-reset.yml -f dry_run=false -f restart_intake=true`.
   The reset starts a new demo cycle `c<run number>` and dispatches the
   assessment, which dispatches intake for it. To run intake on its own for an existing cycle:
   `gh workflow run aw-intake.lock.yml -f cycle=<cycle>`.
3. **Intake.** It creates up to three `[modernize]` issues labeled
   `aw:queued` and `aw-cycle:<cycle>`, skipping findings that already have an
   issue. It then dispatches one `AW Worker #<issue>` run per new issue. Three
   is the WIP limit: findings beyond it wait for the next intake run.
4. **Workers, in parallel.** Each worker runs only its own issue. Runs for
   different issues overlap; two runs for the same issue queue instead. To
   rerun one issue, run
   `gh workflow run aw-worker.lock.yml -f issue_number=<n> -f cycle=<cycle>`.
5. **Observe.** Open the *Agentic Workflow Factory* canvas, or run
   `node .github/extensions/aw-factory/preview.mjs` and open
   `http://127.0.0.1:4317/` in a browser. The station flow shows where work
   sits, one lane per worker run shows them overlapping, stacked PRs show the
   line budget and CI, and clicking anything opens its steps, model, tokens
   and AI credits. See `.github/extensions/aw-factory/README.md`.
6. **Inspect.** Open a PR and confirm the *Build and test NuGet.Services.Status*
   and *PR size* checks passed. A stacked issue has one PR per part, each
   based on the previous part. Package-version PRs change `Directory.Packages.props`, which
   gh-aw protects, so they are flagged for human review.

Workers may only change the files in scope: `src/NuGet.Services.Status/**`,
`tests/NuGet.Services.Status.Tests/**`, `Directory.Packages.props`, and
`Directory.Build.targets`. gh-aw's `allowed-files` refuses any other file.

The demo stops there. Nothing auto-merges or deploys, and nothing is retried
automatically. A failed validation labels the issue `aw:blocked` and adds a
comment explaining why.

## Reset and restart

Reset returns the demo to its starting state so you can run it again from
the assessment. It only touches items labeled `aw-demo` in this repository:

- first writes the outgoing cycle's summary (issue and PR counts, AIC and
  tokens per run, links) to the run summary and the `aw-cycle-summary`
  artifact
- cancels queued or running Assessment, Intake, Worker and Stack CI runs
- deletes demo issues when the optional `AW_RESET_ADMIN_TOKEN` secret (a
  token for a repository admin) is set; otherwise closes them
- closes agent PRs and remaining issues, then swaps their `aw-demo`/`aw:*` labels
  for `aw-demo-archived`, so intake no longer sees them as duplicates and the
  canvas starts empty
- deletes the agent PRs' head branches
- closes the failure-report issues gh-aw files for Intake and Worker runs and
  labels them `aw-demo-archived`
- deletes published `modernization-assessment` artifacts (the assessment
  output); with restart, the assessment is published again for the new cycle

It doesn't change `main`, the committed assessment files, workflows, secrets,
or repository settings, and it deletes nothing else. Running it twice is safe.
Each run lists every change in its run summary.

| Goal | Command |
|---|---|
| Preview the reset (default) | `gh workflow run aw-reset.yml -f dry_run=true` |
| Reset | `gh workflow run aw-reset.yml -f dry_run=false` |
| Reset, then rerun assessment and intake | `gh workflow run aw-reset.yml -f dry_run=false -f restart_intake=true` |
| Reset, regenerate the assessment, then rerun intake | `./aw-demo/scripts/restart-demo.ps1 -Assess` |

`restart-demo.ps1` waits for the reset to finish before going on. With
`-Assess`, it regenerates the assessment locally with GitHub Copilot
modernization. The assessment workflow publishes it from `main`, so if the result
differs from the committed copy, the script stops and asks you to commit it
first. Add `-DryRun` to preview only.

In the canvas, **Reset demo…** first previews the reset with a dry run and
shows its plan, then dispatches the same workflow after you confirm; you can
also choose to restart intake there. It's the canvas's only write action. The
board shows the current cycle; earlier cycles keep their run counts, PRs and AI
credits under *Earlier cycles*.
