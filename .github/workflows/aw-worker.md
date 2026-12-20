---
name: "AW Demo: Worker"
description: Implement one modernization issue, given by number, and open one tested pull request.
run-name: "AW Worker #${{ inputs.issue_number }}"

on:
  workflow_dispatch:
    inputs:
      issue_number:
        description: "Issue to implement (factory issue labeled aw-demo)"
        required: true
        type: string
      cycle:
        description: "Demo cycle id, e.g. c12 (from the issue's aw-factory marker)"
        required: true
        type: string

# One run per issue at a time; different issues run in parallel. Total
# parallelism is bounded by intake's dispatch max (the WIP limit).
concurrency:
  group: "aw-worker-${{ inputs.issue_number }}"
  cancel-in-progress: false
  job-discriminator: ${{ inputs.issue_number }}

permissions:
  contents: read
  issues: read
  pull-requests: read

engine:
  id: copilot
  # The default gh-aw-copilot group would serialize every agent job.
  concurrency:
    group: "gh-aw-copilot-aw-worker-${{ inputs.issue_number }}"
timeout-minutes: 30
# Observed 15-32 AIC per run. The daily guardrail is skipped for dispatched
# runs, so this per-run cap is the worker's real limit.
max-ai-credits: 60

imports:
  - shared/azure-monitor-otel.md

observability:
  otlp:
    resource-attributes:
      aw.factory.issue: ${{ inputs.issue_number }}

# The .NET CLI first-run NuGet migration needs a writable XDG_RUNTIME_DIR
# inside the agent sandbox; the pre-agent step creates it.
env:
  DOTNET_NOLOGO: "1"
  DOTNET_CLI_TELEMETRY_OPTOUT: "1"
  DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1"
  XDG_RUNTIME_DIR: /tmp/gh-aw/agent/xdg

network:
  allowed:
    - defaults
    - dotnet

steps:
  - name: Load work item
    env:
      GH_TOKEN: ${{ github.token }}
      ISSUE: ${{ inputs.issue_number }}
      CYCLE: ${{ inputs.cycle }}
    run: |
      # Fail before the agent starts (no tokens spent) on malformed inputs.
      if ! [[ "$ISSUE" =~ ^[0-9]+$ ]]; then
        echo "::error title=Invalid issue_number::issue_number must be a plain issue number, got '$ISSUE'. An unresolved intake temporary id is the usual cause."
        exit 1
      fi
      if ! [[ "$CYCLE" =~ ^c[0-9]+$ ]]; then
        echo "::error title=Invalid cycle::cycle must look like c12, got '$CYCLE'."
        exit 1
      fi
      mkdir -p /tmp/gh-aw
      cfg='{}'; [ -f .github/aw-factory.json ] && cfg=$(cat .github/aw-factory.json)
      gh issue view "$ISSUE" -R "$GITHUB_REPOSITORY" --json number,title,state,body,labels \
        | jq --arg cycle "$CYCLE" --argjson cfg "$cfg" '{number, title, state, body, labels: [.labels[].name], cycle: $cycle,
            findings: [(.body // "") | scan("(?m)^Finding:[ \\t]*(\\S+)")[0]],
            branch_prefix: "modernize/\($cycle)-i\(.number)-p",
            line_budget: ($cfg.lineBudget // $cfg.canvas.lineBudget // 400), max_parts: ($cfg.maxParts // 4)}' > /tmp/gh-aw/work-item.json
      jq 'del(.body)' /tmp/gh-aw/work-item.json
  - name: Fetch the main base
    # Parts start from main. A run on another ref (for example azure-monitor) only checks out that ref.
    if: github.ref != 'refs/heads/main'
    run: git fetch --no-tags --depth=1 origin +refs/heads/main:refs/heads/main
  - uses: actions/setup-dotnet@v6
    with:
      global-json-file: global.json
  - name: Warm the .NET SDK
    run: |
      mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
      dotnet --info > /dev/null
      dotnet restore src/NuGet.Services.Status/NuGet.Services.Status.csproj
      dotnet restore tests/NuGet.Services.Status.Tests/NuGet.Services.Status.Tests.csproj

# The sanitizer strips HTML comments written by the agent, so the canvas
# marker is stamped here from deterministic data (inputs and branch names).
jobs:
  stamp_marker:
    needs: [safe_outputs]
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
      issues: read
      actions: write
    steps:
      - name: Stamp aw-factory marker on this issue's PRs
        env:
          GH_TOKEN: ${{ github.token }}
          ISSUE: ${{ inputs.issue_number }}
          CYCLE: ${{ inputs.cycle }}
        run: |
          prefix="modernize/${CYCLE}-i${ISSUE}-p"
          findings=$(gh issue view "$ISSUE" -R "$GITHUB_REPOSITORY" --json body \
            --jq '[(.body // "") | scan("(?m)^Finding:[ \\t]*(\\S+)")[0]]')
          gh pr list -R "$GITHUB_REPOSITORY" --state open -L 50 --json number,headRefName,baseRefName \
            --jq "[.[] | select(.headRefName | startswith(\"$prefix\"))]" > /tmp/prs.json
          of=$(jq length /tmp/prs.json)
          echo "Found $of PR(s) for #$ISSUE in $CYCLE"
          jq -c '.[]' /tmp/prs.json | while read -r pr; do
            number=$(jq -r .number <<<"$pr")
            gh pr view "$number" -R "$GITHUB_REPOSITORY" --json body --jq '.body // ""' > /tmp/body.md
            if grep -q '<!-- aw-factory ' /tmp/body.md; then echo "PR #$number already stamped"; continue; fi
            marker=$(jq -cn --arg cycle "$CYCLE" --argjson findings "$findings" --argjson issue "$ISSUE" --argjson of "$of" \
              --argjson pr "$pr" '($pr.headRefName | capture("-p(?<p>[0-9]+)$").p | tonumber) as $pos
                | {v:1, cycle:$cycle, finding:($findings[$pos - 1] // $findings[0]), issue:$issue,
                   stack:{root:"main", position:$pos, of:$of, base:$pr.baseRefName}}')
            printf '\n\n<!-- aw-factory %s -->\n' "$marker" >> /tmp/body.md
            gh pr edit "$number" -R "$GITHUB_REPOSITORY" --body-file /tmp/body.md
            echo "Stamped PR #$number: $marker"
          done
      # gh-aw's CI trigger skips stacked parts after the first, and
      # workflow_run never fires for these GITHUB_TOKEN-dispatched runs.
      - name: Start CI on stacked parts
        env:
          GH_TOKEN: ${{ github.token }}
          ISSUE: ${{ inputs.issue_number }}
          CYCLE: ${{ inputs.cycle }}
        run: |
          stacked=$(gh pr list -R "$GITHUB_REPOSITORY" --state open -L 50 --json headRefName,baseRefName \
            --jq "[.[] | select((.headRefName | startswith(\"modernize/${CYCLE}-i${ISSUE}-p\")) and .baseRefName != \"main\")] | length")
          if [ "$stacked" -gt 0 ]; then
            gh workflow run aw-stack-ci.yml -R "$GITHUB_REPOSITORY" --ref "$GITHUB_REF_NAME" -f issue_number="$ISSUE"
            echo "Dispatched AW Demo: Stack CI trigger for $stacked stacked part(s) of #$ISSUE"
          fi
tools:
  edit:
  bash:
    - "dotnet build *"
    - "dotnet test *"
    - "dotnet restore *"
    - "git status"
    - "git diff *"
    - "cat *"
    - "ls *"
    - "grep *"
    - "jq *"

safe-outputs:
  create-pull-request:
    # Up to 4 stacked parts per issue; each part targets the previous part's branch.
    max: 4
    stacked: true
    allowed-base-branches: ["main", "modernize/*"]
    auto-close-issue: false
    draft: false
    title-prefix: "[modernize] "
    labels: [aw-demo, "aw-cycle:${{ inputs.cycle }}"]
    preserve-branch-name: true
    allowed-branches: ["modernize/*"]
    allowed-files:
      - "src/NuGet.Services.Status/**"
      - "tests/NuGet.Services.Status.Tests/**"
      - "Directory.Packages.props"
      - "Directory.Build.targets"
    if-no-changes: error
    fallback-as-issue: false
  add-comment:
    max: 1
    target: "*"
  add-labels:
    allowed: ["aw:pr-opened", "aw:blocked"]
    max: 1
    target: "*"
  remove-labels:
    allowed: ["aw:queued"]
    max: 1
    target: "*"
---

# Modernization worker

You implement exactly **one** demo issue, as one pull request or as a short
stack of pull requests. Several workers run at the same time on different
issues, so touch only your issue.

## Your work item

Read `/tmp/gh-aw/work-item.json`. It holds your issue (`number`, `title`,
`body`, `labels`), the demo `cycle`, the issue's `findings` keys in part
order, `branch_prefix`, `line_budget` and `max_parts`. Do not search or list
other issues or pull requests. If `state` is not `OPEN`, or `labels` lacks
`aw:queued`, call `noop` with the reason and stop.

## Scope

You may change only these files:

- `src/NuGet.Services.Status/**`
- `tests/NuGet.Services.Status.Tests/**`
- `Directory.Packages.props`: only the line for the package the issue names
- `Directory.Build.targets`

Pull request creation refuses any other file. A change to
`Directory.Packages.props` is expected for package-version findings; the PR is
flagged for human review because the file is protected, which is correct.

## Deprecated packages

If a finding is a deprecated package (for example `NuGet.0005`), a newer
version of the same package is not a fix when nuget.org deprecates it too.
Use the package's deprecation `alternatePackage` instead. For `xunit`, every
2.x version is deprecated as Legacy with alternate `xunit.v3`; migrate the
Status tests to xunit.v3 following
https://xunit.net/docs/getting-started/v3/migration: reference `xunit.v3`
instead of `xunit`, use a 3.x `xunit.runner.visualstudio`, set the test
project's `OutputType` to `Exe`, and fix any test code the migration needs.
In `Directory.Packages.props` add the new package's line and update the
runner's line; keep the old `xunit` line if other projects still use it.
Validate with the Status test project as described under Validation below.
Do not force a split: if the change exceeds `line_budget`, split it as
described below.

## Stay in your lane

Other workers run in parallel on other findings, so overlapping edits
conflict. Change only what your finding requires. Do not change
`TargetFramework(s)` unless your finding is `Project.0002` for that project.
Don't edit `Directory.Build.*` unless your finding requires it. If validation
needs an out-of-scope change, stop and report the issue as blocked with the
reason.

## Validation

`Status library CI` runs `dotnet test` on Windows, where net472 tests run.
This runner is Linux without Mono, so net472 tests cannot run here. Run the
issue's validation command when the project targets a framework that runs on
Linux; when it targets only net472, validate with
`dotnet build <project> -c Release` instead and say in the PR that CI runs the
tests. Never add a target framework just to run tests here.

## Plan the parts

- If the issue has a **Parts** section, each listed part is one pull request,
  in that order.
- Otherwise the issue is one part. If its change would exceed `line_budget`
  changed lines (additions plus deletions, see `git diff --shortstat`), split
  it into the fewest ordered parts that each stay within the budget.
- Never plan more than `max_parts` parts. If the work needs more, open no pull
  request and block the issue (see Deliver), saying it needs a human split.
- Part `k` uses branch `<branch_prefix><k>`, for example
  `modernize/c7-i27-p1`. Part 1 targets `main`; part `k` targets part `k-1`'s
  branch.
- **Every part must build and pass its own validation command on its own**,
  with only the earlier parts applied.

## Implement each part, in order

1. Start part 1 from `main`; start each later part from the previous part's
   branch: `git checkout -b <branch_prefix><k>`.
2. Make the smallest change that satisfies that part's acceptance criteria.
   Do not reformat unrelated code or edit anything under `.github/`.
3. Run that part's validation command. If it fails, fix the part and run it
   again, at most three attempts per part.
4. Check `git diff --shortstat` against the part's base is within
   `line_budget`, then commit. Run `git add <files>` and `git commit -m "<one line>"`
   as two separate commands, not chained with `&&`. Use a single plain
   message with no `<`, `>`, `$`, backticks or trailers such as
   `Co-authored-by`; the shell policy denies redirection-like characters.

## Deliver

- **Every part passed:** create one pull request per part, in order, with
  `branch` set to that part's branch, and for part `k > 1` `base` set to part
  `k-1`'s branch, `stack_position: k` and `stack_root: "main"`. Title: the
  issue title without its prefix, plus ` (part k of n)` when there is more
  than one part. Body:

  ```
  <only the last part: "Fixes #<issue>"; other parts: "Part <k> of <n> for #<issue>">

  ## Summary
  <one or two sentences about this part>

  ## What changed
  <bullets, one per file>

  ## Validation
  `<exact command>`: passed (<short result line, e.g. "Passed: 248, Failed: 0">)
  ```

  Then add label `aw:pr-opened` to the issue and remove `aw:queued`.

- **A part still fails, the work needs more than `max_parts` parts, or the
  issue is not implementable:** open no pull request. Add label `aw:blocked`
  to the issue, remove `aw:queued`, and add one comment that states the part,
  the command you ran, and the last relevant error lines.

This run is started by `workflow_dispatch`, so every label and comment
output must name the issue number explicitly (`item_number`). Marking an
issue blocked with an explanation is a completed run, not an incomplete one.

Never include tokens, secrets, environment dumps, or local machine paths in
pull requests or comments.