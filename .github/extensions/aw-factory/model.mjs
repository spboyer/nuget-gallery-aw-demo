// Pure functions that turn raw GitHub and gh-aw data into the canvas state.
// No I/O lives here, so every rule is unit-tested against labeled fixtures
// (see tests/). data.mjs collects the raw input; page.html renders the output.

export const DEFAULT_CONFIG = Object.freeze({
    labels: { demo: "aw-demo", queued: "aw:queued", prOpened: "aw:pr-opened", blocked: "aw:blocked", cyclePrefixes: ["aw-cycle:", "cycle:"] },
    workflows: {
        assessment: "AW Demo: Assessment",
        intake: "AW Demo: Intake",
        worker: "AW Demo: Worker",
        reset: "AW Demo: Reset",
        ci: ["Status library CI"],
        sizeCheck: "PR size",
    },
    resetWorkflowFile: "aw-reset.yml",
    // Where the header's config indicator points: how to adopt the factory on a repository.
    adoptionUrl: "https://github.com/spboyer/nuget-gallery-aw-demo/blob/main/.github/extensions/aw-factory/README.md#use-it-on-another-repository",
    wipLimit: 3,
    lineBudget: 400,
    branchPrefix: "modernize/",
    assessment: {
        artifact: "modernization-assessment",
        committedPath: "aw-demo/assessment/copilot-modernization/net10.0",
        tool: "GitHub Copilot modernization",
        plugin: "upgrade-agent",
        // Version when the report does not carry one; otherwise read from readmePath.
        toolVersion: null,
        readmePath: "aw-demo/assessment/README.md",
    },
});

const AGENTIC_KINDS = ["assessment", "intake", "worker"];
const JOB_LABEL = { pre_activation: "pre-activation", activation: "activation", agent: "agent", detection: "threat detection", safe_outputs: "safe outputs", conclusion: "conclusion" };
const SEVERITY_ORDER = ["Mandatory", "Potential", "Optional", "Information"];
const WORKER_JOBS = ["agent", "detection", "safe_outputs"];
const ACTIVE_RUN_STATES = ["in_progress", "queued", "waiting", "pending", "requested"];
const GENERIC_ANNOTATION = /^Process completed with exit code \d+\.?$/i;
const MARKER_RE = /<!--\s*aw-factory\s+(\{[\s\S]*?\})\s*-->/;
const LEGACY_FINDING_RE = /^Finding:\s*(\S+)/m;
const FINDING_LINES_RE = /^Finding:\s*(\S+)/gm;
const DRY_RUN_RE = /dry.?run/i;

// ---------------------------------------------------------------- config

export function mergeConfig(override) {
    const base = structuredClone(DEFAULT_CONFIG);
    if (!override || typeof override !== "object") return base;
    for (const key of ["wipLimit", "lineBudget"]) {
        if (Number.isInteger(override[key]) && override[key] > 0) base[key] = override[key];
    }
    for (const key of ["branchPrefix", "resetWorkflowFile", "adoptionUrl"]) {
        if (typeof override[key] === "string" && override[key]) base[key] = override[key];
    }
    for (const section of ["labels", "workflows", "assessment"]) {
        if (override[section] && typeof override[section] === "object") Object.assign(base[section], override[section]);
    }
    if (!Array.isArray(base.workflows.ci)) base.workflows.ci = [String(base.workflows.ci)];
    return base;
}

// .github/aw-factory.json: top-level keys are shared with the workflows (the PR size
// check reads lineBudget there); keys under "canvas" override them for the canvas only.
export function configFromFile(json) {
    if (!json || typeof json !== "object") return mergeConfig();
    const { canvas, ...shared } = json;
    return mergeConfig({ ...shared, ...(canvas && typeof canvas === "object" ? canvas : {}) });
}

// ---------------------------------------------------------------- contract parsing

// The hidden marker is the machine-readable contract on factory issues and PRs.
// Returns null when absent and { invalid, reason } when present but unreadable.
export function parseMarker(body) {
    const match = (body ?? "").match(MARKER_RE);
    if (!match) return null;
    let value;
    try {
        value = JSON.parse(match[1]);
    } catch {
        return { invalid: true, reason: "marker is not valid JSON" };
    }
    if (!value || value.v !== 1) return { invalid: true, reason: `unsupported marker version ${value?.v ?? "missing"}` };
    const stack = value.stack && typeof value.stack === "object" ? {
        root: typeof value.stack.root === "string" ? value.stack.root : "main",
        position: positiveInt(value.stack.position),
        of: positiveInt(value.stack.of),
        base: typeof value.stack.base === "string" ? value.stack.base : null,
    } : null;
    if (stack && stack.position && stack.of && stack.position > stack.of) {
        return { invalid: true, reason: `stack position ${stack.position} exceeds ${stack.of}` };
    }
    const findings = Array.isArray(value.findings) && value.findings.length && value.findings.every((f) => typeof f === "string") ? value.findings : null;
    return {
        v: 1,
        cycle: value.cycle == null ? null : String(value.cycle),
        finding: typeof value.finding === "string" ? value.finding : null,
        // Optional: every finding an item groups (e.g. library then tests target framework).
        findings,
        issue: positiveInt(value.issue),
        stack,
    };
}

function positiveInt(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

// Issues created before markers existed carry a structured "Finding: <key>" line.
export function legacyFindingKey(body) {
    return (body ?? "").match(LEGACY_FINDING_RE)?.[1] ?? null;
}

// Stacked issues list one "Finding:" line per part, in part order.
export function findingLines(body) {
    return [...new Set([...String(body ?? "").matchAll(FINDING_LINES_RE)].map((m) => m[1]))];
}

// Post-jobs stamp markers when the creating run ends, so a cycle-labeled item
// without one is either still being stamped or was created before stamping.
export function markerStatus(marker, cycleLabel, creatingRunActive) {
    if (marker && !marker.invalid) return { state: "ok", text: "aw-factory marker v1" };
    if (marker?.invalid) return { state: "invalid", text: `Invalid marker: ${marker.reason}` };
    if (!cycleLabel) return { state: "legacy", text: "Legacy, no marker" };
    return creatingRunActive
        ? { state: "pending", text: "Marker pending: stamped when its run finishes" }
        : { state: "unstamped", text: "No marker stamped" };
}

export function findingKey(ruleId, projectPath) {
    const dir = String(projectPath ?? "").replace(/\\/g, "/").replace(/\/[^/]*\.\w+proj$/i, "");
    return `${ruleId}@${dir}`;
}

export function cycleFromLabels(labels, prefixes = DEFAULT_CONFIG.labels.cyclePrefixes) {
    for (const label of labels ?? []) {
        const name = typeof label === "string" ? label : label?.name;
        const prefix = prefixes.find((p) => name?.startsWith(p));
        if (prefix && name.length > prefix.length) return name.slice(prefix.length);
    }
    return null;
}

export function branchInfo(ref, prefix = DEFAULT_CONFIG.branchPrefix) {
    if (!ref?.startsWith(prefix)) return null;
    const match = ref.slice(prefix.length).match(/^(.+)-i(\d+)-p(\d+)$/);
    return match ? { cycle: match[1], issue: Number(match[2]), part: Number(match[3]) } : null;
}

export function workerIssueFromTitle(title) {
    const match = (title ?? "").match(/#(\d+)\b/);
    return match ? Number(match[1]) : null;
}

export function isDryRun(run) {
    return DRY_RUN_RE.test(run?.displayTitle ?? "");
}

export function kindOf(run, config = DEFAULT_CONFIG) {
    const w = config.workflows;
    const name = run.workflowName;
    if (name === w.assessment) return "assessment";
    if (name === w.intake) return "intake";
    if (name === w.worker || /^AW Worker #\d+/.test(run.displayTitle ?? "")) return "worker";
    if (name === w.reset) return "reset";
    if (w.ci.includes(name)) return "ci";
    if (name === w.sizeCheck) return "size";
    return null;
}

// ---------------------------------------------------------------- gh-aw records

// Keeps only what the canvas shows from a `gh aw logs --json -v` run record.
// Prompts, agent messages and file paths are dropped on purpose: the repo is public.
export function slimLogsRecord(r) {
    const tus = r.token_usage_summary;
    const tokens = tus ? {
        input: tus.total_input_tokens ?? 0,
        output: tus.total_output_tokens ?? 0,
        cacheRead: tus.total_cache_read_tokens ?? 0,
        cacheWrite: tus.total_cache_write_tokens ?? 0,
        requests: tus.total_requests ?? null,
    } : null;
    const byModel = tus?.by_model ? Object.entries(tus.by_model).map(([model, m]) => ({
        model,
        input: m.input_tokens ?? 0,
        output: m.output_tokens ?? 0,
        cacheRead: m.cache_read_tokens ?? 0,
        cacheWrite: m.cache_write_tokens ?? 0,
        requests: m.requests ?? null,
        aic: typeof m.aic === "number" ? m.aic : null,
    })) : [];
    const routing = r.model_routing ? {
        mode: r.model_routing.mode ?? null,
        objective: r.model_routing.objective ?? null,
        source: r.model_routing.selection_source ?? null,
    } : null;
    return {
        runId: Number(r.run_id),
        workflow: r.workflow_name ?? null,
        engine: r.engine_id ?? null,
        model: r.model ?? null,
        requestedModel: r.requested_model ?? null,
        effort: r.model_effort ?? null,
        routing,
        conclusion: r.conclusion ?? null,
        failureKind: r.failure_kind ?? null,
        aic: typeof r.aic === "number" ? r.aic : null,
        aicCoverage: r.aic_coverage ?? null,
        tokens,
        byModel,
        turns: r.turns ?? null,
        apiCalls: r.github_api_calls ?? null,
        safeOutputs: (r.safe_outputs ?? []).map((s) => ({
            type: s.type,
            status: s.status ?? null,
            number: s.number ?? s.target?.number ?? null,
            url: s.url ?? null,
            fallback: s.metadata?.fallback_used === true,
            runId: s.metadata?.run_id ? Number(s.metadata.run_id) : null,
        })),
    };
}

// Intake -> worker lineage from the run IDs gh-aw records on dispatch_workflow outputs.
export function dispatchLineage(records) {
    const lineage = {};
    for (const record of Object.values(records ?? {})) {
        for (const s of record?.safeOutputs ?? []) {
            if (s.type === "dispatch_workflow" && s.runId) lineage[s.runId] = record.runId;
        }
    }
    return lineage;
}

// Dispatch lineage (intake run -> worker run) from gh-aw episodes and edges.
export function lineageFromLogs(json) {
    const lineage = {};
    for (const episode of json?.episodes ?? []) {
        for (const hop of episode.explanation?.hops ?? []) {
            if (hop.run_id && hop.caller_run_id) lineage[Number(hop.run_id)] = Number(hop.caller_run_id);
        }
    }
    for (const edge of json?.edges ?? []) {
        const child = edge.target_run_id ?? edge.to_run_id ?? edge.child_run_id;
        const parent = edge.source_run_id ?? edge.from_run_id ?? edge.parent_run_id;
        if (child && parent) lineage[Number(child)] = Number(parent);
    }
    return lineage;
}

// Keeps only what the drawer shows from `gh aw audit <id> --json`.
export function slimAudit(a, detectionResult) {
    if (!a) return null;
    const verdict = detectionResult ? {
        promptInjection: detectionResult.prompt_injection === true,
        secretLeak: detectionResult.secret_leak === true,
        maliciousPatch: detectionResult.malicious_patch === true,
    } : null;
    return {
        detectionModel: a.detection_model_usage?.model ?? null,
        detectionRequests: a.detection_model_usage?.requests ?? null,
        verdict,
        tools: (a.tool_usage ?? []).map((t) => ({ name: t.name, calls: t.call_count ?? 0 }))
            .sort((x, y) => y.calls - x.calls),
        safeOutputTypes: a.safe_output_summary?.items_by_type ?? null,
        firewall: a.firewall_analysis ? {
            total: a.firewall_analysis.total_requests ?? null,
            allowed: a.firewall_analysis.allowed_requests ?? null,
            blocked: a.firewall_analysis.blocked_requests ?? null,
        } : null,
        mcp: a.mcp_server_health ? {
            servers: a.mcp_server_health.total_servers ?? null,
            failed: a.mcp_server_health.failed_servers ?? null,
            errors: a.mcp_server_health.total_errors ?? null,
        } : null,
        turns: a.session_analysis?.turn_count ?? a.metrics?.turns ?? null,
        keyFindings: (a.key_findings ?? []).map((k) => ({ title: k.title, severity: k.severity })),
    };
}

// ---------------------------------------------------------------- small helpers

const t = (iso) => (iso ? Date.parse(iso) : NaN);
const span = (from, to) => {
    const a = t(from), b = t(to);
    return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : 0;
};
const sum = (values) => values.reduce((acc, v) => acc + (v ?? 0), 0);
const isActive = (run) => run && run.status !== "completed";
const labelNames = (labels) => (labels ?? []).map((l) => (typeof l === "string" ? l : l.name));

function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Every panel reports one of: ok, empty, partial, unavailable, with collection time.
export function panelState(sources, count, partialNotes = []) {
    const list = sources.filter(Boolean);
    const failed = list.filter((s) => !s.ok);
    const at = list.map((s) => s.at).filter(Boolean).sort()[0] ?? null;
    const errors = failed.map((s) => s.error).filter(Boolean);
    if (failed.length && failed.length === list.length) return { status: "unavailable", at, notes: errors };
    const notes = [...errors, ...partialNotes.filter(Boolean)];
    if (notes.length) return { status: "partial", at, notes };
    return { status: count > 0 ? "ok" : "empty", at, notes: [] };
}

// ---------------------------------------------------------------- cycles

// Demo cycles are the windows between applied (non-dry-run, successful) resets.
// Per the contract an applied reset starts cycle "c<run number>".
export function deriveCycles(runs, config = DEFAULT_CONFIG) {
    const resets = runs
        .filter((r) => kindOf(r, config) === "reset" && r.status === "completed" && r.conclusion === "success" && !isDryRun(r))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const windows = [{ start: null, end: resets[0]?.createdAt ?? null, resetRun: null, id: null }];
    resets.forEach((reset, i) => windows.push({
        start: reset.createdAt,
        end: resets[i + 1]?.createdAt ?? null,
        resetRun: reset,
        id: Number.isInteger(reset.number) ? `c${reset.number}` : null,
    }));
    return windows;
}

export function cycleIndexAt(cycles, iso) {
    if (!iso) return cycles.length - 1;
    for (let i = cycles.length - 1; i >= 0; i--) {
        if (!cycles[i].start || iso >= cycles[i].start) return i;
    }
    return 0;
}

function cycleIdFor(items) {
    const counts = new Map();
    for (const item of items) {
        if (item.cycleId) counts.set(item.cycleId, (counts.get(item.cycleId) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// ---------------------------------------------------------------- usage

// Token, model and AIC numbers come only from gh-aw records; nothing is estimated.
export function usageOf(run, record, jobs, usageStatus) {
    if (!AGENTIC_KINDS.includes(run.kind)) return null;
    if (isActive(run)) return { state: "running", note: "Reported by gh aw logs after the run completes" };
    const agentJob = jobs?.find((j) => j.name === "agent");
    if (jobs && (!agentJob || agentJob.conclusion === "skipped" || !agentJob.startedAt)) {
        return { state: "no-agent", note: agentJob ? "Agent job skipped: no model was called" : "No agent job ran" };
    }
    if (!record) {
        return usageStatus === "unavailable"
            ? { state: "unavailable", note: "gh aw logs data unavailable" }
            : { state: "pending", note: "Collecting with gh aw logs" };
    }
    const hasTokens = record.tokens && (record.tokens.input + record.tokens.output + record.tokens.cacheRead + record.tokens.cacheWrite) > 0;
    if (!hasTokens && record.aic == null) {
        return { state: "no-agent", note: record.failureKind ? `No model usage recorded (${record.failureKind.replace(/_/g, " ")})` : "No model usage recorded" };
    }
    return {
        state: record.aicCoverage === "partial" ? "partial" : "measured",
        note: record.aicCoverage === "partial" ? "gh aw reports partial AIC coverage" : null,
        aic: record.aic,
        tokens: record.tokens,
        byModel: record.byModel,
        model: record.model,
        requestedModel: record.requestedModel,
        effort: record.effort,
        routing: record.routing,
    };
}

function emptyTotals() {
    return { aic: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, measured: 0, pending: 0, noAgent: 0, unavailable: 0, runs: 0 };
}

function addUsage(totals, usage) {
    totals.runs += 1;
    if (!usage) return totals;
    if (usage.state === "measured" || usage.state === "partial") {
        totals.measured += 1;
        totals.aic += usage.aic ?? 0;
        totals.input += usage.tokens?.input ?? 0;
        totals.output += usage.tokens?.output ?? 0;
        totals.cacheRead += usage.tokens?.cacheRead ?? 0;
        totals.cacheWrite += usage.tokens?.cacheWrite ?? 0;
    } else if (usage.state === "no-agent") totals.noAgent += 1;
    else if (usage.state === "unavailable") totals.unavailable += 1;
    else totals.pending += 1;
    return totals;
}

export function tokenTotal(totals) {
    return totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
}

// Roll-up of one cycle's agentic runs by stage, model and work item.
export function rollupUsage(runs) {
    const total = emptyTotals();
    const byStage = new Map();
    const byModel = new Map();
    const byItem = new Map();
    for (const run of runs) {
        if (!run.usage) continue;
        addUsage(total, run.usage);
        addUsage(mapGet(byStage, run.kind, emptyTotals), run.usage);
        const itemKey = run.kind === "worker" && run.issue ? `#${run.issue}` : "shared";
        addUsage(mapGet(byItem, itemKey, emptyTotals), run.usage);
        if (run.usage.state === "measured" || run.usage.state === "partial") {
            const models = run.usage.byModel?.length ? run.usage.byModel
                : [{ model: run.usage.model ?? "unknown", ...run.usage.tokens, aic: run.usage.aic }];
            for (const m of models) {
                const row = mapGet(byModel, m.model, () => ({ ...emptyTotals(), runIds: new Set() }));
                row.aic += m.aic ?? 0;
                row.input += m.input ?? 0;
                row.output += m.output ?? 0;
                row.cacheRead += m.cacheRead ?? 0;
                row.cacheWrite += m.cacheWrite ?? 0;
                row.runIds.add(run.id);
            }
        }
    }
    const rows = (map) => [...map.entries()].map(([key, v]) => ({ key, ...v, tokens: tokenTotal(v) }));
    return {
        total: { ...total, tokens: tokenTotal(total) },
        byStage: rows(byStage).sort((a, b) => AGENTIC_KINDS.indexOf(a.key) - AGENTIC_KINDS.indexOf(b.key)),
        byModel: rows(byModel).map(({ runIds, ...rest }) => ({ ...rest, runs: runIds.size })).sort((a, b) => b.aic - a.aic),
        byItem: rows(byItem).sort((a, b) => (a.key === "shared") - (b.key === "shared") || a.key.localeCompare(b.key, undefined, { numeric: true })),
    };
}

function mapGet(map, key, init) {
    if (!map.has(key)) map.set(key, init());
    return map.get(key);
}

// ---------------------------------------------------------------- PRs and CI

export function isFactoryPr(pr, config = DEFAULT_CONFIG) {
    return labelNames(pr.labels).includes(config.labels.demo)
        || Boolean(parseMarker(pr.body))
        || Boolean(pr.headRefName?.startsWith(config.branchPrefix));
}

function checkName(c) {
    return c.name ?? c.context ?? "check";
}

function checkState(c) {
    if (c.__typename === "StatusContext" || (c.state && !c.status)) {
        const s = (c.state ?? "").toUpperCase();
        if (s === "SUCCESS") return "passed";
        if (s === "PENDING" || s === "EXPECTED") return "running";
        return "failed";
    }
    if (c.status && c.status !== "COMPLETED") return c.status === "IN_PROGRESS" ? "running" : "queued";
    const conclusion = (c.conclusion ?? "").toUpperCase();
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion)) return "passed";
    if (conclusion === "ACTION_REQUIRED") return "approval";
    return "failed";
}

function summarizeChecks(checks) {
    if (!checks.length) return { state: "none", checks: [] };
    const list = checks.map((c) => ({
        name: checkName(c),
        workflow: c.workflowName ?? null,
        state: checkState(c),
        conclusion: c.conclusion ?? c.state ?? null,
        startedAt: c.startedAt ?? null,
        completedAt: c.completedAt ?? null,
        url: c.detailsUrl ?? c.targetUrl ?? null,
    }));
    const states = list.map((c) => c.state);
    const state = states.includes("failed") ? "failed"
        : states.some((s) => s === "running" || s === "queued") ? "running"
            : states.includes("approval") ? "approval" : "passed";
    return { state, checks: list };
}

export function prChecks(pr, config = DEFAULT_CONFIG) {
    const rollup = pr.statusCheckRollup ?? [];
    const size = rollup.filter((c) => checkName(c) === config.workflows.sizeCheck || c.workflowName === config.workflows.sizeCheck);
    const ci = rollup.filter((c) => !size.includes(c) && config.workflows.ci.includes(c.workflowName));
    return { ci: summarizeChecks(ci), size: summarizeChecks(size) };
}

export function prIssueOf(pr, config = DEFAULT_CONFIG) {
    const marker = parseMarker(pr.body);
    if (marker && !marker.invalid && marker.issue) return { issue: marker.issue, via: "marker" };
    const branch = branchInfo(pr.headRefName, config.branchPrefix);
    if (branch) return { issue: branch.issue, via: "branch" };
    const closing = pr.closingIssuesReferences?.[0]?.number;
    if (closing) return { issue: closing, via: "closing reference" };
    return { issue: null, via: null };
}

export function shapePr(pr, config = DEFAULT_CONFIG) {
    const marker = parseMarker(pr.body);
    const { issue, via } = prIssueOf(pr, config);
    const changed = (pr.additions ?? 0) + (pr.deletions ?? 0);
    const checks = prChecks(pr, config);
    const ciDone = checks.ci.checks.map((c) => c.completedAt).filter(Boolean).sort().at(-1) ?? null;
    const ciStart = [...checks.ci.checks, ...checks.size.checks].map((c) => c.startedAt).filter(Boolean).sort()[0] ?? null;
    const cycleLabel = cycleFromLabels(pr.labels, config.labels.cyclePrefixes);
    const status = markerStatus(marker, cycleLabel, false);
    return {
        number: pr.number,
        title: pr.title,
        url: pr.url,
        state: pr.state,
        draft: pr.isDraft === true,
        head: pr.headRefName,
        base: pr.baseRefName,
        additions: pr.additions ?? 0,
        deletions: pr.deletions ?? 0,
        changed,
        budget: config.lineBudget,
        overBudget: changed > config.lineBudget,
        createdAt: pr.createdAt,
        mergedAt: pr.mergedAt ?? null,
        closedAt: pr.closedAt ?? null,
        issue,
        issueVia: via,
        part: branchInfo(pr.headRefName, config.branchPrefix)?.part ?? null,
        finding: marker && !marker.invalid ? marker.finding : null,
        cycleLabel,
        marker: marker && !marker.invalid ? marker : null,
        markerProblem: marker?.invalid ? marker.reason : null,
        markerStatus: status,
        legacy: status.state === "legacy" || status.state === "invalid",
        ci: checks.ci,
        size: checks.size,
        ciStartedAt: ciStart,
        ciCompletedAt: checks.ci.state === "passed" || checks.ci.state === "failed" ? ciDone : null,
    };
}

// The branch's -p<k> suffix is the contract's source of a part's position.
const partOf = (pr) => pr.part ?? pr.marker?.stack?.position ?? null;

// Orders a stack by part, otherwise by following base -> head links.
export function orderStack(prs) {
    if (prs.length > 1 && prs.every(partOf)) {
        return [...prs].sort((a, b) => partOf(a) - partOf(b) || a.number - b.number);
    }
    const heads = new Set(prs.map((p) => p.head));
    const ordered = [];
    let current = prs.filter((p) => !heads.has(p.base)).sort((a, b) => a.number - b.number);
    const seen = new Set();
    while (current.length) {
        for (const p of current) { ordered.push(p); seen.add(p.number); }
        const nextHeads = new Set(current.map((p) => p.head));
        current = prs.filter((p) => !seen.has(p.number) && nextHeads.has(p.base)).sort((a, b) => a.number - b.number);
    }
    for (const p of prs) if (!seen.has(p.number)) ordered.push(p);
    return ordered;
}

// partsByIssue: part counts from each issue's findings, when known.
export function buildStacks(prs, partsByIssue = new Map()) {
    const groups = new Map();
    for (const pr of prs) {
        const key = pr.issue ? `issue-${pr.issue}` : `pr-${pr.number}`;
        mapGet(groups, key, () => []).push(pr);
    }
    return [...groups.values()].map((group) => {
        const ordered = orderStack(group);
        const declared = ordered.map((p) => p.marker?.stack?.of).find(Boolean) ?? partsByIssue.get(ordered[0].issue) ?? null;
        // Part k merges after part k-1; the gate lifts once the previous part merges.
        const shaped = ordered.map((p, i) => ({
            ...p,
            position: partOf(p) ?? i + 1,
            mergesAfter: i > 0 && ordered[i - 1].state !== "MERGED" && p.state === "OPEN" ? ordered[i - 1].number : null,
        }));
        return {
            issue: ordered[0].issue,
            root: ordered[0].marker?.stack?.root ?? ordered[0].base,
            prs: shaped,
            mergeOrder: shaped.map((p) => p.number),
            of: Math.max(declared ?? 0, ordered.length),
            stacked: Math.max(declared ?? 0, ordered.length) > 1,
            complete: declared ? ordered.length >= declared : true,
        };
    }).sort((a, b) => (b.stacked - a.stacked) || ((a.issue ?? 1e9) - (b.issue ?? 1e9)));
}

// ---------------------------------------------------------------- runs, jobs, andon

function shapeJobs(jobs, now) {
    return (jobs ?? []).map((j) => ({
        id: j.id,
        name: j.name,
        status: j.status,
        conclusion: j.conclusion ?? null,
        startedAt: j.startedAt ?? null,
        completedAt: j.completedAt ?? null,
        durationMs: j.startedAt ? span(j.startedAt, j.completedAt ?? now) : 0,
        url: j.url ?? null,
        steps: (j.steps ?? []).map((s) => ({
            number: s.number,
            name: s.name,
            status: s.status,
            conclusion: s.conclusion ?? null,
            startedAt: s.startedAt ?? null,
            completedAt: s.completedAt ?? null,
            durationMs: s.startedAt ? span(s.startedAt, s.completedAt ?? now) : 0,
        })),
    }));
}

// action_required means the run waits for approval; the PR's checks show whether it matters.
function andonFor(run, jobs, annotations) {
    if (run.status !== "completed" || ["success", "skipped", "cancelled", "neutral", "action_required"].includes(run.conclusion)) return null;
    const failedJobs = jobs.filter((j) => j.conclusion === "failure" || j.conclusion === "timed_out");
    const messages = [];
    for (const job of failedJobs) {
        const notes = annotations?.[job.id];
        for (const a of notes?.value ?? []) {
            if (a.level === "failure" || a.level === "warning") messages.push({ job: job.name, text: a.message, generic: GENERIC_ANNOTATION.test(a.message ?? "") });
        }
    }
    const specific = messages.filter((m) => !m.generic);
    const chosen = specific[0] ?? messages[0];
    const failedStep = failedJobs.flatMap((j) => j.steps.filter((s) => s.conclusion === "failure").map((s) => `${j.name} › ${s.name}`))[0] ?? null;
    return {
        text: chosen?.text ?? `Run ${run.conclusion ?? "failed"}${failedStep ? ` at ${failedStep}` : ""}`,
        job: chosen?.job ?? failedJobs[0]?.name ?? null,
        step: failedStep,
        source: chosen ? "GitHub annotation" : "Actions job status",
        url: run.url,
        runId: run.id,
    };
}

function currentStep(jobs) {
    const job = jobs.find((j) => j.status === "in_progress");
    if (!job) return null;
    const step = job.steps.find((s) => s.status === "in_progress");
    return { job: job.name, step: step?.name ?? null };
}

function shapeRun(run, ctx) {
    const kind = kindOf(run, ctx.config);
    const jobsSource = ctx.raw.jobs?.[run.databaseId];
    const jobs = shapeJobs(jobsSource?.value, ctx.now);
    const record = ctx.raw.usage?.records?.[run.databaseId] ?? null;
    const firstJobStart = jobs.map((j) => j.startedAt).filter(Boolean).sort()[0] ?? null;
    const end = run.status === "completed" ? run.updatedAt : null;
    let issue = null, issueVia = null;
    if (kind === "worker") {
        issue = workerIssueFromTitle(run.displayTitle);
        if (issue) issueVia = "run title";
        if (!issue) {
            const branch = branchInfo(run.headBranch, ctx.config.branchPrefix);
            if (branch) { issue = branch.issue; issueVia = "branch"; }
        }
        if (!issue && record) {
            const target = record.safeOutputs.find((s) => ["add_labels", "remove_labels", "add_comment"].includes(s.type) && s.number);
            if (target) { issue = target.number; issueVia = "gh-aw safe outputs"; }
        }
    }
    const shaped = {
        id: run.databaseId,
        kind,
        workflow: run.workflowName,
        title: run.displayTitle,
        status: run.status,
        conclusion: run.conclusion ?? null,
        url: run.url,
        event: run.event ?? null,
        createdAt: run.createdAt,
        startedAt: firstJobStart ?? run.startedAt ?? null,
        endedAt: end,
        waitMs: span(run.createdAt, firstJobStart ?? (isActive(run) ? ctx.now : run.startedAt)),
        activeMs: sum(jobs.map((j) => j.durationMs)),
        durationMs: span(run.createdAt, end ?? ctx.now),
        jobsState: jobsSource ? (jobsSource.ok ? "ok" : "unavailable") : "not-collected",
        jobs,
        current: currentStep(jobs),
        issue,
        issueVia,
        dispatchedBy: ctx.raw.usage?.lineage?.[run.databaseId] ?? ctx.dispatched?.[run.databaseId] ?? null,
        safeOutputs: record?.safeOutputs ?? null,
        detection: record?.detection ?? null,
    };
    shaped.usage = usageOf(shaped, record, jobsSource?.ok ? jobsSource.value : null, ctx.raw.usage?.status);
    shaped.andon = andonFor(shaped, jobs, ctx.raw.annotations);
    if (kind === "intake") shaped.outcome = intakeOutcome(shaped);
    return shaped;
}

// Intake skips findings that already have issues in a deterministic pre-step;
// that is a normal result, not an error.
export function intakeOutcome(run) {
    if (isActive(run)) return { state: "running", text: run.current ? `Running: ${run.current.job}` : "Waiting for runner" };
    const outputs = run.safeOutputs ?? [];
    const created = outputs.filter((s) => s.type === "create_issue" && s.status === "success").length;
    const dispatched = outputs.filter((s) => s.type === "dispatch_workflow" && s.status === "success").length;
    const agentJob = run.jobs.find((j) => j.name === "agent");
    if (created) return { state: "success", text: `Created ${created} issue${created === 1 ? "" : "s"}${dispatched ? `, dispatched ${dispatched} worker run${dispatched === 1 ? "" : "s"}` : ""}` };
    if (run.conclusion === "success" && agentJob?.conclusion === "skipped") return { state: "skipped", text: "Skipped: every finding already has an issue" };
    if (run.conclusion === "success" && outputs.some((s) => s.type === "noop")) return { state: "skipped", text: "No new issues (agent reported nothing to do)" };
    if (run.conclusion === "success") return { state: "success", text: run.safeOutputs ? "Completed with no issues created" : "Completed" };
    return { state: "failed", text: `Run ${run.conclusion ?? "failed"}` };
}

// What a finished worker run applied. A run with no safe outputs is reported as
// such, with the PR that already existed for its issue when it started.
export function workerOutcome(run, issuePrs = []) {
    if (isActive(run) || run.conclusion !== "success" || !run.safeOutputs) return null;
    const outputs = run.safeOutputs;
    const opened = outputs.filter((s) => s.type === "create_pull_request" && s.status === "success" && /\/pull\/\d+/.test(s.url ?? "")).map((s) => `#${s.number}`);
    if (opened.length) return { state: "success", text: `Opened PR${opened.length === 1 ? "" : "s"} ${opened.join(", ")}` };
    if (outputs.some((s) => s.type === "create_pull_request" && (s.fallback || /\/issues\/\d+/.test(s.url ?? "")))) return { state: "warning", text: "PR fell back to an issue" };
    const existing = issuePrs.filter((p) => p.createdAt < run.createdAt).map((p) => `#${p.number}`);
    const already = existing.length ? `; PR ${existing.join(", ")} was already open` : "";
    if (outputs.some((s) => s.type === "noop")) return { state: "noop", text: `No-op: nothing to do${already}` };
    if (!outputs.length) return { state: "noop", text: `No safe outputs${already}` };
    const acts = [];
    if (outputs.some((s) => /_labels?$/.test(s.type))) acts.push("relabeled");
    if (outputs.some((s) => s.type === "add_comment")) acts.push("commented on");
    const targets = [...new Set(outputs.map((s) => s.number).filter(Boolean))].map((n) => `#${n}`).join(", ");
    if (acts.length && outputs.every((s) => /_labels?$/.test(s.type) || s.type === "add_comment")) return { state: "warning", text: `No PR; ${acts.join(" and ")} ${targets || "the issue"}` };
    return { state: "success", text: `Applied ${[...new Set(outputs.map((s) => s.type.replace(/_/g, " ")))].join(", ")}` };
}

// Highest number of runs executing at the same moment (the parallelism proof).
export function peakConcurrency(runs, now) {
    const events = [];
    for (const run of runs) {
        if (!run.startedAt) continue;
        events.push([t(run.startedAt), 1], [t(run.endedAt ?? now), -1]);
    }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let current = 0, peak = 0, at = null;
    for (const [time, delta] of events) {
        current += delta;
        if (current > peak) { peak = current; at = new Date(time).toISOString(); }
    }
    return { peak, at };
}

// ---------------------------------------------------------------- items

function stageOf(item) {
    if (item.labels.includes(item.config.labels.blocked)) return "blocked";
    const open = item.prs.filter((p) => p.state === "OPEN");
    if (item.prs.length && item.prs.every((p) => p.state === "MERGED")) return "done";
    if (open.length) {
        if (open.some((p) => p.ci.state === "failed")) return "ci-failed";
        if (open.some((p) => ["running", "approval"].includes(p.ci.state) || ["running", "approval"].includes(p.size.state))) return "ci";
        if (open.some((p) => p.ci.state === "none")) return "pr";
        return "review";
    }
    if (item.workerRuns.some(isActive)) return "worker";
    if (item.state === "CLOSED") return "closed";
    if (item.prs.length && item.prs.every((p) => p.state !== "OPEN")) return "pr-closed";
    if (item.labels.includes(item.config.labels.queued)) {
        const failed = item.workerRuns.find((r) => r.conclusion && r.conclusion !== "success");
        return failed && item.workerRuns[0] === failed ? "worker-failed" : "queue";
    }
    return "intake";
}

export const STAGE_STATION = {
    intake: "intake", queue: "queue", worker: "worker", "worker-failed": "worker", blocked: "worker",
    pr: "pr", "pr-closed": "pr", ci: "ci", "ci-failed": "ci", review: "review", done: "review", closed: null,
};

function shapeItem(issue, ctx, runsByIssue, prsByIssue, intakeRuns, findings) {
    const marker = parseMarker(issue.body);
    const validMarker = marker && !marker.invalid ? marker : null;
    const labels = labelNames(issue.labels);
    const lines = findingLines(issue.body);
    const finding = validMarker?.finding ?? lines[0] ?? null;
    const status = markerStatus(marker, cycleFromLabels(issue.labels, ctx.config.labels.cyclePrefixes), intakeRuns.some(isActive));
    const workerRuns = (runsByIssue.get(issue.number) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const prs = orderStack(prsByIssue.get(issue.number) ?? []);
    let intake = intakeRuns.find((r) => r.safeOutputs?.some((s) => s.type === "create_issue" && s.number === issue.number));
    let intakeVia = intake ? "gh-aw safe outputs" : null;
    if (!intake) {
        intake = intakeRuns.find((r) => r.startedAt && issue.createdAt >= r.startedAt && issue.createdAt <= (r.endedAt ?? ctx.nowIso));
        if (intake) intakeVia = "creation time within run";
    }
    const item = {
        number: issue.number,
        title: (issue.title ?? "").replace(/^\[modernize\]\s*/i, ""),
        url: issue.url,
        state: issue.state,
        labels,
        createdAt: issue.createdAt,
        closedAt: issue.closedAt ?? null,
        marker: validMarker,
        markerProblem: marker?.invalid ? marker.reason : null,
        markerStatus: status,
        legacy: status.state === "legacy" || status.state === "invalid",
        finding,
        findings: validMarker?.findings ?? (validMarker?.finding ? [validMarker.finding] : lines),
        findingVia: validMarker?.finding ? "marker" : finding ? (status.state === "legacy" ? "legacy Finding line" : "Finding line") : null,
        findingDetail: finding ? findings.get(finding) ?? null : null,
        cycleId: validMarker?.cycle ?? cycleFromLabels(issue.labels, ctx.config.labels.cyclePrefixes),
        intakeRun: intake ? { id: intake.id, url: intake.url, conclusion: intake.conclusion, status: intake.status, via: intakeVia } : null,
        workerRuns,
        prs,
        config: ctx.config,
    };
    item.stage = stageOf(item);
    item.station = STAGE_STATION[item.stage];
    const firstPr = prs.map((p) => p.createdAt).sort()[0];
    item.leadTimeMs = firstPr ? span(issue.createdAt, firstPr) : null;
    item.queueWaitMs = span(issue.createdAt, workerRuns.at(-1)?.createdAt ?? (item.stage === "queue" ? ctx.nowIso : issue.createdAt));
    item.provenance = provenanceOf(item);
    Object.assign(item, evidenceOf(item, intake, findings, ctx));
    delete item.config;
    item.workerRuns = workerRuns.map((r) => r.id);
    return item;
}

const measuredUsage = (u) => u && (u.state === "measured" || u.state === "partial");
const usageTokens = (u) => measuredUsage(u) ? (u.tokens?.input ?? 0) + (u.tokens?.output ?? 0) + (u.tokens?.cacheRead ?? 0) + (u.tokens?.cacheWrite ?? 0) : null;

function runEvidence(hop, run) {
    return {
        hop, runId: run.id, url: run.url, at: run.createdAt, endAt: run.endedAt, durationMs: run.durationMs, outcome: run.outcome?.text ?? null,
        status: run.status, conclusion: run.conclusion, usageState: run.usage?.state ?? null,
        model: measuredUsage(run.usage) ? run.usage.model : null, effort: measuredUsage(run.usage) ? run.usage.effort : null,
        tokens: usageTokens(run.usage), aic: measuredUsage(run.usage) ? run.usage.aic : null,
    };
}

// One row per hop from finding to CI, plus the item's own totals. Worker runs are
// the item's spend; the intake run is shared by every issue it created.
function evidenceOf(item, intake, findings, ctx) {
    const rows = [];
    const links = ctx.assessment?.links ?? [];
    const report = (links.find((l) => l.kind === "report") ?? links[0])?.url ?? null;
    for (const key of item.findings.length ? item.findings : [null]) {
        const f = key ? findings.get(key) : null;
        rows.push(key
            ? { hop: "finding", key, severity: f?.severity ?? null, rule: f?.label ?? null, ruleId: f?.ruleId ?? key.split("@")[0], file: f?.projectPath ?? key.split("@")[1] ?? null, url: report, helpUrl: f?.helpUrl ?? null, at: ctx.assessment?.analyzedAt ?? null, inAssessment: Boolean(f) }
            : { hop: "finding", key: null });
    }
    if (intake) {
        const created = (intake.safeOutputs ?? []).filter((s) => s.type === "create_issue" && s.status === "success").length;
        rows.push({ ...runEvidence("intake", intake), sharedBy: created || null, via: item.intakeRun?.via ?? null });
    } else rows.push({ hop: "intake", runId: null });
    rows.push({ hop: "issue", number: item.number, url: item.url, at: item.createdAt, endAt: item.closedAt, status: item.state, stage: item.stage });
    for (const run of item.workerRuns.slice().reverse()) rows.push(runEvidence("worker", run));
    const declared = Math.max(item.prs.map((pr) => pr.marker?.stack?.of).find(Boolean) ?? item.findings.length, item.prs.length);
    item.prs.forEach((pr, i) => rows.push({
        hop: "pr", number: pr.number, url: pr.url, at: pr.createdAt, endAt: pr.mergedAt ?? pr.closedAt, state: pr.state, finding: pr.finding,
        position: partOf(pr) ?? i + 1, of: declared, changed: pr.changed, budget: pr.budget, overBudget: pr.overBudget,
        ci: { state: pr.ci.state, url: pr.ci.checks[0]?.url ?? null }, size: { state: pr.size.state, url: pr.size.checks[0]?.url ?? null },
    }));
    const spend = item.workerRuns.filter((r) => measuredUsage(r.usage));
    const done = item.prs.length && item.prs.every((pr) => pr.state === "MERGED");
    const end = done ? item.prs.map((pr) => pr.mergedAt).sort().at(-1) : item.state === "CLOSED" ? item.closedAt : ctx.nowIso;
    return {
        evidence: rows,
        totals: {
            aic: spend.length ? spend.reduce((s, r) => s + (r.usage.aic ?? 0), 0) : null,
            tokens: spend.length ? spend.reduce((s, r) => s + usageTokens(r.usage), 0) : null,
            measuredRuns: spend.length,
            workerRuns: item.workerRuns.length,
            unmeasuredRuns: item.workerRuns.filter((r) => !measuredUsage(r.usage) && r.usage?.state !== "no-agent").length,
            wallClockMs: span(item.createdAt, end),
            open: !done && item.state !== "CLOSED",
        },
    };
}

function provenanceOf(item) {
    const chain = [];
    chain.push(item.finding
        ? { kind: "finding", label: item.finding, status: item.findingDetail ? item.findingDetail.severity : "not in current assessment", via: item.findingVia }
        : { kind: "finding", label: "No finding key", status: "missing" });
    chain.push(item.intakeRun
        ? { kind: "intake", label: `Intake run ${item.intakeRun.id}`, runId: item.intakeRun.id, url: item.intakeRun.url, status: item.intakeRun.conclusion ?? item.intakeRun.status, via: item.intakeRun.via }
        : { kind: "intake", label: "Intake run not in view", status: "not found" });
    chain.push({ kind: "issue", label: `Issue #${item.number}`, url: item.url, status: item.state.toLowerCase(), via: item.legacy ? "legacy, no marker" : "marker" });
    if (item.workerRuns.length) {
        for (const run of item.workerRuns.slice().reverse()) {
            chain.push({ kind: "worker", label: `Worker run ${run.id}`, runId: run.id, url: run.url, status: run.status === "completed" ? run.conclusion : run.status, via: run.issueVia });
        }
    } else chain.push({ kind: "worker", label: "No worker run yet", status: "waiting" });
    if (item.prs.length) {
        for (const pr of item.prs) {
            chain.push({ kind: "pr", label: `PR #${pr.number}`, prNumber: pr.number, url: pr.url, status: pr.state.toLowerCase(), via: pr.issueVia });
            chain.push({ kind: "ci", label: `CI on #${pr.number}`, prNumber: pr.number, url: pr.ci.checks[0]?.url ?? pr.url, status: pr.ci.state });
        }
    } else chain.push({ kind: "pr", label: "No PR yet", status: "waiting" });
    return chain;
}

// ---------------------------------------------------------------- assessment

export function shapeAssessment(source) {
    if (!source?.ok || !source.value?.json) return null;
    const { json, packages } = source.value;
    const rules = json.rules ?? {};
    const findings = [];
    for (const project of json.projects ?? []) {
        for (const instance of project.ruleInstances ?? []) {
            const rule = rules[instance.ruleId] ?? {};
            const snippetFirst = (instance.location?.snippet ?? "").split("\n").find((l) => l.trim()) ?? "";
            findings.push({
                key: findingKey(instance.ruleId, instance.projectPath ?? project.path),
                ruleId: instance.ruleId,
                label: rule.label ?? instance.ruleId,
                severity: rule.severity ?? "Unknown",
                effort: rule.effort ?? null,
                project: project.properties?.appName ?? project.path,
                projectPath: String(instance.projectPath ?? project.path ?? "").replace(/\\/g, "/"),
                detail: instance.location?.label ?? snippetFirst,
                helpUrl: rule.links?.[0]?.url ?? null,
                packageId: instance.location?.properties?.PackageId ?? null,
            });
        }
    }
    findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.key.localeCompare(b.key));
    const severity = { ...(json.stats?.charts?.severity ?? {}) };
    if (!Object.keys(severity).length) for (const f of findings) severity[f.severity] = (severity[f.severity] ?? 0) + 1;
    const flaggedPackages = new Set(findings.filter((f) => f.packageId).map((f) => f.packageId));
    return {
        source: source.value.source,
        sourceLabel: source.value.sourceLabel,
        runId: source.value.runId ?? null,
        target: json.settings?.targetId ?? null,
        analyzedAt: json.analysisEndTime ?? null,
        projects: (json.projects ?? []).map((p) => ({
            name: p.properties?.appName ?? p.path,
            frameworks: p.properties?.frameworks ?? [],
            issues: p.issues ?? null,
            apis: p.properties?.totalApiScanned ?? null,
            test: p.properties?.isTestProject === true,
        })),
        apisAnalyzed: sum((json.projects ?? []).map((p) => p.properties?.totalApiScanned)),
        packages: packages ? { total: packages.total ?? null, flagged: flaggedPackages.size } : { total: null, flagged: flaggedPackages.size },
        incidents: json.stats?.summary?.incidents ?? findings.length,
        severity,
        findings,
        links: source.value.links ?? [],
        tool: source.value.tool ?? null,
    };
}

// ---------------------------------------------------------------- stations

function station(id, name, extra) {
    return { id, name, wip: 0, activeMs: null, waitingMs: null, status: "idle", statusText: "Idle", andons: [], ...extra };
}

const CONCLUSION_TEXT = { success: "succeeded", failure: "failed", cancelled: "was cancelled", timed_out: "timed out", skipped: "was skipped", action_required: "needs approval" };
const conclusionText = (c) => CONCLUSION_TEXT[c] ?? (c ? c.replace(/_/g, " ") : "ended");

function runStationStatus(runs, label) {
    const active = runs.filter(isActive);
    const latest = runs[0];
    if (active.length) {
        const running = active.find((r) => r.status === "in_progress");
        return running
            ? { status: "active", statusText: running.current ? `Running: ${JOB_LABEL[running.current.job] ?? running.current.job}` : "Running" }
            : { status: "waiting", statusText: "Waiting for runner" };
    }
    if (!latest) return { status: "idle", statusText: `No ${label} run this cycle` };
    if (latest.andon) return { status: "stopped", statusText: `Last run ${conclusionText(latest.conclusion)}` };
    if (latest.outcome?.state === "skipped") return { status: "idle", statusText: latest.outcome.text };
    return { status: "done", statusText: latest.outcome?.text ?? `Last run ${conclusionText(latest.conclusion)}` };
}

function buildStations(ctx, cycleRuns, items, prs) {
    const byKind = (kind) => cycleRuns.filter((r) => r.kind === kind);
    const andonsOf = (runs) => (runs[0]?.andon ? [runs[0].andon] : []);
    const assessmentRuns = byKind("assessment");
    const intakeRuns = byKind("intake");
    const workerRuns = byKind("worker");
    const openPrs = prs.filter((p) => p.state === "OPEN");

    const stations = [];
    const assessmentStatus = assessmentRuns.length ? runStationStatus(assessmentRuns, "assessment")
        : ctx.assessment ? { status: "done", statusText: ctx.assessment.source === "committed" ? "Committed report" : "Report available" }
            : { status: "idle", statusText: "No assessment yet" };
    stations.push(station("assessment", "Assessment", {
        wip: assessmentRuns.filter(isActive).length,
        activeMs: assessmentRuns.length ? sum(assessmentRuns.map((r) => r.activeMs)) : null,
        waitingMs: assessmentRuns.length ? sum(assessmentRuns.map((r) => r.waitMs)) : null,
        ...assessmentStatus,
        andons: andonsOf(assessmentRuns),
        detail: ctx.assessment ? `${ctx.assessment.findings.length} findings` : null,
    }));

    stations.push(station("intake", "Intake", {
        wip: intakeRuns.filter(isActive).length,
        activeMs: intakeRuns.length ? sum(intakeRuns.map((r) => r.activeMs)) : null,
        waitingMs: intakeRuns.length ? sum(intakeRuns.map((r) => r.waitMs)) : null,
        ...runStationStatus(intakeRuns, "intake"),
        andons: andonsOf(intakeRuns),
        detail: `${intakeRuns.length} run${intakeRuns.length === 1 ? "" : "s"}`,
    }));

    const queued = items.filter((i) => i.stage === "queue");
    stations.push(station("queue", "Queue", {
        wip: queued.length,
        waitingMs: items.length ? sum(items.map((i) => i.queueWaitMs)) : null,
        status: queued.length ? "waiting" : "idle",
        statusText: queued.length ? `${queued.length} waiting for a worker` : "Empty",
        detail: `WIP limit ${ctx.config.wipLimit}`,
    }));

    const activeWorkers = workerRuns.filter(isActive);
    const latestPerIssue = new Map();
    for (const run of workerRuns) if (!latestPerIssue.has(run.issue ?? run.id)) latestPerIssue.set(run.issue ?? run.id, run);
    const workerAndons = [...latestPerIssue.values()].map((r) => r.andon).filter(Boolean);
    const blocked = items.filter((i) => i.stage === "blocked");
    for (const item of blocked) workerAndons.push({ text: `Issue #${item.number} labeled ${ctx.config.labels.blocked}`, source: "issue label", url: item.url });
    const substeps = WORKER_JOBS.map((name) => {
        const jobs = workerRuns.flatMap((r) => r.jobs.filter((j) => j.name === name));
        return {
            name,
            label: { agent: "Agent", detection: "Threat detection", safe_outputs: "Safe outputs" }[name],
            active: jobs.filter((j) => j.status === "in_progress").length,
            done: jobs.filter((j) => j.status === "completed" && j.conclusion === "success").length,
            failed: jobs.filter((j) => j.conclusion === "failure").length,
            activeMs: sum(jobs.map((j) => j.durationMs)),
        };
    });
    stations.push(station("worker", "Worker", {
        wip: activeWorkers.length,
        activeMs: workerRuns.length ? sum(workerRuns.map((r) => r.activeMs)) : null,
        waitingMs: workerRuns.length ? sum(workerRuns.map((r) => r.waitMs + Math.max(0, r.durationMs - r.waitMs - r.activeMs))) : null,
        status: activeWorkers.some((r) => r.status === "in_progress") ? "active" : activeWorkers.length ? "waiting" : workerAndons.length ? "stopped" : workerRuns.length ? "done" : "idle",
        statusText: workerRuns.length
            ? `${workerRuns.length} run${workerRuns.length === 1 ? "" : "s"} this cycle${activeWorkers.some((r) => r.status !== "in_progress") ? ` · ${activeWorkers.filter((r) => r.status !== "in_progress").length} waiting for a runner` : ""}`
            : "No worker run this cycle",
        andons: workerAndons,
        substeps,
    }));

    const awaitingCi = openPrs.filter((p) => p.ci.state === "none" && p.size.state === "none");
    stations.push(station("pr", "PR", {
        wip: awaitingCi.length,
        waitingMs: prs.length ? sum(prs.map((p) => span(p.createdAt, p.ciStartedAt ?? (p.state === "OPEN" ? ctx.nowIso : p.createdAt)))) : null,
        status: awaitingCi.length ? "waiting" : prs.length ? "done" : "idle",
        statusText: prs.length ? `${prs.length} PR${prs.length === 1 ? "" : "s"} this cycle` : "No PRs yet",
        detail: `Budget ${ctx.config.lineBudget} changed lines`,
        andons: openPrs.filter(sizeAndon).map((p) => ({ text: `PR #${p.number} changes ${p.changed} lines (budget ${p.budget}); split it into a stack`, source: `${ctx.config.workflows.sizeCheck} (advisory)`, url: p.size.checks[0]?.url ?? p.url })),
    }));

    const ciRunning = openPrs.filter((p) => p.ci.state === "running" || p.size.state === "running");
    // PR size is advisory: it raises an andon on the PR, never a CI failure or a merge block.
    const ciFailed = openPrs.filter((p) => p.ci.state === "failed");
    const ciApproval = openPrs.filter((p) => p.ci.state === "approval" || p.size.state === "approval");
    const allChecks = prs.flatMap((p) => [...p.ci.checks, ...p.size.checks]);
    stations.push(station("ci", "CI", {
        wip: ciRunning.length + ciApproval.length,
        activeMs: allChecks.length ? sum(allChecks.map((c) => span(c.startedAt, c.completedAt ?? (c.state === "running" ? ctx.nowIso : c.startedAt)))) : null,
        status: ciFailed.length ? "stopped" : ciRunning.length ? "active" : ciApproval.length ? "waiting" : allChecks.length ? "done" : "idle",
        statusText: ciFailed.length ? `${ciFailed.length} failing` : ciRunning.length ? `${ciRunning.length} running`
            : ciApproval.length ? `${ciApproval.length} awaiting workflow approval` : allChecks.length ? "All checks passed" : "No checks yet",
        andons: ciFailed.map((p) => {
            const failed = p.ci.checks.find((c) => c.state === "failed");
            const ann = ctx.ciAnnotations.get(failed?.url);
            return { text: ann ?? `${failed?.name ?? "Check"} failed on PR #${p.number}`, source: ann ? "GitHub annotation" : "Check status", url: failed?.url ?? p.url };
        }),
    }));

    const inReview = openPrs.filter((p) => p.ci.state === "passed" && p.size.state !== "running");
    const merged = prs.filter((p) => p.state === "MERGED");
    stations.push(station("review", "Review", {
        wip: inReview.length,
        waitingMs: [...inReview, ...merged].length ? sum([...inReview, ...merged].map((p) => span(p.ciCompletedAt ?? p.createdAt, p.mergedAt ?? ctx.nowIso))) : null,
        status: inReview.length ? "waiting" : merged.length ? "done" : "idle",
        statusText: inReview.length ? `${inReview.length} awaiting human review` : merged.length ? `${merged.length} merged` : "Nothing to review",
        detail: "Humans merge; nothing auto-merges",
    }));
    return stations;
}

// ---------------------------------------------------------------- narrative

const issueList = (numbers) => numbers.map((n) => (n ? `#${n}` : "issue unknown")).join(", ");
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// One-line "now / next / needs attention" story for the header, built only from
// the shaped state so every phrase links to something the drawer can open.
export function narrativeOf({ cycleRuns, items, prs, config }) {
    const now = [];
    const attention = [];
    const active = (kind) => cycleRuns.filter((r) => r.kind === kind && isActive(r));
    for (const kind of ["assessment", "intake"]) {
        for (const run of active(kind)) {
            const name = kind === "assessment" ? "Assessment" : "Intake";
            now.push({ text: run.status === "in_progress" ? `${name} running${run.current ? `: ${JOB_LABEL[run.current.job] ?? run.current.job}` : ""}` : `${name} waiting for a runner`, open: `run:${run.id}` });
        }
    }
    const workers = active("worker");
    const busy = workers.filter((r) => r.status === "in_progress");
    const waiting = workers.filter((r) => r.status !== "in_progress");
    if (busy.length) now.push({ text: `${plural(busy.length, "worker")} running (${issueList(busy.map((r) => r.issue))})`, open: busy.length === 1 ? `run:${busy[0].id}` : "station:worker" });
    if (waiting.length) now.push({ text: `${plural(waiting.length, "worker")} waiting for a runner`, open: "station:worker" });
    const queued = items.filter((i) => i.stage === "queue");
    if (queued.length) now.push({ text: `${plural(queued.length, "issue")} queued (${issueList(queued.map((i) => i.number))})`, open: "station:queue" });
    const open = prs.filter((p) => p.state === "OPEN");
    const ciRunning = open.filter((p) => p.ci.state === "running" || p.size.state === "running");
    if (ciRunning.length) now.push({ text: `CI running on ${issueList(ciRunning.map((p) => p.number))}`, open: ciRunning.length === 1 ? `pr:${ciRunning[0].number}` : "station:ci" });
    const approval = open.filter((p) => p.ci.state === "approval" || p.size.state === "approval");
    for (const pr of approval) attention.push({ text: `#${pr.number} CI awaiting workflow approval`, open: `pr:${pr.number}` });
    const review = open.filter((p) => p.ci.state === "passed" && p.size.state !== "running");
    const reset = cycleRuns.find((r) => r.kind === "reset");
    if (reset && isActive(reset)) now.push({ text: `Reset${DRY_RUN_RE.test(reset.title ?? "") ? " dry run" : ""} running`, open: `run:${reset.id}` });
    // A later dry run does not undo a partial archive, so judge the latest applied reset.
    const applied = cycleRuns.find((r) => r.kind === "reset" && !DRY_RUN_RE.test(r.title ?? ""));
    if (review.length) now.push({ text: `${issueList(review.map((p) => p.number))} awaiting review`, open: review.length === 1 ? `pr:${review[0].number}` : "station:review" });

    const attentionIssues = new Set();
    for (const item of items.filter((i) => i.stage === "blocked")) {
        attentionIssues.add(item.number);
        attention.push({ text: `#${item.number} blocked (${config.labels.blocked})`, open: `item:${item.number}` });
    }
    const latestWorker = new Map();
    for (const run of cycleRuns.filter((r) => r.kind === "worker")) if (!latestWorker.has(run.issue ?? `run-${run.id}`)) latestWorker.set(run.issue ?? `run-${run.id}`, run);
    for (const run of latestWorker.values()) {
        if (run.andon && !attentionIssues.has(run.issue)) attention.push({ text: `Worker run ${run.id}${run.issue ? ` for #${run.issue}` : ""} failed`, open: `run:${run.id}` });
    }
    for (const kind of ["assessment", "intake"]) {
        const latest = cycleRuns.find((r) => r.kind === kind);
        if (latest?.andon) attention.push({ text: `${kind === "intake" ? "Intake" : "Assessment"} run ${latest.id} failed`, open: `run:${latest.id}` });
    }
    for (const pr of open.filter((p) => p.ci.state === "failed")) attention.push({ text: `#${pr.number} CI failing`, open: `pr:${pr.number}` });
    for (const pr of open.filter(sizeAndon)) attention.push({ text: `#${pr.number} over the ${pr.budget}-line budget (advisory)`, open: `pr:${pr.number}` });
    if (applied && !isActive(applied) && applied.conclusion !== "success") {
        attention.push({ text: `Reset run ${applied.id} ${conclusionText(applied.conclusion)}: cycle not restarted, some items may be archived`, open: `run:${applied.id}` });
    }

    let next;
    if (active("assessment").length) next = "Intake turns the findings into issues";
    else if (active("intake").length) next = `Intake files issues and starts one worker per issue, up to ${config.wipLimit} at once`;
    else if (workers.length || queued.length) next = "Each worker opens its PR after threat detection passes";
    else if (ciRunning.length) next = "Green PRs wait for human review";
    else if (review.length) next = "A human reviews and merges; nothing auto-merges";
    else if (!items.length && !cycleRuns.some((r) => AGENTIC_KINDS.includes(r.kind))) next = "Start a cycle: Reset demo with restart intake, or run intake";
    else next = null;

    if (!now.length) {
        const merged = prs.filter((p) => p.state === "MERGED").length;
        now.push({ text: items.length ? `Nothing running. ${plural(prs.length, "PR")} this cycle${merged ? `, ${merged} merged` : ""}` : "Nothing running", open: null });
    }
    return { now, next, attention };
}

// ---------------------------------------------------------------- policy

// Minimal reader for gh-aw workflow frontmatter: nested maps of scalars. Lists
// and block scalars are skipped; the canvas only needs models, timeouts and
// safe-output limits.
export function parseFrontmatter(text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text ?? "");
    if (!match) return null;
    const root = {};
    const stack = [{ indent: -1, node: root }];
    let skipDeeperThan = null;
    for (const raw of match[1].split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const indent = raw.length - raw.trimStart().length;
        if (skipDeeperThan != null) {
            if (indent > skipDeeperThan) continue;
            skipDeeperThan = null;
        }
        while (stack.length > 1 && indent <= stack.at(-1).indent) stack.pop();
        if (line.startsWith("-")) { skipDeeperThan = indent; continue; }
        const m = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/.exec(line);
        if (!m) continue;
        const [, key, value] = m;
        const parent = stack.at(-1).node;
        if (value == null || value === "") {
            parent[key] = {};
            stack.push({ indent, node: parent[key] });
        } else if (/^[|>][-+]?$/.test(value)) {
            skipDeeperThan = indent;
        } else parent[key] = yamlScalar(value);
    }
    return root;
}

function yamlScalar(value) {
    const s = value.trim();
    if (/^"[^"]*"$|^'[^']*'$/.test(s)) return s.slice(1, -1);
    const bare = s.replace(/\s+#.*$/, "");
    if (/^-?\d+(\.\d+)?$/.test(bare)) return Number(bare);
    if (bare === "true" || bare === "false") return bare === "true";
    if (bare === "null" || bare === "~") return null;
    return bare;
}

function findKeys(node, pattern, path = []) {
    const found = [];
    for (const [key, value] of Object.entries(node ?? {})) {
        const here = [...path, key];
        if (pattern.test(key)) found.push({ key: here.join("."), value });
        if (value && typeof value === "object") found.push(...findKeys(value, pattern, here));
    }
    return found;
}

// "How the work is done", read from the agentic workflow sources (frontmatter)
// plus the canvas config. Observed models come from gh-aw run records.
export function policyOf(source, config, runs) {
    const base = { wipLimit: config.wipLimit, lineBudget: config.lineBudget };
    if (!source || !source.ok) {
        return { status: "unavailable", at: source?.at ?? null, notes: [source?.error ?? "Workflow sources were not collected"], ...base, intake: null, worker: null, retries: null, aicCaps: [] };
    }
    const read = (kind) => {
        const file = source.value?.[kind];
        if (!file) return null;
        const fm = file.text ? parseFrontmatter(file.text) : null;
        if (!fm) return { path: file.path, url: file.url, error: file.error ?? "no frontmatter found" };
        const engine = fm.engine && typeof fm.engine === "object" ? fm.engine : { id: fm.engine ?? null };
        const outputs = fm["safe-outputs"] ?? {};
        return {
            path: file.path,
            url: file.url,
            engine: engine.id ?? null,
            model: fm.model ?? engine.model ?? null,
            observedModels: [...new Set(runs.filter((r) => r.kind === kind && measuredUsage(r.usage)).map((r) => r.usage.model).filter(Boolean))],
            timeoutMinutes: fm["timeout-minutes"] ?? null,
            maxIssues: outputs["create-issue"]?.max ?? null,
            maxDispatch: outputs["dispatch-workflow"]?.max ?? null,
            maxPrs: outputs["create-pull-request"]?.max ?? null,
            fallbackAsIssue: outputs["create-pull-request"]?.["fallback-as-issue"] ?? null,
            // gh-aw runs threat detection before safe outputs unless the workflow turns it off.
            threatDetection: !(outputs["threat-detection"] === false || outputs["threat-detection"]?.enabled === false),
            retries: findKeys(fm, /retr(y|ies)/i),
            aicCaps: findKeys(fm, /(^|-)aic(-|$)|credit/i),
        };
    };
    const intake = read("intake");
    const worker = read("worker");
    const missing = [["intake", intake], ["worker", worker]].filter(([, v]) => !v || v.error).map(([k, v]) => `${k}: ${v?.error ?? "workflow source not found"}`);
    const retries = [...(intake?.retries ?? []), ...(worker?.retries ?? [])];
    return {
        status: missing.length === 2 ? "unavailable" : missing.length ? "partial" : "ok",
        at: source.at,
        notes: missing,
        ...base,
        intake,
        worker,
        retries: retries.length ? retries : null,
        aicCaps: [...(intake?.aicCaps ?? []), ...(worker?.aicCaps ?? [])],
    };
}

// ---------------------------------------------------------------- reset preview

const RESET_ACTION_KINDS = [
    [/^Cancel /, "runs"],
    [/^Close PR #/, "prs"],
    [/^Delete branch /, "branches"],
    [/^Close issue #/, "issues"],
    [/^Relabel (issue|PR) #/, "archived"],
    [/^(Close|Label) workflow failure report/, "reports"],
    [/^Dispatch /, "restart"],
];
// Only timestamped log lines count; the echoed script source also contains "[dry run]".
const DRY_RUN_LINE = /^\d{4}-\d\d-\d\dT[\d:.]+Z \[dry run\] (.+)$/;

// The plan a dry-run reset logged: one "[dry run] <action>" line per change it would make.
export function parseResetPlan(log) {
    const actions = [];
    for (const line of String(log ?? "").split(/\r?\n/)) {
        const m = DRY_RUN_LINE.exec(line.trimEnd());
        if (!m) continue;
        const text = m[1];
        actions.push({ kind: RESET_ACTION_KINDS.find(([re]) => re.test(text))?.[1] ?? "other", text });
    }
    const counts = Object.fromEntries(["runs", "prs", "branches", "issues", "archived", "reports", "restart", "other"].map((k) => [k, actions.filter((a) => a.kind === k).length]));
    return { actions, counts, nothing: actions.length === 0 };
}

// ---------------------------------------------------------------- lanes

function laneOf(run) {
    const segments = [];
    const firstStart = run.jobs.map((j) => j.startedAt).filter(Boolean).sort()[0];
    // A null end means "still running": the page extends it to its own clock between refreshes.
    segments.push({ kind: "wait", label: "Waiting for runner", start: run.createdAt, end: firstStart ?? (isActive(run) ? null : run.endedAt ?? run.createdAt), status: firstStart ? "completed" : run.status });
    for (const job of run.jobs) {
        if (!job.startedAt || job.conclusion === "skipped") continue;
        segments.push({ kind: "job", label: job.name, start: job.startedAt, end: job.completedAt ?? null, status: job.status, conclusion: job.conclusion });
    }
    let statusText;
    if (run.status === "completed" && run.conclusion === "success" && run.outcome) statusText = run.outcome.text;
    else if (run.status === "completed") statusText = run.conclusion === "success" ? "Succeeded" : run.conclusion === "cancelled" ? "Cancelled" : `Failed${run.conclusion && run.conclusion !== "failure" ? ` (${conclusionText(run.conclusion)})` : ""}`;
    else if (run.current) statusText = `Running: ${JOB_LABEL[run.current.job] ?? run.current.job}${run.current.step ? ` › ${run.current.step}` : ""}`;
    else statusText = run.status === "in_progress" ? "Running" : "Waiting for runner";
    return {
        runId: run.id,
        issue: run.issue,
        issueVia: run.issueVia,
        url: run.url,
        status: run.status,
        conclusion: run.conclusion,
        statusText,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        model: measuredUsage(run.usage) ? run.usage.model : null,
        effort: measuredUsage(run.usage) ? run.usage.effort : null,
        jobsState: run.jobsState,
        segments,
        andon: run.andon,
        outcome: run.outcome?.text ?? null,
        outcomeState: run.outcome?.state ?? null,
        usage: run.usage,
    };
}

// ---------------------------------------------------------------- state

export function buildState(raw, options = {}) {
    const config = raw.config ?? mergeConfig();
    const nowIso = options.now ?? raw.now ?? raw.fetchedAt;
    const now = nowIso;
    const assessment = shapeAssessment(raw.assessment);
    const findings = new Map((assessment?.findings ?? []).map((f) => [f.key, f]));
    const ciAnnotations = new Map(Object.entries(raw.ciAnnotations ?? {}));
    const ctx = { raw, config, now, nowIso, assessment, ciAnnotations, dispatched: dispatchLineage(raw.usage?.records) };

    const allRuns = (raw.runs?.value ?? []).map((r) => shapeRun(r, ctx)).filter((r) => r.kind);
    const cycles = deriveCycles(raw.runs?.value ?? [], config);
    const current = cycles.length - 1;
    const inCycle = (iso, index = current) => cycleIndexAt(cycles, iso) === index;
    const cycleRuns = allRuns.filter((r) => inCycle(r.createdAt)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const factoryPrs = (raw.prs?.value ?? []).filter((p) => isFactoryPr(p, config)).map((p) => shapePr(p, config));
    const cyclePrs = factoryPrs.filter((p) => inCycle(p.createdAt));
    const prsByIssue = new Map();
    for (const pr of cyclePrs) if (pr.issue) mapGet(prsByIssue, pr.issue, () => []).push(pr);
    const runsByIssue = new Map();
    for (const run of cycleRuns) if (run.kind === "worker" && run.issue) mapGet(runsByIssue, run.issue, () => []).push(run);
    for (const run of cycleRuns) if (run.kind === "worker") run.outcome = workerOutcome(run, prsByIssue.get(run.issue) ?? []);
    for (const pr of cyclePrs) {
        if (pr.markerStatus.state === "unstamped" && (runsByIssue.get(pr.issue) ?? []).some(isActive)) pr.markerStatus = markerStatus(null, pr.cycleLabel, true);
    }
    const intakeRuns = cycleRuns.filter((r) => r.kind === "intake");

    const issues = (raw.issues?.value ?? []).filter((i) => labelNames(i.labels).includes(config.labels.demo));
    const cycleIssues = issues.filter((i) => inCycle(i.createdAt));
    const items = cycleIssues.map((i) => shapeItem(i, ctx, runsByIssue, prsByIssue, intakeRuns, findings))
        .sort((a, b) => a.number - b.number);

    const linkedFindings = new Map(items.flatMap((i) => i.findings.map((key) => [key, i.number])));
    if (assessment) for (const f of assessment.findings) f.issue = linkedFindings.get(f.key) ?? null;

    const stations = buildStations(ctx, cycleRuns, items, cyclePrs);
    const workerRuns = cycleRuns.filter((r) => r.kind === "worker");
    const activeWorkers = workerRuns.filter(isActive);
    const laneRuns = [...workerRuns].sort((a, b) => (isActive(b) - isActive(a)) || a.createdAt.localeCompare(b.createdAt));
    const axisStart = laneRuns.map((r) => r.createdAt).sort()[0] ?? null;
    const axisEnd = laneRuns.length ? [...laneRuns.map((r) => r.endedAt ?? now)].sort().at(-1) : null;
    const usageRollup = rollupUsage(cycleRuns.filter((r) => AGENTIC_KINDS.includes(r.kind)));
    const delivered = cyclePrs.length;
    const merged = cyclePrs.filter((p) => p.state === "MERGED").length;
    // CI and size runs surface through PR checks; a CI run that never ran (closed or
    // unapproved PR) must not count as a factory error.
    const failures = cycleRuns.filter((r) => r.andon && AGENTIC_KINDS.includes(r.kind));
    const usagePartial = usageRollup.total.pending || usageRollup.total.unavailable
        ? `${usageRollup.total.pending + usageRollup.total.unavailable} of ${usageRollup.total.runs} agentic runs not yet measured` : null;

    const history = cycles.slice(0, current).map((cycle, index) => {
        const runs = allRuns.filter((r) => inCycle(r.createdAt, index));
        const roll = rollupUsage(runs.filter((r) => AGENTIC_KINDS.includes(r.kind)));
        const prsOpened = runs.flatMap((r) => r.safeOutputs ?? []).filter((s) => s.type === "create_pull_request" && s.status === "success" && /\/pull\/\d+/.test(s.url ?? "")).length;
        const fallbacks = runs.flatMap((r) => r.safeOutputs ?? []).filter((s) => s.type === "create_pull_request" && (s.fallback || /\/issues\/\d+/.test(s.url ?? ""))).length;
        return {
            index,
            id: cycleIdFor(issues.filter((i) => inCycle(i.createdAt, index)).map((i) => ({ cycleId: parseMarker(i.body)?.cycle ?? cycleFromLabels(i.labels, config.labels.cyclePrefixes) }))) ?? cycle.id,
            start: cycle.start,
            end: cycle.end,
            runs: runs.filter((r) => AGENTIC_KINDS.includes(r.kind)).length,
            failedRuns: runs.filter((r) => r.andon && AGENTIC_KINDS.includes(r.kind)).length,
            prsOpened,
            prFallbacks: fallbacks,
            usage: roll.total,
        };
    }).reverse();

    const currentCycle = cycles[current];
    const cycleId = cycleIdFor(items) ?? currentCycle.id;
    const leadTimes = items.map((i) => i.leadTimeMs).filter((v) => v != null);
    const resetRun = allRuns.find((r) => r.kind === "reset") ?? null;
    const peak = peakConcurrency(workerRuns, now);

    const narrative = narrativeOf({ cycleRuns, items, prs: cyclePrs, config });
    let overall = "idle";
    const errors = [raw.issues, raw.prs, raw.runs].filter((s) => s && !s.ok).map((s) => s.error);
    if (errors.length === 3) overall = "unavailable";
    else if (cycleRuns.some((r) => AGENTIC_KINDS.includes(r.kind) && isActive(r))) overall = "working";
    else if (stations.some((s) => s.status === "stopped") || narrative.attention.length) overall = "attention";
    else if (delivered) overall = "delivered";

    return {
        repo: raw.repo,
        fetchedAt: raw.fetchedAt,
        now: nowIso,
        fixture: raw.fixture ?? null,
        overall,
        errors,
        config: {
            wipLimit: config.wipLimit, lineBudget: config.lineBudget, labels: config.labels, workflows: config.workflows, adoptionUrl: config.adoptionUrl,
            source: raw.configSource ?? { found: false, path: ".github/aw-factory.json", url: null, error: null },
            // null when the workflow list could not be read.
            sizeCheckFound: Array.isArray(raw.workflowNames) ? raw.workflowNames.includes(config.workflows.sizeCheck) : null,
        },
        policy: policyOf(raw.policy, config, cycleRuns),
        cycle: {
            id: cycleId,
            start: currentCycle.start,
            resetRunId: currentCycle.resetRun?.databaseId ?? null,
            resetUrl: currentCycle.resetRun?.url ?? null,
            history,
        },
        reset: resetRun ? { id: resetRun.id, url: resetRun.url, status: resetRun.status, conclusion: resetRun.conclusion, title: resetRun.title, createdAt: resetRun.createdAt, dryRun: isDryRun({ displayTitle: resetRun.title }) } : null,
        signals: {
            leadTime: { medianMs: median(leadTimes), samples: leadTimes.length },
            throughput: { prs: delivered, merged, sinceMs: currentCycle.start ? span(currentCycle.start, now) : null },
            errors: errorSignal(failures, items, cyclePrs),
            queueDepth: items.filter((i) => i.stage === "queue").length,
            wip: { busy: activeWorkers.filter((r) => r.status === "in_progress").length, waiting: activeWorkers.filter((r) => r.status !== "in_progress").length, limit: config.wipLimit },
            // Per opened PR always; per merged PR only once something has merged.
            aicPerOpenedPr: delivered && usageRollup.total.measured ? usageRollup.total.aic / delivered : null,
            aicPerMergedPr: merged && usageRollup.total.measured ? usageRollup.total.aic / merged : null,
            panel: panelState([raw.issues, raw.prs, raw.runs], items.length + cycleRuns.length),
        },
        usage: {
            ...usageRollup,
            collector: { status: raw.usage?.status ?? "idle", at: raw.usage?.at ?? null, error: raw.usage?.error ?? null },
            panel: panelState([raw.runs, raw.usage ? { ok: raw.usage.status !== "unavailable", at: raw.usage.at, error: raw.usage.error } : null], usageRollup.total.runs, [usagePartial]),
        },
        assessment: {
            data: assessment,
            run: (() => {
                const run = cycleRuns.find((r) => r.kind === "assessment") ?? allRuns.find((r) => r.kind === "assessment");
                return run ? { ...run, inCycle: inCycle(run.createdAt) } : null;
            })(),
            panel: panelState([raw.assessment], assessment?.findings.length ?? 0),
        },
        stations,
        narrative,
        lanes: {
            lanes: laneRuns.map((r) => laneOf(r)),
            axis: { start: axisStart, end: axisEnd },
            busy: activeWorkers.filter((r) => r.status === "in_progress").length,
            waiting: activeWorkers.filter((r) => r.status !== "in_progress").length,
            limit: config.wipLimit,
            peak,
            panel: panelState([raw.runs], workerRuns.length, [workerRuns.some((r) => r.jobsState === "unavailable") ? "Step status unavailable for some runs" : null]),
        },
        stacks: {
            stacks: buildStacks(cyclePrs, new Map(items.map((i) => [i.number, i.findings.length]))),
            budget: config.lineBudget,
            panel: panelState([raw.prs], cyclePrs.length),
        },
        items: {
            items,
            legacyCount: items.filter((i) => i.legacy).length,
            pendingCount: items.filter((i) => i.markerStatus.state === "pending").length,
            panel: panelState([raw.issues, raw.prs, raw.runs], items.length),
        },
        runs: Object.fromEntries(cycleRuns.map((r) => [r.id, compactRun(r)])),
    };
}

// Advisory PR size andon: over the line budget, or the size check itself failed.
export const sizeAndon = (pr) => pr.state === "OPEN" && (pr.overBudget || pr.size.state === "failed");

// Distinct incidents this cycle: a blocked issue whose worker run failed counts once.
function errorSignal(failedRuns, items, prs) {
    const incidents = new Set();
    for (const run of failedRuns) incidents.add(run.issue ? `issue-${run.issue}` : `run-${run.id}`);
    for (const item of items) if (item.stage === "blocked") incidents.add(`issue-${item.number}`);
    const failingPrs = prs.filter((p) => p.state === "OPEN" && p.ci.state === "failed");
    for (const pr of failingPrs) incidents.add(`pr-${pr.number}`);
    return { count: incidents.size, failedRuns: failedRuns.length, failingPrs: failingPrs.length, blocked: items.filter((i) => i.stage === "blocked").length };
}

function compactRun(run) {
    return {
        id: run.id, kind: run.kind, workflow: run.workflow, title: run.title, status: run.status, conclusion: run.conclusion,
        url: run.url, createdAt: run.createdAt, startedAt: run.startedAt, endedAt: run.endedAt, waitMs: run.waitMs,
        activeMs: run.activeMs, durationMs: run.durationMs, issue: run.issue, issueVia: run.issueVia,
        dispatchedBy: run.dispatchedBy, current: run.current, andon: run.andon, usage: run.usage, outcome: run.outcome ?? null,
        safeOutputs: run.safeOutputs, detection: run.detection, jobsState: run.jobsState,
    };
}

// Full detail for the drawer: everything in compactRun plus jobs, steps and audit extras.
export function buildRunDetail(raw, runId, audit) {
    const config = raw.config ?? mergeConfig();
    const nowIso = raw.now ?? raw.fetchedAt;
    const run = (raw.runs?.value ?? []).find((r) => r.databaseId === Number(runId));
    if (!run) return null;
    const ctx = { raw, config, now: nowIso, nowIso, dispatched: dispatchLineage(raw.usage?.records) };
    const shaped = shapeRun(run, ctx);
    if (!shaped.kind) return null;
    if (shaped.kind === "worker") {
        const prs = (raw.prs?.value ?? []).filter((p) => isFactoryPr(p, config)).map((p) => shapePr(p, config)).filter((p) => p.issue === shaped.issue);
        shaped.outcome = workerOutcome(shaped, prs);
    }
    return { ...compactRun(shaped), jobs: shaped.jobs, audit };
}
