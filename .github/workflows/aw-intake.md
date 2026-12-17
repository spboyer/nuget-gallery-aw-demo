---
name: "AW Demo: Intake"
description: Turn the .NET modernization assessment into at most three issues and start one worker per issue.
run-name: "AW Intake (${{ inputs.cycle }})"

on:
  workflow_dispatch:
    inputs:
      cycle:
        description: "Demo cycle id, e.g. c12 (AW Demo: Reset passes it)"
        required: true
        type: string

# Two intakes at once could both miss each other's issues and duplicate them.
concurrency:
  group: aw-intake
  cancel-in-progress: false
  job-discriminator: ${{ github.run_id }}

permissions:
  contents: read
  issues: read
  pull-requests: read

engine: copilot
model: router/economy
timeout-minutes: 15

# Deduplication is deterministic: integrity filtering can hide bodies of
# bot-authored issues from the agent, so read finding keys here instead.
steps:
  - name: List existing finding keys
    env:
      GH_TOKEN: ${{ github.token }}
    run: |
      mkdir -p /tmp/gh-aw
      gh issue list -R "$GITHUB_REPOSITORY" --label aw-demo --state all -L 200 --json number,state,body \
        | jq '[.[] | {number, state, finding: ((.body // "") | capture("(?m)^Finding:\\s*(?<k>\\S+)").k // null)}
              | select(.finding != null)]' > /tmp/gh-aw/existing-findings.json
      echo "Existing finding keys:"
      jq -r '.[] | "#\(.number) \(.state) \(.finding)"' /tmp/gh-aw/existing-findings.json

tools:
  github:
    toolsets: [issues]

safe-outputs:
  create-issue:
    max: 3
    require-temporary-id: true
    labels: [aw-demo, "aw:queued", "aw-cycle:${{ inputs.cycle }}"]
    title-prefix: "[modernize] "
  dispatch-workflow:
    workflows: [aw-worker]
    max: 3
---

# Modernization intake

You convert an existing .NET modernization assessment into GitHub issues
for a demo, then start one worker per new issue. You do not analyze code
yourself and you never invent findings. This demo cycle is
`${{ inputs.cycle }}`.

## Source

The assessment for `src/NuGet.Services.Status` and
`tests/NuGet.Services.Status.Tests` was produced by GitHub Copilot
modernization (the `upgrade-agent` plugin) and committed under
`aw-demo/assessment/`. Read `aw-demo/assessment/README.md` first: it names the
tool-generated files to use as the source of truth. Use only those files.

## Scope

A finding is in scope if fixing it changes only these files:

- `src/NuGet.Services.Status/**`
- `tests/NuGet.Services.Status.Tests/**`
- `Directory.Packages.props`: only the line for a package those projects use
- `Directory.Build.targets`

Package-version findings for packages those projects use are in scope. The
worker's pull request creation enforces this same list. Decide scope once,
before creating issues; never second-guess an issue after creating it.

## Steps

1. Read the tool-generated assessment files named in the README.
2. Pick at most **three** in-scope findings, each verifiable with one focused
   command. Prefer the smallest changes.
3. Give each finding a **finding key**: `<rule id>@<project directory>`, for
   example `Project.0002@src/NuGet.Services.Status`. A rule id can appear in
   several projects, so the project directory is required.
4. Read `/tmp/gh-aw/existing-findings.json`. It lists the finding keys that
   already have an issue (open or closed), and it is the only duplicate
   check: do not search or read other issues. Skip every finding whose key is
   listed. If the file is an empty list, nothing exists yet.
5. For each remaining finding, create one issue with `temporary_id`
   `aw_item1`, `aw_item2`, `aw_item3` in order, and no extra labels. Title: a
   short imperative summary. Body, exactly:

   ```
   Finding: <finding key>
   Source: <path to the assessment file> (GitHub Copilot modernization)

   ## Problem
   <what the assessment reports, quoted or closely paraphrased>

   ## Affected files
   <list>

   ## Acceptance criteria
   <2-4 checkable bullets>

   ## Validation
   <one command that runs on Linux with the .NET 10 SDK, e.g.
   `dotnet build src/NuGet.Services.Status/NuGet.Services.Status.csproj -c Release`
   or `dotnet test tests/NuGet.Services.Status.Tests/NuGet.Services.Status.Tests.csproj -c Release -f net10.0`>

   <!-- aw-factory {"v":1,"cycle":"${{ inputs.cycle }}","finding":"<finding key>","issue":null,"stack":null} -->
   ```

6. For **each** issue you created, dispatch `aw-worker` once, with
   `depends-on` set to that issue's `create_issue` output id and inputs
   `{"issue_number": "#aw_itemN", "cycle": "${{ inputs.cycle }}"}`, where
   `aw_itemN` is that issue's temporary id. The workers run in parallel.
7. If every in-scope finding already has an issue, create nothing and call
   `noop` with "All findings already have issues". If the assessment files are
   missing or contain no usable finding, create nothing and explain why with
   `noop`.