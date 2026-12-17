// Reads demo state from GitHub (the source of truth) through the gh CLI.
import { execFile } from "node:child_process";

export const DEFAULT_REPO = "spboyer/nuget-gallery-aw-demo";
const DEMO_LABEL = "aw-demo";
const VALIDATION_CHECK = "Build and test NuGet.Services.Status";
const AGENT_WORKFLOWS = ["AW Demo: Intake", "AW Demo: Worker"];
const RESET_WORKFLOW = "AW Demo: Reset";
export const RESET_WORKFLOW_FILE = "aw-reset.yml";
const TRACKED_WORKFLOWS = [...AGENT_WORKFLOWS, "Status library CI", RESET_WORKFLOW];
const GH_TIMEOUT_MS = 30_000;
const RUN_LIMIT = 40;
const ACTIVITY_LIMIT = 20;

function gh(args) {
    return ghText(args).then((stdout) => JSON.parse(stdout || "[]"));
}

function ghText(args) {
    return new Promise((resolve, reject) => {
        execFile("gh", args, { timeout: GH_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
            (error, stdout, stderr) => {
                if (error) {
                    reject(new Error((stderr || error.message).trim().split("\n")[0]));
                    return;
                }
                resolve(stdout);
            });
    });
}

// The only write the canvas performs: dispatch the reset workflow, which does
// the actual work on GitHub and records every change in its run summary.
export async function dispatchReset(repo, { restartIntake }) {
    await ghText(["workflow", "run", RESET_WORKFLOW_FILE, "-R", repo, "--ref", "main",
        "-f", "dry_run=false", "-f", `restart_intake=${restartIntake ? "true" : "false"}`]);
}

async function attempt(label, fn) {
    try {
        return { ok: true, value: await fn() };
    } catch (error) {
        return { ok: false, error: `${label}: ${error.message}` };
    }
}

function linkedIssueNumbers(body) {
    const numbers = new Set();
    for (const match of (body ?? "").matchAll(/\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+#(\d+)/gi)) {
        numbers.add(Number(match[1]));
    }
    return numbers;
}

function section(body, name) {
    const match = (body ?? "").match(new RegExp(`##\\s+${name}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, "i"));
    return match ? match[1].trim() : null;
}

function field(body, name) {
    const match = (body ?? "").match(new RegExp(`^${name}:\\s*(.+)$`, "im"));
    return match ? match[1].trim() : null;
}

function validationOf(pr) {
    if (!pr) return { state: "none", label: "Not started" };
    const check = (pr.statusCheckRollup ?? []).find((c) => c.name === VALIDATION_CHECK);
    if (!check) return { state: "none", label: "No CI run" };
    if (check.status && check.status !== "COMPLETED") return { state: "running", label: "Running", url: check.detailsUrl };
    const ok = check.conclusion === "SUCCESS";
    return { state: ok ? "passed" : "failed", label: ok ? "Passed" : `Failed (${(check.conclusion ?? "unknown").toLowerCase()})`, url: check.detailsUrl };
}

function stageOf(issue, pr, workerRunning, isNextQueued) {
    const labels = issue.labels.map((l) => l.name);
    if (pr?.state === "MERGED") return "merged";
    if (pr?.state === "OPEN") return "pr-opened";
    if (labels.includes("aw:blocked")) return "blocked";
    if (issue.state === "CLOSED") return "closed";
    if (labels.includes("aw:queued")) return workerRunning && isNextQueued ? "working" : "queued";
    return "untracked";
}

function buildItems(issues, prs, runs) {
    const workerRunning = runs.some((r) => r.workflowName === "AW Demo: Worker" && r.status !== "completed");
    const nextQueued = issues
        .filter((i) => i.state === "OPEN" && i.labels.some((l) => l.name === "aw:queued"))
        .map((i) => i.number)
        .sort((a, b) => a - b)[0];

    return issues
        .sort((a, b) => a.number - b.number)
        .map((issue) => {
            const pr = prs
                .filter((p) => linkedIssueNumbers(p.body).has(issue.number))
                .sort((a, b) => b.number - a.number)[0];
            const stage = stageOf(issue, pr, workerRunning, issue.number === nextQueued);
            const end = pr ? pr.createdAt : (issue.closedAt ?? null);
            return {
                number: issue.number,
                title: issue.title.replace(/^\[modernize\]\s*/i, ""),
                url: issue.url,
                stage,
                finding: field(issue.body, "Finding"),
                source: field(issue.body, "Source"),
                problem: section(issue.body, "Problem"),
                acceptance: section(issue.body, "Acceptance criteria"),
                validationCommand: section(issue.body, "Validation"),
                startedAt: issue.createdAt,
                endedAt: end,
                updatedAt: [issue.updatedAt, pr?.updatedAt].filter(Boolean).sort().at(-1),
                validation: validationOf(pr),
                pr: pr ? { number: pr.number, url: pr.url, state: pr.state, createdAt: pr.createdAt } : null,
            };
        });
}

function buildActivity(issues, prs, runs) {
    const events = [];
    for (const run of runs) {
        const verb = run.status !== "completed" ? (run.status === "queued" ? "queued" : "running") : run.conclusion;
        const name = run.workflowName === RESET_WORKFLOW ? run.displayTitle : run.workflowName;
        events.push({ at: run.startedAt || run.createdAt, kind: "run", text: `${name} — ${verb}`, url: run.url, state: verb });
    }
    for (const issue of issues) {
        events.push({ at: issue.createdAt, kind: "issue", text: `Issue #${issue.number} created by intake`, url: issue.url, state: "info" });
    }
    for (const pr of prs) {
        events.push({ at: pr.createdAt, kind: "pr", text: `PR #${pr.number} opened`, url: pr.url, state: "success" });
        if (pr.mergedAt) events.push({ at: pr.mergedAt, kind: "pr", text: `PR #${pr.number} merged`, url: pr.url, state: "success" });
    }
    return events.filter((e) => e.at).sort((a, b) => b.at.localeCompare(a.at)).slice(0, ACTIVITY_LIMIT);
}

export async function loadState(repo) {
    const fetchedAt = new Date().toISOString();
    const [issues, prs, runs] = await Promise.all([
        attempt("issues", () => gh(["issue", "list", "-R", repo, "--label", DEMO_LABEL, "--state", "all", "-L", "50",
            "--json", "number,title,state,labels,body,url,createdAt,updatedAt,closedAt"])),
        attempt("pull requests", () => gh(["pr", "list", "-R", repo, "--label", DEMO_LABEL, "--state", "all", "-L", "50",
            "--json", "number,title,state,body,url,createdAt,updatedAt,mergedAt,statusCheckRollup"])),
        attempt("workflow runs", () => gh(["run", "list", "-R", repo, "-L", String(RUN_LIMIT),
            "--json", "databaseId,workflowName,displayTitle,status,conclusion,createdAt,startedAt,updatedAt,url,event"])),
    ]);

    const errors = [issues, prs, runs].filter((r) => !r.ok).map((r) => r.error);
    const issueList = issues.ok ? issues.value : [];
    const prList = prs.ok ? prs.value : [];
    const trackedRuns = runs.ok ? runs.value.filter((r) => TRACKED_WORKFLOWS.includes(r.workflowName)) : [];
    // Runs before the latest applied reset belong to a previous demo session.
    const lastReset = trackedRuns.find((r) => r.workflowName === RESET_WORKFLOW
        && r.conclusion === "success" && !/dry run/i.test(r.displayTitle ?? ""));
    const runList = lastReset ? trackedRuns.filter((r) => r.createdAt >= lastReset.createdAt) : trackedRuns;
    const resetRun = trackedRuns.find((r) => r.workflowName === RESET_WORKFLOW) ?? null;
    const items = buildItems(issueList, prList, runList);
    const activeRun = runList.find((r) => AGENT_WORKFLOWS.includes(r.workflowName) && r.status !== "completed") ?? null;
    const lastAgentRun = runList.find((r) => AGENT_WORKFLOWS.includes(r.workflowName)) ?? null;

    const count = (stage) => items.filter((i) => i.stage === stage).length;
    const summary = {
        queued: count("queued"),
        working: count("working"),
        delivered: count("pr-opened") + count("merged"),
        blocked: count("blocked"),
    };

    let overall = "idle";
    if (errors.length) overall = "unavailable";
    else if (activeRun) overall = "working";
    else if (summary.blocked || lastAgentRun?.conclusion === "failure") overall = "attention";
    else if (summary.delivered && !summary.queued) overall = "delivered";

    return {
        repo,
        fetchedAt,
        errors,
        overall,
        summary,
        activeRun,
        lastAgentRun,
        resetRun,
        items,
        activity: buildActivity(issueList, prList, runList),
        available: { issues: issues.ok, prs: prs.ok, runs: runs.ok },
    };
}
