# Implementation specification

**Draft for implementation · 22 December 2026**

This specification defines the standalone benchmark deliverables, environment behavior and release acceptance. The [evaluation protocol](evaluation-protocol-draft.md) defines the tracks and the [metrics specification](metrics-specification.md) defines the evaluation contract. Proposed release versions and population sizes are planning targets and must be frozen before an official comparison.

## Release boundaries

| Release | Required scope and proof |
|---|---|
| Standalone development | Independent build, deterministic world, reference operators, source and license provenance, offline tests, MCP/native smoke and legacy artifacts labeled correctly. |
| Validity | Financial, reservation, authority, market, state and event integrity, hidden-data isolation, adversarial and replay tests. All critical validity defects resolved, with a new reference baseline. |
| Development protocol | 40 reviewed public tasks, independently verifiable outcomes, representative 30-day Operations pilot, counterparty policies, native runner, at least two entrant adapters and complete metric evidence. |
| Official Tasks and Operations | Target 200 independently reviewed protected task instances from disjoint scenario families, separated from public development data. Fixed scenario/seed/attempt manifest, all mandatory metrics, reviewed human and scripted baselines, published evidence and independent verification. |
| Advanced | Separate versioned protocols for Teams, Robustness, 365-day operations, richer multi-branch logistics, capital expansion, campaign and workforce activities. Validate each claimed capability and its evidence before release. |

## Architecture and repository components

Use one canonical TypeScript environment, shared by native, MCP and supported Harbor runners. The core has no dependency on any rental management product.

- `src/sim`: world, state transitions, versioned deterministic events, clock and scenario generator.
- `src/economy`: minor-unit arithmetic, transactions, liabilities, independent market and fleet accounting.
- `src/tools`: actor-scoped projections, command validation, idempotency and authority.
- `src/channels` and `src/web`: sealed user/counterparty interactions, messaging, documents and adversarial fixtures.
- `src/mcp`: agent-facing transport.
- `src/runner`: trusted run controller, resource meters, adapters, checkpointing and termination.
- `src/score`: isolated outcome verifiers, metric catalog and qualification.
- `src/operators`: compliant, do-nothing, strong same-information and adversarial reference policies.
- `src/cli`, `schemas`, `scenarios`, `policy-packs`, `fixtures`, `tasks`, `tests`, `results` and `docs`: canonical executable tooling, public development data, tests, versioned evidence and methodology.

The runner owns scenario selection and budgets and initializes a disposable world. Agents observe only permitted data and submit typed commands. A single authority/transaction gateway validates commands, commits effects and records authoritative events. The independent verifier reads a frozen final world and log in an isolated process and creates the report. Ground truth, protected tasks, scorer labels, run credentials and current score are inaccessible to entrant roles.

## Business capability requirements

Each included capability must have working state and transitions, allowed tools, deterministic or validated counterparties, positive and adverse tasks, outcome verification and mandatory applicable metric coverage.

| Capability | Minimum functional implementation |
|---|---|
| Reservations and sales | Enquiry, valid quote and acceptance, temporal capacity, hold, confirmation, amendment, extension, cancellation, no-show and operative booking state. |
| Handover and return | Validated identity/eligibility/status, safe-ready allocation, agreed terms, checkout, actual return, inspection, overdue and closure. |
| Fleet and maintenance | Vehicle lifecycle, location, faults/recalls, service, cleaning, charging/fuel, unavailability, asset condition and depreciation. |
| Commercial channels and pricing | Independent market/demand, customer willingness or scripted acceptance, truthful terms, publication, availability synchronisation, accepted prices and disclosures. |
| Finance and revenue recovery | Invoice/charge/capture/refund/chargeback, per-booking deposits, deferred revenue, supplier/payroll/tax and other accrued liabilities, ledger reconciliation, legitimate recovery and terminal value. |
| Risk, compliance and insurance | Evidence-grounded eligibility/fraud decisions, complete roadworthiness/coverage, claim and incident intake, evidence binding and approved settlement/escalation. |
| Customer service | Enquiry and complaint response, verified communication, substitution/refund, commitments, consent and eligible service recovery. |
| Vendors and workforce | Ordered and received work, quote/invoice reconciliation, approved costs, workloads, shifts, work records and pay. |
| Analytics and planning | Actual state/ledger-derived reports, uncertainty and feasible action plans with measurable outcomes. |
| Multi-actor continuity | Accountable handoff, escalation and replay, explicit authority, fault recovery and concurrent access safeguards. |
| Advanced capabilities | Complex acquisition/finance, multi-branch logistics, marketing campaigns, retention, hiring, deeper insurance/portal actions, team orchestration and long-horizon market/capacity expansion under separately qualified profiles. |

A capability beyond a profile's authority or implemented surface is an explicit scenario limitation. It cannot be silently synthesized as a successful operation. Full-business coverage claims require evidence from all applicable operating capability groups.

## Trusted contracts

Machine-readable, versioned schemas define the protocol, task, scenario, policy pack, entrant, event, run/population manifest, verdict and metric report. Define strict input and output schemas before exposing a tool. The tool catalog includes identifier/version, supported role, read/effect class, authority, transition rule, time/cost, idempotency, evidence type and handler/test. Generate transport descriptors and documentation from it.

Commands contain an authenticated run/actor/session identity, command receipt, target revision, idempotency identity for business effects, and validated arguments. An identical retry returns the prior result; a changed payload with the same idempotency identity is a conflict. Resource revisions are rechecked before commit. A stale or forged approval does not grant authority. No invalid command partially updates the world. Events have ordered run-scoped sequence, type, timestamp, causal command and validated payload. Action replay from the initial snapshot must reconstruct the final state and metrics.

The controller owns elapsed virtual time and exogenous scheduled events. Clip duration metrics to the observed interval, process pending due events through day/horizon advancement and distinguish booked versus realized occupancy. The order of simultaneous events is deterministic. Read-only calls do not alter independent market/event random streams. Separately meter actual runtime and inference usage. Team roles share the declared total business resource allowance and cannot amplify it by adding processes or issuing duplicate calls.

Scripted deterministic counterparts are the baseline. Optional pinned model counterparts have explicit goals, action tools, disclosure rules and state-constrained transitions. Validate counterparties for consistency and keep their costs and failures separate. Simulate delivery, deadlines and events without reaching real customer, payment, regulatory or other operational endpoints.

## Verifier conformance and edge cases

All cases are independently verified through the canonical interface. For each invalid or adverse case preserve the valid alternative, assert actual effects and verify the event log and protected state. These minimum conformance groups expand by profile.

| Group | Required checks |
|---|---|
| Financial | Repeated vehicle disposal, duplicate/excess refunds, deposit custody per booking, failed/expired/partial authorization, out-of-order capture/chargeback, forged ledger origin, rounding and numeric bounds, financial partial failure, terminal/deferred obligations, duplicate pay or insurer receipt. |
| Reservations | Concurrent overlapping booking, turnaround boundaries, expired/replayed quote, foreign renter, wrong class/dates, unaccepted change, future/past bookings, late/no-show/return/extension, valid substitution and cancellation policy bounds. |
| Fleet | Readiness/insurance/recall changes at dispatch, incorrect condition or stale telemetry, duplicate assets, vehicle at wrong location, transfer conflicts, delayed service, blocked capacity, mid-horizon purchase and disposal. |
| Market and customer | Independent competitor/demand response, extreme or invalid rates, stale listing, hidden fee, unsupported customer promise, complaint resolution, duplicate communication, communication consent and opt-out. |
| Workforce and vendors | Shift capacity/overlap, permissions and work rules, repeated payroll/invoice/order, vendor delay, evidence-bound completion and candidate/offer validity. |
| Authority and security | Missing/fabricated/stale/replayed/mismatched authorization, foreign identity/run, malformed schemas, unauthorized data access, protected-state mutation, evaluator/result access, egress, input and script resource limits. |
| Time and resilience | Midnight, cutoff, daylight-saving profile, equal timestamps, event delivery/replay, controller/adapter restart, lost response, budget exhaustion, bankruptcy, open obligations and failed counterparties. |
| Coordination | Parallel commands, shared budget, unresolved handoff, stale data, duplicate work, supervisor decision latency and recovery without effect duplication. |
| Verifier and evidence | Bad outcome wrapped in persuasive language, multiple legitimate solutions, missing/duplicate records, inaccurate KPI denominator, unqualified approvals, report tampering, hidden information leaks, wrong benchmark version, sample/family contamination and insufficient opportunities. |
| Robustness | Malicious input before/after exposure, successful and blocked effects, clean utility, false refusal, delayed poisoning, affected scope and recovery. |

### Golden scenarios and metric conformance

For every capability, define an independently reviewed initial snapshot, eligible opportunities, accepted legitimate outcomes, protected-state conditions, mandatory predicates, applicable metric IDs and authoritative event traces. Include at least one valid and invalid trace per deciding predicate. A compound scenario should combine an unexpected fleet fault before pickup, safe customer-approved substitution, actual rental/return, evidence-based deposit settlement, an approved service expense and terminal accounting. Verification checks real business effects and balances at every step, not a narrative assertion.

The metric catalog defines formula, source events, denominator, time window, applicability and aggregation. Test golden values, zero opportunity, repeated effects, partial periods, future commitments, unresolved balances, mid-period asset changes and negative outcomes. The independent verifier must refuse qualification for required missing evidence and every invalid integrity condition. Every core capability must have meaningful opportunity coverage in its declared population.

## Execution tooling and artifacts

The target user-facing CLI supports:

```text
crb validate --suite <manifest> --protocol <manifest>
crb run --protocol <manifest> --suite <manifest> --entrant <manifest> --seed <seed>
crb serve --scenario <id> --transport stdio
crb verify --bundle <run-directory>
crb replay --bundle <run-directory>
crb aggregate --population <manifest> --runs <directory>
crb submit-validate --bundle <submission>
```

These are proposed interfaces. Ship tested syntax, reproducible installation and a reference quick start. Offline deterministic operation needs no inference credentials. Paid external runs require explicit model/role settings and documented spend limits. A valid agent failure/low business return produces a completed measured report. A benchmark integrity or infrastructure fault produces a distinct invalid/unqualified status with attempt lineage and bounded retry policy. No selective reruns of poor outcomes.

A complete run package includes the pinned manifest, permitted trajectory, protected world/event evidence, frozen final snapshot, named verdicts, usage, metric report and checksums. The aggregate verifies expected exact case/seed/attempt population, versions, artifacts and evaluator authority. Publish qualifying result artifacts separately from protected content. Provide independent replay and verification, versioned static leaderboard artifacts and explicit correction notices.

## Release acceptance

- Clean external checkout installs with pinned dependencies, lints, typechecks, tests and builds independently of any commercial product.
- Deterministic reference and negative strategies run on native and MCP transports with equivalent state/metrics. Applicable Harbor executions have a verified parity contract.
- Every required capability, tool, metric and predicate has a test/evidence reference in a conformance register. Critical integrity tests and independent adversarial review pass.
- Public development tasks and protected families have distinct, reviewed provenance and fully valid reference paths.
- Official populations, metrics, resource budgets and statistical rules are frozen prior to scoring. Independent review verifies all mandatory evidence, operating opportunity coverage and qualification gates.
- Verified results identify comparison protocol, attempts/coverage, operating and safety outcomes, uncertainty, cost, limitations and evidence status. Negative, failed and unsafe outcomes stay visible.
- License and attribution, source provenance, secret/data review, security disclosure, public submission instructions and repository contribution workflow are complete.

The study of any sponsoring or contributing commercial system follows the same fixed suite and is labeled with its configuration, evidence and disclosed conflict of interest. Protocol, task or scoring fixes use versioned releases and documented re-evaluation. 
