# JevRouter (rrglab fork)

## Start here

Choose between models, tools and agents using typed routing decisions. This is the rrglab fork of JevRouter. Requires Git and Node.js 20+. Try the offline demo before configuring a paid provider. For a pinned snapshot, use the [clean rrglab source release](https://github.com/rrglab/jevrouter/releases/tag/source-v0.1.0-r1). Upstream links and measurements are labelled separately and are not evidence for this fork.

```sh
git clone https://github.com/rrglab/jevrouter.git
cd jevrouter
npm ci
npm test
node dist/cli.js route --provider demo --request "Find original sources" --candidates '[{"name":"search_web","description":"Find original sources"},{"name":"summarize","description":"Condense notes into a short brief"}]'
```

The demo returns a labelled decision-only JSON result; no API key is needed. This example returns `status: selected` for `search_web` without executing it. Inputs below the confidence threshold return `no_decision` (exit 2), rather than choosing an unsafe fallback. Live calls require a supported provider key and explicit authorization. The upstream installation examples below install upstream code, not this fork.

**Using an AI agent?** Give it the [agent instructions](AGENTS.md).

<div align="center">

<img src="docs/assets/jev-api-router-comparison.png" alt="JevRouter — Jev supplies the decision model, JevRouter supplies the agent integration" width="720" />


**Faster agent decisions.** Models, subagents, skills, MCP tools, CLIs and plugins become one candidate set — Jev answers one typed Choice question, JevRouter enforces availability, permissions, risk and confirmation around it.

[![Fork CI](https://github.com/rrglab/jevrouter/actions/workflows/ci.yml/badge.svg)](https://github.com/rrglab/jevrouter/actions/workflows/ci.yml)
[![Upstream CI](https://github.com/BillionsBobby/JevRouter/actions/workflows/ci.yml/badge.svg)](https://github.com/BillionsBobby/JevRouter/actions/workflows/ci.yml)
[![Upstream website](https://img.shields.io/badge/website-jevrouter.co-blue)](https://www.jevrouter.co/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Node.js ≥ 20](https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?logo=typescript&logoColor=white)](tsconfig.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Upstream website](https://www.jevrouter.co/) · [Offline start](#start-here) · [Upstream quickstart](#quickstart) · [Benchmark](#benchmark) · [Cookbook](docs/cookbook/README.md) · [Documentation](#documentation) · [中文](#中文介绍)

</div>

---

## Why JevRouter

Agents waste reasoning tokens on a question a fast decision model answers better: **which capability should handle this next?** JevRouter puts [Jev (upstream)](https://www.jevrouter.co/) — a System One model that turns structured state into typed decisions with probability distributions — in front of your tools, while your reasoning model stays the execution and fallback layer.

The key contract is simple: **Jev owns the decision probabilities; JevRouter owns availability, permissions, risk and confirmation.** Router fields live under `router`, while the original `probabilities`, `confidence`, and complete provider response remain intact. Filtered candidates are never re-normalized.

- **Decision-only routing** — routing does not execute the selected capability; medium/high/critical capabilities require confirmation. Explicit gateway commands execute inference, and `agent start` launches a host process.
- **One call or a plan** — `route` answers one question; `plan` answers "which capability handles step 1..N" with serial, batch, and decomposed strategies.
- **Every surface** — models, subagents, Skills, MCP tools, CLIs, DSH plugins share one routing contract.
- **Receipts by default** — append-only decision/plan files with provenance hashes; what was decided, why, and at what confidence is always auditable.
- **Capability trust is explicit** — discovered and caller-supplied candidates carry verification status; strict projects can set `require_verified_candidates` to prevent unverified descriptions from being selected. A CLI that answers `--help` is reported as `available`, not `verified`: the answer documents availability, not verified functionality.
- **Capacities are measured separately** — a model qualification profile can carry `discovery` and `reactivation` capacity measurements, each with its own evidence source and measurement time. Both are `NOT_MEASURED` until a qualified measurement exists, and task performance is never mapped into them. The profile can also carry `verified_zdr` and `tee` provider attestations under the same discipline: separate measurements with their own evidence source and measurement time, `NOT_MEASURED` until an attestation is measured, never inferred from any other profile field, and with no effect on whether a model is qualified. Each attestation also carries an `evidence_level`, one of `DECLARED` (the provider's own statement), `ATTESTED` (a technical attestation within a defined scope), `INDEPENDENTLY_VERIFIED` (a property verified by an independent party) or `NOT_MEASURED` (no qualifying evidence). The levels are kept strictly separate: the level defaults to `NOT_MEASURED` when a record states none, a measured attestation is never promoted to a stronger level on the strength of its status alone, and the level has no effect on qualification. In particular, Verified ZDR must not be read as independently verified deletion, and a TEE attestation does not by itself document the confidentiality of the whole inference chain.

![JevRouter Architecture](docs/assets/jevrouter-architecture.png)

## rrglab fork additions

The regional compute research, Compute Scout, SmartGateway, task-first model selection and subscription quota routing below are fork capabilities, not upstream benchmarks.

### Solland regional compute intelligence (experimental)

An offline, source-labelled network model estimates recursive compute demand (`R_S = bpc`), regional capacity attraction (`eta`), economic attraction (`mu`), constrained cross-region allocation, unmet demand and price-aware placement candidates. This follows the two distinct feedback mechanisms in the [Solland's Paradox research framing](AGENTS.md); Jevons is a possible amplifier, **not** the definition. No provider calls, orders or external execution occur. The included inputs are **synthetic**, not live market evidence; elasticities remain hypotheses until independently measured.

```bash
npm run dev -- compute forecast --snapshot examples/compute-scenario.json --periods 7 --counterfactual
npm run dev -- compute place --snapshot examples/compute-scenario.json --origin no --units 10 --allowed no,eu --max-latency-ms 50
npm run dev -- compute backtest --snapshot examples/compute-scenario.json --observations examples/compute-holdout-synthetic.json --periods 7
```

The SDK exports `forecastComputeNetwork`, `compareComputeAttraction`, `planComputePlacement`, `evaluateComputeForecast` and the versioned `ComputeSnapshot` contract for future Scout ingestion. Backtesting scores independently supplied regional demand, capacity and unmet work against a persistence baseline; the example holdout is illustrative, not measured. Input demand must separate exogenous root work from recursively generated descendants, and remote capacity requires an explicit accessibility edge. Every placement is a non-authorizing decision candidate; compliance, contracts, actual inventory and execution remain outside this module.

### Compute Scout: live, read-only market observations

Compute Scout collects **supplier-reported** GPU availability and model prices without submitting work or booking instances. Public endpoints work without credentials:

```bash
node dist/cli.js compute scout --sources akash,openrouter --out /tmp/compute-market.json
# Or: npm run dev -- compute scout --sources akash,openrouter
```

Authenticated source adapters are available for `salad`, `vast`, `runpod` (REST v2), `lambda`, and `shadeform`. Configure only the credentials you intend to use, then query selected sources:

```bash
# Env names: SALAD_API_KEY, VAST_API_KEY, RUNPOD_API_KEY, LAMBDA_API_KEY, SHADEFORM_API_KEY
# Salad also requires SALAD_ORGANIZATION; availability requires GPU-class IDs.
node dist/cli.js compute scout --sources all --salad-org YOUR_ORG --salad-gpu-classes CLASS_ID --out /tmp/compute-all.json
```

`zerogpu` is a separate Hugging Face Space endpoint inspection (`--zero-spaces owner/space`): it **does not** expose publicly rentable GPU inventory. A source with missing credentials or invalid responses reports its own failure without inventing data. Output includes per-source status, capture time, SHA-256 digest, and the supplier/price/capacity unit of each observation. Output files use create-only semantics: existing files cannot be overwritten by accident.

**Important:** Raw marketplace listings are intentionally separate from `ComputeSnapshot`. GPU offers, provider-wide Akash counts, model token prices, Salad overlapping capacity tiers, and Lambda regional availability booleans cannot safely be equated with calibrated effective compute capacity or unserved demand. Convert to normalized workload-specific CU only after benchmarks, latency/accessibility checks, and independent demand measurements.

### AnyJev decision provider (experimental)

The optional `anyjev` provider integrates Nokia's [AnyJev](https://github.com/nokia-applied-research/AnyJev)
Tacit HTTP batch API (Apache-2.0, [fork](https://github.com/rrglab/AnyJev),
source 35311c58955716cb8955ce1368a665988bc63735). With an already authorized local
Tacit service running on loopback:

```sh
export ANYJEV_MODEL=morriszjm/Tacit-1.7B
export ANYJEV_API_URL=http://127.0.0.1:8100/v1/decide
node dist/cli.js route --provider anyjev --request "Find original sources" --candidates '[{"name":"search_web","description":"Find original sources"},{"name":"summarize","description":"Condense notes"}]'
```

Choice, ordered Score (expected zero-based level), and Noul (Yes probability)
are mapped without renormalization; malformed responses fail closed. The raw
batch response and one_forward/cot route are preserved. The model identity is
operator-configured, not attested by the upstream HTTP response. The endpoint
is loopback-only and redirects are rejected; no hosted keys, automatic model
download, deployment, or execution authority. Existing router policy still
applies. Provider probabilities are not independently calibrated correctness
estimates. The adapter targets the Tacit HTTP interface, not the training-free
Decider L0 API; real-model quality, latency and cost need paired evaluation
before production selection.

The opt-in `anyjev-l0` provider uses the separate training-free Decider bridge,
requiring explicit L0 provenance rather than treating Tacit output as L0.
The bridge binds loopback, loads only a local checkpoint, serializes decisions,
and uses a content-free prior (not the upstream benchmark's batch prior).
The L0 client defaults to 120 seconds; configure the actual execution deadline with
`ANYJEV_L0_TIMEOUT_MS` (or `ANYJEV_TIMEOUT_MS` for Tacit).
Run with a Python environment containing pinned AnyJev source, numpy, torch
and transformers:

```sh
PYTHONPATH=/path/to/AnyJev python integrations/anyjev/l0_server.py --model /path/to/local/checkpoint
export ANYJEV_L0_MODEL=your-local-model
node dist/cli.js route --provider anyjev-l0 --request "Find original sources" --candidates '[{"name":"search_web","description":"Find original sources"},{"name":"summarize","description":"Condense notes"}]'
```

`integrations/anyjev/test_l0_server.py` exercises the real HTTP bridge using a
synthetic backend. `integrations/anyjev/benchmark.py` compares raw, L0 and Tacit
readouts on explicitly labelled synthetic routing cases using a single model
checkpoint. These are exploratory cases, not an independent production holdout.


### SmartGateway (experimental)

The loopback OpenAI-compatible gateway supports explicitly configured upstreams, bounded selection, fallback and local usage receipts. See [SmartGateway setup and limits](docs/smartgateway.md). Catalog observations are not execution authorization or proof of free quota.

### Task-first model selection (experimental, analysis only)

Compute Scout's marketplace prices alone do **not** identify the right model for a task. The exported `recommendModelsForTask` requires independent, labelled, task-class-specific acceptance benchmarks and fully loaded cost per attempt. It first enforces quality, region, deployment and latency requirements, then ranks qualifying candidates by estimated cost per accepted task. Sparse, missing or incompatible benchmarks produce `abstain`. This is advice, not execution authority.

`evaluateTaskFitVsFixedModel` compares task-first selection against a fixed-model baseline on identical, independently supplied outcomes, measuring cost and joules per accepted result including failed attempts. Missing paired observations fail closed. Unit tests use synthetic measurements and do not prove live savings.

The accompanying `scripts/compute-scout-report.mjs` validates each snapshot digest and compares supplier observations with a previous snapshot. It reports source failures, new/not-seen listings and measured price/availability changes without inferring capacity creation or loss. Runtime scheduling and durable storage belong to an external scheduler and store, not this repository or GitHub Actions. No cloud account login or provider workload is attempted by the collection CLI.

### Dated market signals and compute-as-flexible-load economics

The Scout report now includes a separately hashed, dated **external market context** from a16z's [State of Markets II](https://a16z.com/state-of-markets-ii/) (30 September 2026): hyperscaler capex estimate, tech earnings concentration, AI impact/measurement adoption, GPU rental-price direction and aggregate compute-scarcity assessment. These are third-party reported facts or views, not live offers, calibrated GPU demand or proof of an investable opportunity. Source attribution, dates, scope and cautions are preserved per signal; supplier observation digests remain unchanged.

A separate assessment command evaluates **explicit candidate economics** (paid utilization, GPU power, PUE, energy marginal cost, fixed/variable/capital expenses and supplied risk reserve) and, only where on-site generation and permitted grid-export prices are supplied, compares compute with the export alternative:

```sh
node scripts/compute-opportunity-assess.mjs --input examples/compute-energy-opportunity-scenario.json
node scripts/compute-opportunity-assess.mjs --input examples/compute-energy-opportunity-scenario.json --out /tmp/compute-opportunity-report.json
```

All example amounts are synthetic. The result distinguishes scenarios from unverified observed candidates, includes break-even revenue per paid GPU-hour and net value per consumed MWh, and does not pretend compute is energy storage. A real project needs independent verification of available operating hours, GPU ownership, power and export rights, workload benchmarks, buyers, contract prices, financing and liquidity. It never authorizes or performs a purchase, grid switch, reservation or deployment.


### Energy–Compute hourly scheduling (experimental)

The opportunity assessment optionally accepts a top-level `schedule` linked to an existing **scenario** candidate. It models a fixed full-load GPU fleet with hourly facility energy (GPU load × PUE), available Wh, incremental tariff in milli-USD/kWh, required active hours, cumulative deadlines, and a consecutive-hours limit (a scheduling constraint, not a validated thermal model). It does not alter annual opportunity economics or establish actual available power, buyer demand, or savings.

```bash
python3 -m venv /tmp/jevrouter-gekko
/tmp/jevrouter-gekko/bin/python -m pip install -r integrations/gekko/requirements.txt
JEVROUTER_GEKKO_PYTHON=/tmp/jevrouter-gekko/bin/python node scripts/compute-opportunity-assess.mjs --input examples/compute-energy-schedule-scenario.json
JEVROUTER_GEKKO_PYTHON=/tmp/jevrouter-gekko/bin/python node --test tests/compute-energy-schedule.test.mjs
```

The optional GEKKO 2.0.0 bridge runs locally only, selects EOPT (default), CPOPT or APOPT by name, and uses a bounded timeout. A separate JavaScript integer dynamic program checks feasibility and exact optimality for the limited horizon (1–24 hourly slots); only a verified optimum is returned as an analysis-only candidate. Missing dependencies, malformed/failed solver results, relaxed or suboptimal answers abstain; infeasible scenarios return no schedule. Standard tests do not require GEKKO; the three real-solver tests are enabled with the Python environment variable above. No automatic installation, remote solving, reservation, equipment control, or dispatch. CPOPT is beta and distributed as a binary; EOPT shares its numerical routines, so they are not independent verifiers.

### Intelligence Yield: subscription quota routing

World Commander persists a job's objective and checkpoint; JevRouter ranks
independent quota pools using measured task fit, remaining allowance in **both**
quota windows, and explicit billing evidence. Antigravity's Gemini and
Claude/GPT groups are separate pools; models inside each group share allowance.

```sh
agy usage --json > /tmp/agy-usage.json
node dist/cli.js subscription observe --antigravity /tmp/agy-usage.json --observed-at "$(date +%s)"
node dist/cli.js subscription rank --input /path/to/measured-request.json
```

The optional `--codex` input is a sanitized World Commander/Factory quota
observation, not a credentials file. The observer deliberately does not infer
included-only Antigravity billing from quota metadata. Route inputs require
explicit approval and confirmed included-only billing; unknown or stale
observations and missing measured task fit abstain. Rank output is advisory,
not an execution permit or an API spending authorization. The caller must
reserve shared capacity, maintain its checkpoints and independently verify
outcomes. See [World Commander Intelligence Yield](https://github.com/rrglab/world-commander).

## Benchmark (upstream, not fork evidence)

Upstream experiment on 10 Toolathlon tasks (BillionsBobby/JevRouter issue #2 / PR #9), not measured on this fork. It measures ordered routing decisions, not end-to-end task completion. First-5 tool-call prediction (real tool inventories from 9 live MCP servers, Jev `typesafe/jev-1.13-20260917` vs DeepSeek V4.1 Flash):

| Metric | Jev serial | Jev decompose + thread | DeepSeek V4.1 Flash |
|---|---|---|---|
| Position-wise hits | 38% | **44%** | 24% |
| Prefix alignment (mean LCP) | 0.9 | **1.6** | 0.5 |
| Latency per task | **1.58s** | 10.6s | 8.65s |
| Cost per 10 tasks | **$0.0058** | $0.0055 | ≈ $0.0407 |

Batch mode with beam sequence selection (`--sequence beam`) lifts position-wise hits 28% → 36% at **zero extra provider calls**. The same decompose+thread configuration scores 44% hits / 69% overlap on MCP-Atlas. This experiment measures ordered routing decisions, not end-to-end task completion; method and per-task data in [issue #2](https://github.com/BillionsBobby/JevRouter/issues/2), strategies in [PR #9](https://github.com/BillionsBobby/JevRouter/pull/9).

## Quickstart

The commands in this section install or run the upstream project, not rrglab’s fork. For rrglab verification use the [offline start](#start-here); use live checks or installation only when explicitly authorized.

**Fork equivalent (rrglab):** there is no npx install for this fork. Clone and build it, then use the fork CLI for the same operations:

```sh
git clone https://github.com/rrglab/jevrouter.git
cd jevrouter
npm ci
npm run build
node dist/cli.js agent start --agent codex
# Without launching a host:
node dist/cli.js agent setup
node dist/cli.js agent doctor --live
# Route/plan with explicit keys (the fork CLI takes the same options):
OPENROUTER_API_KEY="your-key" node dist/cli.js route --provider openrouter \
  --request "Find original sources before summarizing" \
  --candidates '[{"name":"search_web","description":"Find web sources"},{"name":"summarize","description":"Summarize existing sources"}]'
OPENROUTER_API_KEY="your-key" node dist/cli.js plan --provider openrouter \
  --request "Search sources about Jev, summarize them, save to notes.md" \
  --candidates-file candidates.json --steps 3 --mode serial
```

Node.js 20+ required. JevRouter accepts either the official Jev API or an OpenRouter key. The key is entered interactively when no matching environment variable is already exported.

**Give your agent the router** (installs the Skill + project instructions, checks Jev, launches the host):

```bash
npx --yes github:BillionsBobby/JevRouter agent start --agent codex
```

Choose `typesafe` for the official Jev API or `openrouter` at the prompt, then paste the corresponding key. The key stays in the current process environment and is never written to project files. For Claude Code use `--agent claude`, and for Cursor use `--agent cursor`. To install without launching a host, export `TYPESAFE_API_KEY`, `JEV_API_KEY`, or `OPENROUTER_API_KEY` first and use `agent setup`; to verify later, use `agent doctor` (`--live` adds a small paid probe):

```bash
npx --yes github:BillionsBobby/JevRouter agent setup          # Skill + project instructions only
npx --yes github:BillionsBobby/JevRouter agent doctor --live  # configuration + connectivity check
```

**Route one decision** (no registry needed — pass candidates inline):

```bash
OPENROUTER_API_KEY="your-key" npx --yes github:BillionsBobby/JevRouter route --provider openrouter \
  --request "Find original sources before summarizing" \
  --candidates '[{"name":"search_web","description":"Find web sources"},{"name":"summarize","description":"Summarize existing sources"}]'
```

**Plan a multi-step task**:

```bash
OPENROUTER_API_KEY="your-key" npx --yes github:BillionsBobby/JevRouter plan --provider openrouter \
  --request "Search sources about Jev, summarize them, save to notes.md" \
  --candidates-file candidates.json --steps 3 --mode serial
```

**SDK**:

```bash
npm install github:BillionsBobby/JevRouter
```

```ts
import { route, plan } from "jevrouter";

const decision = await route({ request, candidates: agentTools });
const planResult = await plan({ request, candidates: agentTools }, { steps: 3, mode: "batch", sequence: "beam" });
```

Try everything offline with the labelled demo provider (`--provider demo`) — no key required.

### Bineric Zuse candidate (EU-hosted, opt-in)

Zuse 27B and 9B implement Jev-compatible typed decisions. JevRouter can call Bineric directly without changing the routing, risk, permission, or confirmation contract:

```bash
export BINERIC_API_KEY="<your Bineric key>"
npm run dev -- route --provider zuse --request "Classify this request" \
  --candidates '[{"id":"read","name":"Read","type":"mcp_tool","description":"Read a document"},{"id":"review","name":"Review","type":"skill","description":"Request human review"}]'
```

The default is `zuse-27b` at `https://api.bineric.com/v1/zuse`. Set `ZUSE_MODEL=zuse-9b` for the lower-cost model. `BINERIC_ZUSE_API_URL` can point to an explicitly configured dedicated/on-prem endpoint. Credentials are separate from `TYPESAFE_API_KEY` and `OPENROUTER_API_KEY`, and choosing Zuse is never automatic. SDK users can pass `{ provider: "zuse", model: "zuse-9b" }`.

This is an integration candidate, **not a verified accuracy or safety claim**. Vendor-reported benchmark values must not be used as production confidence thresholds. Before enabling a production route, run a frozen, labelled holdout against Jev and other applicable baselines; report per-class accuracy, calibration, selective error at each threshold, latency, cost per accepted decision, abstentions, and failure modes (missing evidence, contradictory policy, prompt injection, stale authority). A model's classification or confidence never grants execution authority.

The paired typed-decision runner rejects fewer than 200 unique labelled cases and requires an explicit `--live` flag. Each JSONL row needs `id`, `state`, `instructions`, `criteria` (option-to-description map), `expected`, `task_class`, and `language`. It reports a dataset hash, per-class/per-language results, calibration, error-versus-coverage thresholds, and latency. It does **not** infer verified task completion or cost from confidence; costs need a separate verified price and usage ledger.

```bash
npm run benchmark:typed -- --live --dataset frozen-holdout.jsonl --providers zuse,typesafe
```

This command sends the labelled documents to both named providers and can incur charges; inspect data-handling terms before running it. Without a Bineric key, TypeSafe key, and the frozen holdout, the live benchmark is pending, not passed.

## Cookbook

Task-oriented recipes, each with exact commands and expected output:

| Recipe | What it covers |
|---|---|
| [Route your first request](docs/cookbook/01-route-your-first-request.md) | CLI one-shot, inline candidates, exit codes, demo mode |
| [Multi-step plans](docs/cookbook/02-multi-step-plans.md) | serial vs batch vs decompose, beam sequences, strategies |
| [Use with Codex](docs/cookbook/03-use-with-codex.md) | `agent setup/start/doctor`, `$jevrouter` Skill, MCP option |
| [Use with Claude Code](docs/cookbook/04-use-with-claude-code.md) | same flow for Claude Code (`/jevrouter`) |
| [MCP adapter](docs/cookbook/05-mcp-adapter.md) | `serve-mcp` stdio server, `jev_route` tool, host MCP configs |
| [Custom candidates & discovery](docs/cookbook/06-custom-candidates.md) | manifest contract, OpenAI tool shapes, `discover` |
| [Policy, risk & confirmation](docs/cookbook/07-policy-and-confirmation.md) | `policy.json`, confidence gates, `no_decision`, permissions |
| [Offline, caching & receipts](docs/cookbook/08-offline-and-caching.md) | demo provider, cache control, provenance, receipts |

## How it works

1. **Choose the model.** Route by capability, latency, cost, and context without rewriting your agent loop.
2. **Every tool surface.** Skill, MCP, or plugin — routed through the same Jev decision layer with permissions, risk, and confirmation intact.
3. **Choose the specialist.** Delegate research, coding, and focused work to the subagent built for the request.

Single decisions go through one Jev Choice call. When `single_stage_max_candidates` is exceeded, JevRouter keeps the coarse Top-K first, then asks Jev for a final Choice over the reduced set; both raw responses are preserved in `raw_jev_stages`.

## Multi-step plans

`route` answers one question. `plan` answers "which capability should handle step 1..N of this request?":

- **Serial** (default): one full routing decision per step; earlier selections are appended to the state so later steps are conditioned on the plan so far. Any candidate count.
- **Batch**: all step questions in a single provider call over the same candidate set — cheapest and fastest; bounded by `single_stage_max_candidates`.
- **Decompose**: split the request into ordered sub-goals (built-in `rule` splitter or an injected `DecomposeFn`, e.g. an LLM that sees the tool catalog), then route each sub-goal as a single-step decision.

Strategy knobs: `sequence: "beam"` + `diversity_penalty` (joint sequence search with a repetition penalty), `thread_context` (plan context in each decomposed step), `group_by` (hierarchical server/type routing), `state_detail: "targets"`, `plan_hint`. Every step remains a full routing decision with per-step policy, fallback and raw responses. Plans are append-only receipts in `.jevrouter/plans/`. Details and measurements: [cookbook #2](docs/cookbook/02-multi-step-plans.md).

## Interfaces

| Interface | Entry | Notes |
|---|---|---|
| CLI (decisions) | `route`, `plan`, `decision show` | routing decisions and receipts; route/plan do not invoke selected capabilities |
| CLI (host operations) | `discover`, `agent setup/doctor/start` | discovery may probe local CLIs; setup can write files, doctor can probe providers, start launches the host |
| SDK | `route()`, `plan()` | candidates inline or from the local registry |
| HTTP | `serve --port 8787` | `POST /route`, `GET /capabilities`, `GET /health` |
| MCP | `serve-mcp` | one `jev_route` tool for MCP-native agents; `jev_route` itself never executes anything — the calling agent remains responsible for execution |
| CLI (execution) | `gateway serve/run/magpie-run` | SmartGateway is the inference execution layer; explicit invocation |
| CLI (observation) | `gateway ledger`, `compute scout`, `compute capacity-discover/capacity-rank`, `subscription observe/rank` | ledger reporting, read-only observations or advisory ranking; no purchasing authority |

`route --stdin` accepts a JSON `{request, context?, candidates, input?, actor_permissions?}` object; `--candidates`/`--candidates-file` take JSON/YAML arrays or `{candidates: [...]}`. The same inputs work for `plan`.

### Beyond Choice: Score, Noul, structured state

`evaluate()` answers a mixed batch of all three Jev primitives against one structured state in a single provider call:

```ts
import { evaluate, getChoiceAnswer, getScoreAnswer, getNoulAnswer } from "jevrouter";

const raw = await evaluate({
  state: { ticket: "Checkout page shows a blank screen after I click Pay.", customer_tier: "enterprise" },
  questions: {
    team: { type: "choice", instructions: "Which team owns this?", criteria: { payments: "Billing or checkout issues", frontend: "Rendering issues" } },
    urgency: { type: "score", instructions: "How urgent?", criteria: ["next release", "this week", "blocking revenue"] },
    is_bug: { type: "noul", instructions: "Is this a software defect?", criteria: { true: "Broken product behavior", false: "Question or feature request" } },
  },
}, { provider: "openrouter" });

getChoiceAnswer(raw, "team").choice;   // "payments"
getScoreAnswer(raw, "urgency").score;  // 2 (blocking revenue)
getNoulAnswer(raw, "is_bug").noul;     // 0.96
```

Details and more patterns: [Jev primitives](docs/jev-primitives.md).

## Manifest contract

```json
{
  "id": "github.issue.search",
  "name": "Search GitHub issues",
  "type": "mcp_tool",
  "description": "Search issues in a GitHub repository.",
  "input_schema": { "type": "object", "properties": { "query": { "type": "string" } } },
  "permissions": ["github.read"],
  "risk": { "level": "low", "categories": ["external_read"] },
  "availability": { "available": true },
  "execution": { "mode": "mcp", "target": "github", "dry_run": true },
  "policy": { "requires_confirmation": false }
}
```

Capability discovery accepts local Skill directories, MCP server configuration, CLI names, and DSH plugin manifests:

```bash
npm run dev -- discover --skills examples/skills --mcp examples/mcp.json --cli git,docker --dsh examples/dsh
```

Skill discovery reads `SKILL.md` frontmatter, CLI discovery only calls `<command> --help`, MCP discovery performs `initialize` and `tools/list`, and DSH discovery reads JSON manifests. Discovered capabilities are converted into manifests and written only when their destination does not already exist. Secrets stay in the child process environment and are not copied into manifests.

## Decision response

`route` returns:

- `decision.jev_choice`: the option Jev selected.
- `decision.candidates[].jev_probability`: the exact probability for that option from the provider response.
- `decision.candidates[].router`: availability, permission, risk, confirmation and filter explanation.
- `RouteInput.actor_permissions`: optional caller permissions; when supplied, a capability is filtered if any manifest permission is missing.
- `RouteInput.input`: optional tool arguments; when supplied, the selected manifest's JSON Schema subset is validated before returning a selection.
- `raw_jev`: the complete provider response, including the OpenRouter envelope when the compatibility adapter is used.
- `raw_jev_stages`: coarse and final provider responses when two-stage routing is active.
- `decision.candidates[].jev_stage`: `single`, `coarse`, or `final`.
- `provenance.candidate_snapshot_hash`: stable hash of the sorted candidate set.

When Jev selects a filtered candidate, the router can choose the highest-probability safe candidate, but records that fact in `fallback.reason` and keeps `jev_choice` unchanged. When confidence is below policy, the result is `no_decision` and `selected` is `null`.

## Security posture

- The routing commands select capabilities without invoking them. Explicit `gateway serve/run/magpie-run` commands forward inference requests; `agent start` launches the configured host. These are execution paths, not decision-only operations.
- Medium/high/critical capabilities require confirmation by default.
- Missing permissions, unavailable capabilities and disallowed risk levels are hard filters.
- Inline candidates (a name and description, no manifest id) keep the `risk`, `policy` and `permissions` they declare. `verification`, `availability`, `execution` and `metadata` are still decided by JevRouter, and supplying one of them is reported on stderr rather than dropped silently. An inline candidate that declares nothing stays low risk.
- API keys are read from environment variables and never written to manifests or decision files.
- Configured provider endpoints must use HTTPS. Cleartext HTTP is accepted only on loopback (localhost, 127.0.0.0/8, ::1), so keys and prompts are never sent unencrypted to remote or spoofed hosts.
- Candidate provenance is separate from Jev probability; an unverified description can be visible for review without being treated as a verified host capability.
- Decision files are append-only; rerunning a route creates a new decision ID.
- `agent setup` and `init` add `.jevrouter/` to the project `.gitignore`, because decision and plan records contain raw prompts and stay local.
- CLI routes call the provider live with cache disabled; SDK caching is opt-in (`{cache: true}`).

## Documentation

- [Architecture](docs/architecture.md) — module boundaries and the decision contract
- [Agent integration](docs/agent-integration.md) — Skill + instructions + MCP details for Codex and Claude Code
- [Cookbook](docs/cookbook/README.md) — task-oriented recipes
- [Validation notes](docs/validation/skill-cli.md) — how the Skill/CLI integration is tested

## Scope and evidence

The Jev API shape in this repository follows TypeSafe's public docs: `POST /v1/systemone` with `state`, `model`, and a `Choice` question; responses contain `choice`, `probabilities`, and `confidence`. The OpenRouter adapter follows OpenRouter's public Decisions endpoint and preserves the returned typed answers. Provider performance and accuracy claims remain provider claims; this repository does not present them as JevRouter benchmarks.

What the official docs establish, verified against the live API:

- **Jev is text-only.** Per the [TypeSafe State docs](https://docs.typesafe.ai/concepts/state): "Images, audio, and video are not supported (yet)." `state` must be a string, JSON object, or array of text values. (OpenRouter's alpha Decisions endpoint does not reject image parts, and image content does shift answers in our probes — but with near-zero confidence. Do not build on it; treat Jev as text-only.)
- **Structured state is first-class.** `RouteInput.context` (and `actor`) are sent as a JSON object — `{request, actor?, context}` — instead of being flattened into the request string; a bare request stays a plain string. Jev's primary training language is English; other languages, including CJK, work but currently score lower accuracy, so English state is the safer default.
- **Three primitives, one call.** Choice, Score, and Noul questions can be mixed in a single request — see [Jev primitives](docs/jev-primitives.md) and the SDK `evaluate()` below.

<details>
<summary id="中文介绍">中文介绍</summary>

## 中文介绍

JevRouter 是一个本地优先的 Agent 能力路由器，将模型、Subagent、Skill、MCP 工具、CLI 和 DSH 插件统一为候选集，由 Jev 做出类型安全的选择，并由 JevRouter 执行权限、风险、可用性和确认策略。核心约定：**Jev 拥有决策概率，JevRouter 拥有可用性、权限、风险与确认**。

- `route` 回答单个选择问题；`plan` 回答"第 1..N 步分别用哪个能力"，支持 serial / batch / decompose 三种模式与 beam 序列搜索等策略。
- 路由只做决策，不执行所选能力；显式 gateway 命令执行推理，agent start 启动宿主进程；中高风险能力默认需要确认；决策与计划回执 append-only 落盘，含溯源哈希。

以下为上游实验数据，并非 rrglab fork 的实测结果。在 Toolathlon 的 10 个任务中预测前 5 个有序工具调用：Jev 串行模式位置命中率 **38%**（DeepSeek V4.1 Flash 为 24%），分解+上下文策略提升至 **44%**，速度约快 **5.5 倍**、成本约低 **7 倍**。该实验衡量有序路由预测，不是端到端任务完成率；方法与逐题数据见 [issue #2](https://github.com/BillionsBobby/JevRouter/issues/2)。

快速开始（Node.js 20+）：以下命令安装上游项目，而不是 rrglab fork。验证 fork 请使用 [离线安装与测试](#start-here)。本仓库没有 npx 安装；请 clone 并构建后使用 `dist/cli.js`（例如 `git clone https://github.com/rrglab/jevrouter.git && cd jevrouter && npm ci && npm run build`，然后 `node dist/cli.js agent start --agent codex`）。

```bash
npx --yes github:BillionsBobby/JevRouter agent start --agent codex
```

命令会安全询问使用官方 Jev API 还是 OpenRouter，并隐藏输入 Key。更多示例见 [Cookbook](docs/cookbook/README.md)。

</details>

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, test commands and PR conventions.

## License

[MIT](LICENSE).

### Energy-aware compute arbitrage

`jevrouter compute energy-scout --zones DE-LU,DK1,NO4 --start 2026-01-01 --end 2026-01-02`
collects attributed Energy-Charts.info day-ahead price observations in EUR/MWh. Missing and negative spot prices are preserved. These are not delivered electricity tariffs, GPU availability or purchase authorizations.

The existing `compute arbitrage` offers accept optional `startAt` and `executionHours` inside the request deadline, and an optional `energy` object (billing: separate_metered; region; evidenceKind; meterRef; tariffRef; observedAt; validFrom; validUntil; kwhPerAttempt; fixedKwh; usdPerKwh). The separately billed facility energy is added to non-energy variable and fixed costs; never use this field for bundled API/cloud prices. Tariffs must cover the execution window and include applicable variable charges and currency conversion. The router compares expected cost per accepted job including retries, idle energy and switching. Spot data alone must not be used as a delivered tariff. Decisions remain analysis-only.
