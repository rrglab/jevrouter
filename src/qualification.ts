import type { CapabilityManifest } from "./types.js";

export interface ModelQualification {
  status: "qualified" | "unqualified";
  task_classes?: string[];
  measured_utility?: number;
  evidence_source?: string;
  measured_at?: string;
  /** Coding harness used when this qualification was measured. */
  harness?: string;
  /** Repository or repository class represented by the benchmark. */
  repository?: string;
  /** Measured end-to-end task quality for this model+harness configuration. */
  quality?: number;
  /** Measured execution cost for this model+harness configuration. */
  cost?: number;
  /** Measured execution latency for this model+harness configuration. */
  latency_ms?: number;
  /** Compute profile used for the measured run. */
  compute?: string;
  /** Discovery capacity of this configuration, measured separately from task performance. */
  discovery?: CapacityMeasurement;
  /** Reactivation capacity of this configuration, measured separately from discovery. */
  reactivation?: CapacityMeasurement;
  /**
   * Verified ZDR attestation for the provider serving this model, measured
   * separately from task performance. Carries an evidence level: a Verified
   * ZDR status must not be read as independently verified deletion; the
   * level states exactly how the property was established.
   */
  verified_zdr?: AttestationMeasurement;
  /**
   * TEE (hardware-enclave) serving attestation for the provider serving
   * this model, measured separately. Carries an evidence level: a TEE
   * attestation covers the enclave serving within its defined scope and
   * does not by itself document the confidentiality of the whole
   * inference chain.
   */
  tee?: AttestationMeasurement;
}

/**
 * One separately measured capacity, with its own evidence. The status is
 * NOT_MEASURED until a qualified measurement exists; no other profile field
 * is ever mapped into a capacity measurement.
 */
export interface CapacityMeasurement {
  status: "NOT_MEASURED" | "measured";
  evidence_source?: string;
  measured_at?: string;
}

/**
 * How strongly an attested property is established. The four levels are
 * kept strictly separate and are never inferred from one another or from
 * the measurement status: DECLARED is the provider's own statement,
 * ATTESTED is a technical attestation within a defined scope,
 * INDEPENDENTLY_VERIFIED is a property verified by an independent party,
 * and NOT_MEASURED means no qualifying evidence exists.
 */
export type EvidenceLevel =
  | "DECLARED"
  | "ATTESTED"
  | "INDEPENDENTLY_VERIFIED"
  | "NOT_MEASURED";

/**
 * A capacity measurement that also carries an evidence level. The level
 * defaults to NOT_MEASURED when a record states none, so an existing
 * measured attestation is never silently promoted to a stronger level.
 * In particular, a measured Verified ZDR attestation is not, without an
 * INDEPENDENTLY_VERIFIED level, evidence of independently verified
 * deletion, and a measured TEE attestation documents enclave serving
 * within its attested scope, not the confidentiality of the whole
 * inference chain.
 */
export interface AttestationMeasurement extends CapacityMeasurement {
  evidence_level: EvidenceLevel;
}

const EVIDENCE_LEVELS: readonly string[] = [
  "DECLARED",
  "ATTESTED",
  "INDEPENDENTLY_VERIFIED",
  "NOT_MEASURED",
];

function readCapacityMeasurement(raw: unknown): CapacityMeasurement | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  if (value.status !== "NOT_MEASURED" && value.status !== "measured") return undefined;
  return {
    status: value.status,
    ...(typeof value.evidence_source === "string" ? { evidence_source: value.evidence_source } : {}),
    ...(typeof value.measured_at === "string" ? { measured_at: value.measured_at } : {}),
  };
}

function readAttestationMeasurement(raw: unknown): AttestationMeasurement | undefined {
  const base = readCapacityMeasurement(raw);
  if (!base) return undefined;
  const value = raw as Record<string, unknown>;
  if (value.evidence_level !== undefined && !EVIDENCE_LEVELS.includes(value.evidence_level as string)) {
    return undefined;
  }
  const declared = value.evidence_level as EvidenceLevel | undefined;
  return {
    ...base,
    // A NOT_MEASURED attestation carries no evidence, whatever level the
    // record claims; the level is never raised above what the status
    // supports, and a measured attestation without a stated level stays
    // at NOT_MEASURED rather than being promoted.
    evidence_level: base.status === "NOT_MEASURED" ? "NOT_MEASURED" : declared ?? "NOT_MEASURED",
  };
}

export function readQualification(candidate: CapabilityManifest): ModelQualification | null {
  const raw = candidate.metadata?.qualification;
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.status !== "qualified" && value.status !== "unqualified") return null;
  return {
    status: value.status,
    ...(Array.isArray(value.task_classes) ? { task_classes: value.task_classes.map(String) } : {}),
    ...(typeof value.measured_utility === "number" ? { measured_utility: value.measured_utility } : {}),
    ...(typeof value.evidence_source === "string" ? { evidence_source: value.evidence_source } : {}),
    ...(typeof value.measured_at === "string" ? { measured_at: value.measured_at } : {}),
    ...(typeof value.harness === "string" ? { harness: value.harness } : {}),
    ...(typeof value.repository === "string" ? { repository: value.repository } : {}),
    ...(typeof value.quality === "number" ? { quality: value.quality } : {}),
    ...(typeof value.cost === "number" ? { cost: value.cost } : {}),
    ...(typeof value.latency_ms === "number" ? { latency_ms: value.latency_ms } : {}),
    ...(typeof value.compute === "string" ? { compute: value.compute } : {}),
    ...(readCapacityMeasurement(value.discovery) ? { discovery: readCapacityMeasurement(value.discovery) } : {}),
    ...(readCapacityMeasurement(value.reactivation) ? { reactivation: readCapacityMeasurement(value.reactivation) } : {}),
    ...(readAttestationMeasurement(value.verified_zdr) ? { verified_zdr: readAttestationMeasurement(value.verified_zdr) } : {}),
    ...(readAttestationMeasurement(value.tee) ? { tee: readAttestationMeasurement(value.tee) } : {}),
  };
}

function finiteIfPresent(value: number | undefined): boolean {
  return value === undefined || Number.isFinite(value);
}

export function isModelQualified(candidate: CapabilityManifest, taskClass?: string): boolean {
  if (candidate.type !== "model") return true;
  const qualification = readQualification(candidate);
  if (!qualification || qualification.status !== "qualified") return false;
  if (!qualification.evidence_source?.trim()) return false;
  if (!finiteIfPresent(qualification.measured_utility)) return false;
  if (!finiteIfPresent(qualification.quality)) return false;
  if (!finiteIfPresent(qualification.cost)) return false;
  if (!finiteIfPresent(qualification.latency_ms)) return false;
  if (!taskClass) return true;
  const taskClasses = qualification.task_classes ?? [];
  return taskClasses.includes(taskClass) || taskClasses.includes("*");
}

/**
 * Build the active routing pool. Model diversity is admitted only when each
 * model has measured qualification evidence for the active task class.
 *
 * Qualification may bind the evidence to a model+harness+repository+compute
 * configuration. Jev receives that evidence as candidate state and chooses
 * among the admitted configurations. Qualification evidence does not grant
 * execution authority; consequential effects remain subject to the external
 * Heimel/REHT consequence-time authority gate.
 */
export function minimumQualifiedPool(candidates: CapabilityManifest[], taskClass?: string): CapabilityManifest[] {
  return candidates.filter((candidate) => isModelQualified(candidate, taskClass));
}
