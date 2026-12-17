<#
.SYNOPSIS
  Reset the Agentic Workflow Factory demo and start it again from the assessment.

.DESCRIPTION
  1. Runs the "AW Demo: Reset" workflow and waits for it.
  2. With -Assess, regenerates the .NET modernization assessment locally with
     GitHub Copilot modernization and copies it into aw-demo/assessment/.
     Intake reads the assessment from main, so if it changed you must commit
     and push it before intake runs; the script stops and tells you.
  3. Dispatches "AW Demo: Assessment", which publishes the
     modernization-assessment artifact and then dispatches "AW Demo: Intake";
     intake creates fresh issues and starts up to three workers.

  -DryRun only runs the reset as a dry run; its run summary lists what it
  would change.

.EXAMPLE
  ./aw-demo/scripts/restart-demo.ps1 -DryRun
  ./aw-demo/scripts/restart-demo.ps1
  ./aw-demo/scripts/restart-demo.ps1 -Assess
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Assess,
    [string]$Repo = 'spboyer/nuget-gallery-aw-demo'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$AssessmentProjects = 'src/NuGet.Services.Status/NuGet.Services.Status.csproj and tests/NuGet.Services.Status.Tests/NuGet.Services.Status.Tests.csproj'
$AssessmentOutput = Join-Path $RepoRoot '.github\upgrades\assessments\net10.0'
$AssessmentTarget = Join-Path $RepoRoot 'aw-demo\assessment\copilot-modernization\net10.0'

function Invoke-Checked([string]$File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

function Start-WorkflowAndWait([string]$Workflow, [string[]]$Fields) {
    $since = (Get-Date).ToUniversalTime().AddSeconds(-5).ToString('yyyy-MM-ddTHH:mm:ssZ')
    $dispatch = @('workflow', 'run', $Workflow, '-R', $Repo, '--ref', 'main') + ($Fields | ForEach-Object { '-f', $_ })
    Invoke-Checked gh $dispatch
    $runId = $null
    for ($i = 0; $i -lt 30 -and -not $runId; $i++) {
        Start-Sleep -Seconds 4
        $runId = gh run list -R $Repo -w $Workflow -e workflow_dispatch -L 5 --json databaseId,createdAt `
            --jq "[.[] | select(.createdAt >= `"$since`")][0].databaseId // empty"
    }
    if (-not $runId) { throw "Could not find the $Workflow run that was just dispatched." }
    $url = "https://github.com/$Repo/actions/runs/$runId"
    Write-Host "Watching $url"
    gh run watch $runId -R $Repo --exit-status --interval 10 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "$Workflow run $runId did not succeed: $url" }
    return [pscustomobject]@{ Url = $url; Number = (gh run view $runId -R $Repo --json number --jq .number) }
}

Write-Host "== Reset ($(if ($DryRun) { 'dry run' } else { 'apply' }))"
$reset = Start-WorkflowAndWait 'aw-reset.yml' @("dry_run=$($DryRun.IsPresent.ToString().ToLower())", 'restart_intake=false')
Write-Host "Reset finished. The run summary lists every change: $($reset.Url)"
if ($DryRun) {
    Write-Host 'Dry run complete. Nothing was changed.'
    return
}
$cycle = "c$($reset.Number)"
Write-Host "New demo cycle: $cycle"

if ($Assess) {
    Write-Host '== Assessment (GitHub Copilot modernization)'
    Push-Location $RepoRoot
    try {
        Invoke-Checked copilot @('--agent=upgrade-agent:upgrade', '--allow-all-tools', '--no-ask-user', '-p',
            "Assess only $AssessmentProjects for .NET 10. Do not change any code.")
        if (-not (Test-Path $AssessmentOutput)) { throw "Assessment output not found at $AssessmentOutput" }
        Copy-Item -Path (Join-Path $AssessmentOutput '*') -Destination $AssessmentTarget -Recurse -Force
        if (git status --porcelain -- 'aw-demo/assessment') {
            Write-Host 'The assessment changed. AW Demo: Assessment publishes it from main, so commit and push it, then run:'
            Write-Host "  gh workflow run aw-assessment.yml -R $Repo --ref main -f cycle=$cycle -f start_intake=true"
            return
        }
        Write-Host 'Assessment unchanged from the committed copy.'
    } finally {
        Pop-Location
    }
}

Write-Host '== Assessment, then Intake'
Invoke-Checked gh @('workflow', 'run', 'aw-assessment.yml', '-R', $Repo, '--ref', 'main', '-f', "cycle=$cycle", '-f', 'start_intake=true')
Write-Host 'AW Demo: Assessment dispatched; it publishes the modernization-assessment artifact and starts intake. Watch it in the Agentic Workflow Factory canvas.'
