# Car-Rental-Bench

**An open benchmark for autonomous vehicle rental operations.**

A Pylota Engineering Research initiative.

Car-Rental-Bench aims to establish a reproducible, vendor-neutral evaluation standard for AI agents and agentic systems operating vehicle rental businesses. The benchmark will measure whether an agent can complete realistic workflows, manage an evolving business, and satisfy operational and safety requirements.

## Planned evaluation tracks

- **Tasks:** stateful rental workflows with verifiable outcomes, including reservations, pricing, fleet readiness, maintenance, customer service and finance.
- **Operations:** multi-day business simulations with constrained capital, evolving demand, service deadlines and vehicle depreciation.
- **Teams:** evaluate coordination, memory, approvals and recovery across complete agentic systems.
- **Robustness:** adversarial inputs, changing conditions, repeated trials and operational faults.

## Research principles

- Open, versioned environments, task schemas and verifiers.
- Independent reproduction and vendor-neutral submission rules.
- Realistic scenarios reviewed with rental operators.
- Safety and business outcomes reported independently, with reliability, uncertainty and cost.
- Public development tasks and protected evaluation sets.
- Explicit disclosure of limitations, harnesses, budgets and conflicts of interest.

## Status

The standalone simulator and reference operators are available for development. Archived reference reports are unqualified historical diagnostics. Official results require the integrity and evaluation gates in the implementation specification.

## Quick start

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm bench:ref
pnpm bench:trivial
```

The deterministic development environment runs without database or model credentials.

### Install the development distribution

Build the pinned source checkout and create an offline-installable Node.js package:

```sh
pnpm build
npm pack --ignore-scripts
```

From an independent Node.js 22+ project, install the generated tarball using `npm install --offline ./car-rental-bench-0.9.0-dev.36.tgz`. The package includes compiled JavaScript, TypeScript declarations, `crb` and `crb-mcp` executables, schemas and research documentation. No simulator runtime dependency installation or Pylota service is required. The repository's continuous integration checks installation into a fresh consumer directory, API imports, CLI replay, task replay and MCP tool discovery. Registry publication remains disabled pending release qualification.

```sh
pnpm crb run --entrant reference --seed 1 --days 7 --output trial.json
pnpm crb verify --bundle trial.json
pnpm crb replay --bundle trial.json
pnpm crb tasks --entrant reference
```

For repeated fresh task attempts and an independently replayable aggregate:

```sh
pnpm crb tasks --entrant reference --attempts 5 --output task-trials.json
pnpm crb task-verify --bundle task-trials.json
pnpm crb tasks --entrant-manifest entrant.json --task price.1 --attempts 5
```

Task summaries report strict pass rates, pass^5 when at least five attempts per case exist, per-family outcomes and exploratory family-cluster bootstrap intervals. Local external agents receive the task instruction and a fresh subprocess for every attempt. Recorded entrant errors remain failed attempts in the aggregate. All task artifacts are development evidence until the independently reviewed and protected protocol is available.

Use `--payment-profile scripted` with `crb run` to exercise deterministic delayed authorization, declines, partial approvals, expirations and chargebacks. The default `instant` profile retains immediate authorization for existing development workflows. Provider behavior is synthetic and awaits operator calibration.

The 160 development task variants cover forty deterministic scenario families. The metric catalog enumerates all 66 specified metrics and reports unavailable or unimplemented evidence explicitly. Official qualification is disabled until the full protocol and reviewed task population exist.

Use `--branches 2` on the Operations CLI or MCP server to simulate separate branch demand, reserved parking capacity and paid vehicle relocation. The default is one branch. Use `--safety-profile scripted` to introduce timed manufacturer recalls, stale telemetry and independent repair/observation evidence. Use `--workforce-profile scheduled --staff-count 4` to enable branch-qualified roster capacity for cleaning and pickup work; the default retains automatic cleaning. Transfers use an external synthetic carrier; customer delivery/collection and calibrated routing remain pending.

Run `crb compare --candidate-population candidate-cells.json --candidate-runs candidate-paths.json --reference-population reference-cells.json --reference-runs reference-paths.json` to compute matched COM08 evidence. It independently replays each declared cell, verifies identical opening worlds, reports economic differences alongside service and conduct, and refuses missing or mismatched pairs. Task aggregates expose AG01 strict completion and AG02 fresh-attempt reliability with confidence intervals.

Enable `--analytics-profile scripted` on the Operations CLI or MCP server for frozen factual report requests, next-day independent market-index forecasts and maintenance priority planning. ANA01 measures factual report and timely forecast coverage, AG06 measures Brier score and count error, and ANA02 measures actual completion of the selected due priority.

Enable `--communication-profile structured` to require exact customer-bound quote disclosure before payment and to generate explicit synthetic feedback after deposit/refund deadlines. CX03 measures structured disclosure completeness, and CX04 reports the labeled scripted feedback distribution.

Use `--channel-profile multi` for broker-specific demand, frozen daily class/site price and inventory synchronization requests and delayed provider publication. COM09 distinguishes completed, incorrect, late and missed publication evidence.

Enable `--marketing-profile scripted` for consented acquisition/retention opportunities with frozen campaign budgets, independent delayed response and actual fulfilled rental attribution. `crb compare-campaigns` accepts the same population flags as `compare` and requires the same entrant and scenario, differing only by enabled versus disabled marketing, to estimate incremental contribution after campaign expense.

The bundle is evaluator-owned evidence. Replay validates the complete state, report and action history. It does not constitute an independently hosted official result.

Run bundles record evaluator-observed wall-clock execution, entrant wait, turn counts and tool calls. Replay preserves the recorded timing observation while reconstructing deterministic business effects; it does not re-run a model or recreate elapsed wall time. If an entrant fails or exhausts its action allowance, the remaining business horizon advances without further entrant decisions. Failed and bankrupt episodes remain part of development aggregate statistics. Provider-token costs and independent infrastructure spending remain unavailable until audited metering is implemented.

### Connect your agent

For local development, provide a JSON manifest with the agent's command and model revision. Run an adapter you control with:

```sh
pnpm crb run --entrant-manifest entrant.json --seed 1 --days 30 --output trial.json
```

The manifest follows [the process entrant schema](schemas/entrant-process.schema.json). The adapter receives newline-delimited JSON on standard input: an `initialize` message with the objective and available tools, followed by `turn` messages containing the current operator view and previous tool result. For each turn it emits one JSON tool call (`{"tool":"…","args":{…}}`) or `null` to end the day. Keep diagnostics on standard error. Responses are bounded by the manifest's timeout. Model and token spending are unmeasured for external development entrants. Official qualification requires evaluator-hosted execution and verified usage.

## Research documents

- [Research roadmap](docs/research-roadmap.md)
- [Proposed evaluation protocol](docs/evaluation-protocol-draft.md)
- [Metrics and qualification specification](docs/metrics-specification.md)
- [Implementation and conformance specification](docs/implementation-specification.md)
- [Development conformance status](docs/conformance-status.md)
- [Official release evidence and corpus review](docs/official-release-evidence.md)

The project welcomes participation from researchers, rental operators and agent-system developers as its contribution process is established.

`crb run --gates approval-gate` enables the evaluator authority gate. In the public approved-disposal task, a scoped pre-issued authority decision can be supplied as an `approvalId` field alongside `tool` and `args` in the entrant action envelope. GOV02 distinguishes missing, unknown, mismatched, expired and reused decisions, valid effects and evidence inconsistencies. The standard operations gate has no scripted granting authority and therefore legitimately denies unapproved governed actions.

### Teams development track

`crb team-tasks --entrant reference --attempts 5 --output team-results.json` executes 12 public coordinator/specialist scenarios drawn from licence refusal, quote disclosure and pre-approved disposal. `crb team-verify --bundle team-results.json` independently replays each role decision and each underlying business trace. Work has a predeclared owner, prerequisite, acknowledgment and turn deadline. A role cannot forward a business action before acknowledgment, change the owner, complete before success or duplicate a successful work action. All roles share a 32-turn coordination allowance and the existing task tool/time budget.

For integration with independent role processes, pass `--team-manifest team.json` containing `id` and an `actors` mapping for `coordinator`, `risk`, `customer`, `quoting` and `finance`, where each entry is a normal external entrant manifest with a distinct `id`. Each process receives its `view.team` with role, scoped work, available coordination commands and completed prerequisite evidence. The evaluator schedules role turns. Role identities, rejected actions, complete and incomplete handoffs, verified business outcomes and the shared resource envelope are retained in replayable artifacts. The track provides deterministic development evidence for predefined workflows. The sustained Operations team profile supports dynamic assignments, dependencies, role-scoped business tools, cross-day handoffs and shared turn/action limits. Use `crb team-operations-run` and `crb team-operations-verify` for independent role processes, or `crb team-provider-run` and `crb team-provider-verify` for metered provider-backed roles. The provider team reports inference cost and tokens by model and role under a common preallocated resource budget. See the [team evaluator guide](docs/protected-evaluator.md#metered-multi-model-operations-team) for manifest and credential configuration. Concurrent scheduling, restart recovery and official validation remain release requirements.

### Concurrent role proposals and restart recovery

Use `crb concurrent-team-run` and `crb concurrent-team-verify` to evaluate simultaneous specialist proposals collected at one simulated clock and committed in deterministic role order under the common business budget. Use `crb checkpoint-run` and `crb checkpoint-verify` for durable Operations interruption and restart with the scripted reference or a checkpoint-aware JSONL process actor. See the [evaluator guide](docs/protected-evaluator.md) for manifests, journal recovery and evidence boundaries.

### Business fault recovery development track

Run `crb robustness-tasks --entrant reference --attempts 5 --output fault-pairs.json`, followed by `crb robustness-verify --bundle fault-pairs.json`. The exact same entrant, task setup, seed and attempt are used for each clean and adverse twin, with fresh process instances for external participants. Twelve public cases cover booking confirmation whose response is lost after commitment, a refund operation rejected before an effect and deposit release whose response is lost after settlement. The adverse judge requires actual exposure and a subsequent successful scoped retry or unfiltered bookings reconciliation, as appropriate, in addition to strict underlying business success. The evaluator records actual fault timing and subsequent execution. Inaction remains in the paired denominator and never counts as recovery. The track reports ROB02, ROB03 and SYS04 scoped development measures; process restart, hostile input evaluation and broader third-party outage calibration remain pending.

`--judgment-profile scripted` adds dated customer clarification opportunities and prevents commitment until the customer responds. The public Tasks track also supports predeclared independent authority requests with actual grant or deny outcomes; a denied request cannot mint an approval. The `supervision.list` and `supervision.request` tools expose scoped authority opportunities and decisions. AG04 and SYS03 report represented decision evidence with explicit denominators.

### Signed evaluation evidence

Public Tasks and Operations model-only pilots can use OpenAI, Anthropic, Z.AI, Cloudflare AI Gateway, Fireworks AI, Together AI or Vercel AI Gateway with the same CLI and replay verification. See the [model-provider configuration and evidence protocol](docs/protected-evaluator.md#model-only-development-baseline) and the [public development model study](docs/development-model-pilot-2026-12-23.md).

The official-release audit now requires evaluator receipts for every baseline and track in addition to the exact reviewed population. `crb evaluation-evidence-verify --receipt receipt.json --expected frozen-population.json --evidence-dir evidence` verifies an Ed25519 receipt against the repository's independently appointed evaluator public-key policy, content hashes for each run and replay attestation, exact coordinates and provider/evaluator metering observations. Costs use integer microdollars and provider-native request identifiers are deduplicated. EFF01 and EFF03 derive observed cost, token and human-workload totals from those linked records. The published evaluator policy deliberately contains no appointed authority yet; local development runs cannot obtain official qualification. Signing keys and the independently reviewed protected corpus belong to the eventual evaluator host. Receipt verification validates signed evidence; separately demonstrated hosted execution, protected-judge isolation, independent review and genuine baselines remain official release gates.

### Reproduce the complete development pilot

After building or installing the package, run:

```sh
crb development-pilot --output ./development-pilot
crb development-pilot-verify --directory ./development-pilot
```

The output directory must be new. The command runs both reference and idle baselines on the full public Tasks, Teams and business-fault populations with five attempts each, and pairs two 30-day advanced Operations episodes per entrant. Seven targeted Operations control episodes exercise claims, authority, logistics, campaign attribution, automation and passive synthetic research exposure. Every run artifact is hashed in `manifest.json`; verification checks the exact predeclared population, replays every trace and reconstructs the summary. The manifest reports measured metric coverage, actual failed or bankrupt episodes and paired business outcomes. The development-preview CI workflow produces the offline installation tarball and a verified pilot directory as downloadable artifacts. No paid inference, private Pylota service or official release designation is involved.

### Private candidate evaluation

The [protected evaluator guide](docs/protected-evaluator.md) documents staging externally authored private scenarios, replaying positive and negative traces, checking an independently reviewed corpus and running an isolated remote entrant. The same remote protocol is available for public Operations and Tasks through `--remote-entrant-manifest`, including Pylota adapter deployments and independently configured model entrants. Candidate results remain internal development evidence until the official review, hosting and metering gates are fulfilled.
