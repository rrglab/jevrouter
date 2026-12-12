import { recommendModelsForTask, type ComputeTaskRequirement, type ModelTaskBenchmark } from "./compute-task-fit.js";

export interface PhysicalRouteBenchmark {
  routeId: string;
  modelId: string;
  realization: string;
  taskClass: string;
  cohortId: string;
  region: string;
  deploymentMode: ModelTaskBenchmark["deploymentMode"];
  evidenceId: string;
  /** One record per task including unsuccessful attempts, retries and verification. */
  tasks: readonly { taskId: string; accepted: boolean; totalCostUsd: number | null; totalLatencyMs: number }[];
}

/** Reuse task fit without conflating the model with its physical execution route.
 * Cost is total measured cost / verified accepted tasks; unknown cost is not zero.
 * Compare only routes evaluated on the identical frozen cohort. */
export function recommendPhysicalRoutes(
  task: ComputeTaskRequirement,
  routes: readonly PhysicalRouteBenchmark[],
  cohortId: string,
  minimumSamples = 30,
) {
  const scoped = routes.filter(r => r.cohortId === cohortId && r.taskClass === task.taskClass);
  const counts = new Map<string, number>();
  for (const r of scoped) counts.set(r.routeId, (counts.get(r.routeId) ?? 0) + 1);
  const valid = scoped.filter(r => r.routeId.trim() && r.modelId.trim() && r.realization.trim() &&
    r.evidenceId.trim() && cohortId.trim() && counts.get(r.routeId) === 1 &&
    r.tasks.length > 0 && new Set(r.tasks.map(t => t.taskId)).size === r.tasks.length &&
    r.tasks.every(t => t.taskId.trim() && typeof t.accepted === "boolean" &&
      t.totalCostUsd !== null && Number.isFinite(t.totalCostUsd) && t.totalCostUsd >= 0 &&
      Number.isFinite(t.totalLatencyMs) && t.totalLatencyMs >= 0));
  const signature = (r: PhysicalRouteBenchmark) => JSON.stringify(r.tasks.map(t => t.taskId).sort());
  if (new Set(valid.map(signature)).size > 1) {
    return { status: "abstain" as const, reason: "unmatched_cohort_tasks", authority: "analysis_only" as const, candidates: [] };
  }
  const byRoute = new Map(valid.map(r => [r.routeId, r]));
  const benchmarks: ModelTaskBenchmark[] = valid.map(r => {
    const n = r.tasks.length;
    const latencies = r.tasks.map(t => t.totalLatencyMs).sort((a, b) => a - b);
    return { modelId: r.routeId, taskClass: r.taskClass, region: r.region, deploymentMode: r.deploymentMode,
      acceptedRate: r.tasks.filter(t => t.accepted).length / n,
      costUsdPerAttempt: r.tasks.reduce((s, t) => s + t.totalCostUsd!, 0) / n,
      p95LatencyMs: latencies[Math.ceil(.95 * n) - 1]!, sampleSize: n, evidenceId: r.evidenceId };
  });
  const fit = recommendModelsForTask(task, benchmarks, minimumSamples);
  return { ...fit, candidates: fit.candidates.map(c => {
    const route = byRoute.get(c.modelId)!;
    return { ...c, routeId: route.routeId, modelId: route.modelId, realization: route.realization, cohortId };
  }) };
}
