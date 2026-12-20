#!/usr/bin/env node
// Generates the Azure Monitor workbook and the AwFactorySpans function, and verifies every query.
//   node workbook.cjs build                  writes workbook.json and aw-factory-spans.kql
//   node workbook.cjs verify <workspaceId>   runs each query against Log Analytics (last 7 days)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const here = __dirname;

// One row per gh-aw span, with the factory fields lifted out of the OTLP attribute bags.
const spansFunction = `OTelSpans
| extend a = parse_json(Attributes), r = parse_json(ResourceAttributes)
| extend
    RunId = coalesce(tostring(a["gh-aw.run.id"]), tostring(r["gh-aw.run.id"]), tostring(r["github.run_id"])),
    Workflow = coalesce(tostring(a["gh-aw.workflow.name"]), tostring(r["gh-aw.workflow.name"]), ServiceName),
    Repo = coalesce(tostring(a["gh-aw.repository"]), tostring(r["gh-aw.repository"]), tostring(r["github.repository"])),
    Ref = tostring(r["github.ref_name"]),
    Job = coalesce(tostring(a["gh-aw.job.name"]), tostring(r["github.job"])),
    Cycle = tostring(r["aw.factory.cycle"]),
    Issue = tostring(r["aw.factory.issue"]),
    Model = coalesce(tostring(a["gen_ai.response.model"]), tostring(a["gen_ai.request.model"])),
    Aic = todouble(a["gh-aw.aic"]),
    InputTokens = tolong(a["gen_ai.usage.input_tokens"]),
    OutputTokens = tolong(a["gen_ai.usage.output_tokens"]),
    CacheReadTokens = tolong(a["gen_ai.usage.cache_read.input_tokens"]),
    Turns = tolong(a["gh-aw.turns"]),
    AgentConclusion = tostring(a["gh-aw.agent.conclusion"]),
    Errors = tolong(coalesce(a["gh-aw.error.count"], a["gh-aw.error_count"])),
    PermissionDenied = tolong(a["gh-aw.permission_denied_count"]),
    FirewallBlocked = tolong(a["gh-aw.firewall.blocked_requests"]),
    ToolCalls = tolong(a["gh-aw.mcp.tool_calls"]),
    FailedToolCalls = tolong(a["gh-aw.mcp.failed_tool_calls"]),
    OutputTypes = tostring(a["gh-aw.output.item_types"]),
    BudgetExceeded = tobool(a["gh-aw.max_ai_credits_exceeded"]),
    ExportErrors = tolong(a["gh-aw.otlp.export_errors"]),
    EpisodeId = coalesce(tostring(a["gh-aw.episode.id"]), tostring(r["gh-aw.episode.id"])),
    StartTime = EndTime - totimespan(DurationMs * 1ms)
| where isnotempty(RunId)
| extend RunUrl = strcat("https://github.com/", Repo, "/actions/runs/", RunId)`;

// One row per workflow run. Cost fields are emitted once per cost-owning job, so sums are run totals.
const runs = `AwFactorySpans
| where TimeGenerated {TimeRange}
| summarize Start = min(StartTime), End = max(EndTime),
    Workflow = take_anyif(Workflow, isnotempty(Workflow)), Ref = take_anyif(Ref, isnotempty(Ref)),
    Cycle = take_anyif(Cycle, isnotempty(Cycle)), Issue = take_anyif(Issue, isnotempty(Issue)),
    Model = take_anyif(Model, isnotempty(Model)), Conclusion = take_anyif(AgentConclusion, isnotempty(AgentConclusion)),
    AIC = sum(Aic), InputTokens = sum(InputTokens), OutputTokens = sum(OutputTokens), CacheReadTokens = sum(CacheReadTokens),
    Turns = sum(Turns), ToolCalls = sum(ToolCalls), Errors = sum(Errors), Outputs = take_anyif(OutputTypes, isnotempty(OutputTypes)),
    Spans = count() by RunId, RunUrl
| extend Minutes = round((End - Start) / 1m, 1), AIC = round(AIC, 2)`;

const tabs = [
  { id: 'moving', label: "What's moving" },
  { id: 'cost', label: 'What it costs' },
  { id: 'when', label: 'What happened when' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'fresh', label: 'Is the evidence fresh' },
];

const panels = [
  {
    tab: 'moving',
    title: 'Factory totals',
    viz: 'tiles',
    query: `${runs}
| summarize Runs = dcount(RunId), ['Agent runs'] = dcountif(RunId, isnotempty(Model)), ['AI credits'] = round(sum(AIC), 1),
    ['Tokens (M)'] = round(sum(InputTokens + OutputTokens) / 1e6, 2), ['Not successful'] = countif(isnotempty(Conclusion) and Conclusion != "success")
| evaluate narrow()
| project Metric = Column, Value = todouble(Value)`,
  },
  {
    tab: 'moving',
    title: 'Runs, newest first',
    viz: 'table',
    query: `${runs}
| project Start, Workflow, Cycle, Issue, Ref, Model, Conclusion, Minutes, AIC, Outputs, RunUrl
| order by Start desc`,
  },
  {
    tab: 'cost',
    title: 'AI credits by workflow',
    viz: 'barchart',
    query: `${runs}
| summarize AIC = round(sum(AIC), 2) by Workflow
| order by AIC desc`,
  },
  {
    tab: 'cost',
    title: 'AI credits by model',
    viz: 'piechart',
    query: `${runs}
| where isnotempty(Model)
| summarize AIC = round(sum(AIC), 2) by Model`,
  },
  {
    tab: 'cost',
    title: 'AI credits by cycle',
    viz: 'barchart',
    query: `${runs}
| extend Cycle = iff(isempty(Cycle), "(none)", Cycle)
| summarize AIC = round(sum(AIC), 2) by Cycle, Workflow`,
  },
  {
    tab: 'cost',
    title: 'Cost per run',
    viz: 'table',
    query: `${runs}
| where isnotempty(Model)
| project Start, Workflow, Issue, Model, AIC, InputTokens, OutputTokens, CacheReadTokens, Turns, ToolCalls, Minutes, RunUrl
| order by Start desc`,
  },
  {
    tab: 'when',
    title: 'Agent spans over time',
    viz: 'timechart',
    query: `AwFactorySpans
| where TimeGenerated {TimeRange}
| summarize Spans = count() by bin(TimeGenerated, 5m), Workflow`,
  },
  {
    tab: 'when',
    title: 'Run timeline',
    viz: 'table',
    query: `${runs}
| project Start, End, Minutes, Workflow, Cycle, Issue, Conclusion, Spans, RunUrl
| order by Start asc`,
  },
  {
    tab: 'when',
    title: 'Job steps inside each run',
    viz: 'table',
    query: `AwFactorySpans
| where TimeGenerated {TimeRange}
| project StartTime, Workflow, Issue, Job, Span = Name, Seconds = round(DurationMs / 1000.0, 1), Success, RunUrl
| order by StartTime asc`,
  },
  {
    tab: 'attention',
    title: 'Runs that did not succeed',
    viz: 'table',
    query: `${runs}
| where isnotempty(Conclusion) and Conclusion != "success" or Errors > 0
| project Start, Workflow, Issue, Conclusion, Errors, AIC, RunUrl
| order by Start desc`,
  },
  {
    tab: 'attention',
    title: 'Guardrail signals',
    viz: 'table',
    query: `AwFactorySpans
| where TimeGenerated {TimeRange}
| summarize PermissionDenied = sum(PermissionDenied), FirewallBlocked = sum(FirewallBlocked), FailedToolCalls = sum(FailedToolCalls),
    BudgetExceeded = countif(BudgetExceeded), ExportErrors = sum(ExportErrors), FailedSpans = countif(Success == false) by Workflow`,
  },
  {
    tab: 'fresh',
    title: 'Last telemetry per workflow',
    viz: 'table',
    query: `AwFactorySpans
| where TimeGenerated {TimeRange}
| summarize LastSpan = max(TimeGenerated), Runs = dcount(RunId) by Workflow, Ref
| extend MinutesAgo = round((now() - LastSpan) / 1m, 0)
| order by LastSpan desc`,
  },
];

const linkColumn = {
  columnMatch: 'RunUrl',
  formatter: 7,
  formatOptions: { linkTarget: 'Url', linkLabel: 'Run' },
};
const barColumn = (column, palette) => ({ columnMatch: column, formatter: 4, formatOptions: { palette } });

function panelItem(panel, index) {
  const content = {
    version: 'KqlItem/1.0',
    query: panel.query,
    size: panel.viz === 'table' ? 0 : 1,
    title: panel.title,
    timeContextFromParameter: 'TimeRange',
    queryType: 0,
    resourceType: 'microsoft.operationalinsights/workspaces',
    visualization: panel.viz,
  };
  if (panel.viz === 'table') {
    content.gridSettings = {
      formatters: [linkColumn, barColumn('Minutes', 'blue'), barColumn('AIC', 'orange'), barColumn('Seconds', 'blue')],
      filter: true,
    };
  }
  if (panel.viz === 'tiles') {
    content.tileSettings = {
      titleContent: { columnMatch: 'Metric', formatter: 1 },
      leftContent: {
        columnMatch: 'Value',
        formatter: 12,
        formatOptions: { palette: 'auto' },
        numberFormat: { unit: 17, options: { maximumSignificantDigits: 4 } },
      },
      showBorder: true,
    };
  }
  return {
    type: 3,
    content,
    conditionalVisibility: { parameterName: 'tab', comparison: 'isEqualTo', value: panel.tab },
    customWidth: panel.viz === 'table' || panel.viz === 'timechart' || panel.viz === 'tiles' ? '100' : '50',
    name: `panel-${index}`,
  };
}

function workbook() {
  return {
    version: 'Notebook/1.0',
    items: [
      {
        type: 1,
        content: {
          json: '## Agentic Workflow Factory\nWhat the factory is doing, what it costs, and what happened when. Every row is a gh-aw run that exported OpenTelemetry to this workspace.',
        },
        name: 'header',
      },
      {
        type: 9,
        content: {
          version: 'KqlParameterItem/1.0',
          parameters: [
            {
              id: 'time-range',
              version: 'KqlParameterItem/1.0',
              name: 'TimeRange',
              label: 'Time range',
              type: 4,
              isRequired: true,
              value: { durationMs: 86400000 },
              typeSettings: {
                selectableValues: [3600000, 14400000, 43200000, 86400000, 259200000, 604800000].map((durationMs) => ({ durationMs })),
              },
            },
          ],
          style: 'pills',
          queryType: 0,
          resourceType: 'microsoft.operationalinsights/workspaces',
        },
        name: 'parameters',
      },
      {
        type: 11,
        content: {
          version: 'LinkItem/1.0',
          style: 'tabs',
          links: tabs.map((t) => ({ id: t.id, cellValue: 'tab', linkTarget: 'parameter', linkLabel: t.label, subTarget: t.id, style: 'link' })),
        },
        name: 'tabs',
      },
      ...panels.map(panelItem),
    ],
    fallbackResourceIds: ['__WORKSPACE_RESOURCE_ID__'],
    $schema: 'https://github.com/Microsoft/Application-Insights-Workbooks/blob/master/schema/workbook.json',
  };
}

function build() {
  fs.writeFileSync(path.join(here, 'workbook.json'), JSON.stringify(workbook(), null, 2) + '\n');
  fs.writeFileSync(path.join(here, 'aw-factory-spans.kql'), spansFunction + '\n');
  console.log(`wrote workbook.json (${panels.length} panels, ${tabs.length} tabs) and aw-factory-spans.kql`);
}

function runQuery(workspaceId, kql) {
  const body = path.join(os.tmpdir(), `awf-query-${process.pid}.json`);
  fs.writeFileSync(body, JSON.stringify({ query: kql }));
  try {
    const out = execSync(
      `az rest --method post --url https://api.loganalytics.io/v1/workspaces/${workspaceId}/query --resource https://api.loganalytics.io --body @"${body}" -o json`,
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return JSON.parse(out).tables[0];
  } finally {
    fs.unlinkSync(body);
  }
}

function verify(workspaceId) {
  if (!workspaceId) throw new Error('usage: node workbook.cjs verify <workspaceId>');
  const prelude = `let AwFactorySpans = view () {\n${spansFunction}\n};\n`;
  let failed = 0;
  for (const panel of panels) {
    const kql = prelude + panel.query.replaceAll('{TimeRange}', '> ago(7d)');
    try {
      const table = runQuery(workspaceId, kql);
      console.log(`ok    ${String(table.rows.length).padStart(4)} rows  [${panel.tab}] ${panel.title}`);
    } catch (err) {
      failed++;
      console.log(`FAIL  [${panel.tab}] ${panel.title}\n      ${String(err.stderr || err.message).split('\n').slice(0, 3).join(' ')}`);
    }
  }
  if (failed) {
    console.error(`${failed} of ${panels.length} queries failed`);
    process.exit(1);
  }
  console.log(`all ${panels.length} queries ran`);
}

const [command, arg] = process.argv.slice(2);
if (command === 'build') build();
else if (command === 'verify') verify(arg);
else {
  console.error('usage: node workbook.cjs build | verify <workspaceId>');
  process.exit(2);
}
