---
# Exports gh-aw traces and metrics to Azure Monitor through the factory's OpenTelemetry
# Collector, which forwards them with its managed identity. See azure-monitor/README.md.
env:
  OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf

observability:
  otlp:
    endpoint:
      url: ${{ vars.AW_OTEL_COLLECTOR_URL }}
      metrics-url: ${{ vars.AW_OTEL_COLLECTOR_URL }}/v1/metrics
      headers:
        Authorization: ${{ secrets.AW_OTEL_AUTHORIZATION }}
    resource-attributes:
      service.namespace: aw-factory
      aw.factory.cycle: ${{ inputs.cycle }}
---
