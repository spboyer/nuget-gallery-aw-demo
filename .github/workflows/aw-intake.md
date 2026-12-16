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
3. List the repository's issues (open **and** closed) labeled `aw-demo`.
   An issue already exists for a finding if its body contains the same
   `Finding:` identifier. Never create a duplicate.
4. For each remaining finding, create one issue. Title: a short imperative
   summary. Body, exactly these sections:

   ```
   Finding: <identifier from the assessment>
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

5. If at least one open `aw-demo` issue labeled `aw:queued` exists after this
   run, dispatch the `aw-worker` workflow once with no inputs.
6. If the assessment files are missing or contain no usable finding, create
   nothing and report the problem with `noop` explaining why.
