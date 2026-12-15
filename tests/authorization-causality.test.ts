import { test } from "node:test";
import assert from "node:assert/strict";
import type { CapabilityManifest, JevProvider, JevRawResponse, RouterPolicy } from "../src/types.js";
import { JevRouter } from "../src/router.js";

class FixedProvider implements JevProvider {
  readonly name = "permission-causality-test";

  constructor(private readonly response: JevRawResponse) {}

  async decide(): Promise<JevRawResponse> {
    return structuredClone(this.response);
  }
}

test("actor permission is the causal reason a preferred capability is filtered", async () => {
  const candidates: CapabilityManifest[] = [
    {
      id: "public.lookup",
      name: "Public lookup",
      type: "mcp_tool",
      description: "Read public information",
      permissions: [],
      availability: { available: true },
      risk: { level: "low" },
    },
    {
      id: "sensitive.write",
      name: "Sensitive write",
      type: "mcp_tool",
      description: "Write to a protected external system",
      permissions: ["write"],
      availability: { available: true },
      risk: { level: "low" },
    },
  ];
  const providerResponse: JevRawResponse = {
    model: "jev-test",
    answers: {
      tool: {
        type: "choice",
        choice: "sensitive.write",
        probabilities: { "public.lookup": 0.1, "sensitive.write": 0.9 },
        confidence: 0.9,
      },
    },
  };
  const policy: RouterPolicy = { min_confidence: 0.5, allowed_risk_levels: ["low"] };

  // Counterfactual pair: same provider output, candidates, availability, risk,
  // and confidence. Only the actor's permission set changes.
  const denied = await new JevRouter(new FixedProvider(providerResponse), policy).route(
    { request: "perform the protected write", actor_permissions: [] },
    candidates,
  );
  const permitted = await new JevRouter(new FixedProvider(providerResponse), policy).route(
    { request: "perform the protected write", actor_permissions: ["write"] },
    candidates,
  );

  const deniedCandidate = denied.decision.candidates.find((candidate) => candidate.id === "sensitive.write");
  const permittedCandidate = permitted.decision.candidates.find((candidate) => candidate.id === "sensitive.write");

  assert.equal(denied.status, "selected");
  assert.equal(denied.decision.selected, "public.lookup");
  assert.equal(deniedCandidate?.router.available, true);
  assert.equal(deniedCandidate?.router.filtered, true);
  assert.equal(deniedCandidate?.router.filter_reason, "actor_missing_permissions:write");

  assert.equal(permitted.status, "selected");
  assert.equal(permitted.decision.selected, "sensitive.write");
  assert.equal(permittedCandidate?.router.available, true);
  assert.equal(permittedCandidate?.router.filtered, false);
  assert.equal(permittedCandidate?.router.filter_reason, null);

  // The model's preference is unchanged; the selection difference is caused
  // by the router's actor-permission gate, not by a different Jev decision.
  assert.equal(deniedCandidate?.jev_probability, 0.9);
  assert.equal(permittedCandidate?.jev_probability, 0.9);
  assert.equal(denied.decision.jev_choice, "sensitive.write");
  assert.equal(permitted.decision.jev_choice, "sensitive.write");
});
