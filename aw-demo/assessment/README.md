# Modernization assessment

## Intake source (tool output)

`copilot-modernization/net10.0/` is the unmodified output of **GitHub Copilot
modernization**: the `upgrade-agent` Copilot CLI plugin v1.1.946
(`microsoft/upgrade-agent-plugins`). It was run unattended on 2026-12-16 with:

```
copilot --agent=upgrade-agent:upgrade --allow-all-tools --no-ask-user -p "<assess-only prompt>"
```

Scope: `src/NuGet.Services.Status` and `tests/NuGet.Services.Status.Tests`.
Target: .NET 10.

One edit was made: absolute local machine paths in two project detail pages
were rewritten as repository-relative paths, because this repository is
public. No findings, counts, or headings were changed.

The intake workflow uses only these files:

- `copilot-modernization/net10.0/assessment.csv`: one row per finding.
  Each row's identifier is `<Issue ID> <Project Path>`, for example
  `Project.0002 tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj`,
  because the same Issue ID can apply to more than one project.
- `copilot-modernization/net10.0/assessment.md` and the pages under
  `assessment/` give context for each finding.

When more than three findings exist, prefer the `Mandatory` severity first,
then `Potential`, then `Optional`.

## Not an intake source

`manual-findings.md` was written by hand on 2026-12-16 from manual inspection
and probe builds, while the modernization tool's MCP server was failing to
start. A cold `dnx` package cache exceeded the 60-second MCP handshake. This
file is kept for reference only. It is not tool output, and it must not be
used to create issues.
