# Agentic Workflow Factory: hello-world proposal

Status: design approved by Shayne on 2026-12-16. Planning only: no repository,
workflow, credentials, or settings have been changed. Repository creation and
implementation have not started.

## Goal

Show one understandable story using a standalone copy of NuGetGallery:

Modernization assessment -> three small issues -> one worker at a time -> tested pull requests.

The demo is successful when someone can see where the issues came from, what
the agent is doing, and what it delivered, without understanding the internals.
It is not a demonstration of upgrading the entire Gallery.

## Repository choice

Recommended: a new private `spboyer/nuget-gallery-aw-demo` repository, not a fork.
Copy a pinned snapshot of NuGet/NuGetGallery, preserving its license, notices,
and upstream commit attribution. Do not copy upstream credentials, settings,
or enable its existing deployment and publishing workflows.

Alternatives:

- Public personal repository: easier audience access, but exposes demo artifacts.
- Microsoft organization or full CAO control plane: potentially useful later,
  but unnecessary policy and operational dependencies for this sample.

A personal repository reduces organization-specific dependencies; it does not
remove GitHub permissions, Actions billing, engine authentication, or platform
restrictions. Verify those before building the demonstration.

## Smallest implementation

1. Assess one small library and its associated tests using the supported .NET
   modernization tooling. Preserve the assessment report. Choose the component
   after checking its dependencies and establishing a reproducible build.
   Do not start with the whole ASP.NET application or its cloud deployment.
2. Use one intake agentic workflow to turn that report into at most three
   independently implementable GitHub issues. Each issue includes the source
   finding, affected component, acceptance criteria, and validation command.
   A repeated intake must recognize existing issues rather than duplicate them.
3. Use one worker agentic workflow to take eligible issues sequentially, change
   code, run the focused validation, and create one linked PR per issue.
   Trigger it from successful trusted intake completion, with manual dispatch
   available for a predictable demonstration. Verify the supported handoff
   during the initial spike; do not assume bot-created issue events will chain.

The assessment itself is a preparation step unless the available modernization
tool exposes a verified unattended assessment interface. Do not claim that the
modernization tool natively creates GitHub issues: intake performs that step.

Use ordinary GitHub Actions for deterministic build/test commands. Keep agent
instructions short and use gh-aw safe outputs for GitHub writes.

## Canvas

Create one read-only "Agentic Workflow Factory" canvas, inspired by Central
Agentic Ops rather than reproducing its enterprise platform.

- Header: repository, current run, last refresh, and overall status.
- Summary: queued, working, PRs delivered, and blocked.
- Main table: issue, stage, current activity, start time, elapsed time,
  latest update, validation result, and PR link.
- Selected-item details: assessment finding, recent activity, and evidence links.

Use readable typography, restrained colors, strong contrast, explicit text
statuses, and working light/dark layouts. Show failed, unavailable, stale, and
empty data honestly. "PR opened" is delivered for this sample, not merged.

Read issues, Actions runs, and PRs from GitHub as the source of truth. Use a
small refresh loop and manual refresh; no database, event bus, separate backend
service, or synthetic success states. Automated workflows never open canvases.

## Gates and boundaries

Perform one setup preflight: owner access, Actions availability and budget,
agent engine credentials, PR creation permission, runner prerequisites, and
one successful component build.

After that, eligible demo issues may progress to PRs without per-issue human
approval. Keep permissions scoped to the demo repository, bound execution
time and output count, and stop with a visible blocker on failure. No automatic
retry loop, automatic merge, publishing, deployment, or production secrets.
Do not bypass required platform approvals or disable security protections.

## Delivery order and acceptance

1. Copy and baseline: standalone repository plus one reproducible component build.
2. Prove the loop: real assessment, at most three real issues, and at least one
   real PR with passing focused validation.
3. Add the canvas over the proven GitHub evidence and a short demo walkthrough.

Do not build the canvas or expand the workflow until the first issue-to-PR
path works. Stop at this scope: two agentic workflows, one worker at a time,
one repository, one canvas, and no deployment.

## Implementation checkpoints

Execute these in order when implementation is requested:

1. Verify account and execution readiness before investing in setup. Confirm
   the destination name is available, the authenticated owner is spboyer,
   Actions and engine access work, and the runner can build the selected
   component. Report any spending or permission blocker explicitly.
2. Create the private standalone repository from a pinned source snapshot.
   Keep upstream workflows inert until individually reviewed; enable only
   the demo workflows and the necessary focused build. Record the source SHA.
3. Generate an assessment for the selected component. Retain the report and
   choose at most three small findings that can be validated independently.
   If unattended assessment is unsupported, document the one-time assessment
   preparation instead of adding an invented automation layer.
4. Implement and compile the intake and worker workflows. Prove one real
   issue-to-PR run before processing the remaining issues. Verify rerunning
   does not duplicate issues or PRs, and failure becomes a visible blocker.
5. Add the canvas using real GitHub evidence. Confirm it distinguishes a
   running job, a failed job, unavailable data, and an opened PR. Confirm the
   timestamps and evidence links match GitHub.
6. Document one short demonstration: prepare assessment, start intake,
   observe work, inspect PR and validation. Stop without merging or deploying.

Commit this approved design and its implementation checklist in the new
repository's isolated coding session after the repository exists. Do not
modify the user's primary checkouts during planning.

## Verified references

- Source and setup: https://github.com/NuGet/NuGetGallery
- Agentic Workflows: https://github.com/github/gh-aw
- Trigger reference: https://github.github.com/gh-aw/reference/triggers/
- Central Agentic Ops: https://github.com/githubnext/gh-cao
- Operational dashboard guidance: https://github.com/githubnext/gh-cao/blob/main/docs/dashboard.md
- Microsoft documents Upgrade Assistant as deprecated in favor of GitHub
  Copilot modernization:
  https://learn.microsoft.com/en-us/dotnet/core/porting/upgrade-assistant-analyze-overview

References inspected on 2026-12-16. Repository-specific settings, billing,
modernization automation support, and runner feasibility remain to be verified.
