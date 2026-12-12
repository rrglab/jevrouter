import test from "node:test";
import assert from "node:assert/strict";
import { recommendPhysicalRoutes, type PhysicalRouteBenchmark } from "../src/physical-route-fit.js";
const task = { taskClass: "classify", minimumQuality: .5 };
const route = (routeId: string, cost: number | null, realization = "cpu"): PhysicalRouteBenchmark => ({
  routeId, modelId: "same-model", realization, taskClass: "classify", cohortId: "frozen-v1",
  region: "eu", deploymentMode: "local", evidenceId: routeId + "-evidence",
  tasks: [{taskId: "a", accepted: true, totalCostUsd: cost, totalLatencyMs: 10},
    {taskId: "b", accepted: false, totalCostUsd: cost, totalLatencyMs: 20}],
});
test("same model on distinct physical routes ranks total cost per accepted task including failures", () => {
  const result = recommendPhysicalRoutes(task, [route("ssd", 2, "ssd"), route("mesh", 1, "mesh")], "frozen-v1", 2);
  assert.equal(result.status, "candidate");
  assert.deepEqual(result.candidates.map(c => [c.routeId,c.modelId,c.expectedCostUsdPerAcceptedTask]), [["mesh","same-model",2],["ssd","same-model",4]]);
});
test("unknown cost, no evidence, duplicate routes and wrong cohort are not qualified", () => {
  for (const rows of [[route("a", null)], [route("a",1),route("a",2)], [{...route("a",1),cohortId:"other"}], [{...route("a",1),evidenceId:""}]]) {
    assert.equal(recommendPhysicalRoutes(task,rows,"frozen-v1",2).status,"abstain");
  }
});
test("different tasks cannot be compared under a reused cohort identifier", () => {
  const b = route("b",1);
  assert.equal(recommendPhysicalRoutes(task,[route("a",1),{...b,tasks:[{...b.tasks[0]!,taskId:"x"},b.tasks[1]!]}],"frozen-v1",2).reason,"unmatched_cohort_tasks");
});
test("quality, latency and local placement constraints still apply", () => {
  const b = {...route("api",1),deploymentMode:"api" as const};
  const a = route("local",2);
  assert.deepEqual(recommendPhysicalRoutes({...task,allowedDeploymentModes:["local"]},[a,b],"frozen-v1",2).candidates.map(c=>c.routeId),["local"]);
  assert.equal(recommendPhysicalRoutes({...task,maximumLatencyMs:15},[a,b],"frozen-v1",2).status,"abstain");
  assert.equal(recommendPhysicalRoutes({...task,minimumQuality:.9},[a,b],"frozen-v1",2).status,"abstain");
});
