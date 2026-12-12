/** Workload-matched compute arbitrage, decision support only. No dispatch or purchase. */
export type ComputeHardware = "cpu" | "gpu" | "npu" | "hybrid" | "api";
export interface ArbitrageRequest {
  workloadId: string; workloadVersion: string; acceptedJobs: number;
  evidenceKind: "observed" | "scenario"; maxEvidenceAgeHours: number;
  windowHours: number; minQuality: number; maxP95Ms: number; minSamples: number;
  baselineId: string; maxTotalUsd: number; allowedRegions: readonly string[];
}
export interface ArbitrageOffer {
  id: string; hardware: ComputeHardware; region: string;
  evidenceKind: "observed" | "scenario";
  workloadId: string; workloadVersion: string;
  evidenceRef: string; quoteRef: string; verifiedAt: string; expiresAt: string;
  attempts: number; accepted: number; p95Ms: number;
  measuredAttemptsPerHour: number; availableHours: number; maxAttempts: number;
  /** All-in marginal attempt cost; excludes separately metered electricity only when energy is supplied. */
  variableUsdPerAttempt: number;
  /** Entire incremental reservation/operating cost for this window, even if idle. */
  fixedUsd: number;
  /** Separately billed electricity only; fixedUsd must also exclude this electricity. */
  energy?: MeteredEnergy;
  startAt?: string;
  executionHours?: number;
  /** Explicit additional switching / migration / setup cost. */
  switchingUsd: number;
  /** Must be independently confirmed for the requested workload/window. */
  available: boolean; termsApproved: boolean; privacyApproved: boolean;
}
export interface MeteredEnergy {
  billing: "separate_metered";
  region: string;
  evidenceKind: "observed" | "scenario";
  meterRef: string; tariffRef: string;
  observedAt: string; validFrom: string; validUntil: string;
  /** Facility-level incremental kWh per attempt, including cooling. */
  kwhPerAttempt: number;
  /** Facility-level idle/reservation kWh over the execution window. */
  fixedKwh: number;
  /** Delivered tariff in USD/kWh, including applicable variable charges. */
  usdPerKwh: number;
}
const num = (n: number, min: number, max = Number.MAX_VALUE) =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const str = (s: string) => typeof s === "string" && !!s.trim();
const integer = (n: number, min: number) => Number.isSafeInteger(n) && n >= min;
/** Two-sided 95% Wilson lower bound; assumes comparable independent trials. */
export function acceptanceLower95(accepted: number, attempts: number): number {
  if (!integer(attempts, 1) || !integer(accepted, 0) || accepted > attempts) throw new Error("invalid trial counts");
  const p = accepted / attempts, z = 1.959963984540054, z2 = z*z;
  return Math.max(0, (p + z2/(2*attempts) - z*Math.sqrt((p*(1-p)+z2/(4*attempts))/attempts))/(1+z2/attempts));
}
export function compareComputeArbitrage(request: ArbitrageRequest, offers: readonly ArbitrageOffer[], now = new Date()) {
  if (!str(request.workloadId) || !str(request.workloadVersion) || !str(request.baselineId) ||
    !["observed","scenario"].includes(request.evidenceKind) || !num(request.maxEvidenceAgeHours, Number.EPSILON) ||
    !integer(request.acceptedJobs, 1) || !num(request.windowHours, Number.EPSILON) ||
    !num(request.minQuality, Number.EPSILON, 1) || !num(request.maxP95Ms, Number.EPSILON) ||
    !integer(request.minSamples, 1) || !num(request.maxTotalUsd, 0) || !Number.isFinite(+now) ||
    !Array.isArray(request.allowedRegions) || !request.allowedRegions.length || !request.allowedRegions.every(str))
    throw new Error("invalid arbitrage request");
  const ids = new Set<string>();
  for (const o of offers) { if (!str(o.id) || ids.has(o.id)) throw new Error("duplicate or missing offer id"); ids.add(o.id); }
  const evaluated = offers.map(o => {
    const reject = (reason: string) => ({id:o.id, hardware:o.hardware, qualified:false as const, reason});
    if (!["cpu","gpu","npu","hybrid","api"].includes(o.hardware)) return reject("unknown_hardware");
    if (o.evidenceKind !== request.evidenceKind) return reject("evidence_kind_mismatch");
    if (o.workloadId !== request.workloadId || o.workloadVersion !== request.workloadVersion) return reject("workload_mismatch");
    if (!request.allowedRegions.includes(o.region) || o.termsApproved !== true || o.privacyApproved !== true) return reject("policy");
    const verified = Date.parse(o.verifiedAt), expires = Date.parse(o.expiresAt);
    const end = +now + request.windowHours*3600000;
    const start = o.startAt === undefined ? +now : Date.parse(o.startAt);
    const hours = o.executionHours ?? request.windowHours;
    const finish = start + hours*3600000;
    if (!Number.isFinite(start) || start < +now || !num(hours, Number.EPSILON) || !Number.isFinite(finish) || finish > end)
      return reject("invalid_execution_window");
    if (!Number.isFinite(end) || !str(o.evidenceRef) || !str(o.quoteRef) ||
      !Number.isFinite(verified) || verified > +now || (+now-verified)/3600000 > request.maxEvidenceAgeHours || !Number.isFinite(expires) || expires < finish || o.available !== true)
      return reject("unverified_or_unavailable_window");
    if (!integer(o.attempts, request.minSamples) || !integer(o.accepted, 0) || o.accepted > o.attempts ||
      !num(o.p95Ms, 0) || !num(o.measuredAttemptsPerHour, Number.EPSILON) ||
      !num(o.availableHours, 0) || !integer(o.maxAttempts, 0) ||
      !num(o.variableUsdPerAttempt, 0) || !num(o.fixedUsd, 0) || !num(o.switchingUsd, 0)) return reject("invalid_measurement");
    const lower = acceptanceLower95(o.accepted, o.attempts);
    if (lower < request.minQuality || o.p95Ms > request.maxP95Ms) return reject("quality_or_latency");
    const attempts = Math.ceil(request.acceptedJobs/lower);
    const capacity = Math.min(o.maxAttempts, Math.floor(o.measuredAttemptsPerHour * Math.min(o.availableHours,hours)));
    if (!Number.isSafeInteger(attempts) || !Number.isSafeInteger(capacity) || attempts > capacity) return reject("insufficient_capacity");
    let energyUsd = 0;
    let energyKwh: number | null = null;
    if (o.energy !== undefined) {
      const e = o.energy;
      if (!e || e.billing !== "separate_metered" || o.hardware === "api" || e.region !== o.region ||
        e.evidenceKind !== request.evidenceKind || !str(e.meterRef) || !str(e.tariffRef) ||
        !num(e.kwhPerAttempt,Number.EPSILON) || !num(e.fixedKwh,0) || !num(e.usdPerKwh,0))
        return reject("invalid_energy_evidence");
      const observed = Date.parse(e.observedAt), from = Date.parse(e.validFrom), until = Date.parse(e.validUntil);
      if (![observed,from,until].every(Number.isFinite) || observed > +now ||
        (+now-observed)/3600000 > request.maxEvidenceAgeHours || from > start || until < finish)
        return reject("energy_tariff_not_valid_for_window");
      energyKwh = attempts*e.kwhPerAttempt + e.fixedKwh;
      energyUsd = energyKwh*e.usdPerKwh;
      if (!Number.isFinite(energyKwh) || !Number.isFinite(energyUsd)) return reject("invalid_energy_cost");
    }
    const cost = o.fixedUsd + o.switchingUsd + attempts*o.variableUsdPerAttempt + energyUsd;
    if (!Number.isFinite(cost) || cost > request.maxTotalUsd) return reject("budget");
    return {id:o.id,hardware:o.hardware,qualified:true as const,reason:"qualified",estimatedTotalUsd:cost,
      estimatedUsdPerAcceptedJob:cost/request.acceptedJobs, acceptanceLower95:lower, attempts, capacity,
      energyUsd, energyKwh, energyTariffRef:o.energy?.tariffRef ?? null, energyMeterRef:o.energy?.meterRef ?? null, startAt:new Date(start).toISOString(), finishAt:new Date(finish).toISOString(),
      p95Ms:o.p95Ms, evidenceRef:o.evidenceRef,quoteRef:o.quoteRef};
  });
  const ranked = evaluated.filter(o=>o.qualified).sort((a,b)=>a.estimatedTotalUsd-b.estimatedTotalUsd ||
    b.acceptanceLower95-a.acceptanceLower95 || a.id.localeCompare(b.id));
  const baseline = ranked.find(o=>o.id===request.baselineId);
  const best = ranked[0];
  return {status:best?"candidate" as const:"abstain" as const,authority:"analysis_only" as const,
    execution:"not_started" as const, evidenceKind:request.evidenceKind, workloadId:request.workloadId,workloadVersion:request.workloadVersion,
    selectedId:best?.id??null,baselineId:request.baselineId,
    estimatedSavingsUsd:baseline&&best?baseline.estimatedTotalUsd-best.estimatedTotalUsd:null,
    evaluated,ranked,limitations:["Confidence bound on acceptance is not a guarantee of batch completion.",
      "Input evidence and quote scope require independent verification; no reservation or execution.",
      "Single-offer comparison: shared quotas are not summed; hybrid paths must be benchmarked end to end.",
      "Estimated savings are not realized or billable savings.",
      "Separate electricity requires facility-level metering and a delivered tariff; spot observations alone are not a delivered tariff. No double counting with bundled compute."]};
}
