import type { ComputeMarketSnapshot } from "./compute-scout.js";
import { rankCapacity, type QualifiedCapacity } from "./capacity-scout.js";

export interface InfrastructureEvidence {
  candidateId: string;
  dependencies: readonly string[];
  coveredDimensions: readonly string[];
  evidenceRef: string;
  validUntil: string;
}
export interface InfrastructureConstraint {
  blocked: readonly string[];
  requiredDimensions: readonly string[];
}
export type InfrastructureVerifier = (evidence: InfrastructureEvidence) => boolean;
export type InfrastructureStatus = "impacted" | "unknown" | "verified_alternative";

/** Only a trusted host verifier can attest scope, freshness, dependency completeness and identity binding.
 * This is an additional constraint, not a substitute for authorization or live availability. */
export function infrastructureStatus(id: string, evidence: readonly InfrastructureEvidence[],
  constraint: InfrastructureConstraint, verify: InfrastructureVerifier = () => false, now = new Date()): InfrastructureStatus {
  const matching = evidence.filter(e => e.candidateId === id);
  if (matching.length !== 1 || !Number.isFinite(+now) || !constraint.requiredDimensions.length) return "unknown";
  const e = matching[0]!;
  if (!Array.isArray(e.dependencies) || !Array.isArray(e.coveredDimensions) ||
      !e.dependencies.every(x => typeof x === "string" && /^[^:\s]+:[^\s]+$/.test(x)) ||
      !e.coveredDimensions.every(x => typeof x === "string" && !!x.trim()) ||
      typeof e.evidenceRef !== "string" || !e.evidenceRef.trim()) return "unknown";
  if (e.dependencies.some(x => constraint.blocked.includes(x))) return "impacted";
  if (!constraint.requiredDimensions.every(x => e.coveredDimensions.includes(x)) ||
      !Number.isFinite(Date.parse(e.validUntil)) || Date.parse(e.validUntil) <= +now) return "unknown";
  try { return verify(e) === true ? "verified_alternative" : "unknown"; }
  catch { return "unknown"; }
}

/** Preserve the underlying market data and digest; never infer ownership from region or price. */
export function annotateMarketInfrastructure(snapshot: ComputeMarketSnapshot,
  bindings: readonly {source: string; reference: string; candidateId: string}[],
  evidence: readonly InfrastructureEvidence[], constraint: InfrastructureConstraint,
  verify?: InfrastructureVerifier, now = new Date()) {
  return {marketDigest: snapshot.digest, authority: "analysis_only" as const,
    observations: snapshot.observations.map(o => {
      const matches = bindings.filter(b => b.source === o.source && b.reference === o.reference);
      return {source: o.source, reference: o.reference, status: matches.length === 1
        ? infrastructureStatus(matches[0]!.candidateId, evidence, constraint, verify, now) : "unknown" as const};
    })};
}

/** Existing qualification, budget, privacy and authorization checks still run first. */
export function rankResilientCapacity(capacity: readonly QualifiedCapacity[], request: Parameters<typeof rankCapacity>[1],
  evidence: readonly InfrastructureEvidence[], constraint: InfrastructureConstraint,
  verify?: InfrastructureVerifier, now = new Date()) {
  const qualified = rankCapacity(capacity, request, now);
  const assessments = qualified.map(c => ({id:c.id, status:infrastructureStatus(c.id,evidence,constraint,verify,now)}));
  const allowed = new Set(assessments.filter(a => a.status === "verified_alternative").map(a => a.id));
  return {authority:"decision_only" as const, candidates:qualified.filter(c => allowed.has(c.id)), assessments};
}
