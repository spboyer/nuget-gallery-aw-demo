# Projects Relationship Graph

[← Back to the assessment index](../assessment.md)

Legend:
📦 SDK-style project
⚙️ Classic project

```mermaid
flowchart LR
    P1["<b>📦&nbsp;NuGet.Services.Status.Tests.csproj</b><br/><small>net472</small>"]
    P2["<b>📦&nbsp;NuGet.Services.Status.csproj</b><br/><small>net472;netstandard2.0</small>"]
    P1 --> P2
    click P1 "projects/NuGet.Services.Status.Tests.md"
    click P2 "projects/NuGet.Services.Status.md"

```

