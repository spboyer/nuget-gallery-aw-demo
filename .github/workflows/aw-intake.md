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
  actions: read

engine: copilot
model: router/economy
timeout-minutes: 15
# Observed 1.5-3 AIC per run.
max-ai-credits: 10
max-daily-ai-credits: 100

imports:
  - shared/azure-monitor-otel.md

# gh-aw only wires workload-identity from the main workflow, not imports.
observability:
  otlp:
    workload-identity:
      provider: azure
      azure-tenant-id: ${{ vars.AZURE_TENANT_ID }}
      azure-client-id: ${{ vars.AZURE_CLIENT_ID }}
      azure-cloud: public

# Deduplication is deterministic: integrity filtering can hide bodies of
# bot-authored issues from the agent, so read finding keys here instead.
steps:
  - name: Load assessment
    env:
      GH_TOKEN: ${{ github.token }}
    run: |
      # Latest successful AW Demo: Assessment artifact, else the committed copy.
      dest=/tmp/gh-aw/assessment
      mkdir -p "$dest"
      run=$(gh run list -R "$GITHUB_REPOSITORY" --workflow aw-assessment.yml --status success -L 1 \
        --json databaseId --jq '.[0].databaseId // empty')
      if [ -n "$run" ] && gh run download "$run" -R "$GITHUB_REPOSITORY" -n modernization-assessment -D "$dest"; then
        echo "source=artifact run $run" | tee "$dest/SOURCE"
      else
        src=aw-demo/assessment/copilot-modernization/net10.0
        cp "$src/assessment.json" "$src/assessment.md" "$src/assessment.csv" "$src/assessment/project-graph.md" "$dest/"
        cp -r "$src/assessment" "$dest/pages"
        echo "source=committed $src" | tee "$dest/SOURCE"
      fi
      ls "$dest"
  - name: List existing finding keys
    env:
      GH_TOKEN: ${{ github.token }}
    run: |
      mkdir -p /tmp/gh-aw
      gh issue list -R "$GITHUB_REPOSITORY" --label aw-demo --state all -L 200 --json number,state,body \
        | jq '[.[] | {number, state, findings: [(.body // "") | scan("(?m)^Finding:[ \\t]*(\\S+)")[0]]}
              | select(.findings | length > 0)]' > /tmp/gh-aw/existing-findings.json
      echo "Existing finding keys:"
      jq -r '.[] | "#\(.number) \(.state) \(.findings | join(" "))"' /tmp/gh-aw/existing-findings.json

tools:
  github:
    toolsets: [issues]

# The sanitizer strips HTML comments written by the agent, so the canvas
# marker is stamped here from the issue's Finding line and number.
jobs:
  stamp_markers:
    needs: [safe_outputs]
    runs-on: ubuntu-latest
    permissions:
      issues: write
    steps:
      - name: Stamp aw-factory marker on this cycle's issues
        env:
          GH_TOKEN: ${{ github.token }}
          CYCLE: ${{ inputs.cycle }}
        run: |
          gh issue list -R "$GITHUB_REPOSITORY" --label "aw-cycle:$CYCLE" --label aw-demo --state open -L 50 \
            --json number --jq '.[].number' | while read -r number; do
            gh issue view "$number" -R "$GITHUB_REPOSITORY" --json body --jq '.body // ""' > /tmp/body.md
            if grep -q '<!-- aw-factory ' /tmp/body.md; then echo "#$number already stamped"; continue; fi
            findings=$(grep -oP '^Finding:\s*\K\S+' /tmp/body.md | jq -R . | jq -sc .)
            if [ "$findings" = "[]" ]; then echo "::warning::#$number has no Finding line; not stamped"; continue; fi
            marker=$(jq -cn --arg cycle "$CYCLE" --argjson findings "$findings" --argjson issue "$number" \
              '{v:1, cycle:$cycle, finding:$findings[0], findings:$findings, issue:$issue, stack:null}')
            printf '\n\n<!-- aw-factory %s -->\n' "$marker" >> /tmp/body.md
            gh issue edit "$number" -R "$GITHUB_REPOSITORY" --body-file /tmp/body.md
            echo "Stamped #$number: $marker"
          done

safe-outputs:
  create-issue:
    max: 3
    require-temporary-id: true
    labels: [aw-demo, "aw:queued", "aw-cycle:${{ inputs.cycle }}"]
    title-prefix: "[modernize] "
  dispatch-workflow:
    workflows: [aw-worker]
    max: 3
    # Dispatch workers on the ref intake ran on (default allows only main).
    allowed-refs: ["${{ github.ref }}"]
---

# Modernization intake

You convert an existing .NET modernization assessment into GitHub issues
for a demo, then start one worker per new issue. You do not analyze code
yourself and you never invent findings. This demo cycle is
`${{ inputs.cycle }}`.

## Source

The assessment for `src/NuGet.Services.Status` and
`tests/NuGet.Services.Status.Tests` was produced by GitHub Copilot
modernization (the `upgrade-agent` plugin). It is already loaded into
`/tmp/gh-aw/assessment/`: `assessment.csv` (one row per finding),
`assessment.md`, `project-graph.md`, and detail pages under `pages/`.
`SOURCE` says whether it came from the latest `AW Demo: Assessment` artifact
or the committed copy. `aw-demo/assessment/README.md` explains the files.
Use only these files.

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

1. Read the assessment files in `/tmp/gh-aw/assessment/`.
2. Give each finding a **finding key**: `<rule id>@<project directory>`, for
   example `Project.0002@src/NuGet.Services.Status`. A rule id can appear in
   several projects, so the project directory is required.
3. Read `/tmp/gh-aw/existing-findings.json`. Each entry lists the finding
   keys (`findings`) that already have an issue, open or closed. It is the
   only duplicate check: do not search or read other issues. Drop every
   finding whose key is listed anywhere in it. An empty list means nothing
   exists yet.
4. **Group ordered findings.** When the same rule applies to several
   projects and `project-graph.md` orders those projects (a project before
   the projects that depend on it), make them **one** work item whose parts
   follow that order. Example: `Project.0002` for the library, then for its
   tests. Every other finding is its own work item.
5. Pick at most **three** in-scope work items, each part verifiable with one
   focused command. Prefer the smallest changes. Items beyond three wait for
   the next intake run.
6. Create one issue per work item with `temporary_id` `aw_item1`, `aw_item2`,
   `aw_item3` in order, and no extra labels. Title: a short imperative
   summary that describes the finding. Never name a target or fix version
   that is not in the assessment data. For a deprecated package, name the
   current version and the alternate package from the deprecation message
   (for example "All future feature work has moved onto v3" means
   `xunit.v3`), never a newer version of the same deprecated package, for
   example `Replace deprecated xunit 2.9.0 (alternate: xunit.v3) in
   NuGet.Services.Status.Tests`. Body, exactly:

   ```
   Finding: <finding key>
   <one more "Finding: <key>" line per additional finding, in part order>
   Source: <assessment file name, plus the SOURCE line> (GitHub Copilot modernization)

   ## Problem
   <what the assessment reports, quoted or closely paraphrased>

   ## Affected files
   <list>

   ## Parts
   <only for grouped items: "1. <finding key>: <what changes>", one per
   part, in dependency order. Omit this section for a single finding.>

   ## Acceptance criteria
   <2-4 checkable bullets>

   ## Validation
   <one command per part (prefix "Part k:" for grouped items) that runs on
   Linux with the .NET 10 SDK, e.g.
   `dotnet build src/NuGet.Services.Status/NuGet.Services.Status.csproj -c Release`
   or, only when the project targets net10.0 after that part,
   `dotnet test tests/NuGet.Services.Status.Tests/NuGet.Services.Status.Tests.csproj -c Release -f net10.0`.
   net472-only projects can only be built on Linux; CI runs their tests>
   ```

7. For **each** issue you created, dispatch `aw-worker` once, with
   `depends-on` set to that issue's `create_issue` output id and inputs
   `{"issue_number": "#aw_itemN", "cycle": "${{ inputs.cycle }}"}`, where
   `aw_itemN` is that issue's temporary id. The workers run in parallel.
8. If every in-scope finding already has an issue, create nothing and call
   `noop` with "All findings already have issues". If the assessment files are
   missing or contain no usable finding, create nothing and explain why with
   `noop`.