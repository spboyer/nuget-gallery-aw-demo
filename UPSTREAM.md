# Upstream attribution

This repository is a standalone copy (not a fork) of
[NuGet/NuGetGallery](https://github.com/NuGet/NuGetGallery), used only to
demonstrate GitHub Agentic Workflows on a real .NET codebase.

| Field | Value |
|---|---|
| Upstream | https://github.com/NuGet/NuGetGallery |
| Commit | `e7340a6efd1b81e20fbd6d1406575009b6685d80` |
| Commit date | 2026-12-15 |
| Imported | 2026-12-16 |
| License | Apache-2.0 (see `LICENSE.txt`) |

`LICENSE.txt`, `COPYRIGHT.txt`, `CREDITS.txt`, and all source headers are
preserved unchanged. Copyright remains with the .NET Foundation and
contributors.

## Changes from upstream

- Upstream automation is kept for reference in `.github/upstream-inert/` and
  does not run here: the full CI, Copilot setup steps, the reaction-based
  prioritization job, CODEOWNERS, and the resource-management policy.
- Added the demo: `.github/workflows/status-lib-ci.yml`, the agentic workflows
  in `.github/workflows/`, and everything under `aw-demo/`.

Nothing here is deployed, published, or signed.
