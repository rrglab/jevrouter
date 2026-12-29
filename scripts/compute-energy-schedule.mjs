// Scenario-only scheduling. No purchase, dispatch, provider call or power control.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const solvers = ["EOPT", "CPOPT", "APOPT"];

function normalize(candidate, spec) {
  if (!candidate || candidate.evidence?.kind !== "scenario" || !spec || spec.candidateId !== candidate.id)
    throw new Error("schedule requires a matching scenario candidate");
  const wh = candidate.gpus * candidate.gpuKwAtLoad * candidate.pue * 1000;
  const loadWh = Math.round(wh);
  if (!int(loadWh, 1, 1_000_000) || Math.abs(wh-loadWh) > 1e-6)
    throw new Error("facility hourly load must be representable as whole Wh");
  const n = spec.slots?.length;
  if (!Array.isArray(spec.slots) || !int(n, 1, 24) ||
      !int(spec.requiredActiveHours, 1, n) || spec.requiredActiveHours > candidate.availableComputeHoursPerYear ||
      !int(spec.maxConsecutiveActiveHours, 1, n) || !solvers.includes(spec.solver ?? "EOPT") ||
      !Array.isArray(spec.deadlines)) throw new Error("invalid schedule specification");
  const costs = [], enabled = [];
  for (const slot of spec.slots) {
    if (!slot || !int(slot.availableWh, 0, 1_000_000) || !int(slot.tariffMilliUsdPerKwh, -1000, 1000))
      throw new Error("invalid schedule slot");
    enabled.push(slot.availableWh >= loadWh);
    // Wh * milli-USD/kWh = micro-USD, represented exactly.
    costs.push(loadWh * slot.tariffMilliUsdPerKwh);
  }
  const deadlines = spec.deadlines.map(d => {
    if (!d || !int(d.bySlot, 1, n) || !int(d.minActiveHours, 0, Math.min(d.bySlot, spec.requiredActiveHours)))
      throw new Error("invalid deadline");
    return {bySlot:d.bySlot, minActiveHours:d.minActiveHours};
  });
  return {loadWh, costs, enabled, deadlines, required:spec.requiredActiveHours,
    maxConsecutive:spec.maxConsecutiveActiveHours, solver:spec.solver ?? "EOPT"};
}

// Independent exact integer dynamic program: state = active hours and current run length.
// No GEKKO code, shared floating-point solver or solver-reported objective.
function exactOptimum(p) {
  let states = new Map([["0,0", {count:0, run:0, cost:0}]]);
  for (let i=0; i<p.costs.length; i++) {
    const next = new Map();
    for (const s of states.values()) for (const b of [0,1]) {
      if (b && !p.enabled[i]) continue;
      const count=s.count+b, run=b?s.run+1:0;
      if (count>p.required || run>p.maxConsecutive ||
          p.deadlines.some(d=>d.bySlot===i+1 && count<d.minActiveHours)) continue;
      const cost=s.cost+b*p.costs[i], key=`${count},${run}`;
      if (!next.has(key) || cost<next.get(key).cost) next.set(key,{count,run,cost});
    }
    states=next;
  }
  const costs=[...states.values()].filter(s=>s.count===p.required).map(s=>s.cost);
  return costs.length ? Math.min(...costs) : null;
}

function runGekko(p) {
  const path=fileURLToPath(new URL("../integrations/gekko/solve_schedule.py",import.meta.url));
  const child=spawnSync(process.env.JEVROUTER_GEKKO_PYTHON || "python3",[path],{
    input:JSON.stringify(p),encoding:"utf8",timeout:15000,maxBuffer:1024*1024,shell:false
  });
  if (child.error || child.status!==0) throw new Error("GEKKO unavailable or solve failed");
  return JSON.parse(child.stdout);
}

export function optimizeEnergySchedule(candidate, spec, solve=runGekko) {
  const p=normalize(candidate,spec), optimum=exactOptimum(p);
  const base={candidateId:candidate.id,evidenceKind:"scenario",authority:"analysis_only",
    execution:"not_started",inputDigest:createHash("sha256").update(JSON.stringify(p)).digest("hex"),
    requestedSolver:p.solver,facilityWhPerActiveHour:p.loadWh};
  if (optimum===null) return {...base,status:"infeasible",verification:"exact_integer_dp",schedule:null};
  let reply;
  try { reply=solve(p); } catch { return {...base,status:"abstain",reason:"solver_failure",schedule:null}; }
  const reject=reason=>({...base,status:"abstain",reason,schedule:null});
  if (!reply || reply.version!=="2.0.0" || reply.solver!==p.solver || reply.appStatus!==1 ||
      (p.solver==="EOPT" && reply.termination!=="optimal") || !Array.isArray(reply.schedule) ||
      reply.schedule.length!==p.costs.length ||
      reply.schedule.some(v=>typeof v!=="number" || !Number.isFinite(v) ||
        Math.abs(v-Math.round(v))>1e-6 || Math.round(v)<0 || Math.round(v)>1))
    return reject("invalid_solver_result");
  const schedule=reply.schedule.map(Math.round);
  let count=0,run=0,cost=0;
  for (let i=0;i<schedule.length;i++) {
    const b=schedule[i]; count+=b; run=b?run+1:0; cost+=b*p.costs[i];
    if ((b&&!p.enabled[i]) || run>p.maxConsecutive ||
        p.deadlines.some(d=>d.bySlot===i+1&&count<d.minActiveHours)) return reject("constraint_violation");
  }
  if (count!==p.required) return reject("constraint_violation");
  if (cost!==optimum) return reject("not_exact_optimum");
  return {...base,status:"candidate",solverVersion:reply.version,termination:reply.termination,
    verification:"exact_integer_dp",schedule,energyCostMicroUsd:cost,energyCostUsd:cost/1e6,
    activeHours:count,energyWh:count*p.loadWh};
}
