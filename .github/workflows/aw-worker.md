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
      gh issue view "$ISSUE" -R "$GITHUB_REPOSITORY" --json number,title,state,body,labels \
        | jq --arg cycle "$CYCLE" '{number, title, state, body, labels: [.labels[].name], cycle: $cycle,
            finding: ((.body // "") | capture("(?m)^Finding:\\s*(?<k>\\S+)").k // null),
            branch: "modernize/\($cycle)-i\(.number)-p1"}' > /tmp/gh-aw/work-item.json
      jq '{number, title, state, labels, cycle, finding, branch}' /tmp/gh-aw/work-item.json
  - uses: actions/setup-dotnet@v6
    with:
      global-json-file: global.json
  - name: Load work item
    env:
      GH_TOKEN: ${{ github.token }}
      ISSUE: ${{ inputs.issue_number }}
      CYCLE: ${{ inputs.cycle }}
    run: |
      mkdir -p /tmp/gh-aw
      gh issue view "$ISSUE" -R "$GITHUB_REPOSITORY" --json number,title,state,body,labels \
        | jq --arg cycle "$CYCLE" '{number, title, state, body, labels: [.labels[].name], cycle: $cycle,
            finding: ((.body // "") | capture("(?m)^Finding:\\s*(?<k>\\S+)").k // null),
            branch: "modernize/\($cycle)-i\(.number)-p1"}' > /tmp/gh-aw/work-item.json
      jq '{number, title, state, labels, cycle, finding, branch}' /tmp/gh-aw/work-item.json

# The sanitizer strips HTML comments written by the agent, so the canvas
# marker is stamped here from deterministic data (inputs and branch names).
jobs:
  stamp_marker:
    needs: [safe_outputs]
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
      issues: read
    steps:
      - name: Stamp aw-factory marker on this issue's PRs
        env:
          GH_TOKEN: ${{ github.token }}
          ISSUE: ${{ inputs.issue_number }}
          CYCLE: ${{ inputs.cycle }}
        run: |
          prefix="modernize/${CYCLE}-i${ISSUE}-p"
          finding=$(gh issue view "$ISSUE" -R "$GITHUB_REPOSITORY" --json body \
            --jq '(.body // "") | capture("(?m)^Finding:\\s*(?<k>\\S+)").k // ""')
          gh pr list -R "$GITHUB_REPOSITORY" --state open -L 50 --json number,headRefName,baseRefName \
            --jq "[.[] | select(.headRefName | startswith(\"$prefix\"))]" > /tmp/prs.json
          of=$(jq length /tmp/prs.json)
          echo "Found $of PR(s) for #$ISSUE in $CYCLE"
          jq -c '.[]' /tmp/prs.json | while read -r pr; do
            number=$(jq -r .number <<<"$pr")
            gh pr view "$number" -R "$GITHUB_REPOSITORY" --json body --jq '.body // ""' > /tmp/body.md
            if grep -q '<!-- aw-factory ' /tmp/body.md; then echo "PR #$number already stamped"; continue; fi
            marker=$(jq -cn --arg cycle "$CYCLE" --arg finding "$finding" --argjson issue "$ISSUE" --argjson of "$of" \
              --argjson pr "$pr" '{v:1, cycle:$cycle, finding:$finding, issue:$issue,
                stack:{root:"main", position:($pr.headRefName | capture("-p(?<p>[0-9]+)$").p | tonumber), of:$of, base:$pr.baseRefName}}')
            printf '\n\n<!-- aw-factory %s -->\n' "$marker" >> /tmp/body.md
            gh pr edit "$number" -R "$GITHUB_REPOSITORY" --body-file /tmp/body.md
            echo "Stamped PR #$number: $marker"
          done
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
    max: 1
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

You implement exactly **one** demo issue and open one pull request. Several
workers run at the same time on different issues, so touch only your issue.

## Your work item

Read `/tmp/gh-aw/work-item.json`. It holds your issue (`number`, `title`,
`body`, `labels`), the demo `cycle`, the issue's `finding` key, and the
`branch` name you must use. Do not search or list other issues or pull
requests. If `state` is not `OPEN`, or `labels` lacks `aw:queued`, call `noop`
with the reason and stop.

## Scope

You may change only these files:

- `src/NuGet.Services.Status/**`
- `tests/NuGet.Services.Status.Tests/**`
- `Directory.Packages.props`: only the line for the package the issue names
- `Directory.Build.targets`

Pull request creation refuses any other file. A change to
`Directory.Packages.props` is expected for package-version findings; the PR is
flagged for human review because the file is protected, which is correct.

## Implement

1. Read the issue's *Affected files*, *Acceptance criteria*, and *Validation*.
2. Make the smallest change that satisfies the acceptance criteria. Do not
   reformat unrelated code or edit anything under `.github/`.
3. Run the issue's *Validation* command. If it fails, fix your change and run
   it again, at most three attempts in total.

## Deliver

- **Validation passed:** create one pull request with `branch` set to the
  work item's `branch`. Title: the issue title without its prefix. Body:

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