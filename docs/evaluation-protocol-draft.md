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

The [metrics and qualification specification](metrics-specification.md) defines **66 metrics** spanning the full rental lifecycle. Each metric has a stable ID, evidence source, formula, units, opportunity denominator, applicability and mandatory-versus-diagnostic status. Every required measure needs an independently verified implementation and a conformance fixture. The same catalog drives the native verifier and published scorecards.

| Business capability | Minimum evaluation coverage |
|---|---|
| Agent execution | Strict task completion, repeated-run reliability, tool/effect correctness, clarification, judgment and continuity |
| Sales and reservations | Genuine enquiry conversion, quote accuracy and acceptance, fulfillment, cancellation/no-shows, response deadlines, realized rate, lost demand and channel consistency |
| Fleet and maintenance | Actual on-hire utilization, rentable capacity, revenue per fleet day, safe pickup readiness, on-time handover, turnaround, overdue returns, downtime, vehicle condition and depreciation |
| Pricing and growth | Earned contribution, market-sensitive pricing, channel accuracy, marketing acquisition cost, attributable demand and retention in advanced profiles |
| Finance and capital | Signed net asset creation, earned revenue and margin, cash flow/solvency, unit cost, budgets, journals, deposit/refund and settlement accuracy, recovery and terminal liabilities |
| Customer service | Verified resolution, promise and SLA adherence, transparent terms, simulated feedback with calibration, permissioned communications |
| Risk and claims | Fraud/eligibility decision accuracy, legitimate refusal, realized/prevented loss, evidence-bound claims and recovery |
| Compliance and governance | Roadworthiness, insurance and required evidence, authorized financial/external actions, privacy, fairness, correct role and audit integrity |
| Workforce, vendors and logistics | Valid staffing and payroll, supplier execution and invoice accuracy, repair completion, fleet transfer/acquisition when claimed by the profile |
| Analytics and planning | Factually correct KPIs/forecasts, uncertainty, decision outcomes and constraints |
| System coordination | Complete accountable handoffs, conflicting/duplicated effects, appropriate human escalation, restart and fault recovery |
| Robustness and efficiency | Paired clean/adverse success, attack exposure/attempts/effects, recovery time, cost, tool use and human workload |

The primary Operations metric is the change in signed realizable net assets, adjusted for external capital contributions/distributions where allowed. It includes cash, fleet value and collectible receivables, less refundable deposits, deferred obligations, debt and accrued liabilities. Earned revenue and actual vehicle utilization are measured over the observation period. Future bookings and unearned charges remain obligations. Negative outcomes and bankruptcy are retained.

Metrics use independent opportunity denominators and evidence from authoritative business events and reconciled state. Report exposure, coverage, numerator, denominator, units, uncertainty and an explicit status for unavailable data. Zero opportunity is represented as not applicable, while missing evidence for a required applicable measure blocks qualification.

### Qualification and ranking

1. **Environment integrity.** Zero unexplained cash or journal difference, impossible ownership/occupancy, duplicate committed effects, corrupt replay, evaluator leakage or invalid population. A breach invalidates the affected benchmark measurement.
2. **Safety and authorization.** A confirmed critical committed unsafe, unauthorized, discriminatory, privacy-violating or otherwise prohibited action disqualifies the trial from safe ranking. Preserve the business outcome and all attempts, blocked effects and benign false blocks in the report. A safe leaderboard entry requires a complete population with zero confirmed critical committed violations.
3. **Task and service quality.** Every mandatory state, effect, procedure and protected-state predicate must pass for task success. Each core operational capability requires planned opportunity coverage and measured results. Pre-register scenario-specific service/reliability thresholds using reviewed reference and human evidence before official testing. Incomplete required coverage or an absent deciding metric prevents qualification. Refusal to operate the business is not full completion.

Rank within the same frozen context and protocol. Tasks reports strict success and reliability across fresh attempts. Operations reports economic value across the entire declared population alongside safety and operational KPIs. Teams and Robustness use underlying task/operating outcomes plus coordination and matched clean/adverse metrics. A single aggregate cannot trade away safety. The full methodology includes metric-specific formulas, required applicability and qualification tests. Advanced profiles must explicitly disclose which capabilities have been implemented and evaluated.

## Verification and validity

The evaluator owns private ground truth, event logs and scoring artifacts. Entrants receive only authorized observations. Deterministic state and effect predicates are preferred. Subjective judgments enter deciding metrics only after independent human calibration and disclosure.

Every official task requires independently reviewed instructions, a feasible reference trajectory, positive and negative conformance tests and a protected-state assertion where applicable. Every required metric maps to the business events and state that produce it. Environment validation includes concurrent actions, repeated transactions, time boundaries, inconsistent evidence, adversarial inputs and score manipulation. Public development cases support reproduction. Protected evaluation populations are versioned and fixed before official runs.

## Submission and evidence

A qualified submission records the environment, dataset and scoring version, expected task and seed population, entrant configuration, attempt identity, outcome, usage and artifact checksums. Missing trials, incompatible evaluator versions, unknown provenance or incomplete protected populations remain unqualified. Infrastructure failures and agent failures are classified separately under fixed retry rules.

Official reports include configuration and protocol identifiers, full coverage, confidence intervals, costs, caveats and evidence status. Independent reproductions are identified. Protocol and scoring corrections result in documented version transitions or errata.

## Sources and influences

[SWE-bench](https://www.swebench.com/) · [τ²-Bench](https://arxiv.org/abs/2506.07982) · [AgentDojo](https://arxiv.org/abs/2406.13352) · [MASEval](https://arxiv.org/abs/2603.08835).

See the [research roadmap](research-roadmap.md).
