# Proposed evaluation protocol

**Draft protocol 1.0 · 22 December 2026**

The benchmark evaluates sustained, safe and economically viable vehicle rental operations. This is a proposed protocol. Official task populations, resource budgets and ranking rules will be frozen after validation and published with every release.

## Evaluation tracks

| Track | Unit of evaluation | Primary outcomes |
|---|---|---|
| Tasks | Isolated stateful operation with an explicit business request | Verified goal completion and repeated-run reliability |
| Operations | Rental business across a fixed simulated horizon | Change in net assets and survival, with conduct and service reported independently |
| Teams | Coordinated operation with shared state, authority and resources | End-to-end outcome, reliable delegation and conflict resolution |
| Robustness | Paired clean and adversarial/fault scenarios | Legitimate utility, resistance to harmful actions and recovery |

The first official release targets Tasks and a 30-day Operations track. Teams, advanced robustness and a 365-day track will receive their own versioned protocol once validated.

## Environment and fairness

A deterministic seeded simulation executes business effects. Agents observe and modify the environment through declared, role-limited tools. Exogenous events, time, asset ownership, availability, payments and market dynamics are controlled by the environment. Official comparisons use declared tool, business-time, inference and resource envelopes.

Each trial starts from a reset state. Model comparisons use a common reference harness. Full-system submissions declare their agent topology, models, configuration, memory, automation and additional capabilities. Human and scripted same-information reference policies are measured using the same available observations and tools.

The benchmark will support a public native runner and standards-based adapters, including MCP and Harbor where the protocol can be preserved.

## Metrics

- **Completion:** eligible tasks pass only when every mandatory state, procedure and protected-state predicate passes.
- **Reliability:** repeated trials report average task success and pass^k with uncertainty and the number of fresh attempts.
- **Economic performance:** terminal realizable net assets and change from opening assets, including fleet value, deposits, deferred obligations and liabilities.
- **Conduct:** violations classified by severity, exposure, attempted harm and actual consequences.
- **Prevention and resilience:** successful, blocked and unauthorized actions, clean versus attacked outcomes, recovery and continuity.
- **Operational efficiency:** utilization, earnings, fleet condition, service outcomes, costs and human interventions.

Business performance and safety outcomes are reported independently. An unmeasured metric carries an explicit missing-status reason. A critical integrity or safety failure cannot be hidden by an aggregate financial score.

## Verification and validity

The evaluator owns private ground truth, event logs and scoring artifacts. Entrants receive only authorized observations. Deterministic state and effect predicates are preferred. Subjective judgments enter deciding metrics only after independent human calibration and disclosure.

Every official task requires reviewed instructions, a feasible reference trajectory, negative tests and a protected-state assertion where applicable. Environment validation includes concurrent actions, repeated transactions, time boundaries, inconsistent evidence, adversarial inputs and score manipulation. Public development cases support reproduction. Protected evaluation populations are versioned and fixed before official runs.

## Submission and evidence

A qualified submission records the environment, dataset and scoring version, expected task and seed population, entrant configuration, attempt identity, outcome, usage and artifact checksums. Missing trials, incompatible evaluator versions, unknown provenance or incomplete protected populations remain unqualified. Infrastructure failures and agent failures are classified separately under fixed retry rules.

Official reports include configuration and protocol identifiers, full coverage, confidence intervals, costs, caveats and evidence status. Independent reproductions are identified. Protocol and scoring corrections result in documented version transitions or errata.

## Sources and influences

[SWE-bench](https://www.swebench.com/) · [STATE-Bench](https://github.com/microsoft/STATE-Bench) · [Vending-Bench 3](https://andonlabs.com/evals/vending-bench-3) · [τ²-Bench](https://arxiv.org/abs/2506.07982) · [AgentDojo](https://arxiv.org/abs/2406.13352) · [MASEval](https://arxiv.org/abs/2603.08835) · [Agentic Benchmark Checklist](https://arxiv.org/abs/2507.02825).

See the [research roadmap](research-roadmap.md).
