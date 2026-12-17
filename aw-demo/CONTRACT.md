# Factory data contract

The Agentic Workflow Factory canvas, and any other reader, reads demo state
only from the fields below. It never parses prose. Version 1. Later layers
extend it; every change is listed here.

## Cycle

- An applied (non-dry-run) **AW Demo: Reset** run starts a cycle named
  `c<run number>` and creates the label `aw-cycle:<cycle>`. Dry runs keep
  "dry run" in their run name and start nothing.
- Every factory issue and PR carries `aw-cycle:<cycle>`. The marker's `cycle`
  field is authoritative when the two disagree.
- Reset archives the previous cycle's items: closes them, removes `aw-demo`
  and `aw:*`, and adds `aw-demo-archived`. The `aw-cycle:*` label stays.

## Labels

| Label | Meaning |
|---|---|
| `aw-demo` | Factory item in the current cycle |
| `aw-cycle:<cycle>` | Cycle the item belongs to |
| `aw:queued` | Issue waiting for, or being worked by, its worker |
| `aw:pr-opened` | Worker opened a PR for the issue |
| `aw:blocked` | Worker stopped; an issue comment says why |
| `aw-demo-archived` | Item from a previous cycle; ignored |

## Marker

Every factory-created issue and PR body ends with one hidden marker:

```
<!-- aw-factory {"v":1,"cycle":"c12","finding":"Project.0002@src/NuGet.Services.Status","issue":42,"stack":{"root":"main","position":1,"of":1,"base":"main"}} -->
```

| Field | Issue body | PR body |
|---|---|---|
| `v` | `1` | `1` |
| `cycle` | Cycle id | Cycle id |
| `finding` | First finding key | Finding key of the part the PR implements |
| `findings` | All finding keys, in part order (additive, may be absent on older items) | absent |
| `issue` | The issue's own number | Issue number the PR implements |
| `stack` | `null` | `root`, `position` (1-based, from the branch's `-p<k>`), `of` (open parts for the issue), `base` branch |

Markers are stamped by deterministic post-jobs (`stamp_markers` in intake,
`stamp_marker` in the worker) after threat detection passes, not by the
agent: gh-aw strips HTML comments that agents write. An item can briefly
exist without its marker, between creation and the end of its run. A reader
should fall back to labels and the `Finding:` line during that gap.

Issue bodies also keep the `Finding: <key>` line. A **finding key** is
`<rule id>@<project directory>`, for example
`Project.0002@tests/NuGet.Services.Status.Tests`.

## Workflows and runs

| Workflow name | Run name | Inputs |
|---|---|---|
| `AW Demo: Intake` | `AW Intake (<cycle>)` | `cycle` |
| `AW Demo: Worker` | `AW Worker #<issue>` | `issue_number`, `cycle` |
| `AW Demo: Assessment` | `AW Assessment` or `AW Assessment (<cycle>)` | `cycle` (default empty), `start_intake` (default `false`) |
| `AW Demo: Reset` | `AW Demo: Reset (dry run)`, `(apply)` or `(apply + restart)` | `dry_run` (default `true`), `restart_intake` (default `false`; now restarts at the assessment) |
| `AW Demo: Stack CI trigger` | `AW Stack CI trigger (#<issue>)` | `issue_number` (dispatched by the worker's post-job when its issue has stacked parts) |
| `Status library CI` | default | none |
| `PR size` (job in `pr-size.yml`) | default | none |

Intake dispatches one worker per new issue, at most 3 per run (the WIP
limit). Runs of `AW Worker #<n>` for different issues overlap; runs for the
same issue queue.

## Branches

Worker PR branches are `modernize/<cycle>-i<issue>-p<part>`, with part `1`
when there is no stack.

## Stacks and PR size

An issue whose findings are ordered by the assessment's project graph (for
example the library, then its tests) lists them under a `## Parts` section,
one `Finding:` line per part. The worker opens one PR per part, in order:
part 1 targets `main`, part `k` targets part `k-1`'s branch. At most 4
parts; more blocks the issue. Only the last part's body says
`Fixes #<issue>`; earlier parts say `Part <k> of <n> for #<issue>`.

The `PR size` check fails any agent PR over the line budget (additions plus
deletions, default 400, or `lineBudget` in `.github/aw-factory.json`) and
tells the author to split it into a stack. It applies only to agent PRs
(head branch `modernize/*` or author `github-actions[bot]`); on other PRs the
job is skipped, which GitHub shows as a neutral check, not a failure.

## Cost caps

gh-aw enforces these AI Credits (AIC) guardrails from workflow frontmatter:

| Workflow | Per-run cap (`max-ai-credits`) | Daily cap (`max-daily-ai-credits`) | Observed per run |
|---|---|---|---|
| `AW Demo: Intake` | 10 | 100 | 1.5-3 AIC |
| `AW Demo: Worker` | 60 | none | 15-32 AIC |

The daily guardrail is skipped for dispatched runs, so the per-run cap is the
worker's real limit. Total spend per cycle is bounded by the WIP limit (3
workers per intake run) times the worker cap.

## Artifacts

| Artifact | Producer | Contents |
|---|---|---|
| `modernization-assessment` | `AW Demo: Assessment` | `assessment.json`, `assessment.md`, `assessment.csv`, `project-graph.md`, `pages/` |
| `aw-cycle-summary` | `AW Demo: Reset` | `cycle-summary.json`: `cycle`, `issues`, `prs`, `blocked`, `aic`, `input_tokens`, `output_tokens`, `items[]`, `runs[]` (with per-run `aic` and `model`) |
| `usage` | gh-aw, every agentic run | `agent_usage.json` (`ai_credits`, tokens, `primary_model`) |
