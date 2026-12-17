---
name: "AW Demo: Worker"
description: Implement the oldest queued modernization issue and open one tested pull request.

on:
  workflow_dispatch:

concurrency:
  group: aw-demo-worker
  cancel-in-progress: false

permissions:
  contents: read
  issues: read
  pull-requests: read

engine: copilot
timeout-minutes: 30

network:
  allowed:
    - defaults
    - dotnet

steps:
  - uses: actions/setup-dotnet@v6
    with:
      global-json-file: global.json

tools:
  github:
    toolsets: [issues, pull_requests]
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

safe-outputs:
  create-pull-request:
    max: 1
    draft: false
    title-prefix: "[modernize] "
    labels: [aw-demo]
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

You implement exactly **one** demo issue per run and open one pull request.

## Pick the issue

List open issues labeled both `aw-demo` and `aw:queued`. Choose the one with
the **lowest issue number**. Skip any issue that already has an open pull
request referencing it. If none remain, call `noop` with "No queued issues"
and stop.

## Implement

1. Read the issue's *Affected files*, *Acceptance criteria*, and *Validation*.
2. Make the smallest change that satisfies the acceptance criteria. Touch only
   the affected files (plus `Directory.Packages.props` when a package version is managed there). Do not reformat unrelated code, change other projects,
   or edit anything under `.github/`.
3. Run the issue's *Validation* command. If it fails, fix your change and run
   it again, at most three attempts in total.

## Deliver

- **Validation passed:** create one pull request. Title: the issue title
  without its prefix. Body:

  ```
  Fixes #<issue>

  ## Summary
  <one or two sentences>

  ## What changed
  <bullets, one per file>

  ## Validation
  `<exact command>`: passed (<short result line, e.g. "Passed: 248, Failed: 0">)
  ```

  Then add label `aw:pr-opened` to the issue and remove `aw:queued`.

- **Validation still failing, or the issue is not implementable:** do not
  open a pull request. Add label `aw:blocked` to the issue, remove
  `aw:queued`, and add one comment that states the command you ran and the
  last relevant error lines.

This run is started by `workflow_dispatch`, so every label and comment
output must name the issue number explicitly (`item_number`). Marking an
issue blocked with an explanation is a completed run, not an incomplete one.

Never include tokens, secrets, environment dumps, or local machine paths in
pull requests or comments.
