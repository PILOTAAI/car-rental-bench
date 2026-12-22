# Car-Rental-Bench

**An open benchmark for autonomous vehicle rental operations.**

A Pylota Engineering Research initiative.

Car-Rental-Bench aims to establish a reproducible, vendor-neutral evaluation standard for AI agents and agentic systems operating vehicle rental businesses. The benchmark will measure whether an agent can complete realistic workflows, manage an evolving business, and satisfy operational and safety requirements.

## Planned evaluation tracks

- **Tasks:** stateful rental workflows with verifiable outcomes, including reservations, pricing, fleet readiness, maintenance, customer service and finance.
- **Operations:** multi-day business simulations with constrained capital, evolving demand, service deadlines and vehicle depreciation.
- **Systems:** evaluations of complete agentic configurations, including coordination, memory, approvals and recovery from failures.
- **Robustness:** adversarial inputs, changing conditions, repeated trials and operational faults.

## Research principles

- Open, versioned environments, task schemas and verifiers.
- Independent reproduction and vendor-neutral submission rules.
- Realistic scenarios reviewed with rental operators.
- Safety and business outcomes reported independently, with reliability, uncertainty and cost.
- Public development tasks and protected evaluation sets.
- Explicit disclosure of limitations, harnesses, budgets and conflicts of interest.

## Status

The research repository is being established. A standalone simulator, reference operators, evaluation protocol and validation suite are planned for the initial release. Official AI-agent performance results will be published when the evaluation protocol and environment have been validated.

## Research documents

- [Research roadmap](docs/research-roadmap.md)
- [Proposed evaluation protocol](docs/evaluation-protocol-draft.md)

## Related research

- [Microsoft STATE-Bench](https://github.com/microsoft/STATE-Bench)
- [Vending-Bench 3](https://andonlabs.com/evals/vending-bench-3)
- [Prosus Vending Bench](https://github.com/ProsusAI/vending-bench)
- [Agentic Benchmark Checklist](https://arxiv.org/abs/2507.02825)

The project welcomes participation from researchers, rental operators and agent-system developers as its contribution process is established.
