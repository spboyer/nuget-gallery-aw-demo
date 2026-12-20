# Azure Monitor telemetry for the factory

This branch sends OpenTelemetry traces and metrics from the agentic workflows to Azure Monitor. Use it to see what each intake and worker run did, when each step ran, how long it took, how many tokens it used, and how many AI credits it cost.

```text
gh-aw jobs (intake, workers)
   │  OTLP/HTTP protobuf, Authorization: Bearer <AW_OTEL_AUTHORIZATION>
   ▼
OpenTelemetry Collector (Azure Container Apps, VNet-injected)
   │  managed identity, Monitoring Metrics Publisher
   ▼
Data collection endpoint + rule
   ├─ traces  → Log Analytics (OTelSpans, OTelResources) → Application Insights (Agents view), workbook
   └─ metrics → Azure Monitor workspace
```

## What this branch changes

- `.github/workflows/shared/azure-monitor-otel.md` sets the OTLP protocol (`http/protobuf`), the collector endpoint and its Authorization header, and the shared resource attributes.
- `aw-intake.md` and `aw-worker.md` import that file. The worker adds the issue number as a resource attribute.
- `aw-intake.md` sets `allowed-refs: ["${{ github.ref }}"]` on `dispatch-workflow`, so workers run on the same branch as intake. By default, gh-aw only dispatches to the default branch.

Both lock files are compiled with gh-aw v1.4.8. After you edit a workflow, run `gh aw compile aw-intake aw-worker`. The first compile after adding the secret needs `--approve`, because gh-aw's safe-update mode flags new secrets for review.

## Why a collector, not workload identity

gh-aw can exchange the job's GitHub OIDC token for an Entra token itself (`observability.otlp.workload-identity`). That doesn't work for this repository in the Microsoft tenant. Entra rejects the exchange with `AADSTS7002381`, because the tenant only accepts GitHub tokens whose `enterprise` claim is `microsoft`, `github` or `microsoftopensource`, and a personal repository has no enterprise. The collector holds the Azure identity instead, so the workflows only need a shared token. In a tenant without that policy, drop the collector and use workload identity directly.

Two more tenant policies shape the network. Container Apps environments must be VNet-injected, and subnets must have default outbound access turned off. The collector's subnet satisfies both, and the environment's own load balancer provides egress.

## Azure resources

`azure-monitor/infra/main.bicep` creates, in one deployment:

- a Log Analytics workspace, a workspace-based Application Insights, and an Azure Monitor workspace
- a data collection endpoint and a data collection rule that accept OTLP traces, logs and metrics
- a user-assigned identity with Monitoring Metrics Publisher on the rule
- the collector: a VNet with one delegated subnet and an NSG, a Container Apps environment, and the `otel/opentelemetry-collector-contrib` app configured by `collector.yaml`
- the `AwFactorySpans` Log Analytics function and the **Agentic Workflow Factory** workbook

```sh
token=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
az group create -n rg-aw-factory-monitor -l eastus2
az deployment group create -g rg-aw-factory-monitor -f azure-monitor/infra/main.bicep -p ingestToken="$token" \
  --query properties.outputs.aW_OTEL_COLLECTOR_URL.value -o tsv
gh variable set AW_OTEL_COLLECTOR_URL --body <collector URL from the output>
gh secret set AW_OTEL_AUTHORIZATION --body "Bearer $token"
```

Check the path before any workflow runs. `azure-monitor/smoke.py` sends one span and one metric and exits non-zero if either is rejected:

```sh
OTLP_AUTHORIZATION="Bearer $token" python azure-monitor/smoke.py <collector URL>/v1/traces <collector URL>/v1/metrics
```

The span shows up in `OTelSpans` with service `aw-smoke-test` within about five minutes.

## Run a cycle

Reset on `main` starts a new cycle without restarting it. Assessment on this branch then starts Intake here, and Intake dispatches its workers here:

```sh
gh workflow run aw-reset.yml --ref main -f dry_run=false -f restart_intake=false
gh workflow run aw-assessment.yml --ref azure-monitor -f cycle=c<N> -f start_intake=true
```

`<N>` is the reset run number.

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

The Copilot CLI inside the agent firewall does not export its own spans, because gh-aw keeps the OTLP endpoint and headers out of the sandbox. Model and tool activity reaches Azure Monitor through the agent job span, the token and tool metrics, and the MCP gateway.

## The Application Insights Agents view

The **Agents** blade on the Application Insights resource lists each agent with its invocations, tokens, tool calls, model usage and errors. It counts spans whose `gen_ai.operation.name` is `invoke_agent`. gh-aw labels its whole agent run `chat`, so the collector's `transform/genai` processor relabels the `gh-aw.agent.agent` span as `invoke_agent`. The span keeps its name, and the workbook does not read that attribute. Only spans that pass through the collector after the change carry the new label.

Validate a collector change before you deploy it:

```sh
docker run --rm -e INGEST_TOKEN=x -e AZURE_CLIENT_ID=00000000-0000-0000-0000-000000000000 \
  -e TRACES_URL=https://example.invalid/v1/traces -e METRICS_URL=https://example.invalid/v1/metrics \
  -v "$PWD/azure-monitor/infra:/cfg:ro" otel/opentelemetry-collector-contrib:0.167.0 validate --config=/cfg/collector.yaml
```

## The workbook

`azure-monitor/infra/workbook.cjs` holds every workbook query. `node workbook.cjs build` writes `workbook.json` and `aw-factory-spans.kql`, which the Bicep file loads. `node workbook.cjs verify <workspace-id>` runs each query against the workspace and fails on any error. The tabs follow the questions Central Agentic Ops asks: what's moving, what it costs, what happened when, what needs attention, and whether the evidence is fresh.