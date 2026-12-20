# Azure Monitor telemetry for the factory

This branch sends OpenTelemetry traces and metrics from the agentic workflows to Azure Monitor. Use it to see what each intake and worker run did, when each step ran, how long it took, and how many tokens it used.

## What this branch changes

- `.github/workflows/shared/azure-monitor-otel.md` sets the OTLP protocol (`http/protobuf`), the trace and metrics endpoints, and the shared resource attributes.
- `aw-intake.md` and `aw-worker.md` import that file. Each one also sets `observability.otlp.workload-identity` itself, because gh-aw v1.4.8 ignores `workload-identity` in imported files.
- `aw-intake.md` sets `allowed-refs: ["${{ github.ref }}"]` on `dispatch-workflow`, so workers run on the same branch as intake. By default, gh-aw only dispatches to the default branch.

Both lock files are compiled with gh-aw v1.4.8. After you edit a workflow, run `gh aw compile aw-intake aw-worker`.

## Azure resources

The infrastructure is in `azure-monitor/infra`:

```sh
az deployment group create -g <rg> -f azure-monitor/infra/main.bicep
```

The workflows authenticate with workload identity federation, so no secrets are stored in the repository. The Entra identity needs a federated credential with subject `repo:spboyer/nuget-gallery-aw-demo:ref:refs/heads/azure-monitor`, and permission to write to the data collection rule.

## Repository variables

| Variable | Value |
| --- | --- |
| `AZURE_TENANT_ID` | Entra tenant ID |
| `AZURE_CLIENT_ID` | Client ID of the federated identity |
| `AZURE_MONITOR_OTLP_TRACES_URL` | `https://<dce>.<region>.ingest.monitor.azure.com/datacollectionRules/<dcr-immutable-id>/streams/Microsoft-OTLP-Traces/otlp/v1/traces` |
| `AZURE_MONITOR_OTLP_METRICS_URL` | `https://<dce>.<region>.metrics.ingest.monitor.azure.com/datacollectionRules/<dcr-immutable-id>/streams/<metrics-stream>/otlp/v1/metrics` |

Set all four before you run a cycle. If a variable is empty, or the Entra token exchange fails, the run fails in its first job.

## Run a cycle

```sh
gh workflow run aw-intake.lock.yml --ref azure-monitor -f cycle=c01
```

Intake dispatches its workers on `azure-monitor`, so worker runs export telemetry too.

## Where the data lands

- **Traces** go to the OTel tables in the Log Analytics workspace behind Application Insights. Each gh-aw job emits spans: activation, agent, detection, safe outputs, and conclusion.
- **Metrics** go to the Azure Monitor workspace. They include `gh_aw.job.duration`, the `gen_ai.client.inference.usage.*` token counters, `gh_aw.tool_calls`, and `gh_aw.agent.turns`.

Filter on these resource attributes:

| Attribute | Value |
| --- | --- |
| `service.namespace` | `aw-factory` |
| `deployment.environment` | Branch name, for example `azure-monitor` |
| `aw.factory.cycle` | The `cycle` input |
| `aw.factory.issue` | The issue number (worker only) |

The Copilot CLI inside the agent firewall does not export its own spans, because gh-aw keeps the OTLP endpoint and headers out of the sandbox. Model and tool activity reaches Azure Monitor through the agent job span, the token and tool metrics, and the MCP gateway.
