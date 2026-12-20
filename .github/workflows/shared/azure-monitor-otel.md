---
# Exports gh-aw traces and metrics to Azure Monitor. Each importing workflow
# also sets observability.otlp.workload-identity. See azure-monitor/README.md.
env:
  OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf

observability:
  otlp:
    endpoint:
      url: ${{ vars.AZURE_MONITOR_OTLP_TRACES_URL }}
      metrics-url: ${{ vars.AZURE_MONITOR_OTLP_METRICS_URL }}
    resource-attributes:
      service.namespace: aw-factory
      deployment.environment: ${{ github.ref_name }}
      aw.factory.cycle: ${{ inputs.cycle }}
---
