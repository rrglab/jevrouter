#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CapabilityRegistry, defaultPolicy, loadPolicyFile, normalizeCapability } from "./manifest.js";
import { discoverMcpConfig } from "./mcp.js";
import { discoverClis, discoverDsh, discoverSkills } from "./discovery.js";
import { JevRouter } from "./router.js";
import { createProvider } from "./runtime.js";
import { saveDecision } from "./store.js";
import type { CapabilityManifest, RouteInput, RouteResult } from "./types.js";
import { startMcpServer } from "./mcp-server.js";
import { doctorAgents, ensureGitIgnore, resolveHostCommand, setupAgents } from "./agent-setup.js";
import { parse } from "yaml";
import { probeJev, runPlanRequest, runRouteRequest } from "./route-command.js";
import { ensureAgentCredentials } from "./credentials.js";
import { compareComputeAttraction, evaluateComputeForecast, forecastComputeNetwork, planComputePlacement, type ComputeSnapshot, type ObservedComputePeriod } from "./compute-intelligence.js";
import { grantReport, discoverGrantPrograms, draftGrantApplication } from "./credit-grant-scout.js";
import { composeCapabilityFit } from "./capability-fit.js";
import { collectEnergyMarket } from "./energy-scout.js";
import { compareComputeArbitrage } from "./compute-arbitrage.js";
import { collectComputeMarket, COMPUTE_SCOUT_SOURCES, type ComputeScoutSource } from "./compute-scout.js";

import { discoverCapacityLeads, marketCapacityLeads, rankCapacity, omniRouteLeads, extractOmniCatalog } from "./capacity-scout.js";
import { parseGatewayConfig, SmartGateway, startSmartGateway, type GatewayRoute } from "./smartgateway-server.js";
import { selectGatewayEndpoint, executeWithFallback, resolvePrimary, executeSelectedMagpie } from "./smartgateway-exec.js";
import type { MagpieTarget } from "./smartgateway.js";

import { parseAntigravityUsage, parseCodexObservation, rankSubscriptionRoutes } from "./subscription-yield.js";

const root = process.cwd();
const registry = new CapabilityRegistry(join(root, ".jevrouter", "capabilities"));

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "init") return await init();
    if (command === "capability") return await capability(rest);
    if (command === "discover") return await discover(rest);
    if (command === "decision") return await decision(rest);
    if (command === "route") return await route(rest);
    if (command === "plan") return await plan(rest);
    if (command === "serve") return await serve(rest);
    if (command === "serve-mcp") return await serveMcp(rest);
    if (command === "agent") return await agent(rest);
    if (command === "compute") return await compute(rest);
    if (command === "subscription") return await subscription(rest);
    if (command === "gateway") return await gateway(rest);
    printHelp();
  } catch (error) {
    console.error(`jevrouter: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

async function subscription(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "rank") {
    const file = option(rest,"--input");
    if (!file) throw new Error("--input required");
    const input = JSON.parse(await readFile(file,"utf8"));
    const result = rankSubscriptionRoutes(input);
    console.log(JSON.stringify(result,null,2));
    if (result.status !== "candidate") process.exitCode = 2;
    return;
  }
  if (subcommand === "observe") {
    const codex = option(rest,"--codex"), agy = option(rest,"--antigravity");
    const at = Number(option(rest,"--observed-at"));
    if ((!codex && !agy) || (agy && (!Number.isFinite(at) || at <= 0)))
      throw new Error("usage: subscription observe --codex <snapshot> --antigravity <usage-json> --observed-at <unix seconds>");
    const pools = [];
    if (codex) {
      const pool = parseCodexObservation(JSON.parse(await readFile(codex,"utf8")));
      if (pool) pools.push(pool);
    }
    if (agy) pools.push(...parseAntigravityUsage(JSON.parse(await readFile(agy,"utf8")),at));
    console.log(JSON.stringify({schema:"jevrouter.subscription-pools.v1",authority:"none",pools},null,2));
    if (!pools.length) process.exitCode = 2;
    return;
  }
  throw new Error("usage: subscription observe|rank");
}

async function compute(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "scout") return await computeScout(rest);
  if (subcommand === "credit-grant") {
    const [action, ...flags] = rest;
    const catalogFile = option(flags,"--catalog");
    if (!catalogFile) throw new Error("--catalog required");
    const programs = JSON.parse(await readFile(catalogFile,"utf8"));
    const profileFile = option(flags, "--profile"), eventsFile = option(flags, "--events");
    const profile = profileFile ? JSON.parse(await readFile(profileFile,"utf8")) : {};
    const events = eventsFile ? JSON.parse(await readFile(eventsFile,"utf8")) : [];
    const result = action === "discover" ? await discoverGrantPrograms(programs) :
      action === "report" ? grantReport(programs,profile,events) :
      action === "draft" ? draftGrantApplication(programs,option(flags,"--program") ?? "",profile) : null;
    if (result === null) throw new Error("usage: compute credit-grant discover|report|draft");
    const payload = JSON.stringify(result,null,2)+"\n";
    const out = option(flags,"--out");
    if (out) await writeFile(out,payload,{flag:"wx",mode:0o600}); else console.log(payload);
    return;
  }
  if (subcommand === "fit") {
    const file = option(rest,"--input"), asOf = option(rest,"--as-of");
    if (!file) throw new Error("--input required");
    const input = JSON.parse(await readFile(file,"utf8"));
    if (asOf && input.request?.evidenceKind !== "scenario") throw new Error("--as-of is scenario-only");
    const result = composeCapabilityFit(input.request,input.segments,input.handoffs,input.pools,asOf ? new Date(asOf) : new Date());
    console.log(JSON.stringify(result,null,2));
    if (result.status !== "candidate") process.exitCode = 2;
    return;
  }
  if (subcommand === "energy-scout") {
    const zones = option(rest,"--zones"), start=option(rest,"--start"), end=option(rest,"--end");
    if (!zones || !start || !end) throw new Error("--zones, --start and --end required");
    const snapshot = await collectEnergyMarket(zones.split(","),start,end);
    const out=option(rest,"--out"), payload=JSON.stringify(snapshot,null,2)+"\n";
    if(out) await writeFile(out,payload,{flag:"wx",mode:0o600}); else console.log(payload);
    if(!snapshot.results.some(r=>r.status==="ok" || r.status==="partial")) process.exitCode=2;
    return;
  }
  if (subcommand === "arbitrage") {
    const file = option(rest,"--input"), asOf = option(rest,"--as-of");
    if (!file) throw new Error("--input required");
    const input = JSON.parse(await readFile(file,"utf8"));
    if (asOf && input.request?.evidenceKind !== "scenario") throw new Error("--as-of is scenario-only");
    const result = compareComputeArbitrage(input.request,input.offers,asOf ? new Date(asOf) : new Date());
    console.log(JSON.stringify(result,null,2));
    if (result.status !== "candidate") process.exitCode = 2;
    return;
  }
  if (subcommand === "capacity-discover") {
    const report = await discoverCapacityLeads();
    const file = option(rest, "--snapshot");
    const market = file ? marketCapacityLeads(JSON.parse(await readFile(file,"utf8"))) : [];
    const ledger = option(rest,"--omniroute-ledger");
    const revision = option(rest,"--omniroute-revision");
    if (Boolean(ledger) !== Boolean(revision)) throw new Error("ledger and revision must be supplied together");
    const upstream = ledger && revision ? omniRouteLeads(JSON.parse(await readFile(ledger,"utf8")),revision) : [];
    const catalog = option(rest,"--omniroute-catalog");
    const catalogLeads = catalog ? extractOmniCatalog(JSON.parse(await readFile(catalog,"utf8"))) : [];
    const payload = JSON.stringify({...report,market,upstream,catalogLeads,authority:"none"},null,2);
    const out = option(rest,"--out");
    if(out) await writeFile(out,payload+"\n",{flag:"wx",mode:0o600}); else console.log(payload);
    return;
  }
  if (subcommand === "capacity-rank") {
    const file = option(rest,"--input");
    if(!file) throw new Error("--input required");
    const input = JSON.parse(await readFile(file,"utf8"));
    console.log(JSON.stringify({authority:"decision_only",candidates:rankCapacity(input.capacity,input.request)},null,2));
    return;
  }
  if (subcommand !== "forecast" && subcommand !== "place" && subcommand !== "backtest") {
    throw new Error("usage: jevrouter compute fit|arbitrage|energy-scout|scout|credit-grant|capacity-discover|capacity-rank|forecast|place|backtest");
  }
  const path = option(rest, "--snapshot");
  if (!path) throw new Error("--snapshot is required");
  const snapshot = JSON.parse(await readFile(path, "utf8")) as ComputeSnapshot;
  if (subcommand === "backtest") {
    const observationsFile = option(rest, "--observations");
    if (!observationsFile) throw new Error("compute backtest requires --observations <file.json>");
    const observations = JSON.parse(await readFile(observationsFile, "utf8")) as ObservedComputePeriod[];
    const periods = Number(option(rest, "--periods") ?? 7);
    console.log(JSON.stringify(evaluateComputeForecast(forecastComputeNetwork(snapshot, periods), observations), null, 2));
    return;
  }
  if (subcommand === "forecast") {
    const periods = Number(option(rest, "--periods") ?? 7);
    const result = rest.includes("--counterfactual")
      ? compareComputeAttraction(snapshot, periods)
      : forecastComputeNetwork(snapshot, periods);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const origin = option(rest, "--origin");
  const units = Number(option(rest, "--units"));
  if (!origin || !rest.includes("--units")) throw new Error("compute place requires --origin and --units");
  const period = Number(option(rest, "--period") ?? 0);
  const maxLatencyMs = option(rest, "--max-latency-ms");
  const maxUnitPrice = option(rest, "--max-unit-price");
  const allowed = option(rest, "--allowed");
  const result = planComputePlacement(snapshot, {
    origin, units, period, allowedProviders: allowed?.split(",").filter(Boolean),
    maxLatencyMs: maxLatencyMs === undefined ? undefined : Number(maxLatencyMs),
    maxUnitPrice: maxUnitPrice === undefined ? undefined : Number(maxUnitPrice),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "candidate") process.exitCode = 2;
}

async function computeScout(args: string[]): Promise<void> {
  const sourceArg = option(args, "--sources") ?? "akash,openrouter";
  const sources = (sourceArg === "all" ? [...COMPUTE_SCOUT_SOURCES] : sourceArg.split(",")) as ComputeScoutSource[];
  const split = (value?: string) => value?.split(",").map(s => s.trim()).filter(Boolean);
  const snapshot = await collectComputeMarket({
    sources,
    timeoutMs: Number(option(args, "--timeout-ms") ?? 15000),
    credentials: {
      salad: process.env.SALAD_API_KEY, vast: process.env.VAST_API_KEY,
      runpod: process.env.RUNPOD_API_KEY, lambda: process.env.LAMBDA_API_KEY,
      shadeform: process.env.SHADEFORM_API_KEY,
    },
    saladOrganization: option(args, "--salad-org") ?? process.env.SALAD_ORGANIZATION,
    saladGpuClassIds: split(option(args, "--salad-gpu-classes")),
    saladCountryCodes: split(option(args, "--salad-countries")),
    zeroGpuSpaces: split(option(args, "--zero-spaces")),
  });
  const out = option(args, "--out");
  if (out) {
    await writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ file: out, observedAt: snapshot.observedAt, digest: snapshot.digest,
      totalObservations: snapshot.observations.length, sources: snapshot.sources }, null, 2));
  } else {
    console.log(JSON.stringify(snapshot, null, 2));
  }
}

async function init(): Promise<void> {
  await mkdir(join(root, ".jevrouter", "capabilities"), { recursive: true });
  await mkdir(join(root, ".jevrouter", "decisions"), { recursive: true });
  await writeIfMissing(join(root, ".jevrouter", "policy.json"), `${JSON.stringify(defaultPolicy, null, 2)}\n`);
  await ensureGitIgnore(root);
  console.log("Initialized .jevrouter/ (existing files were preserved)");
}

async function capability(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "add") {
    const source = rest[0];
    if (!source) throw new Error("usage: jevrouter capability add <manifest.json|yaml>");
    console.log(await registry.add(source));
    return;
  }
  if (subcommand === "list") {
    console.log(JSON.stringify(await registry.list(), null, 2));
    return;
  }
  throw new Error("usage: jevrouter capability add|list");
}

async function discover(args: string[]): Promise<void> {
  const discovered: CapabilityManifest[] = [];
  const mcpPath = option(args, "--mcp");
  const skillsPath = option(args, "--skills");
  const dshPath = option(args, "--dsh");
  const cliNames = option(args, "--cli");
  if (!mcpPath && !skillsPath && !dshPath && !cliNames) throw new Error("usage: jevrouter discover [--skills <dir>] [--mcp <mcp.json>] [--cli git,docker] [--dsh <dir-or-file>]");
  if (skillsPath) discovered.push(...await discoverSkills(skillsPath));
  if (mcpPath) discovered.push(...await discoverMcpConfig(mcpPath));
  if (cliNames) discovered.push(...await discoverClis(cliNames.split(",")));
  if (dshPath) discovered.push(...await discoverDsh(dshPath));
  for (const manifest of discovered) {
    const path = join(root, ".jevrouter", "capabilities", `${manifest.id.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
    await writeIfMissing(path, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(path);
  }
  if (discovered.length === 0) console.log("No capabilities discovered");
}

async function route(args: string[]): Promise<void> {
  let payload: Record<string, unknown>;
  if (args.includes("--stdin")) {
    if (process.stdin.isTTY) throw new Error("--stdin requires a piped JSON request");
    payload = JSON.parse(await readText(process.stdin)) as Record<string, unknown>;
  } else {
    const request = option(args, "--request");
    const candidatesFile = option(args, "--candidates-file");
    const inlineCandidates = option(args, "--candidates");
    if (inlineCandidates && candidatesFile) throw new Error("Use --candidates or --candidates-file, not both");
    let candidates: unknown;
    if (candidatesFile || inlineCandidates) {
      const parsed = parse(candidatesFile ? await readFile(candidatesFile, "utf8") : inlineCandidates!);
      candidates = Array.isArray(parsed) ? parsed : parsed?.candidates;
      if (!Array.isArray(candidates)) throw new Error("Candidates must be an array or { candidates: [...] }");
    }
    const input = option(args, "--input");
    const context = option(args, "--context");
    payload = { request, candidates, input: input === undefined ? undefined : JSON.parse(input), context: context === undefined ? undefined : JSON.parse(context), actor: option(args, "--actor"), actor_permissions: option(args, "--actor-permissions")?.split(",").filter(Boolean) };
  }
  const result = await runRouteRequest(payload, root, { provider: option(args, "--provider"), policy: option(args, "--policy"), model: option(args, "--model") }, message => console.error(message));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.error ? 1 : result.status === "selected" ? 0 : 2;
}

async function readText(stream: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > 1_000_000) throw new Error("Input exceeds 1 MB");
    chunks.push(data);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function plan(args: string[]): Promise<void> {
  let payload: Record<string, unknown>;
  if (args.includes("--stdin")) {
    if (process.stdin.isTTY) throw new Error("--stdin requires a piped JSON request");
    payload = JSON.parse(await readText(process.stdin)) as Record<string, unknown>;
  } else {
    const request = option(args, "--request");
    const candidatesFile = option(args, "--candidates-file");
    const inlineCandidates = option(args, "--candidates");
    if (inlineCandidates && candidatesFile) throw new Error("Use --candidates or --candidates-file, not both");
    let candidates: unknown;
    if (candidatesFile || inlineCandidates) {
      const parsed = parse(candidatesFile ? await readFile(candidatesFile, "utf8") : inlineCandidates!);
      candidates = Array.isArray(parsed) ? parsed : (parsed as { candidates?: unknown[] } | null)?.candidates;
      if (!Array.isArray(candidates)) throw new Error("Candidates must be an array or { candidates: [...] }");
    }
    const steps = option(args, "--steps") === undefined ? undefined : Number(option(args, "--steps"));
    if (steps !== undefined && (!Number.isInteger(steps) || steps < 1)) throw new Error("--steps must be a positive integer");
    const diversityPenalty = option(args, "--diversity-penalty") === undefined ? undefined : Number(option(args, "--diversity-penalty"));
    if (diversityPenalty !== undefined && Number.isNaN(diversityPenalty)) throw new Error("--diversity-penalty must be a number");
    payload = {
      request, candidates, steps,
      mode: option(args, "--mode"),
      sequence: option(args, "--sequence"),
      diversity_penalty: diversityPenalty,
      group_by: option(args, "--group-by"),
      decompose: option(args, "--decompose"),
      state_detail: option(args, "--state-detail"),
      thread_context: args.includes("--thread-context") ? true : undefined,
      context: option(args, "--context") === undefined ? undefined : JSON.parse(option(args, "--context")!),
      actor: option(args, "--actor"),
      actor_permissions: option(args, "--actor-permissions")?.split(",").filter(Boolean),
    };
  }
  const result = await runPlanRequest(payload, root, { provider: option(args, "--provider"), policy: option(args, "--policy"), model: option(args, "--model") }, message => console.error(message));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.steps.some((step: { error?: unknown }) => step.error) ? 1
    : result.steps.some((step: { status: string }) => step.status !== "selected") ? 2 : 0;
}

async function decision(args: string[]): Promise<void> {
  if (args[0] !== "show" || !args[1]) throw new Error("usage: jevrouter decision show <decision-id>");
  const path = join(root, ".jevrouter", "decisions", args[1].endsWith(".json") ? args[1] : `${args[1]}.json`);
  console.log(await readFile(path, "utf8"));
}

async function serve(args: string[]): Promise<void> {
  const port = Number(option(args, "--port") ?? 8787);
  const policy = await loadPolicyFile(option(args, "--policy") ?? join(root, ".jevrouter", "policy.json"));
  const provider = createProvider(option(args, "--provider"), { model: option(args, "--model") });
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") return sendJson(response, 200, { ok: true, provider: provider.name });
      if (request.method === "GET" && request.url === "/capabilities") return sendJson(response, 200, await registry.list());
      if (request.method === "POST" && request.url === "/route") {
        const payload = JSON.parse(await readBody(request)) as RouteInput;
        if (!payload.request || typeof payload.request !== "string") return sendJson(response, 400, { error: "request is required" });
        const candidates = payload.candidates?.map((candidate, index) => normalizeCapability(candidate, `request.candidates[${index}]`, message => console.error(message))) ?? await registry.list();
        const result = await new JevRouter(provider, policy).route(payload, candidates);
        await saveDecision(result);
        return sendJson(response, 200, result);
      }
      sendJson(response, 404, { error: "not_found" });
    } catch (error) {
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`JevRouter listening at http://127.0.0.1:${port}`));
}

async function serveMcp(args: string[]): Promise<void> {
  const policy = await loadPolicyFile(option(args, "--policy") ?? join(root, ".jevrouter", "policy.json"));
  await startMcpServer({ registry, policy, provider: createProvider(option(args, "--provider"), { model: option(args, "--model") }) });
}

async function agent(args: string[]): Promise<void> {
  const action = args[0];
  if (!["setup", "doctor", "start"].includes(action)) throw new Error("usage: jevrouter agent setup|doctor|start [--agent codex|claude|cursor|all]");
  const target = (option(args, "--agent") ?? "all") as "codex" | "claude" | "cursor" | "all";
  if (!["codex", "claude", "cursor", "all"].includes(target)) throw new Error("--agent must be codex, claude, cursor, or all");
  if (action === "start" && target === "all") throw new Error("agent start requires --agent codex, --agent claude, or --agent cursor");
  const provider = option(args, "--provider") as "typesafe" | "openrouter" | undefined;
  if (provider !== undefined && !["typesafe", "openrouter"].includes(provider)) throw new Error("--provider must be typesafe or openrouter");
  if (action === "doctor") {
    const results = await doctorAgents(target, root, provider);
    const live = args.includes("--live") ? await probeJev(provider, m => console.error(m)) : null;
    console.log(JSON.stringify({ configuration: results, live }, null, 2));
    if (results.some(r => !r.configured)) process.exitCode = 1;
    return;
  }
  const resolvedProvider = args.includes("--skip-check") ? provider : await ensureAgentCredentials(provider);
  const check = args.includes("--skip-check") ? null : await probeJev(resolvedProvider, m => console.error(m));
  const results = await setupAgents(target, root, resolvedProvider, { withMcp: args.includes("--with-mcp") });
  console.log(JSON.stringify({ status: "installed", check, files: results }, null, 2));
  console.error("JevRouter READY. Use $jevrouter in Codex, /jevrouter in Claude Code, or @jevrouter in Cursor. Keep the key exported in the Agent environment. Setup does not route later tasks by itself.");
  if (action === "start") {
    if (target === "all") throw new Error("agent start requires --agent codex, --agent claude, or --agent cursor");
    const prompt = option(args, "--request");
    const hostArgs = prompt ? ["--", prompt] : [];
    const command = resolveHostCommand(target);
    console.error(`JevRouter START host=${target} (key inherited; no key stored)`);
    process.exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(command, hostArgs, { cwd: root, env: process.env, stdio: "inherit", shell: false });
      child.once("error", () => reject(new Error(`${target} is not installed or could not start. Skill installed; launch the host after installing it.`)));
      child.once("exit", code => resolve(code ?? 1));
    });
  }
}

async function gateway(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "serve") {
    const configPath = option(rest, "--config");
    if (!configPath) throw new Error("gateway serve requires --config <file.json>");
    const config = parseGatewayConfig(JSON.parse(await readFile(configPath, "utf8")));
    const ledger = option(rest, "--ledger");
    const gateway = new SmartGateway(config, ledger);
    const port = Number(option(rest, "--port") ?? 8797);
    const { url } = await startSmartGateway(gateway, { port, ledgerPath: ledger });
    console.log(JSON.stringify({ listening: url, endpoints: Object.fromEntries(gateway.names().map(n => [n, `${url}/gw/${n}/v1`])), routes: Object.fromEntries(gateway.names().map(n => [n, gateway.config.upstreams[n]!.route])) }, null, 2));
    return;
  }
  if (subcommand === "run") {
    const configPath = option(rest, "--config");
    const base = option(rest, "--base");
    const request = option(rest, "--request");
    if (!configPath || !base || !request) throw new Error('gateway run requires --config <file.json> --base <url> --request "..."');
    const gateway = new SmartGateway(parseGatewayConfig(JSON.parse(await readFile(configPath, "utf8"))));
    const route = option(rest, "--route") as GatewayRoute | undefined;
    const maxCostUsd = option(rest, "--max-cost") === undefined ? undefined : Number(option(rest, "--max-cost"));
    const minQuality = option(rest, "--min-quality") === undefined ? undefined : Number(option(rest, "--min-quality"));
    const order = option(rest, "--order")?.split(",").filter(Boolean);
    const selection = gateway.select({ route, maxCostUsd, minQuality, order });
    if (!selection.length) throw new Error("no eligible endpoint for the request");
    const endpoints = [];
    for (const name of selection) {
      const upstream = gateway.config.upstreams[name]!;
      const endpoint = await selectGatewayEndpoint(fetch, base, name,
        upstream.freeMarket ? gateway.freeModels(name) : undefined);
      if (!endpoint) continue;
      const resolved = resolvePrimary(gateway.decision(name), {
        [name]: { baseUrl: endpoint.baseUrl, model: endpoint.model },
      });
      if (resolved) endpoints.push(endpoint);
    }
    if (!endpoints.length) throw new Error("no eligible exact catalog model or verified endpoint");
    const resolved = endpoints[0]!;
    const task = { messages: [{ role: "user" as const, content: request }], maxTokens: Number(option(rest, "--max-tokens") ?? 256), temperature: Number(option(rest, "--temperature") ?? 0) };
    const result = await executeWithFallback(fetch, endpoints, task);
    console.log(JSON.stringify({ selection, resolvedPrimary: resolved.model, ...result, content: result.attempts.find(a => a.ok)?.content }, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (subcommand === "magpie-run") {
    const decisionPath = option(rest, "--decision");
    const targetsPath = option(rest, "--targets");
    const request = option(rest, "--request");
    if (!decisionPath || !targetsPath || !request)
      throw new Error('gateway magpie-run requires --decision <route-result.json> --targets <targets.json> --request "..."');
    const decision = JSON.parse(await readFile(decisionPath, "utf8")) as RouteResult;
    const targets = JSON.parse(await readFile(targetsPath, "utf8")) as Record<string, MagpieTarget>;
    const result = await executeSelectedMagpie(fetch, decision, targets, {
      messages: [{ role: "user", content: request }],
      maxTokens: Number(option(rest, "--max-tokens") ?? 256),
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (subcommand === "ledger") {
    const path = option(rest, "--path");
    if (!path) throw new Error("gateway ledger requires --path <ledger.jsonl>");
    const entries = (await readFile(path, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as { ok: boolean; costUsd: number; name: string; latencyMs: number });
    const byName: Record<string, number> = {};
    for (const e of entries) byName[e.name] = (byName[e.name] ?? 0) + 1;
    const latencies = entries.map(e => e.latencyMs).sort((a, b) => a - b);
    console.log(JSON.stringify({ entries: entries.length, ok: entries.filter(e => e.ok).length, failed: entries.filter(e => !e.ok).length, totalCostUsd: +entries.reduce((a, e) => a + e.costUsd, 0).toFixed(8), p50LatencyMs: latencies[Math.floor(latencies.length / 2)] ?? null, byName }, null, 2));
    return;
  }
  throw new Error("usage: jevrouter gateway serve|run|magpie-run|ledger");
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

async function writeIfMissing(path: string, content: string): Promise<void> {
  try {
    await writeFile(path, content, { flag: "wx" });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

async function readBody(request: import("node:http").IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (Buffer.concat(chunks).length > 1_000_000) throw new Error("request body too large");
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response: import("node:http").ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(`${JSON.stringify(value, null, 2)}\n`);
}

function printHelp(): void {
  console.log(`JevRouter — local, policy-aware routing for Agent tools

Commands:
  init
  capability add <manifest.json|yaml>
  capability list
  discover [--skills <dir>] [--mcp <mcp.json>] [--cli git,docker] [--dsh <dir-or-file>]
  decision show <decision-id>
  route --stdin | --request "..." [--candidates-file ./candidates.json] [--candidates JSON] [--input '{"query":"..."}'] [--actor-permissions read,write] [--provider demo|typesafe|openrouter|open-spark-jev|anyjev|anyjev-l0|zuse] [--model <model>]
  plan --stdin | --request "..." [--candidates-file ./candidates.json] [--candidates JSON] [--steps 5] [--mode batch|serial]
       [--sequence argmax|beam] [--diversity-penalty 1.0] [--group-by server|type] [--decompose rule] [--thread-context]
       [--state-detail names|targets] [--provider demo|typesafe|openrouter|open-spark-jev|anyjev|anyjev-l0|zuse] [--model <model>]
  serve [--port 8787] [--provider demo|typesafe|openrouter|open-spark-jev|anyjev|anyjev-l0|zuse] [--model <model>]
  serve-mcp [--provider demo|typesafe|openrouter|open-spark-jev|anyjev|anyjev-l0|zuse] [--model <model>]  stdio MCP server for Agents
  agent setup [--agent codex|claude|cursor|all] [--provider typesafe|openrouter] [--skip-check] [--with-mcp]
  agent start --agent codex|claude|cursor [--request "..."]  check Jev, install Skill, launch host
  agent doctor [--agent codex|claude|cursor|all] [--live]   configuration check; optional real Jev probe
  gateway serve --config <file.json> [--port 8797] [--ledger <file>]
  gateway run --config <file.json> --base <url> --request "..." [--route <route>]
       [--max-cost <usd>] [--min-quality <score>] [--order name,name] [--max-tokens 256] [--temperature 0]
  gateway magpie-run --decision <route-result.json> --targets <targets.json> --request "..." [--max-tokens 256]
  gateway ledger --path <ledger.jsonl>
  subscription observe --codex <snapshot> --antigravity <usage-json> --observed-at <unix seconds>
  subscription rank --input <request.json>  decision-only independent quota fallback
  compute capacity-discover [--snapshot <file.json>] [--omniroute-ledger <file> --omniroute-revision <rev>] [--omniroute-catalog <file>] [--out <new-file.json>]
  compute fit --input <file> [--as-of <scenario-time>]  compare composable capability paths
  compute arbitrage --input <file.json> [--as-of <scenario-date>]  compare qualified CPU/GPU/NPU/hybrid/API offers
  compute capacity-rank --input <file.json>  decision-only capacity ranking
  compute forecast --snapshot <file.json> [--periods 7] [--counterfactual]  scenario-only network forecast
  compute place --snapshot <file.json> --origin <region> --units <CU> [--period 0] [--allowed eu,no] [--max-latency-ms 80] [--max-unit-price 2]
  compute backtest --snapshot <file.json> --observations <holdout.json> [--periods 7]  compare to observed and naive baseline
  compute credit-grant discover|report|draft --catalog <json> [--profile <json>] [--events <json>] [--program <id>] [--out <new-file.json>]
  compute scout [--sources akash,openrouter,nous,freellmapi,inference_market_map,models_dev,deepinfra,zerogpu_ai,openface,awesome_free_ai_apis|all] [--out <new-file.json>] [--timeout-ms 15000]
       [--salad-org <org>] [--salad-gpu-classes <id,id>] [--salad-countries <us,ca>] [--zero-spaces owner/space]

Environment:
  TYPESAFE_API_KEY or JEV_API_KEY   official Jev API key
  OPENROUTER_API_KEY                OpenRouter Jev endpoint
  JEV_API_URL                        override the official endpoint
  JEV_MODEL                          override the default model (e.g. jev-latest)
  BINERIC_API_KEY                    Bineric Zuse endpoint (never shared with Jev/OpenRouter)
  BINERIC_ZUSE_API_URL               optional Zuse endpoint override
  ZUSE_MODEL                         zuse-27b (default) or zuse-9b
  SALAD_API_KEY, SALAD_ORGANIZATION   optional supplier observations
  VAST_API_KEY, RUNPOD_API_KEY       optional supplier observations
  LAMBDA_API_KEY, SHADEFORM_API_KEY   optional supplier observations
`);
}

void main();
