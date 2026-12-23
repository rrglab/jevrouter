import { test } from "node:test";
import assert from "node:assert/strict";
import type { CapabilityManifest, JevProvider, JevRawResponse } from "../src/types.js";
import { JustWorkAdapter } from "../src/justwork.js";
import { readQualification } from "../src/qualification.js";

class RecordingProvider implements JevProvider {
  readonly name = "recording";
  seen: string[] = [];

  async decide(request: { candidates: CapabilityManifest[] }): Promise<JevRawResponse> {
    this.seen = request.candidates.map((candidate) => candidate.id);
    const choice = this.seen[0];
    if (!choice) throw new Error("expected at least one candidate");
    return {
      answers: {
        tool: {
          type: "choice",
          choice,
          probabilities: Object.fromEntries(this.seen.map((id, index) => [id, index === 0 ? 1 : 0])),
          confidence: 1,
        },
      },
    };
  }
}

function model(id: string, qualification?: Record<string, unknown>): CapabilityManifest {
  return {
    id,
    name: id,
    type: "model",
    description: id,
    risk: { level: "low" },
    metadata: qualification ? { qualification } : {},
  };
}

test("JustWork excludes models that lack measured qualification for the active task class", async () => {
  const provider = new RecordingProvider();
  const capabilities: CapabilityManifest[] = [
    model("model.qualified", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.82,
      evidence_source: "ori-eval/run-42",
    }),
    model("model.other-task", {
      status: "qualified",
      task_classes: ["research"],
      measured_utility: 0.91,
      evidence_source: "ori-eval/run-43",
    }),
    model("model.unqualified"),
    { id: "tool.search", name: "Search", type: "mcp_tool", description: "Search", risk: { level: "low" } },
  ];

  const adapter = new JustWorkAdapter(provider, capabilities, { min_confidence: 0 });
  await adapter.route({ request: "write code", task_class: "coding" });

  assert.deepEqual(provider.seen, ["model.qualified", "tool.search"]);
});

test("JustWork fails closed when a task class has no qualified model candidate", async () => {
  const provider = new RecordingProvider();
  const adapter = new JustWorkAdapter(provider, [model("model.unqualified")], { min_confidence: 0 });

  const result = await adapter.route({ request: "write code", task_class: "coding" });

  assert.equal(provider.seen.length, 0);
  assert.equal(result.route.status, "no_decision");
  assert.equal(result.route.decision.selected, null);
});

test("accepts finite harness benchmark evidence on a qualified model configuration", async () => {
  const provider = new RecordingProvider();
  const adapter = new JustWorkAdapter(provider, [
    model("model.harness-qualified", {
      status: "qualified",
      task_classes: ["coding"],
      evidence_source: "agentic-coding-harness-benchmarks/run-21",
      harness: "codex",
      repository: "owner/repo",
      quality: 0.91,
      cost: 0.42,
      latency_ms: 8200,
      compute: "standard",
    }),
  ], { min_confidence: 0 });

  await adapter.route({ request: "fix issue", task_class: "coding" });
  assert.deepEqual(provider.seen, ["model.harness-qualified"]);
});

test("rejects malformed benchmark metrics instead of admitting them", async () => {
  const provider = new RecordingProvider();
  const adapter = new JustWorkAdapter(provider, [
    model("model.bad-evidence", {
      status: "qualified",
      task_classes: ["coding"],
      evidence_source: "benchmark/run-bad",
      harness: "codex",
      quality: Number.NaN,
    }),
  ], { min_confidence: 0 });

  const result = await adapter.route({ request: "fix issue", task_class: "coding" });
  assert.equal(provider.seen.length, 0);
  assert.equal(result.route.status, "no_decision");
});

test("admits qualified models with NOT_MEASURED or malformed discovery and reactivation capacities", async () => {
  const provider = new RecordingProvider();
  const adapter = new JustWorkAdapter(provider, [
    model("model.capacities-unmeasured", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.8,
      evidence_source: "ori-eval/run-44",
      discovery: { status: "NOT_MEASURED" },
      reactivation: { status: "NOT_MEASURED" },
    }),
    model("model.capacities-malformed", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.8,
      evidence_source: "ori-eval/run-45",
      discovery: { status: "banana" },
      reactivation: "not-an-object",
    }),
  ], { min_confidence: 0 });

  await adapter.route({ request: "write code", task_class: "coding" });
  assert.deepEqual([...provider.seen].sort(), ["model.capacities-malformed", "model.capacities-unmeasured"]);
});

test("admits qualified models with NOT_MEASURED, measured or malformed verified_zdr and tee attestations", async () => {
  const provider = new RecordingProvider();
  const adapter = new JustWorkAdapter(provider, [
    model("model.attestations-unmeasured", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.8,
      evidence_source: "ori-eval/run-46",
      verified_zdr: { status: "NOT_MEASURED" },
      tee: { status: "NOT_MEASURED" },
    }),
    model("model.attestations-measured", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.8,
      evidence_source: "ori-eval/run-47",
      verified_zdr: { status: "measured", evidence_source: "openrouter/verified-zdr", measured_at: "2026-12-24" },
      tee: { status: "measured", evidence_source: "openrouter/tee-attestation", measured_at: "2026-12-24" },
    }),
    model("model.attestations-malformed", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.8,
      evidence_source: "ori-eval/run-48",
      verified_zdr: { status: "banana" },
      tee: "not-an-object",
    }),
  ], { min_confidence: 0 });

  await adapter.route({ request: "write code", task_class: "coding" });
  assert.deepEqual([...provider.seen].sort(), ["model.attestations-malformed", "model.attestations-measured", "model.attestations-unmeasured"]);
});

test("parses attestation evidence levels distinctly and never promotes a measured attestation", () => {
  const parsed = readQualification(model("model.levels", {
    status: "qualified",
    verified_zdr: { status: "measured", evidence_source: "openrouter/verified-zdr", measured_at: "2026-12-24", evidence_level: "DECLARED" },
    tee: { status: "measured", evidence_source: "openrouter/tee-attestation", measured_at: "2026-12-24", evidence_level: "ATTESTED" },
  }));
  assert.equal(parsed?.verified_zdr?.evidence_level, "DECLARED");
  assert.equal(parsed?.tee?.evidence_level, "ATTESTED");

  const verified = readQualification(model("model.levels-verified", {
    status: "qualified",
    verified_zdr: { status: "measured", evidence_source: "auditor/zdr-audit-2026q4", measured_at: "2026-12-24", evidence_level: "INDEPENDENTLY_VERIFIED" },
  }));
  assert.equal(verified?.verified_zdr?.evidence_level, "INDEPENDENTLY_VERIFIED");

  // A measured attestation without a stated level stays at NOT_MEASURED:
  // the measurement status alone never promotes it to a stronger level.
  const unstated = readQualification(model("model.levels-unstated", {
    status: "qualified",
    verified_zdr: { status: "measured", evidence_source: "openrouter/verified-zdr", measured_at: "2026-12-24" },
  }));
  assert.equal(unstated?.verified_zdr?.evidence_level, "NOT_MEASURED");

  // A NOT_MEASURED attestation carries no evidence, whatever level the
  // record claims.
  const claimed = readQualification(model("model.levels-claimed", {
    status: "qualified",
    verified_zdr: { status: "NOT_MEASURED", evidence_level: "INDEPENDENTLY_VERIFIED" },
  }));
  assert.equal(claimed?.verified_zdr?.evidence_level, "NOT_MEASURED");

  // An unknown level is malformed and the attestation is dropped.
  const malformed = readQualification(model("model.levels-malformed", {
    status: "qualified",
    verified_zdr: { status: "measured", evidence_level: "CERTIFIED" },
  }));
  assert.equal(malformed?.verified_zdr, undefined);
});

test("attestation evidence levels do not affect qualification", async () => {
  const provider = new RecordingProvider();
  const adapter = new JustWorkAdapter(provider, [
    model("model.levels-plain-qualified", {
      status: "qualified",
      task_classes: ["coding"],
      measured_utility: 0.8,
      evidence_source: "ori-eval/run-49",
      verified_zdr: { status: "NOT_MEASURED" },
      tee: { status: "NOT_MEASURED" },
    }),
    model("model.levels-strong-unqualified", {
      status: "unqualified",
      task_classes: ["coding"],
      verified_zdr: { status: "measured", evidence_source: "auditor/zdr-audit-2026q4", measured_at: "2026-12-24", evidence_level: "INDEPENDENTLY_VERIFIED" },
      tee: { status: "measured", evidence_source: "auditor/tee-attestation", measured_at: "2026-12-24", evidence_level: "INDEPENDENTLY_VERIFIED" },
    }),
  ], { min_confidence: 0 });

  await adapter.route({ request: "write code", task_class: "coding" });
  assert.deepEqual(provider.seen, ["model.levels-plain-qualified"]);
});
