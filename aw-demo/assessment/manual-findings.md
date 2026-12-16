# NuGet.Services.Status: .NET 10 upgrade assessment findings

| Field | Value |
|---|---|
| Tool / agent | GitHub Copilot Modernization Agent (`modernize-dotnet` plugin, deprecated in favor of `upgrade-agent`). Plugin version: not reported, because the MCP server never initialized. |
| Native assessment tool | `Modernization` MCP server (`generate_dotnet_upgrade_assessment`). **FAILED**: `get_state` / `get_scenarios` returned *"MCP server 'Modernization': failed to initialize MCP client: MCP lifecycle negotiation did not complete within 60000 ms"* on 3 attempts. No native artifacts (assessment.md / .github/upgrades) were produced. |
| Method | **Manual inspection, verified.** I read the project files and the central props/targets, ran a baseline build, and ran non-mutating net10.0 probe builds and tests. The probes used MSBuild global properties (`-p:TargetFramework(s)=...`) and a throwaway `-p:CustomAfterMicrosoftCommonTargets=%TEMP%\...` file, with `--artifacts-path %TEMP%\status-assess`. No repository files were modified. |
| Date | 2026-12-16 |
| SDK | 10.0.101 (global.json: 10.0.100, rollForward latestFeature) |
| Target | net10.0 |
| Scope | `src\NuGet.Services.Status\NuGet.Services.Status.csproj` (net472;netstandard2.0) and `tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj` (net472). Shared files are read only where they affect these two projects: `Directory.Packages.props` and `Directory.Build.targets`. |

## Baseline (verified)
- `dotnet build tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj`: succeeds with 0 errors and 4 warnings (NU1507 and the NetAnalyzers version warning; see F4).
- Restore/test runs also emit NU1902 for transitive `Microsoft.Build.Tasks.Git` 8.0.0 (see F5).
- Library source scan: no `BinaryFormatter`, `[Serializable]`, `AppDomain`, Remoting, `System.Web`, `ConfigurationManager`, or `#if` usage. The library compiles unchanged for net10.0. Newtonsoft.Json 13.0.3 resolves for net10.0.

## Findings (smallest first)

### F1: Test project lacks Microsoft.NET.Test.Sdk, so it cannot run on .NET (Core) testhost
- **Files:** `tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj`
- **Evidence:** The csproj references only `Moq`, `xunit` and `xunit.runner.visualstudio`. When I built it as net10.0 (`-p:TargetFramework(s)=net10.0`), compilation succeeded, but `dotnet test` aborted: *"An assembly specified in the application dependencies manifest (NuGet.Services.Status.Tests.deps.json) was not found: package: 'Castle.Core', version: '5.1.1', path: 'lib/net6.0/Castle.Core.dll'"*. The test SDK is missing, so dependencies are not copied locally and no test-host entry point is generated. `Microsoft.NET.Test.Sdk` 17.10.0 is already centrally versioned in `Directory.Packages.props` (line 94).
- **Recommended change:** Add `<PackageReference Include="Microsoft.NET.Test.Sdk" />` with no version, since CPM supplies it. This is a prerequisite for F2.
- **Validation:** `dotnet test tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj` should still pass 248/248 on net472. I verified this with the package injected.

### F2: Add net10.0 to the test project so the tests run cross-platform
- **Files:** `tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj`
- **Evidence:** It currently has `<TargetFramework>net472</TargetFramework>`, which runs on Windows/.NET Framework only. With F1 applied, the net10.0 probe ran **Passed 248, Failed 0** (net10.0). It consumed the library's netstandard2.0 asset. xunit 2.9.0, xunit.runner.visualstudio 2.8.2 and Moq 4.20.70 all work on net10.0.
- **Recommended change:** `<TargetFrameworks>net472;net10.0</TargetFrameworks>` (or `net10.0` alone if net472 test coverage isn't needed).
- **Validation:** `dotnet test tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj -f net10.0` should pass 248 tests.

### F3: Add a net10.0 target to the library
- **Files:** `src\NuGet.Services.Status\NuGet.Services.Status.csproj`
- **Evidence:** It has `<TargetFrameworks>net472;netstandard2.0</TargetFrameworks>`. The probe `dotnet build src\NuGet.Services.Status\NuGet.Services.Status.csproj -p:TargetFrameworks=net10.0` produced **Build succeeded, 0 errors**, with no CS/CA warnings. The only warnings were the shared ones in F4 and F5. No source changes are needed.
- **Recommended change:** `<TargetFrameworks>net472;netstandard2.0;net10.0</TargetFrameworks>`. Keep netstandard2.0/net472 for existing .NET Framework consumers. Once both F2 and F3 are in, the net10.0 test TFM picks the net10.0 library asset.
- **Validation:** `dotnet build src\NuGet.Services.Status\NuGet.Services.Status.csproj -f net10.0`, then `dotnet test tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj -f net10.0`.

### F4: Microsoft.CodeAnalysis.NetAnalyzers 8.0.0 is older than the SDK 10 analyzers
- **Files:** `Directory.Packages.props` (line 69, `Version="8.0.0"`); the reference is added to every project by `Directory.Build.targets`.
- **Evidence:** Every build of both projects, for each TFM, warns: *"The .NET SDK has newer analyzers with version '10.0.101' than what version '8.0.0' of 'Microsoft.CodeAnalysis.NetAnalyzers' package provides. Update or remove this package reference."* I probed with `PackageVersion Update ... Version="10.0.101"`, a version that exists on nuget.org. The warning disappeared, no new CA warnings appeared in these two projects, and the tests still passed 248/248 on net472.
- **Recommended change:** Bump to `10.0.101` to match the SDK, or remove the explicit package and rely on the SDK-bundled analyzers. ⚠ This is a repo-wide central change: other projects may surface new CA diagnostics, so validate the wider solution before merging. If you need to keep it scoped, override the version only for these projects (e.g. `VersionOverride`).
- **Validation:** `dotnet build tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj 2>&1 | Select-String "newer analyzers"` should return no output.

### F5: Transitive vulnerable Microsoft.Build.Tasks.Git 8.0.0 via Microsoft.SourceLink.GitHub 8.0.0
- **Files:** `Directory.Packages.props` (line 104, `Microsoft.SourceLink.GitHub` `Version="8.0.0"`); referenced from `Directory.Build.targets`.
- **Evidence:** Restore emits `warning NU1902: Package 'Microsoft.Build.Tasks.Git' 8.0.0 has a known moderate severity vulnerability, https://github.com/advisories/GHSA-23fw-v26w-5fgq` for both projects and all TFMs. In the probe, setting SourceLink to 10.0.101 resolved 10.0.102 (10.0.101 is not published) and the NU1902 warning disappeared. The build and tests still passed 248/248 on net472.
- **Recommended change:** Set `Microsoft.SourceLink.GitHub` to an exact published version, `10.0.102` or newer. Specifying an exact version avoids a NU1603 warning. ⚠ This is also a repo-wide central change. It is build-time only (PrivateAssets=all), so the risk is low.
- **Validation:** `dotnet restore tests\NuGet.Services.Status.Tests\NuGet.Services.Status.Tests.csproj --force 2>&1 | Select-String "NU1902|NU1603"` should return no output.

## Observed but out of scope
- `NU1507` (3 package sources with CPM and no package source mapping) comes from repo/user `NuGet.config` configuration, not from these projects. Left as is.
