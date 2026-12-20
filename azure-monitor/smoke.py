# Sends one span and one metric to the Azure Monitor OTLP endpoints with your Azure CLI login.
# Proves the DCE, DCR and role assignment before any workflow runs. Needs Monitoring Metrics
# Publisher on the DCR for your own account.
#   pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http
#   python azure-monitor/smoke.py "$(gh variable get AZURE_MONITOR_OTLP_TRACES_URL)" "$(gh variable get AZURE_MONITOR_OTLP_METRICS_URL)"
# The span lands in OTelSpans (service aw-smoke-test) within about five minutes.
import json
import logging
import subprocess
import sys

from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.metrics import Counter, MeterProvider
from opentelemetry.sdk.metrics.export import AggregationTemporality, InMemoryMetricReader, MetricExportResult
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExportResult
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

logging.basicConfig(level=logging.WARNING)
traces_url, metrics_url = sys.argv[1], sys.argv[2]
token = json.loads(
    subprocess.check_output("az account get-access-token --resource https://monitor.azure.com -o json", shell=True)
)["accessToken"]
auth = {"Authorization": f"Bearer {token}"}
resource = Resource.create({"service.name": "aw-smoke-test"})

captured = InMemorySpanExporter()
tracer_provider = TracerProvider(resource=resource)
tracer_provider.add_span_processor(SimpleSpanProcessor(captured))
with tracer_provider.get_tracer("aw-smoke").start_as_current_span("aw smoke span"):
    pass
span_sent = OTLPSpanExporter(endpoint=traces_url, headers=auth).export(captured.get_finished_spans())

reader = InMemoryMetricReader(preferred_temporality={Counter: AggregationTemporality.DELTA})
meter_provider = MeterProvider(resource=resource, metric_readers=[reader])
meter_provider.get_meter("aw-smoke").create_counter("aw_smoke_counter").add(1)
metric_sent = OTLPMetricExporter(endpoint=metrics_url, headers=auth).export(reader.get_metrics_data())

print(f"span export: {span_sent.name}, metric export: {metric_sent.name}")
sys.exit(0 if span_sent == SpanExportResult.SUCCESS and metric_sent == MetricExportResult.SUCCESS else 1)
