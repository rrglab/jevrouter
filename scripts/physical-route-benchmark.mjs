import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const positiveInt = x => Number.isSafeInteger(x) && x > 0;
const nonempty = x => typeof x === "string" && x.trim().length > 0;
const sha = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonicalJson(value[k])]));
  return value;
}
function comparable(value, mode) {
  if (mode === "json-set") {
    if (!Array.isArray(value) || !value.every(x => typeof x === "string") ||
        new Set(value).size !== value.length) throw Error("invalid string set");
    return [...value].sort();
  }
  return canonicalJson(value);
}
function matches(response, task) {
  if (typeof response !== "string") return false;
  const mode = task.verification ?? "text";
  if (mode === "text") return response.trim() === task.expected;
  try { return JSON.stringify(comparable(JSON.parse(response),mode)) ===
               JSON.stringify(comparable(JSON.parse(task.expected),mode)); }
  catch { return false; }
}

function validate(input) {
  const { taskClass, tasks, routes, seed } = input;
  if (!nonempty(taskClass) || !Array.isArray(tasks) || !tasks.length ||
      !Array.isArray(routes) || !routes.length ||
      (seed !== undefined && !Number.isSafeInteger(seed))) throw Error("invalid benchmark input");
  const ids = new Set();
  for (const t of tasks) {
    if (!nonempty(t.taskId) || ids.has(t.taskId) || !nonempty(t.prompt) ||
        !nonempty(t.expected) || !positiveInt(t.maxTokens) ||
        !["text","json","json-set"].includes(t.verification ?? "text")) throw Error("invalid or duplicate task");
    if ((t.verification ?? "text") !== "text") comparable(JSON.parse(t.expected),t.verification);
    ids.add(t.taskId);
  }
  ids.clear();
  for (const r of routes) {
    const u = new URL(r.baseUrl);
    if (!nonempty(r.routeId) || ids.has(r.routeId) || !nonempty(r.modelId) ||
        !nonempty(r.realization) || !nonempty(r.region) ||
        !["local", "edge", "private_cloud", "api"].includes(r.deploymentMode) ||
        !positiveInt(r.parallelism) || !positiveInt(r.timeoutMs) ||
        u.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(u.hostname) ||
        !u.port || !u.pathname.endsWith("/v1") || u.username || u.password || u.search || u.hash ||
        (r.apiKeyEnv !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(r.apiKeyEnv)))
      throw Error("invalid or duplicate route; use explicit loopback /v1");
    ids.add(r.routeId);
  }
}

async function responseContent(res, onToken) {
  if (!(res.headers.get("content-type") || "").includes("text/event-stream")) {
    const data = await res.json();
    return { content: data.choices?.[0]?.message?.content ?? "", usage: data.usage ?? null };
  }
  let content = "", pending = "", usage = null, ended = false;
  const decoder = new TextDecoder();
  const consume = line => {
    if (!line.startsWith("data:")) return;
    const value = line.slice(5).trim();
    if (value === "[DONE]") { ended = true; return; }
    if (!value) return;
    const data = JSON.parse(value);
    if (data.error) throw Error("stream_error");
    if (data.usage) usage = data.usage;
    const delta = data.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) {
      onToken(); content += delta;
    }
    if (data.choices?.[0]?.finish_reason) ended = true;
  };
  for await (const chunk of res.body) {
    pending += decoder.decode(chunk, {stream: true});
    let i;
    while ((i = pending.indexOf("\n")) >= 0) {
      consume(pending.slice(0, i).trimEnd()); pending = pending.slice(i + 1);
    }
  }
  pending += decoder.decode();
  if (pending) consume(pending.trimEnd());
  if (!ended) throw Error("incomplete_stream");
  return {content, usage};
}

/** Explicit benchmark invocation, not a scheduler or production router. */
export async function benchmark(input, { fetchImpl = fetch, env = process.env } = {}) {
  validate(input);
  const { taskClass, tasks, routes, seed } = input;
  for (const route of routes) {
    if (route.apiKeyEnv && !env[route.apiKeyEnv]) throw Error("configured API credential unavailable");
  }
  const frozen = tasks.map(({taskId,prompt,expected,maxTokens,verification}) =>
    ({taskId,prompt,expected,maxTokens,verification:verification??"text"}));
  const cohortId = sha({taskClass, seed: seed ?? null, tasks: frozen});
  const observations = [];
  for (const route of routes) {
    const key = route.apiKeyEnv ? env[route.apiKeyEnv] : null;
    const batchStart = performance.now(), rows = new Array(tasks.length);
    let cursor = 0;
    async function worker() {
      while (cursor < tasks.length) {
        const index = cursor++, task = tasks[index], start = performance.now();
        const row = {taskId: task.taskId, accepted: false, totalCostUsd: null,
          queueMs: start - batchStart, ttftMs: null, httpStatus: null,
          providerCostUsd: null, usage: null, response: null, error: null};
        try {
          const payload = {model: route.modelId, messages: [{role:"user",content:task.prompt}],
            temperature:0,max_tokens:task.maxTokens,stream:true};
          if (seed !== undefined) payload.seed = seed;
          const res = await fetchImpl(route.baseUrl + "/chat/completions", {
            method:"POST", redirect:"error", signal:AbortSignal.timeout(route.timeoutMs),
            headers:{"content-type":"application/json",...(key ? {authorization:"Bearer "+key} : {})},
            body:JSON.stringify(payload)
          });
          row.httpStatus = res.status;
          const reported = res.headers.get("x-smartgateway-cost-usd");
          if (reported !== null && reported.trim() !== "" && Number.isFinite(Number(reported)) &&
              Number(reported) >= 0) row.providerCostUsd = Number(reported);
          if (!res.ok) { row.error = "http_" + res.status; await res.body?.cancel(); }
          else {
            const data = await responseContent(res, () => { if (row.ttftMs === null) row.ttftMs = performance.now()-start; });
            row.response = typeof data.content === "string" ? data.content : null;
            row.usage = data.usage;
            row.accepted = matches(row.response,task);
          }
        } catch (e) { row.error = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : "request_or_stream_failed"; }
        row.requestLatencyMs = performance.now()-start;
        row.totalLatencyMs = performance.now()-batchStart;
        rows[index] = row;
      }
    }
    await Promise.all(Array.from({length:Math.min(route.parallelism,tasks.length)}, worker));
    const wallMs = performance.now()-batchStart;
    const accepted = rows.filter(r => r.accepted).length;
    const sorted = rows.map(r => r.totalLatencyMs).sort((a,b)=>a-b);
    observations.push({routeId:route.routeId,modelId:route.modelId,realization:route.realization,
      region:route.region,deploymentMode:route.deploymentMode,taskClass,cohortId,
      evidenceId:sha({cohortId, routeId:route.routeId, modelId:route.modelId, realization:route.realization, parallelism:route.parallelism, timeoutMs:route.timeoutMs, rows}), tasks:rows,
      summary:{attempted:rows.length,accepted,wallMs,parallelism:route.parallelism,
        acceptedPerSecond:wallMs>0?accepted/(wallMs/1000):null,p95LatencyMs:sorted[Math.ceil(.95*rows.length)-1],
        totalCostUsd:null}});
  }
  return {schema:1, taskClass, cohortId, seed:seed??null, observedAt:new Date().toISOString(),
    authority:"measurement_only", ttftDefinition:"first visible content delta; null when unobservable", observations};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) throw Error("usage: node scripts/physical-route-benchmark.mjs input.json output.json");
  const result = await benchmark(JSON.parse(await readFile(inputPath,"utf8")));
  await writeFile(outputPath,JSON.stringify(result,null,2)+"\n",{flag:"wx",mode:0o600});
  console.log(JSON.stringify({cohortId:result.cohortId, routes:result.observations.map(x=>({routeId:x.routeId,...x.summary}))}));
}
