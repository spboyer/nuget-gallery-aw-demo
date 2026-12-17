// Agentic Workflow Factory canvas: a read-only view over GitHub issues, PRs and
// Actions runs for the modernization demo. No database. The one exception is
// the confirmed "Reset demo" button, which only dispatches the reset workflow.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { joinSession, createCanvas } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { DEFAULT_REPO, dispatchReset, loadState } from "./data.mjs";

const CACHE_MS = 15_000;
const MAX_BODY_BYTES = 1024;
const RESET_CONFIRMATION = "reset";
const pageUrl = new URL("./page.html", import.meta.url);
const servers = new Map(); // instanceId -> { server, url, repo }
const cache = new Map();   // repo -> { at, promise }

function getState(repo, force) {
    const hit = cache.get(repo);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
    const promise = loadState(repo);
    cache.set(repo, { at: Date.now(), promise });
    promise.catch(() => cache.delete(repo));
    return promise;
}

async function readJson(req) {
    let body = "";
    for await (const chunk of req) {
        body += chunk;
        if (body.length > MAX_BODY_BYTES) throw new Error("Request body too large");
    }
    return JSON.parse(body || "{}");
}

async function startServer(repo) {
    // Per-server token embedded in the page; with the custom header it keeps
    // other local pages from triggering a reset.
    const token = randomUUID();
    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, "http://127.0.0.1");
            if (url.pathname === "/api/reset") {
                if (req.method !== "POST" || req.headers["x-aw-reset-token"] !== token) {
                    res.writeHead(403, { "Content-Type": "text/plain" }).end("Forbidden");
                    return;
                }
                const body = await readJson(req);
                if (body.confirm !== RESET_CONFIRMATION) {
                    res.writeHead(400, { "Content-Type": "text/plain" }).end("Confirmation required");
                    return;
                }
                await dispatchReset(repo, { restartIntake: body.restartIntake === true });
                cache.delete(repo);
                res.writeHead(202, { "Content-Type": "application/json" }).end(JSON.stringify({ dispatched: true }));
                return;
            }
            if (url.pathname === "/api/state") {
                const state = await getState(repo, url.searchParams.has("force"));
                res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
                res.end(JSON.stringify(state));
                return;
            }
            if (url.pathname === "/") {
                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
                res.end((await readFile(pageUrl, "utf8")).replace("__RESET_TOKEN__", token));
                return;
            }
            res.writeHead(404).end();
        } catch (error) {
            res.writeHead(500, { "Content-Type": "text/plain" }).end(String(error?.message ?? error));
        }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, repo, url: `http://127.0.0.1:${server.address().port}/` };
}

const actionHandlers = {
    refresh: async (ctx) => {
        const repo = servers.get(ctx.instanceId)?.repo ?? DEFAULT_REPO;
        const state = await getState(repo, true);
        return { repo, fetchedAt: state.fetchedAt, overall: state.overall, summary: state.summary, errors: state.errors };
    },
};

const [declaration] = manifest.canvases;

await joinSession({
    canvases: { definitions: [
        createCanvas({
            ...declaration,
            actions: declaration.actions?.map((action) => ({ ...action, handler: actionHandlers[action.name] })),
            open: async (ctx) => {
                const repo = ctx.input?.repo ?? DEFAULT_REPO;
                let entry = servers.get(ctx.instanceId);
                if (entry && entry.repo !== repo) {
                    await new Promise((resolve) => entry.server.close(() => resolve()));
                    entry = undefined;
                }
                if (!entry) {
                    entry = await startServer(repo);
                    servers.set(ctx.instanceId, entry);
                }
                return { title: `${declaration.displayName} · ${repo}`, url: entry.url };
            },
            onClose: async (ctx) => {
                const entry = servers.get(ctx.instanceId);
                if (entry) {
                    servers.delete(ctx.instanceId);
                    await new Promise((resolve) => entry.server.close(() => resolve()));
                }
            },
        }),
    ] },
});