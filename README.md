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

```sh
pnpm crb run --entrant reference --seed 1 --days 7 --output trial.json
pnpm crb verify --bundle trial.json
pnpm crb replay --bundle trial.json
pnpm crb tasks --entrant reference
```

The 40 development task variants cover ten deterministic scenario families. The metric catalog enumerates all 66 specified metrics and reports unavailable or unimplemented evidence explicitly. Official qualification is disabled until the full protocol and reviewed task population exist.

The bundle is evaluator-owned evidence. Replay validates the complete state, report and action history. It does not constitute an independently hosted official result.

## Research documents

- [Research roadmap](docs/research-roadmap.md)
- [Proposed evaluation protocol](docs/evaluation-protocol-draft.md)
- [Metrics and qualification specification](docs/metrics-specification.md)
- [Implementation and conformance specification](docs/implementation-specification.md)
- [Development conformance status](docs/conformance-status.md)

The project welcomes participation from researchers, rental operators and agent-system developers as its contribution process is established.
