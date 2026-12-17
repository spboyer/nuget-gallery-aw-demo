// Unit tests for the canvas model. Run: node --test .github/extensions/aw-factory/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import fixture from "./fixtures/parallel-stack.mjs";
import {
    branchInfo, buildRunDetail, buildStacks, buildState, cycleFromLabels, deriveCycles, findingKey, intakeOutcome,
    kindOf, legacyFindingKey, lineageFromLogs, mergeConfig, panelState, parseMarker, peakConcurrency, prChecks,
    rollupUsage, shapePr, slimLogsRecord, usageOf, workerIssueFromTitle,
} from "../model.mjs";

const fixtureState = () => buildState({ ...fixture.raw, fixture: fixture.label });

test("parseMarker reads a valid v1 marker with a stack", () => {
    const body = 'Intro\n<!-- aw-factory {"v":1,"cycle":"c7","finding":"Project.0002@src/Status","issue":21,"stack":{"root":"main","position":2,"of":2,"base":"modernize/c7-i21-p1"}} -->\nFixes #21';
    assert.deepEqual(parseMarker(body), {
        v: 1, cycle: "c7", finding: "Project.0002@src/Status", issue: 21,
        stack: { root: "main", position: 2, of: 2, base: "modernize/c7-i21-p1" },
    });
});

test("parseMarker distinguishes absent, malformed, wrong version and impossible stacks", () => {
    assert.equal(parseMarker("Finding: NuGet.0002@src/Status"), null);
    assert.equal(parseMarker(null), null);
    assert.deepEqual(parseMarker("<!-- aw-factory {v:1} -->"), { invalid: true, reason: "marker is not valid JSON" });
    assert.equal(parseMarker('<!-- aw-factory {"v":2} -->').invalid, true);
    assert.match(parseMarker('<!-- aw-factory {"cycle":"c1"} -->').reason, /version missing/);
    assert.match(parseMarker('<!-- aw-factory {"v":1,"stack":{"position":3,"of":2}} -->').reason, /exceeds/);
});

test("finding keys from the assessment match the legacy Finding line", () => {
    assert.equal(findingKey("Project.0002", "tests\\Status.Tests\\Status.Tests.csproj"), "Project.0002@tests/Status.Tests");
    assert.equal(findingKey("NuGet.0002", "src/Status/Status.csproj"), "NuGet.0002@src/Status");
    assert.equal(legacyFindingKey("Some text\nFinding: NuGet.0005@tests/Status.Tests\nSource: x"), "NuGet.0005@tests/Status.Tests");
    assert.equal(legacyFindingKey("no finding here"), null);
});

test("cycle labels, branches and worker titles map work to items", () => {
    assert.equal(cycleFromLabels([{ name: "aw-demo" }, { name: "aw-cycle:c7" }]), "c7");
    assert.equal(cycleFromLabels(["cycle:2026-12-17"]), "2026-12-17");
    assert.equal(cycleFromLabels([{ name: "aw-cycle:" }]), null);
    assert.deepEqual(branchInfo("modernize/c7-i21-p2"), { cycle: "c7", issue: 21, part: 2 });
    assert.equal(branchInfo("feature/x"), null);
    assert.equal(workerIssueFromTitle("AW Worker #23"), 23);
    assert.equal(workerIssueFromTitle("AW Demo: Worker"), null);
    assert.equal(kindOf({ workflowName: "something else", displayTitle: "AW Worker #4" }), "worker");
    assert.equal(kindOf({ workflowName: "AW Demo: Worker", displayTitle: "AW Demo: Worker" }), "worker");
    assert.equal(kindOf({ workflowName: "PR size" }), "size");
    assert.equal(kindOf({ workflowName: "Unrelated" }), null);
});

test("mergeConfig accepts only well-formed overrides", () => {
    const config = mergeConfig({ wipLimit: 5, lineBudget: -1, branchPrefix: "", workflows: { ci: "Build" }, labels: { demo: "factory" } });
    assert.equal(config.wipLimit, 5);
    assert.equal(config.lineBudget, 400);
    assert.equal(config.branchPrefix, "modernize/");
    assert.deepEqual(config.workflows.ci, ["Build"]);
    assert.equal(config.labels.demo, "factory");
    assert.equal(config.labels.queued, "aw:queued");
});

test("deriveCycles starts a cycle only at applied, successful resets, named c<run number>", () => {
    const run = (id, title, createdAt, conclusion = "success") => ({ databaseId: id, number: id, workflowName: "AW Demo: Reset", displayTitle: title, status: "completed", conclusion, createdAt });
    const cycles = deriveCycles([
        run(1, "AW Demo: Reset", "2026-01-01T00:00:00Z"),
        run(2, "AW Demo: Reset (dry run)", "2026-01-02T00:00:00Z"),
        run(3, "AW Demo: Reset", "2026-01-03T00:00:00Z", "failure"),
        run(4, "AW Demo: Reset (apply + restart)", "2026-01-04T00:00:00Z"),
    ]);
    assert.deepEqual(cycles.map((c) => c.start), [null, "2026-01-01T00:00:00Z", "2026-01-04T00:00:00Z"]);
    assert.deepEqual(cycles.map((c) => c.id), [null, "c1", "c4"]);
});

test("the cycle id falls back to the reset run number when no item carries one", () => {
    const now = "2026-01-05T00:00:00Z";
    const ok = (value) => ({ ok: true, at: now, value });
    const state = buildState({
        repo: "o/r", fetchedAt: now, issues: ok([]), prs: ok([]), jobs: {}, annotations: {},
        runs: ok([{ databaseId: 9, number: 12, workflowName: "AW Demo: Reset", displayTitle: "AW Demo: Reset (apply)", status: "completed", conclusion: "success", createdAt: "2026-01-04T00:00:00Z", updatedAt: "2026-01-04T00:01:00Z" }]),
    });
    assert.equal(state.cycle.id, "c12");
    assert.equal(state.items.panel.status, "empty");
});

test("stacks order by marker position, or by following base branches", () => {
    const pr = (number, head, base, body = "") => shapePr({ number, title: "", body, headRefName: head, baseRefName: base, state: "OPEN", additions: 1, deletions: 1, labels: [{ name: "aw-demo" }], closingIssuesReferences: [{ number: 5 }], statusCheckRollup: [] });
    const chained = buildStacks([pr(12, "feat-b", "feat-a"), pr(11, "feat-a", "main"), pr(13, "feat-c", "feat-b")]);
    assert.equal(chained.length, 1);
    assert.deepEqual(chained[0].prs.map((p) => p.number), [11, 12, 13]);
    assert.equal(chained[0].root, "main");
    assert.equal(chained[0].stacked, true);

    const m = (position) => `<!-- aw-factory {"v":1,"issue":7,"stack":{"root":"main","position":${position},"of":3}} -->`;
    const marked = buildStacks([pr(30, "x", "y", m(2)), pr(31, "z", "main", m(1))]);
    assert.deepEqual(marked[0].prs.map((p) => p.number), [31, 30]);
    assert.equal(marked[0].of, 3);
    assert.equal(marked[0].complete, false, "two of three declared parts exist");
});

test("prChecks separates CI from the size check and reads status contexts", () => {
    const checks = prChecks({
        statusCheckRollup: [
            { __typename: "CheckRun", name: "Build and test Status", workflowName: "Status library CI", status: "COMPLETED", conclusion: "FAILURE" },
            { __typename: "CheckRun", name: "PR size", workflowName: "PR size", status: "IN_PROGRESS", conclusion: "" },
            { __typename: "CheckRun", name: "lint", workflowName: "Other", status: "COMPLETED", conclusion: "SUCCESS" },
            { __typename: "StatusContext", context: "legacy-status", state: "PENDING" },
        ],
    });
    assert.equal(checks.ci.state, "failed");
    assert.equal(checks.ci.checks.length, 1, "checks from other workflows are not CI for the canvas");
    assert.equal(checks.size.state, "running");
    assert.deepEqual(prChecks({ statusCheckRollup: [] }).ci, { state: "none", checks: [] });
});

test("usageOf shows no tokens, not zero, when the agent never ran", () => {
    const run = { kind: "worker", status: "completed", conclusion: "failure" };
    const skipped = usageOf(run, null, [{ name: "activation", conclusion: "failure" }, { name: "agent", conclusion: "skipped" }], "ok");
    assert.equal(skipped.state, "no-agent");
    assert.equal("aic" in skipped, false);
    const noRecordTokens = usageOf(run, { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, aic: null, failureKind: "activation_failed" }, null, "ok");
    assert.equal(noRecordTokens.state, "no-agent");
    assert.equal(usageOf({ ...run, status: "in_progress" }, null, null, "ok").state, "running");
    assert.equal(usageOf(run, null, null, "ok").state, "pending");
    assert.equal(usageOf(run, null, null, "unavailable").state, "unavailable");
    assert.equal(usageOf({ kind: "ci", status: "completed" }, null, null, "ok"), null);
});

test("rollupUsage totals measured runs by stage, model and item, counting the rest separately", () => {
    const measured = (id, kind, issue, aic, model) => ({
        id, kind, issue,
        usage: { state: "measured", aic, model, tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 1 }, byModel: [] },
    });
    const roll = rollupUsage([
        measured(1, "intake", null, 2, "haiku"),
        measured(2, "worker", 21, 40, "sonnet"),
        measured(3, "worker", 21, 10, "sonnet"),
        { id: 4, kind: "worker", issue: 22, usage: { state: "running" } },
        { id: 5, kind: "intake", issue: null, usage: { state: "no-agent" } },
    ]);
    assert.equal(roll.total.aic, 52);
    assert.equal(roll.total.measured, 3);
    assert.equal(roll.total.pending, 1);
    assert.equal(roll.total.noAgent, 1);
    assert.equal(roll.total.tokens, 3 * 116);
    assert.deepEqual(roll.byStage.map((r) => [r.key, r.aic]), [["intake", 2], ["worker", 50]]);
    assert.deepEqual(roll.byModel.map((r) => [r.key, r.aic, r.runs]), [["sonnet", 50, 2], ["haiku", 2, 1]]);
    assert.deepEqual(roll.byItem.map((r) => r.key), ["#21", "#22", "shared"]);
});

test("panelState reports ok, empty, partial and unavailable with the oldest collection time", () => {
    const ok = (at) => ({ ok: true, at });
    const bad = { ok: false, at: "2026-01-01T00:00:00Z", error: "gh failed" };
    assert.deepEqual(panelState([ok("2026-01-02T00:00:00Z"), ok("2026-01-01T00:00:00Z")], 3), { status: "ok", at: "2026-01-01T00:00:00Z", notes: [] });
    assert.equal(panelState([ok("2026-01-01T00:00:00Z")], 0).status, "empty");
    assert.deepEqual(panelState([ok("2026-01-01T00:00:00Z"), bad], 3).notes, ["gh failed"]);
    assert.equal(panelState([ok("2026-01-01T00:00:00Z"), bad], 3).status, "partial");
    assert.equal(panelState([ok("2026-01-01T00:00:00Z")], 3, ["1 of 4 runs not yet measured"]).status, "partial");
    assert.equal(panelState([bad], 3).status, "unavailable");
});

test("slimLogsRecord keeps counts and drops prompts; lineage reads episode hops and edges", () => {
    const slim = slimLogsRecord({
        run_id: 42, workflow_name: "AW Demo: Worker", model: "claude-sonnet-5.5", requested_model: "auto", model_effort: "high",
        aic: 12.5, aic_coverage: "available", prompt: "SECRET PROMPT", agent_output: "raw transcript",
        token_usage_summary: { total_input_tokens: 10, total_output_tokens: 20, total_cache_read_tokens: 30, total_cache_write_tokens: 4, total_requests: 3, by_model: { "claude-sonnet-5.5": { input_tokens: 10, output_tokens: 20, requests: 3, aic: 12.5 } } },
        safe_outputs: [{ type: "create_pull_request", status: "success", url: "https://github.com/o/r/issues/8", number: 8, metadata: { fallback_used: true } }],
    });
    assert.equal(slim.runId, 42);
    assert.deepEqual(slim.tokens, { input: 10, output: 20, cacheRead: 30, cacheWrite: 4, requests: 3 });
    assert.equal(slim.byModel[0].aic, 12.5);
    assert.equal(slim.safeOutputs[0].fallback, true);
    assert.equal(JSON.stringify(slim).includes("SECRET PROMPT"), false);
    assert.equal(JSON.stringify(slim).includes("raw transcript"), false);

    assert.deepEqual(lineageFromLogs({
        episodes: [{ explanation: { hops: [{ run_id: 205, caller_run_id: 203 }, { run_id: 203 }] } }],
        edges: [{ source_run_id: 203, target_run_id: 206 }],
    }), { 205: 203, 206: 203 });
});

test("intakeOutcome treats a dedupe skip as a normal result", () => {
    const base = { status: "completed", conclusion: "success", safeOutputs: [], jobs: [{ name: "agent", conclusion: "skipped" }] };
    assert.deepEqual(intakeOutcome(base), { state: "skipped", text: "Skipped: every finding already has an issue" });
    assert.equal(intakeOutcome({ ...base, safeOutputs: [{ type: "create_issue", status: "success" }, { type: "dispatch_workflow", status: "success" }] }).text, "Created 1 issue, dispatched 1 worker run");
    assert.equal(intakeOutcome({ ...base, conclusion: "failure", jobs: [] }).state, "failed");
});

test("peakConcurrency counts overlapping runs and ignores runs that never started", () => {
    const peak = peakConcurrency([
        { startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:10:00Z" },
        { startedAt: "2026-01-01T00:05:00Z", endedAt: "2026-01-01T00:20:00Z" },
        { startedAt: "2026-01-01T00:10:00Z", endedAt: null },
        { startedAt: null },
    ], "2026-01-01T00:30:00Z");
    assert.deepEqual(peak, { peak: 2, at: "2026-01-01T00:05:00.000Z" });
});

test("fixture: parallel workers become side-by-side lanes with live step status", () => {
    const state = fixtureState();
    assert.equal(state.fixture, fixture.label);
    assert.equal(state.overall, "working");
    assert.deepEqual(state.lanes.lanes.map((l) => [l.runId, l.issue]), [[205, 22], [204, 21], [206, 23]]);
    assert.equal(state.lanes.busy, 1);
    assert.equal(state.lanes.peak.peak, 3);
    assert.equal(state.lanes.lanes[0].statusText, "Running detection › Execute threat detection with AWF");
    assert.equal(state.signals.wip.busy, 1);
    const worker = state.stations.find((s) => s.id === "worker");
    assert.equal(worker.statusText, "3 runs this cycle");
    assert.deepEqual(worker.substeps.map((s) => [s.name, s.active, s.done, s.failed]), [["agent", 0, 2, 1], ["detection", 1, 1, 0], ["safe_outputs", 0, 1, 0]]);
});

test("fixture: the andon uses the specific annotation, not the generic exit-code line", () => {
    const state = fixtureState();
    const lane = state.lanes.lanes.find((l) => l.runId === 206);
    assert.match(lane.andon.text, /^Validation failed: dotnet test reported 3 failing tests/);
    assert.equal(lane.andon.source, "GitHub annotation");
    assert.equal(lane.andon.job, "agent");
    assert.equal(state.signals.errors.count, 1, "blocked #23 and its failed run are one incident");
    assert.equal(state.signals.errors.failedRuns, 1);
    assert.equal(state.signals.errors.blocked, 1);
});

test("fixture: items carry provenance, stages and legacy status", () => {
    const state = fixtureState();
    const byNumber = Object.fromEntries(state.items.items.map((i) => [i.number, i]));
    assert.deepEqual(Object.keys(byNumber).map(Number), [19, 21, 22, 23], "closed item from the earlier cycle stays out");
    assert.equal(state.items.legacyCount, 1);
    assert.equal(byNumber[19].legacy, true);
    assert.equal(byNumber[19].findingVia, "legacy Finding line");
    assert.deepEqual(Object.fromEntries(Object.values(byNumber).map((i) => [i.number, i.stage])), { 19: "queue", 21: "ci", 22: "worker", 23: "blocked" });
    assert.equal(state.signals.queueDepth, 1);
    assert.deepEqual(byNumber[21].provenance.map((p) => p.kind), ["finding", "intake", "issue", "worker", "pr", "ci", "pr", "ci"]);
    assert.equal(byNumber[21].provenance[0].status, "Mandatory");
    assert.equal(byNumber[21].intakeRun.via, "gh-aw safe outputs");
    assert.equal(byNumber[21].cycleId, "c8");
    assert.equal(state.cycle.id, "c8");
    const linked = state.assessment.data.findings.find((f) => f.key === "Project.0002@src/Status");
    assert.equal(linked.issue, 21);
});

test("fixture: the stack chains main -> PR 24 -> PR 25 with budget and CI per PR", () => {
    const state = fixtureState();
    assert.equal(state.stacks.stacks.length, 1, "the unrelated human PR is not a factory PR");
    const [stack] = state.stacks.stacks;
    assert.equal(stack.root, "main");
    assert.deepEqual(stack.prs.map((p) => [p.number, p.position, p.changed, p.ci.state, p.size.state]), [[24, 1, 15, "passed", "passed"], [25, 2, 58, "running", "passed"]]);
    assert.equal(stack.complete, true);
    assert.equal(state.stations.find((s) => s.id === "review").statusText, "1 awaiting human review");
});

test("fixture: usage rolls up the current cycle only, with AIC per delivered PR", () => {
    const state = fixtureState();
    const total = state.usage.total;
    assert.equal(Number(total.aic.toFixed(2)), 79.65);
    assert.deepEqual([total.measured, total.pending, total.noAgent, total.runs], [4, 1, 1, 6]);
    assert.equal(Number(state.signals.aicPerPr.toFixed(3)), Number((79.65 / 2).toFixed(3)));
    assert.equal(state.usage.panel.status, "partial");
    assert.deepEqual(state.usage.byStage.map((r) => r.key), ["assessment", "intake", "worker"]);
    assert.equal(state.runs[209].usage.state, "no-agent");
    assert.equal(state.runs[209].outcome.state, "skipped");
    assert.equal(state.runs[205].dispatchedBy, 203);
});

test("fixture: earlier cycles keep separate totals; dry-run resets do not split cycles", () => {
    const state = fixtureState();
    assert.equal(state.cycle.resetRunId, 201);
    assert.equal(state.cycle.history.length, 2);
    const [previous, first] = state.cycle.history;
    assert.equal(previous.id, "c6");
    assert.equal(previous.runs, 3);
    assert.equal(previous.failedRuns, 1);
    assert.equal(previous.prsOpened, 0);
    assert.equal(previous.prFallbacks, 1, "a PR that fell back to an issue is not a delivered PR");
    assert.equal(Number(previous.usage.aic.toFixed(2)), 77.13);
    assert.equal(first.runs, 0);
});

test("fixture: assessment comes from the labeled artifact with severity counts", () => {
    const { data, panel } = fixtureState().assessment;
    assert.equal(data.source, "artifact");
    assert.equal(data.findings.length, 4);
    assert.equal(data.apisAnalyzed, 2105);
    assert.deepEqual(data.packages, { total: 22, flagged: 2 });
    assert.equal(data.findings[0].severity, "Mandatory");
    assert.equal(panel.status, "ok");
});

test("unavailable sources produce unavailable panels instead of empty ones", () => {
    const down = { ok: false, at: "2026-12-17T10:40:00Z", error: "gh: HTTP 502" };
    const state = buildState({ repo: "o/r", fetchedAt: "2026-12-17T10:40:00Z", issues: down, prs: down, runs: down, assessment: down, jobs: {}, annotations: {} });
    assert.equal(state.overall, "unavailable");
    assert.equal(state.items.panel.status, "unavailable");
    assert.equal(state.lanes.panel.status, "unavailable");
    assert.equal(state.assessment.panel.status, "unavailable");
    assert.equal(state.assessment.data, null);
});

test("buildRunDetail returns jobs and the audit for the drawer", () => {
    const detail = buildRunDetail(fixture.raw, 204, fixture.audits[204]);
    assert.equal(detail.kind, "worker");
    assert.equal(detail.jobs.length, 5);
    assert.equal(detail.audit.value.detectionModel, "claude-haiku-5.5");
    assert.equal(detail.usage.model, "claude-sonnet-5.5");
    assert.equal(buildRunDetail(fixture.raw, 999, null), null);
});
