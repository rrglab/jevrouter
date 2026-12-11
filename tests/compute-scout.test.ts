import { test } from "node:test";
import assert from "node:assert/strict";
import { collectComputeMarket, COMPUTE_SCOUT_SOURCES } from "../src/compute-scout.js";

const now = () => new Date("2026-11-01T12:00:00.000Z");
const stub = (handler: (url: string, init: RequestInit) => unknown): typeof fetch =>
  (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const result = handler(String(input), init);
    return result instanceof Response ? result : Response.json(result);
  }) as typeof fetch;

test("Akash reports provider-level GPU totals without misattributing mixed models or identities", async () => {
  const report = await collectComputeMarket({ sources: ["akash"] }, { now, fetch: stub(url => {
    assert.equal(url, "https://console-api.akash.network/v1/providers");
    return [
      { owner: "akash1", email: "sensitive@example.com", ipCountryCode: "NO", ipRegionCode: "rogaland", isOnline: true,
        gpuModels: [{ model: "rtx4090" }], stats: { gpu: { total: 4, active: 1, available: 2, pending: 1 } } },
      { owner: "akash2", isOnline: true, gpuModels: [{ model: "a100" }, { model: "h100" }],
        stats: { gpu: { total: 2, active: 0, available: 2, pending: 0 } } },
    ];
  }) });
  assert.equal(report.kind, "market_observations_not_calibrated_capacity");
  assert.equal(report.mode, "read_only");
  assert.equal(report.sources[0]!.status, "ok");
  assert.equal(report.observations.length, 2);
  assert.equal(report.observations[0]!.availableGpus, 2);
  assert.equal(report.observations[0]!.gpuType, "rtx4090");
  assert.equal(report.observations[0]!.country, "NO");
  assert.equal(report.observations[1]!.gpuType, null);
  assert.equal(report.observations[1]!.capacityBasis, "provider_total");
  assert.ok(!JSON.stringify(report).includes("sensitive@example.com"));
});

test("OpenRouter model-token prices are never converted to GPU-hours or capacity", async () => {
  const report = await collectComputeMarket({ sources: ["openrouter"] }, { now, fetch: stub(() => ({
    data: [{ id: "demo/model", name: "Demo", context_length: 128000, pricing: { prompt: "0.0000003", completion: "0.000001" } }],
  })) });
  const item = report.observations[0]!;
  assert.equal(item.reference, "demo/model");
  assert.equal(item.kind, "model_catalog");
  assert.ok(Math.abs(item.priceUsdPerMillionInputTokens! - 0.3) < 1e-8);
  assert.equal(item.priceUsdPerMillionOutputTokens, 1);
  assert.equal(item.priceUsdPerGpuHour, null);
  assert.equal(item.availableGpus, null);
  assert.equal(item.availability, null);
});

test("missing supplier credentials are explicit and never cause network requests", async () => {
  const report = await collectComputeMarket({ sources: ["salad", "vast", "runpod", "lambda", "shadeform"] }, {
    now, fetch: stub(() => { throw Error("should not call network"); }),
  });
  assert.deepEqual(report.sources.map(s => s.status), Array(5).fill("credentials_required"));
  assert.equal(report.observations.length, 0);
});

test("Salad class catalog and scoped availability request preserve overlapping tiers", async () => {
  const token = "supersecret";
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const report = await collectComputeMarket({ sources: ["salad"], credentials: { salad: token },
    saladOrganization: "example-org", saladGpuClassIds: ["class1"], saladCountryCodes: ["no"],
  }, { now, fetch: stub((url, init) => {
    requests.push({ url, init });
    if (url.endsWith("/gpu-classes")) return { items: [{ id: "class1", name: "RTX 4090" }] };
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), {
      gpu_classes: ["class1"], country_codes: ["no"], cpu: 4, memory: 8192, storage_amount: 1_000_000_000,
    });
    assert.equal((init.headers as Record<string, string>)["Salad-Api-Key"], token);
    return { available_gpu_high: 10, available_gpu_medium: 5, available_gpu_low: 2, available_gpu_batch: 1 };
  }) });
  assert.equal(report.sources[0]!.status, "ok");
  assert.equal(requests.length, 2);
  assert.equal(report.observations.length, 5);
  const tiers = report.observations.filter(o => o.capacityBasis === "query_tier");
  assert.deepEqual(tiers.map(o => o.availableGpus), [10, 5, 2, 1]);
  assert.equal(tiers[0]!.country, "no");
  assert.equal(tiers[0]!.details.overlappingTiers, true);
  assert.ok(!JSON.stringify(report).includes(token));
});

test("Salad without requested class IDs exposes catalog but does not invent availability", async () => {
  const report = await collectComputeMarket({ sources: ["salad"], credentials: { salad: "secret" },
    saladOrganization: "example-org",
  }, { now, fetch: stub(() => ({ items: [{ id: "class1", name: "RTX 4090" }] })) });
  assert.equal(report.sources[0]!.status, "partial");
  assert.equal(report.observations[0]!.availableGpus, null);
});

test("Vast, Lambda and Shadeform price and availability adapters remain supplier-scoped", async () => {
  const report = await collectComputeMarket({ sources: ["vast", "lambda", "shadeform"], credentials: {
    vast: "vast-key", lambda: "lambda-key", shadeform: "shade-key",
  } }, { now, fetch: stub(url => {
    if (url.includes("vast.ai")) return { offers: [{ id: 42, gpu_name: "RTX_4090", num_gpus: 2, dph_total: 0.8, verified: true }] };
    if (url.includes("lambda.ai")) return { data: { gpu_1x: { instance_type: {
      gpu_description: "H100", price_cents_per_hour: 200, specs: { gpus: 1 },
    }, regions_with_capacity_available: [{ name: "eu-west-1" }] } } };
    return { instance_types: [{ id: "shade1", cloud: "runpod", configuration: { gpu_type: "H100", num_gpus: 1 },
      availability: [{ available: true, region: "us-east-1", rental_type: "spot", hourly_price: 125 }] }] };
  }) });
  assert.deepEqual(report.sources.map(s => s.status), ["ok", "ok", "ok"]);
  assert.equal(report.observations.length, 3);
  assert.equal(report.observations[0]!.priceUsdPerGpuHour, 0.4);
  assert.equal(report.observations[0]!.capacityBasis, "offer_quantity");
  assert.equal(report.observations[1]!.priceUsdPerGpuHour, 2);
  assert.equal(report.observations[1]!.availableGpus, null);
  assert.equal(report.observations[2]!.priceUsdPerGpuHour, 1.25);
  assert.equal(report.observations[2]!.availableGpus, null);
});

test("RunPod uses v2 discovery with stock query but does not fabricate numeric supply", async () => {
  const report = await collectComputeMarket({ sources: ["runpod"], credentials: { runpod: "key" } }, {
    now, fetch: stub(url => {
      assert.equal(url, "https://api.runpod.io/v2/catalog/gpus?include=AVAILABILITY&product=POD");
      return { data: [{ id: "NVIDIA H100", name: "H100", maxGpuCount: 8, availability: [] }] };
    }),
  });
  assert.equal(report.sources[0]!.status, "partial");
  assert.equal(report.observations[0]!.availableGpus, null);
  assert.equal(report.observations[0]!.details.availabilityProvided, true);
});

test("ZeroGPU is a Space API, never a public rentable GPU pool", async () => {
  const noConfig = await collectComputeMarket({ sources: ["zerogpu"] }, { now, fetch: stub(() => { throw Error("unreachable"); }) });
  assert.equal(noConfig.sources[0]!.status, "configuration_required");
  const report = await collectComputeMarket({ sources: ["zerogpu"], zeroGpuSpaces: ["demo/space"] }, {
    now, fetch: stub(() => ({ runtime: { hardware: "zero-a10g", stage: "RUNNING" } })),
  });
  assert.equal(report.sources[0]!.status, "partial");
  assert.equal(report.observations[0]!.kind, "space_endpoint");
  assert.equal(report.observations[0]!.availableGpus, null);
});

test("failed or malformed suppliers never contribute partial or untrusted records", async () => {
  const unauthorized = await collectComputeMarket({ sources: ["vast"], credentials: { vast: "bad" } }, {
    now, fetch: stub(() => new Response("forbidden", { status: 401 })),
  });
  assert.equal(unauthorized.sources[0]!.status, "unauthorized");
  assert.equal(unauthorized.observations.length, 0);
  const malformed = await collectComputeMarket({ sources: ["akash", "openrouter"] }, {
    now, fetch: stub(url => url.includes("akash") ? { wrong: true } : { data: [] }),
  });
  assert.deepEqual(malformed.sources.map(s => s.status), ["invalid_payload", "ok"]);
  assert.equal(malformed.observations.length, 0);
});

test("unique sources and bounded HTTP timeouts are validated", async () => {
  await assert.rejects(collectComputeMarket({ sources: ["akash", "akash"] }), /unique known/);
  await assert.rejects(collectComputeMarket({ sources: ["fake" as never] }), /unique known/);
  await assert.rejects(collectComputeMarket({ timeoutMs: 0 }), /timeoutMs/);
  assert.ok(COMPUTE_SCOUT_SOURCES.includes("salad"));
});

test("FreeLLMAPI is an explicit source and unsigned catalogs add no capacity", async () => {
  assert.ok(COMPUTE_SCOUT_SOURCES.includes("freellmapi"));
  const report = await collectComputeMarket({sources:["freellmapi"]},{now,fetch:stub((url,init)=>{
    assert.equal(url,"https://api.freellmapi.co/v1/latest");
    assert.equal(init.redirect,"error");
    return {tier:"monthly",models:[{enabled:true,platform:"x",modelId:"y"}]};
  })});
  assert.equal(report.sources[0]?.status,"invalid_payload");
  assert.equal(report.observations.length,0);
});

test("market map imports 120 unique leads in ten categories without inventing capacity", async () => {
  const report = await collectComputeMarket({sources:["inference_market_map"]}, {now,fetch:stub(()=>{throw Error("unexpected network call")})});
  assert.equal(report.sources[0]?.status,"partial");
  assert.equal(report.observations.length,120);
  assert.equal(new Set(report.observations.map(o=>o.reference)).size,120);
  assert.equal(new Set(report.observations.map(o=>o.details.category)).size,10);
  for (const o of report.observations) {
    assert.equal(o.kind,"supplier_lead"); assert.equal(o.availableGpus,null);
    assert.equal(o.availability,null); assert.equal(o.priceUsdPerMillionInputTokens,null);
    assert.equal(o.priceUsdPerMillionOutputTokens,null); assert.equal(o.priceUsdPerGpuHour,null);
    assert.equal(o.details.authority,"none");
  }
  assert.equal(report.observations.find(o=>o.reference==="ZeroGPU")?.details.directAdapter,"zerogpu_ai");
  assert.equal(report.observations.find(o=>o.reference==="Hugging Face")?.details.directAdapter,null);
});

test("models.dev discovers new provider identities, never follows catalog URLs", async () => {
  const report = await collectComputeMarket({sources:["models_dev"]},{now,fetch:stub(url=>{
    assert.equal(url,"https://models.dev/api.json");
    return {newprovider:{id:"newprovider",name:"New provider",api:"https://untrusted.example",models:{demo:{}}},bad:{id:"other",name:"Bad",models:{}}};
  })});
  assert.equal(report.observations.length,1);
  assert.equal(report.observations[0]?.kind,"supplier_lead");
  assert.equal(report.observations[0]?.details.modelCount,1);
  assert.equal(report.observations[0]?.availability,null);
  assert.ok(!JSON.stringify(report).includes("untrusted.example"));
  const bad=await collectComputeMarket({sources:["models_dev"]},{now,fetch:stub(()=>({error:"no data"}))});
  assert.equal(bad.sources[0]?.status,"invalid_payload");
});

test("direct catalogs separate ZeroGPU company from Spaces and only use explicit per-token rates", async () => {
  const report=await collectComputeMarket({sources:["deepinfra","zerogpu_ai"]},{now,fetch:stub(url=>{
    if(url==="https://api.deepinfra.com/v1/openai/models")return {data:[{id:"model-a",metadata:{context_length:4096,pricing:{input_tokens:0.1}}},{id:"model-a"}]};
    assert.equal(url,"https://api.zerogpu.ai/v1/models");
    return {data:[{id:"model-b",is_ready:true,input_modalities:[{type:"text",pricing:[{type:"prompt",unit:"token",cost_usd:"0.0000003"}]}],output_modalities:[{type:"text",pricing:[{type:"completion",unit:"request",cost_usd:"0.01"}]}]}]};
  })});
  assert.equal(report.observations.length,2);
  assert.equal(report.observations[0]?.priceUsdPerMillionInputTokens,null);
  assert.equal(report.observations[1]?.priceUsdPerMillionInputTokens,0.3);
  assert.equal(report.observations[1]?.priceUsdPerMillionOutputTokens,null);
  assert.equal(report.observations[1]?.availability,null);
  assert.equal(report.observations[1]?.details.advertisedReady,true);
});


test("integration preserves every public source and adds Nous catalog without capacity claims", async () => {
  assert.equal(COMPUTE_SCOUT_SOURCES.length, 15);
  assert.equal(new Set(COMPUTE_SCOUT_SOURCES).size, 15);
  const report = await collectComputeMarket({sources:["nous"]},{now,fetch:stub(url=>{
    assert.equal(url,"https://inference-api.nousresearch.com/v1/models");
    return {data:[{id:"example/model",pricing:{prompt:"0",completion:"0"}}]};
  })});
  assert.equal(report.observations.length,1);
  const o=report.observations[0]!;
  assert.equal(o.source,"nous");
  assert.equal(o.capacityBasis,"catalog_only");
  assert.equal(o.availableGpus,null);
  assert.equal(o.availability,null);
});


test("OpenFace archive listing is not compute or execution authority", async () => {
  const row = {manifest:{schema_version:"openface.manifest.v1",repo_type:"model",repo_id:"demo/model",revision:"abc",infohash_v2:"a".repeat(64),total_size_bytes:10},verified_witnesses:2};
  const report = await collectComputeMarket({sources:["openface"]},{now,fetch:stub(url=>{
    assert.equal(url,"https://openface.co/api/v1/snapshot/catalog.jsonl"); return new Response(JSON.stringify(row)+"\n");
  })});
  assert.equal(report.sources[0]!.status,"partial");
  assert.equal(report.observations[0]!.reference,"demo/model@abc");
  assert.equal(report.observations[0]!.availability,null);
  assert.equal(report.observations[0]!.availableGpus,null);
  assert.equal(report.observations[0]!.details.authority,"none");
  const bad = await collectComputeMarket({sources:["openface"]},{now,fetch:stub(()=>new Response(JSON.stringify(row)+"\n{}"))});
  assert.equal(bad.observations.length,0);
});
