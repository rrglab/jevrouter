import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { optimizeEnergySchedule } from "../scripts/compute-energy-schedule.mjs";

const fixture=JSON.parse(readFileSync(new URL("../examples/compute-energy-schedule-scenario.json",import.meta.url)));
const candidate=fixture.candidates[0], spec=fixture.schedule;
const response=(schedule,extra={})=>({version:"2.0.0",solver:"EOPT",appStatus:1,termination:"optimal",schedule,...extra});

test("exact verifier accepts independently optimal integer schedule",()=>{
  const r=optimizeEnergySchedule(candidate,spec,()=>response([0,1,1,0,1,0]));
  assert.equal(r.status,"candidate"); assert.equal(r.energyCostMicroUsd,450000);
  assert.equal(r.energyWh,18000); assert.equal(r.execution,"not_started");
});
test("valid but suboptimal and policy-violating results abstain",()=>{
  assert.equal(optimizeEnergySchedule(candidate,spec,()=>response([1,1,0,0,1,0])).reason,"not_exact_optimum");
  assert.equal(optimizeEnergySchedule(candidate,spec,()=>response([0,0,1,0,1,1])).reason,"constraint_violation");
  assert.equal(optimizeEnergySchedule(candidate,spec,()=>response([1,1,1,0,0,0])).reason,"constraint_violation");
});
test("rejects stale, relaxed, incomplete, missing and version mismatched solutions",()=>{
  for(const r of [response([0,1,1,0,1,0],{appStatus:0}),response([0,1,1,0,1,0],{termination:"feasible_limit"}),
    response([0,1,0.5,0,1,0.5]),response([0,1,1,0,1,0],{version:"1.3.3"}),null])
    assert.equal(optimizeEnergySchedule(candidate,spec,()=>r).status,"abstain");
  assert.equal(optimizeEnergySchedule(candidate,spec,()=>{throw Error("offline")}).reason,"solver_failure");
});
test("infeasible capacity is established independently without calling solver",()=>{
  const s={...spec,slots:spec.slots.map(slot=>({...slot,availableWh:0}))};
  assert.equal(optimizeEnergySchedule(candidate,s,()=>assert.fail("solver called")).status,"infeasible");
});
test("rejects unverified observed inputs and invalid quantities",()=>{
  assert.throws(()=>optimizeEnergySchedule({...candidate,evidence:{kind:"observed"}},spec),/scenario/);
  assert.throws(()=>optimizeEnergySchedule(candidate,{...spec,requiredActiveHours:7}),/invalid/);
  assert.throws(()=>optimizeEnergySchedule(candidate,{...spec,solver:"IPOPT"}),/invalid/);
});
for(const solver of ["EOPT","CPOPT","APOPT"]) test("real GEKKO "+solver,{skip:!process.env.JEVROUTER_GEKKO_PYTHON},()=>{
  const r=optimizeEnergySchedule(candidate,{...spec,solver});
  assert.equal(r.status,"candidate"); assert.equal(r.energyCostMicroUsd,450000); assert.equal(r.verification,"exact_integer_dp");
});

test("availability, negative incremental tariffs and exact deadlines are checked",()=>{
  const s={...spec,slots:spec.slots.map((slot,i)=>({...slot,availableWh:i===1?5999:6000,tariffMilliUsdPerKwh:i===0?-10:slot.tariffMilliUsdPerKwh}))};
  assert.equal(optimizeEnergySchedule(candidate,s,()=>response([0,1,1,0,1,0])).reason,"constraint_violation");
  const r=optimizeEnergySchedule(candidate,s,()=>response([1,0,1,0,1,0]));
  assert.equal(r.status,"candidate"); assert.equal(r.energyCostMicroUsd,180000);
});
