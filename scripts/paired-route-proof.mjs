import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const nonempty = value => typeof value === "string" && value.trim().length > 0;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function comparable(value, mode) {
  if (mode === "json-set") {
    if (!Array.isArray(value) || !value.every(x => typeof x === "string") ||
        new Set(value).size !== value.length) throw Error("invalid string set");
    return [...value].sort();
  }
  return canonical(value);
}
function verifyResponse(task, row) {
  if (row.httpStatus !== 200 || row.error !== null || typeof row.response !== "string")
    return false;
  if (task.verification === "text") return row.response.trim() === task.expected;
  try {
    return JSON.stringify(comparable(JSON.parse(row.response), task.verification)) ===
      JSON.stringify(comparable(JSON.parse(task.expected), task.verification));
  } catch { return false; }
}

/** Re-evaluate a physical benchmark against the original frozen task cohort.
 * A pair passes only if distinct declared realizations independently complete
 * every task with the original verifier. HTTP success alone is insufficient.
 * No conclusion about energy, total cost or production qualification follows.
 */
export function assessPairedCompletion(cohort, ...reports) {
  const { taskClass, tasks, seed } = cohort;
  if (!nonempty(taskClass) || !Array.isArray(tasks) || !tasks.length ||
      (seed !== undefined && !Number.isSafeInteger(seed))) throw Error("invalid cohort");
  const frozen = tasks.map(({taskId,prompt,expected,maxTokens,verification}) =>
    ({taskId,prompt,expected,maxTokens,verification:verification??"text"}));
  const ids = new Set();
  for (const task of frozen) {
    if (!nonempty(task.taskId) || ids.has(task.taskId) || !nonempty(task.prompt) ||
        !nonempty(task.expected) || !Number.isSafeInteger(task.maxTokens) || task.maxTokens <= 0 ||
        !["text","json","json-set"].includes(task.verification)) throw Error("invalid task");
    if (task.verification !== "text") comparable(JSON.parse(task.expected),task.verification);
    ids.add(task.taskId);
  }
  const cohortId = hash({taskClass,seed:seed??null,tasks:frozen});
  const routes = [], seen = new Set();
  for (const report of reports) {
    if (report.schema !== 1 || report.authority !== "measurement_only" ||
        report.taskClass !== taskClass || report.cohortId !== cohortId ||
        report.seed !== (seed??null) || !Array.isArray(report.observations))
      throw Error("unmatched benchmark cohort");
    for (const observation of report.observations) {
      const {routeId,modelId,realization,region,deploymentMode,evidenceId} = observation;
      if (![routeId,modelId,realization,region,deploymentMode,evidenceId].every(nonempty) ||
          seen.has(routeId) || observation.cohortId !== cohortId ||
          observation.taskClass !== taskClass || !Array.isArray(observation.tasks) ||
          observation.tasks.length !== frozen.length) throw Error("invalid or duplicate route");
      seen.add(routeId);
      const rows = new Map(observation.tasks.map(row => [row.taskId,row]));
      if (rows.size !== frozen.length || frozen.some(task => !rows.has(task.taskId)))
        throw Error("unmatched or duplicate task IDs");
      const accepted = frozen.filter(task => {
        const row = rows.get(task.taskId);
        // Never trust the reported accepted flag without independently checking
        // the original expected answer; disagreement invalidates the evidence.
        const verified = verifyResponse(task,row);
        if (row.accepted !== verified) throw Error("acceptance flag disagrees with verifier");
        return verified;
      }).map(task => task.taskId);
      routes.push({routeId,modelId,realization,region,deploymentMode,evidenceId,
        attempted:frozen.length,acceptedTaskIds:accepted});
    }
  }
  const pairs = [];
  for (let i=0;i<routes.length;i++) for (let j=i+1;j<routes.length;j++) {
    const a=routes[i], b=routes[j];
    // Two aliases for the same declared realization cannot satisfy the proof.
    if (a.realization === b.realization && a.region === b.region &&
        a.deploymentMode === b.deploymentMode) continue;
    const common = a.acceptedTaskIds.filter(id => b.acceptedTaskIds.includes(id));
    pairs.push({routeIds:[a.routeId,b.routeId],commonAcceptedTaskIds:common,
      complete:common.length===frozen.length});
  }
  return {schema:1,authority:"measurement_only",cohortId,taskClass,taskCount:frozen.length,
    status:pairs.some(pair=>pair.complete)?"pass":"fail",
    routes,pairs,limitations:["Route identities are declared, not independently attested.",
      "Does not establish representative workload, cost, energy or production qualification."]};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cohortPath,...reportPaths]=process.argv.slice(2);
  if (!cohortPath || !reportPaths.length)
    throw Error("usage: node scripts/paired-route-proof.mjs cohort.json benchmark.json [benchmark.json ...]");
  const read=async path=>JSON.parse(await readFile(path,"utf8"));
  const result=assessPairedCompletion(await read(cohortPath),...await Promise.all(reportPaths.map(read)));
  console.log(JSON.stringify(result,null,2));
  if (result.status !== "pass") process.exitCode=2;
}
