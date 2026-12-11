import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { parseGatewayConfig, SmartGateway, startSmartGateway } from "../src/smartgateway-server.js";
import { endpointsFor, selectGatewayEndpoint, executeWithFallback, resolvePrimary } from "../src/smartgateway-exec.js";

const listen = (server: Server): Promise<{ url: string; close: () => Promise<void> }> =>
  new Promise(resolve => server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise(r => server.close(() => r())) });
  }));

/** A stub OpenAI-compatible upstream. `fail` makes every completion return 500. */
async function upstream(fail = false) {
  const seen: { model?: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", c => { body += c; });
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : {};
      seen.push({ model: parsed.model });
      if (fail) { res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "boom" })); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: `echo:${parsed.model}` } }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
    });
  });
  const handle = await listen(server);
  return { ...handle, seen };
}

const config = (upstreamUrl: string) => ({
  schema: "smartgateway.config.v1",
  upstreams: {
    prime: { baseUrl: `${upstreamUrl}/v1`, model: "prime-model", route: "FREE", maxCostUsd: 0, quality: 0.9 },
    backup: { baseUrl: `${upstreamUrl}/v1`, model: "backup-model", route: "FREE", maxCostUsd: 0, quality: 0.4 },
  },
});

test("parseGatewayConfig fails closed and accepts a valid config", () => {
  assert.throws(() => parseGatewayConfig({ schema: "x", upstreams: {} }));
  const base = { schema: "smartgateway.config.v1", upstreams: { a: { baseUrl: "http://127.0.0.1:1/v1", model: "m", route: "FREE", maxCostUsd: 0 } } };
  assert.equal(Object.keys(parseGatewayConfig(base).upstreams).length, 1);
  assert.throws(() => parseGatewayConfig({ ...base, upstreams: { a: { ...base.upstreams.a, maxCostUsd: 1 } } }), /must declare maxCostUsd 0/);
  assert.throws(() => parseGatewayConfig({ ...base, upstreams: { a: { ...base.upstreams.a, baseUrl: "http://example.com/v1" } } }), /https or loopback/);
  assert.throws(() => parseGatewayConfig({ ...base, upstreams: { "bad name": base.upstreams.a } }), /invalid upstream name/);
});

test("select orders by route then cost, and filters", async () => {
  const up = await upstream();
  const gw = new SmartGateway(parseGatewayConfig(config(up.url)));
  assert.deepEqual(gw.select({ route: "FREE" }).sort(), ["backup", "prime"]);
  // Explicit order is a hard preference and is not re-sorted; the rest follows sorted.
  assert.deepEqual(gw.select({ order: ["backup"] }), ["backup", "prime"]);
  assert.deepEqual(gw.select({ order: ["prime", "backup"] }), ["prime", "backup"]);
  assert.deepEqual(gw.select({ route: "PERFORMANCE" }), []);
  await up.close();
});

test("gateway serves an OpenAI-compatible endpoint and records a ledger entry", async () => {
  const up = await upstream();
  const gw = new SmartGateway(parseGatewayConfig(config(up.url)));
  const { url, close } = await startSmartGateway(gw, { port: 0, host: "127.0.0.1" });
  try {
    const ok = await fetch(`${url}/gw/prime/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) });
    assert.equal(ok.status, 200);
    const payload = await ok.json() as { choices: { message: { content: string } }[] };
    assert.equal(payload.choices[0]!.message.content, "echo:prime-model");
    assert.equal(up.seen.at(-1)!.model, "prime-model");
    const ledger = gw.recent();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0]!.ok, true);
    assert.equal(ledger[0]!.name, "prime");
    const missing = await fetch(`${url}/gw/nope/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(missing.status, 404);
  } finally { await close(); await up.close(); }
});

test("executeWithFallback uses the backup when the primary fails", async () => {
  const dead = await upstream(true);
  const live = await upstream(false);
  const first = new SmartGateway(parseGatewayConfig({ schema: "smartgateway.config.v1", upstreams: { primary: { baseUrl: `${dead.url}/v1`, model: "dead-model", route: "FREE", maxCostUsd: 0 } } }));
  const second = new SmartGateway(parseGatewayConfig({ schema: "smartgateway.config.v1", upstreams: { secondary: { baseUrl: `${live.url}/v1`, model: "live-model", route: "FREE", maxCostUsd: 0 } } }));
  const a = await startSmartGateway(first, { port: 0, host: "127.0.0.1" });
  const b = await startSmartGateway(second, { port: 0, host: "127.0.0.1" });
  try {
    const endpoints = [endpointsFor(a.url, "primary"), endpointsFor(b.url, "secondary")];
    const result = await executeWithFallback(fetch, endpoints, { messages: [{ role: "user", content: "task" }] });
    assert.equal(result.ok, true);
    assert.equal(result.selected, "secondary");
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.attempts.length, 2);
    assert.equal(result.attempts[0]!.ok, false);
    assert.equal(result.attempts[1]!.content, "echo:live-model");
    assert.equal(live.seen.at(-1)!.model, "live-model");
  } finally { await a.close(); await b.close(); await dead.close(); await live.close(); }
});

test("executeWithFallback rejects duplicate endpoints and resolvePrimary enforces the contract", async () => {
  const up = await upstream();
  const gw = new SmartGateway(parseGatewayConfig(config(up.url)));
  const { url, close } = await startSmartGateway(gw, { port: 0, host: "127.0.0.1" });
  try {
    const ep = endpointsFor(url, "prime");
    await assert.rejects(() => executeWithFallback(fetch, [ep, ep], { messages: [{ role: "user", content: "x" }] }), /duplicate endpoint name/);
    const targets = { prime: { baseUrl: ep.baseUrl, model: "prime" } };
    assert.equal(resolvePrimary(gw.decision("prime"), targets)?.model, "prime");
    assert.equal(resolvePrimary(gw.decision("backup"), targets), null);
  } finally { await close(); await up.close(); }
});

test("free-pool client uses exact live model, never the route alias", async () => {
  const requested: string[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    requested.push(String(url));
    assert.equal(init?.redirect, "error");
    return new Response(JSON.stringify({data:[{id:"not-policy-approved"},{id:"vendor/actual:free"}]}));
  }) as typeof fetch;
  const e = await selectGatewayEndpoint(f,"http://127.0.0.1:8797","free-pool",["vendor/actual:free"]);
  assert.deepEqual(e,{name:"free-pool",baseUrl:"http://127.0.0.1:8797/gw/free-pool/v1",model:"vendor/actual:free"});
  assert.deepEqual(requested,["http://127.0.0.1:8797/gw/free-pool/v1/models"]);
  assert.equal(await selectGatewayEndpoint(f,"http://127.0.0.1:8797","free-pool",["missing"]),null);
  assert.equal(await selectGatewayEndpoint(f,"http://127.0.0.1:8797","free-pool",[]),null);
  assert.equal((await selectGatewayEndpoint(f,"http://127.0.0.1:8797","static"))?.model,"static");
  assert.equal(await selectGatewayEndpoint((async()=>new Response("bad",{status:403})) as typeof fetch,"http://127.0.0.1:8797","free-pool",["vendor/actual:free"]),null);
  await assert.rejects(()=>selectGatewayEndpoint(f,"https://outside.example","free-pool",["vendor/actual:free"]),/loopback/);
});
