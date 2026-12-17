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
    wipLimit: 3,
    lineBudget: 400,
    branchPrefix: "modernize/",
    assessment: {
        artifact: "modernization-assessment",
        committedPath: "aw-demo/assessment/copilot-modernization/net10.0",
    },
});

const AGENTIC_KINDS = ["assessment", "intake", "worker"];
const SEVERITY_ORDER = ["Mandatory", "Potential", "Optional", "Information"];
const WORKER_JOBS = ["agent", "detection", "safe_outputs"];
const ACTIVE_RUN_STATES = ["in_progress", "queued", "waiting", "pending", "requested"];
const GENERIC_ANNOTATION = /^Process completed with exit code \d+\.?$/i;
const MARKER_RE = /<!--\s*aw-factory\s+(\{[\s\S]*?\})\s*-->/;
const LEGACY_FINDING_RE = /^Finding:\s*(\S+)/m;
const DRY_RUN_RE = /dry.?run/i;

// ---------------------------------------------------------------- config

export function mergeConfig(override) {
    const base = structuredClone(DEFAULT_CONFIG);
    if (!override || typeof override !== "object") return base;
    for (const key of ["wipLimit", "lineBudget"]) {
        if (Number.isInteger(override[key]) && override[key] > 0) base[key] = override[key];
    }
    for (const key of ["branchPrefix", "resetWorkflowFile"]) {
        if (typeof override[key] === "string" && override[key]) base[key] = override[key];
    }
    for (const section of ["labels", "workflows", "assessment"]) {
        if (override[section] && typeof override[section] === "object") Object.assign(base[section], override[section]);
    }
    if (!Array.isArray(base.workflows.ci)) base.workflows.ci = [String(base.workflows.ci)];
    return base;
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
    return {
        v: 1,
        cycle: value.cycle == null ? null : String(value.cycle),
        finding: typeof value.finding === "string" ? value.finding : null,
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
        })),
    };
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
        : states.some((s) => s === "running" || s === "queued") ? "running" : "passed";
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
        marker: marker && !marker.invalid ? marker : null,
        markerProblem: marker?.invalid ? marker.reason : null,
        legacy: !marker || Boolean(marker.invalid),
        ci: checks.ci,
        size: checks.size,
        ciStartedAt: ciStart,
        ciCompletedAt: checks.ci.state === "passed" || checks.ci.state === "failed" ? ciDone : null,
    };
}

// Orders a stack by marker position, otherwise by following base -> head links.
export function orderStack(prs) {
    if (prs.length > 1 && prs.every((p) => p.marker?.stack?.position)) {
        return [...prs].sort((a, b) => a.marker.stack.position - b.marker.stack.position);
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

export function buildStacks(prs) {
    const groups = new Map();
    for (const pr of prs) {
        const key = pr.issue ? `issue-${pr.issue}` : `pr-${pr.number}`;
        mapGet(groups, key, () => []).push(pr);
    }
    return [...groups.values()].map((group) => {
        const ordered = orderStack(group);
        const declared = ordered.map((p) => p.marker?.stack?.of).find(Boolean) ?? null;
        return {
            issue: ordered[0].issue,
            root: ordered[0].marker?.stack?.root ?? ordered[0].base,
            prs: ordered.map((p, i) => ({ ...p, position: p.marker?.stack?.position ?? i + 1 })),
            of: declared ?? ordered.length,
            stacked: (declared ?? ordered.length) > 1,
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

function andonFor(run, jobs, annotations) {
    if (run.status !== "completed" || ["success", "skipped", "cancelled", "neutral"].includes(run.conclusion)) return null;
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
        dispatchedBy: ctx.raw.usage?.lineage?.[run.databaseId] ?? null,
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
        if (open.some((p) => p.ci.state === "failed" || p.size.state === "failed")) return "ci-failed";
        if (open.some((p) => p.ci.state === "running" || p.size.state === "running")) return "ci";
        if (open.some((p) => p.ci.state === "none")) return "pr";
        return "review";
    }
    if (item.workerRuns.some(isActive)) return "worker";
    if (item.state === "CLOSED") return "closed";
    if (item.labels.includes(item.config.labels.queued)) {
        const failed = item.workerRuns.find((r) => r.conclusion && r.conclusion !== "success");
        return failed && item.workerRuns[0] === failed ? "worker-failed" : "queue";
    }
    return "intake";
}

export const STAGE_STATION = {
    intake: "intake", queue: "queue", worker: "worker", "worker-failed": "worker", blocked: "worker",
    pr: "pr", ci: "ci", "ci-failed": "ci", review: "review", done: "review", closed: null,
};

function shapeItem(issue, ctx, runsByIssue, prsByIssue, intakeRuns, findings) {
    const marker = parseMarker(issue.body);
    const validMarker = marker && !marker.invalid ? marker : null;
    const labels = labelNames(issue.labels);
    const finding = validMarker?.finding ?? legacyFindingKey(issue.body);
    const workerRuns = (runsByIssue.get(issue.number) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const prs = (prsByIssue.get(issue.number) ?? []).sort((a, b) => (a.marker?.stack?.position ?? a.number) - (b.marker?.stack?.position ?? b.number));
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
        legacy: !validMarker,
        finding,
        findingVia: validMarker?.finding ? "marker" : finding ? "legacy Finding line" : null,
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
    delete item.config;
    item.workerRuns = workerRuns.map((r) => r.id);
    return item;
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
            ? { status: "active", statusText: running.current ? `Running: ${running.current.job}` : "Running" }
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
        andons: prs.filter((p) => p.overBudget && p.state === "OPEN").map((p) => ({ text: `PR #${p.number} changes ${p.changed} lines (budget ${p.budget})`, source: "PR size", url: p.url })),
    }));

    const ciRunning = openPrs.filter((p) => p.ci.state === "running" || p.size.state === "running");
    const ciFailed = openPrs.filter((p) => p.ci.state === "failed" || p.size.state === "failed");
    const allChecks = prs.flatMap((p) => [...p.ci.checks, ...p.size.checks]);
    stations.push(station("ci", "CI", {
        wip: ciRunning.length,
        activeMs: allChecks.length ? sum(allChecks.map((c) => span(c.startedAt, c.completedAt ?? (c.state === "running" ? ctx.nowIso : c.startedAt)))) : null,
        status: ciFailed.length ? "stopped" : ciRunning.length ? "active" : allChecks.length ? "done" : "idle",
        statusText: ciFailed.length ? `${ciFailed.length} failing` : ciRunning.length ? `${ciRunning.length} running` : allChecks.length ? "All checks passed" : "No checks yet",
        andons: ciFailed.map((p) => {
            const failed = [...p.ci.checks, ...p.size.checks].find((c) => c.state === "failed");
            const ann = ctx.ciAnnotations.get(failed?.url);
            return { text: ann ?? `${failed?.name ?? "Check"} failed on PR #${p.number}`, source: ann ? "GitHub annotation" : "Check status", url: failed?.url ?? p.url };
        }),
    }));

    const inReview = openPrs.filter((p) => p.ci.state === "passed" && p.size.state !== "failed" && p.size.state !== "running");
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
    if (run.status === "completed") statusText = run.conclusion === "success" ? "Completed" : `Stopped: ${run.conclusion}`;
    else if (run.current) statusText = `Running ${run.current.job}${run.current.step ? ` › ${run.current.step}` : ""}`;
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
        endedAt: run.endedAt,
        jobsState: run.jobsState,
        segments,
        andon: run.andon,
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
    const ctx = { raw, config, now, nowIso, assessment, ciAnnotations };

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
    const intakeRuns = cycleRuns.filter((r) => r.kind === "intake");

    const issues = (raw.issues?.value ?? []).filter((i) => labelNames(i.labels).includes(config.labels.demo));
    const cycleIssues = issues.filter((i) => inCycle(i.createdAt));
    const items = cycleIssues.map((i) => shapeItem(i, ctx, runsByIssue, prsByIssue, intakeRuns, findings))
        .sort((a, b) => a.number - b.number);

    const linkedFindings = new Map(items.filter((i) => i.finding).map((i) => [i.finding, i.number]));
    if (assessment) for (const f of assessment.findings) f.issue = linkedFindings.get(f.key) ?? null;

    const stations = buildStations(ctx, cycleRuns, items, cyclePrs);
    const workerRuns = cycleRuns.filter((r) => r.kind === "worker");
    const activeWorkers = workerRuns.filter(isActive);
    const laneRuns = [...workerRuns].sort((a, b) => (isActive(b) - isActive(a)) || a.createdAt.localeCompare(b.createdAt));
    const axisStart = laneRuns.map((r) => r.createdAt).sort()[0] ?? null;
    const axisEnd = laneRuns.length ? [...laneRuns.map((r) => r.endedAt ?? now)].sort().at(-1) : null;
    const usageRollup = rollupUsage(cycleRuns.filter((r) => AGENTIC_KINDS.includes(r.kind)));
    const delivered = cyclePrs.length;
    const failures = cycleRuns.filter((r) => r.andon);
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
            failedRuns: runs.filter((r) => r.andon).length,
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

    let overall = "idle";
    const errors = [raw.issues, raw.prs, raw.runs].filter((s) => s && !s.ok).map((s) => s.error);
    if (errors.length === 3) overall = "unavailable";
    else if (cycleRuns.some((r) => AGENTIC_KINDS.includes(r.kind) && isActive(r))) overall = "working";
    else if (stations.some((s) => s.status === "stopped")) overall = "attention";
    else if (delivered) overall = "delivered";

    return {
        repo: raw.repo,
        fetchedAt: raw.fetchedAt,
        now: nowIso,
        fixture: raw.fixture ?? null,
        overall,
        errors,
        config: { wipLimit: config.wipLimit, lineBudget: config.lineBudget, labels: config.labels, workflows: config.workflows },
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
            throughput: { prs: delivered, merged: cyclePrs.filter((p) => p.state === "MERGED").length, sinceMs: currentCycle.start ? span(currentCycle.start, now) : null },
            errors: errorSignal(failures, items, cyclePrs),
            queueDepth: items.filter((i) => i.stage === "queue").length,
            wip: { busy: activeWorkers.filter((r) => r.status === "in_progress").length, waiting: activeWorkers.filter((r) => r.status !== "in_progress").length, limit: config.wipLimit },
            aicPerPr: delivered && usageRollup.total.measured ? usageRollup.total.aic / delivered : null,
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
            stacks: buildStacks(cyclePrs),
            budget: config.lineBudget,
            panel: panelState([raw.prs], cyclePrs.length),
        },
        items: {
            items,
            legacyCount: items.filter((i) => i.legacy).length,
            panel: panelState([raw.issues, raw.prs, raw.runs], items.length),
        },
        runs: Object.fromEntries(cycleRuns.map((r) => [r.id, compactRun(r)])),
    };
}

// Distinct incidents this cycle: a blocked issue whose worker run failed counts once.
function errorSignal(failedRuns, items, prs) {
    const incidents = new Set();
    for (const run of failedRuns) incidents.add(run.issue ? `issue-${run.issue}` : `run-${run.id}`);
    for (const item of items) if (item.stage === "blocked") incidents.add(`issue-${item.number}`);
    const failingPrs = prs.filter((p) => p.state === "OPEN" && (p.ci.state === "failed" || p.size.state === "failed"));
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
    const ctx = { raw, config, now: nowIso, nowIso };
    const shaped = shapeRun(run, ctx);
    if (!shaped.kind) return null;
    return { ...compactRun(shaped), jobs: shaped.jobs, audit };
}
