# Agentic Workflow Factory: hello-world demo

The story: a modernization assessment becomes at most three issues. A single
worker then takes them one at a time and opens one tested pull request each.

```mermaid
flowchart LR
  A[Copilot modernization<br/>assessment] --> B[AW Demo: Intake]
  B -->|up to 3 issues<br/>aw:queued| C[AW Demo: Worker]
  C -->|1 PR per run| D[Status library CI]
  D --> E[Human review]
```

| Piece | Where |
|---|---|
| Component | `src/NuGet.Services.Status` and its tests (248 tests) |
| Assessment | `aw-demo/assessment/` (see its README) |
| Intake workflow | `.github/workflows/aw-intake.md` |
| Worker workflow | `.github/workflows/aw-worker.md` |
| Validation | `.github/workflows/status-lib-ci.yml` |
| Reset | `.github/workflows/aw-reset.yml` and `aw-demo/scripts/restart-demo.ps1` |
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

1. **Assessment (preparation).** It's already committed. To regenerate it,
   run this from the repository root and then copy the output from
   `.github/upgrades/assessments/net10.0/` into
   `aw-demo/assessment/copilot-modernization/`:
   `copilot --agent=upgrade-agent:upgrade --allow-all-tools --no-ask-user -p "Assess only <projects> for .NET 10"`
2. **Intake.** Run `gh aw run aw-intake`. It creates up to three
   `[modernize]` issues labeled `aw:queued`, skipping any that already exist,
   and dispatches the worker once.
3. **Observe.** Open the *Agentic Workflow Factory* canvas. Each issue moves
   from Queued to Working to PR opened, with timing, validation, and links to
   the issue, run, and PR.
4. **Next issue.** Each worker run handles one issue. gh-aw blocks a workflow
   from dispatching itself, so start each later issue by running
   `gh aw run aw-worker`.
5. **Inspect.** Open a PR and confirm the *Build and test NuGet.Services.Status*
   check passed.

The demo stops there. Nothing auto-merges or deploys, and nothing is retried
automatically. A failed validation labels the issue `aw:blocked` and adds a
comment explaining why.

## Reset and restart

Reset returns the demo to its starting state so you can run it again from
the assessment. It only touches items labeled `aw-demo` in this repository:

- cancels queued or running Intake and Worker runs
- closes demo issues and agent PRs, then swaps their `aw-demo`/`aw:*` labels
  for `aw-demo-archived`, so intake no longer sees them as duplicates and the
  canvas starts empty
- deletes the agent PRs' head branches
- closes the failure-report issues gh-aw files for Intake and Worker runs and
  labels them `aw-demo-archived`

It doesn't change `main`, the assessment files, workflows, secrets, or
repository settings, and it deletes nothing else. Running it twice is safe.
Each run lists every change in its run summary.

| Goal | Command |
|---|---|
| Preview the reset (default) | `gh workflow run aw-reset.yml -f dry_run=true` |
| Reset | `gh workflow run aw-reset.yml -f dry_run=false` |
| Reset, then rerun intake | `gh workflow run aw-reset.yml -f dry_run=false -f restart_intake=true` |
| Reset, regenerate the assessment, then rerun intake | `./aw-demo/scripts/restart-demo.ps1 -Assess` |

`restart-demo.ps1` waits for the reset to finish before going on. With
`-Assess`, it regenerates the assessment locally with GitHub Copilot
modernization. Intake reads the assessment from `main`, so if the result
differs from the committed copy, the script stops and asks you to commit it
first. Add `-DryRun` to preview only.

In the canvas, **Reset demo…** opens a confirmation dialog and then dispatches
the same workflow; you can also choose to restart intake there. It's the
canvas's only write action. Runs from before the latest applied reset are
hidden, so the board shows a clean empty state.
