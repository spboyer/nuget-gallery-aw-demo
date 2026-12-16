# tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj

[← Back to the assessment index](../../assessment.md)

## Project Info

- **Current Target Framework:** net472
- **Proposed Target Framework:** net10.0
- **SDK-style**: True
- **Project Kind:** ClassLibrary
- **Dependencies**: 1
- **Dependants**: 0
- **Number of Files**: 13
- **Number of Files with Incidents**: 1
- **Lines of Code**: 1024
- **Estimated LOC to modify**: 0+ (at least 0.0% of the project)

## Related Projects

**Depends on (1)** — projects this one references:

- [src\NuGet.Services.Status\NuGet.Services.Status.csproj](../projects/NuGet.Services.Status.md)

## Dependency Graph

Legend:
📦 SDK-style project
⚙️ Classic project

```mermaid
flowchart TB
    subgraph current["NuGet.Services.Status.Tests.csproj"]
        MAIN["<b>📦&nbsp;NuGet.Services.Status.Tests.csproj</b><br/><small>net472</small>"]
        click MAIN "../projects/NuGet.Services.Status.Tests.md"
    end
    subgraph downstream["Dependencies (1)"]
        P2["<b>📦&nbsp;NuGet.Services.Status.csproj</b><br/><small>net472;netstandard2.0</small>"]
        click P2 "../projects/NuGet.Services.Status.md"
    end
    MAIN --> P2

```

## API Compatibility

| Category | Count | Impact |
| :--- | :---: | :--- |
| 🔴 Binary Incompatible | 0 | High - Require code changes |
| 🟡 Source Incompatible | 0 | Medium - Needs re-compilation and potential conflicting API error fixing |
| 🔵 Behavioral change | 0 | Low - Behavioral changes that may require testing at runtime |
| ✅ Compatible | 1114 |  |
| ***Total APIs Analyzed*** | ***1114*** |  |

## NuGet Package Issues

| Package | Current Version | Suggested Version | Severity | Issue |
| :--- | :---: | :---: | :---: | :--- |
| xunit | 2.9.0 | — | 🔵 Optional | NuGet package is deprecated |

Every project affected by these packages, and the versions the repository settles on: [aggregate NuGet packages](../nuget/aggregate-packages.md).

