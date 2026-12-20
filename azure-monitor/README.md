# Azure Monitor telemetry for the factory

This branch sends OpenTelemetry traces and metrics from the agentic workflows to Azure Monitor. Use it to see what each intake and worker run did, when each step ran, how long it took, and how many tokens it used.

## What this branch changes

- `.github/workflows/shared/azure-monitor-otel.md` sets the OTLP protocol (`http/protobuf`), the trace and metrics endpoints, and the shared resource attributes.
- `aw-intake.md` and `aw-worker.md` import that file. Each one also sets `observability.otlp.workload-identity` itself, because gh-aw v1.4.8 ignores `workload-identity` in imported files.
- `aw-intake.md` sets `allowed-refs: ["${{ github.ref }}"]` on `dispatch-workflow`, so workers run on the same branch as intake. By default, gh-aw only dispatches to the default branch.

Both lock files are compiled with gh-aw v1.4.8. After you edit a workflow, run `gh aw compile aw-intake aw-worker`.

## Azure resources

The infrastructure is in `azure-monitor/infra/main.bicep`. One deployment creates:

- a Log Analytics workspace, a workspace-based Application Insights, and an Azure Monitor workspace
- a data collection endpoint and a data collection rule that accept OTLP traces, logs and metrics directly
- a user-assigned identity with federated credentials for `refs/heads/azure-monitor` and `refs/heads/main`, and Monitoring Metrics Publisher on the rule
- the `AwFactorySpans` Log Analytics function and the **Agentic Workflow Factory** workbook

```sh
az group create -n rg-aw-factory-monitor -l eastus2
az deployment group create -g rg-aw-factory-monitor -f azure-monitor/infra/main.bicep
```

The deployment outputs the four repository variables below. The workflows authenticate with workload identity federation, so no secrets are stored in the repository.

To check the endpoints before any workflow runs, give your own account Monitoring Metrics Publisher on the rule and run `azure-monitor/smoke.py`. It sends one span and one metric with your Azure CLI login and exits non-zero if either is rejected.

## Repository variables

| Variable | Value |
| --- | --- |
| `AZURE_TENANT_ID` | Entra tenant ID |
| `AZURE_CLIENT_ID` | Client ID of the federated identity |
| `AZURE_MONITOR_OTLP_TRACES_URL` | `https://<dce>.<region>.ingest.monitor.azure.com/datacollectionRules/<dcr-immutable-id>/streams/Microsoft-OTLP-Traces/otlp/v1/traces` |
| `AZURE_MONITOR_OTLP_METRICS_URL` | `https://<dce>.<region>.metrics.ingest.monitor.azure.com/datacollectionRules/<dcr-immutable-id>/streams/Custom-Metrics-Otel/otlp/v1/metrics` |

Set all four before you run a cycle. If a variable is empty, or the Entra token exchange fails, the run fails in its first job.

## Run a cycle

```sh
gh workflow run aw-intake.lock.yml --ref azure-monitor -f cycle=c01
```

Intake dispatches its workers on `azure-monitor`, so worker runs export telemetry too.

## Where the data lands

- **Traces** go to the `OTelSpans` and `OTelResources` tables in the Log Analytics workspace behind Application Insights. Each gh-aw job emits spans: activation, agent, detection, safe outputs, and conclusion. The `AwFactorySpans` function lifts the run, workflow, cycle, issue, model, AI credit and token fields out of the attribute bags.
- **Metrics** go to the Azure Monitor workspace. They include `gh_aw.job.duration`, the `gen_ai.client.inference.usage.*` token counters, `gh_aw.tool_calls`, and `gh_aw.agent.turns`.

Filter on these resource attributes:

| Attribute | Value |
| --- | --- |
| `service.namespace` | `aw-factory` |
| `github.ref_name` | Branch name, for example `azure-monitor` |
| `aw.factory.cycle` | The `cycle` input |
| `aw.factory.issue` | The issue number (worker only) |

## The workbook

`azure-monitor/infra/workbook.cjs` holds every workbook query. `node workbook.cjs build` writes `workbook.json` and `aw-factory-spans.kql`, which the Bicep file loads. `node workbook.cjs verify <workspace-id>` runs each query against the workspace and fails on any error. The tabs follow the questions Central Agentic Ops asks: what's moving, what it costs, what happened when, what needs attention, and whether the evidence is fresh.

The Copilot CLI inside the agent firewall does not export its own spans, because gh-aw keeps the OTLP endpoint and headers out of the sandbox. Model and tool activity reaches Azure Monitor through the agent job span, the token and tool metrics, and the MCP gateway.
