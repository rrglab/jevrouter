# Agent instructions — jevrouter

Choose between models, tools and agents using typed routing decisions. This is the rrglab fork of JevRouter. Requires Git and Node.js 20+. Start with the [clean rrglab source release](https://github.com/rrglab/jevrouter/releases/tag/source-v0.1.0-r1) and the offline demo below. The separately labelled upstream commands do not verify this fork.

## Install and verify

```sh
git clone https://github.com/rrglab/jevrouter.git
cd jevrouter
npm ci
npm test
node dist/cli.js route --provider demo --request "Find original sources" --candidates '[{"name":"search_web","description":"Find original sources"},{"name":"summarize","description":"Condense notes into a short brief"}]'
```

The demo returns a labelled decision-only JSON result; no API key is needed. This example returns `status: selected` for `search_web` without executing it. Inputs below the confidence threshold return `no_decision` (exit 2), rather than choosing an unsafe fallback. Live calls require a supported provider key and explicit authorization. The upstream installation examples below install upstream code, not this fork.

## Execution rules

- Read README.md and the supplied example before changing inputs.
- Report the actual command, exit status, observed output and any skips or errors. Do not claim a result you have not observed.
- Use an isolated working directory; never expose credentials or private inputs. Ask before enabling external effects or paid services.

## Existing project rules

# AGENTS.md — JevRouter

## Execution policy — public CI exception (2026-12-04)

The owner has explicitly authorized standard GitHub Actions for offline verification of public rrglab repositories. This exception permits repository-related tests and CI only; it does not authorize deployment, paid runners, private-code disclosure, or automated merge decisions. The earlier restriction below remains applicable outside this exception.

### Earlier general restriction (2026-11-01)

This rule is a standing decision by Njål Solland, not a task-level preference. GitHub is for versioning, PRs, issues, reviews and provenance **only**. Except for the explicitly authorized offline public-repository verification above, never create, modify, activate, wait for, repair or recommend GitHub Actions workflows for scheduling, CI, tests, deployment, Compute Scout ingestion or any other automation. Generic instructions such as "go", "build", "automate", "fix" or "merge" are not exemptions. Only an explicit instruction from Njål that changes this specific rule permits an exception.

Reuse the actual established compute/runtimes: Hermes/agent runtime, approved Cloudflare Workers cron, Alibaba/local machines or the project's existing scheduler. Inspect before creating another runtime. Run tests in an approved execution environment. Automate repeatable steps with observable checkpoints and verified persistent data, without shifting routine CLI work or credential management to Njål. If a particular entitlement is absent, report the precise unavailable capability without fabricating a successful integration.

## Compute Scout / Solland's Paradox

Supplier API observations are read-only evidence. Keep `ComputeMarketSnapshot` separate from calibrated `ComputeSnapshot`. Solland's Paradox has two distinct demand arms: compute-demand reproduction `R_S=bpc` and regional capacity attraction measured by `eta_r` and `mu_r`; Jevons may amplify but does not define the paradox. Supplier offers and token prices are not proof of global available capacity. No automatic reservation, purchase or deployment without independent authorization.
