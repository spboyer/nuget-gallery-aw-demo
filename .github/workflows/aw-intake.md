---
name: "AW Demo: Intake"
description: Turn the .NET modernization assessment into at most three implementable issues.

on:
  workflow_dispatch:

permissions:
  contents: read
  issues: read
  pull-requests: read

engine: copilot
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
    labels: [aw-demo, "aw:queued"]
    title-prefix: "[modernize] "
  dispatch-workflow:
    workflows: [aw-worker]
    max: 1
---

# Modernization intake

You convert an existing .NET modernization assessment into GitHub issues
for a demo. You do not analyze code yourself and you never invent findings.

## Source

The assessment for `src/NuGet.Services.Status` and
`tests/NuGet.Services.Status.Tests` was produced by GitHub Copilot
modernization (the `upgrade-agent` plugin) and committed under
`aw-demo/assessment/`. Read `aw-demo/assessment/README.md` first: it names the
tool-generated files to use as the source of truth. Use only those files.

## Steps

1. Read the tool-generated assessment files named in the README.
2. Pick at most **three** findings that are small, independent, and each
   verifiable with one focused command. Prefer the smallest changes. Skip
   anything that needs changes outside the two projects above unless the
   assessment says it is required for them to build.
3. Give each finding a **finding key**: `<rule id>@<project directory>`, for
   example `Project.0002@src/NuGet.Services.Status`. A rule id can appear in
   several projects, so the project directory is required.
4. Read `/tmp/gh-aw/existing-findings.json`. It lists the finding keys that
   already have an issue in this demo cycle (open or closed), and it is the
   only duplicate check: do not search or read other issues. Skip every
   finding whose key is listed. If the file is an empty list, nothing exists
   yet.
5. For each remaining finding, create one issue. Title: a short imperative
   summary. Body, exactly these sections:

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
   ```

6. If you created at least one issue, dispatch the `aw-worker` workflow once
   with no inputs.
7. If every usable finding already has an issue, create nothing and call
   `noop` with "All findings already have issues". If the assessment files are
   missing or contain no usable finding, create nothing and explain why with
   `noop`.
