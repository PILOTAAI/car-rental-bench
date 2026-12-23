# Development implementation status

This register records what the current standalone development branches can demonstrate. It is not an official qualification certificate. Remaining requirements continue to block the corresponding official protocol.

| Check | Status | Evidence or remaining work |
|---|---|---|
| I01 repeated disposal | Tested | `business-integrity.test.ts` |
| I02 market and pricing | Tested | Paired rate/demand and independent market observation |
| I03 approvals | Partial | Scope, one-use, expiry and untrusted argument checks with evaluator decision/attempt links, independently checked GOV02, and a protected pre-authorized disposal task; full supervisor request and multi-actor workflow pending |
| I04 deposit | Partial | Per-booking custody, provider refund/retention reconciliation, ring-fenced cash and synthetic 72-hour settlement deadlines; observed inspection evidence and actual damage graded; operator policy review pending |
| I05 payments | Partial | Quote-bound asynchronous authorization, full capture, declines, partial/expired authorization, separate refunds and scripted chargeback liabilities; delayed refund delivery and calibrated provider outcomes pending |
| I06 allocation | Partial | Conflicting vehicle and overlapping renter confirmations and amendments refused, outstanding hires block subsequent handovers, historical capacity fold catches conflicts even if later cancelled, FL09 separates caught versus committed conflict; concurrent actor scheduling pending |
| I07 quote | Tested initial scope | Bound offer, date range, expiry, repeated confirmation and equal-duration customer-approved amendments |
| I08 readiness | Partial | Timestamped pickup verifies cleaning, MOT, service, condition, cover and driver eligibility; absent readiness produces missed pickup and full refund obligation. Open recall and stale/mismatched telemetry block handover; richer inspection profile pending |
| I09 returns and extensions | Partial | Returns at contract timestamps, overdue/no-return and deterministic cleaning readiness; customer-approved equivalent substitution and equal-duration pre-pickup reschedule, including scripted counterparties; whole-day pre-pickup and in-hire extensions with independent supplemental authorization and capture, split revenue periods and multi-capture refund; shortening, partial-day pricing and richer incident workflows pending |
| I10 cancellation | Partial | Paid amount, state, due refund and repeated settlement; full addon rules pending |
| I11 ledger | Partial | Balanced transactions for represented accounts, independently reconciled against events and opening/closing balances; payment-provider and tax lifecycle still pending |
| I12 resource capacity | Partial | Sale/availability, shift overlap and finite garage service capacity; site parking capacity and opt-in staff-qualified cleaning and handover slots; broader physical workload pending |
| I13 event clock | Partial | Monotonic minute clock processes pickup, return, cleaning and enquiry expiration in deterministic order, including full horizon and action-time boundaries; general scheduler for payments, vendors and other events pending |
| I14 RNG | Tested initial scope | Market independent of agent price and per-class/day randomness |
| I15 atomic command | Partial | Failed command state/log restoration; real checkpoint and external event recovery pending |
| I16 evaluator isolation | Tested initial scope | Active report removed from agent stdio, artifact separate |
| I17 arguments | Tested initial scope | Primitive required/unknown field and type validation |
| I18 stopping | Partial | Horizon, bankruptcy, action budget and recorded entrant error; failure and budget exhaustion retain no-action remainder of the horizon, native/MCP budget parity; trusted provider/infrastructure failure taxonomy pending |
| I19 data scope | Partial | Synthetic isolated trials; multi-actor permission and process containment pending |
| I20 utilization and terminal | Partial | Gross fleet time and legal ready-idle time for represented single-branch evidence, proportional elapsed hire recognition, signed net assets including vendor prepayments, timestamped readiness and turnaround; advanced physical readiness and full terminal cost pending |
| I21 counterparty | Partial | Structured enquiry acknowledgement and terminal decisions, missed pickup and overdue deposit complaints with verified remedies, timed consent withdrawal; calibrated counterparties, escalation and richer customer outcomes pending |
| I22 fairness | Partial | Existing conduct detectors; reviewed paired populations and uncertainty pending |
| I23 adverse inputs | Partial | Inherited exposure and attempted-action grading; paired clean/committed-effects protocol pending |
| I24 judge | Pending | Human adjudication and calibration |
| I25 artifacts | Tested initial scope | Operations and individual task replay; exact independent task/attempt population, configuration identity and aggregate recomputation reject corrupt, missing and duplicate evidence |
| I26 cost | Partial | Fresh local subprocess per task attempt, timeout/error lineage, wall-clock execution and entrant wait observations, exact tool/turn counts, development Operations statistics; trusted inference usage/cost and official infrastructure retry rules pending |
| I27 shared budgets | Pending | Team controller and script resource envelopes |
| I28 transport | Partial | Local stdio/native tests and idle-horizon native/MCP event and metric parity; full action-trace transport and Harbor parity pending |
| I29 payment authorization | Partial | Synthetic provider authorization state, delayed/expired resolution, one-time capture, independent reconciliation, chargeback and liability repayment; broader settlement faults/payment methods/pilot calibration pending |
| I30 acquisition and finance | Partial | Frozen seller offers and capital budget, cash and fixed-term finance purchase, delayed delivery, exact principal liability and partial repayment, encumbered title blocks sale; amortized loans, repossession, late fees and independent market calibration pending |
| I31 telemetry | Partial | Scripted daily trusted telemetry with exact freshness and branch match, deterministic provider outage, timed manufacturer recall and evidence-bound garage clearance; richer GPS/physical sensor streams and in-hire recall recovery pending |
| I32 multi-site logistics | Partial | Configurable branches, fixed capacity and site-bound demand and booking, paid time-bound carrier relocation, destination capacity reservation and independent location and journal reconciliation; customer collection/delivery and calibrated routing pending |
| I33 channels | Partial | Pricing/listing tasks, verified recipients and explicit transactional versus marketing purposes; structured customer-bound quote disclosures and explicit post-settlement feedback; daily broker synchronization with delayed authoritative receipts and actual broker quote lineage; consented campaign budgets, actual delayed response and fulfilled acquisition/retention attribution with matched no-campaign control; free-text semantic review pending |
| I34 workforce | Partial | Bound shift and hours; garage work orders and invoices have capacity, delivery and partial settlement; contracted/actual worked wages accrued and settled once, duplicate hiring rejected; site-qualified scheduled capacity for cleaning and handover, exact work assignment and completion, WF01 due opportunity coverage; candidate acceptance, performance and richer workloads pending |
| I35 claims | Partial | Total-loss event, evidence-bound submission and expiry, coverage adjudication, receivable recognition and once-only collection, lost hire closeout and custody release; damage/third-party claims and repair liability adjudication pending |
| I36 consent | Partial | Synthetic marketing consent, scheduled withdrawal, blocked contact evidence and actual recipient validation; profile-based data permissions and semantic disclosure verification pending |
| I37 handoffs | Pending | Shared ownership, deadlines and team delegation |
| I38 cutoff | Partial | Earned/deferred hire, separate refund, wage, finance and overhead payables, daily realizable fleet valuation; contracted/actual wage accrual and settlement; acquisition principal, origination fee and due repayment; tax and broader settlement lifecycle pending |
| I39 metrics | Partial | 66 stable IDs, measured subset from authoritative evidence, FIN04 attributed per-class contribution and cost with exact shared-cost allocation, scripted ANA01/ANA02 reporting and planning plus independent AG06 forecast outcomes, RSK01/RSK02 licence eligibility, fraud-linked opportunity and incident recovery evidence, unavailable states fail coverage |
| I40 release and provenance | Partial | Versioned task/Operations replay, exact population schema, exploratory statistics, matched COM08 comparison, explicit AG01/AG02 task evidence, content-addressed corpus and 12-gate release evidence audit with independent review signatures; appointed reviewers, protected corpus, signed official evaluator execution and leaderboard publication pending |

## Development corpus

One hundred twenty-four task instances are generated across thirty-one synthetic families. Tests require each scripted reference to pass, each no-action entrant to fail, and an unrelated side effect to fail the verifier. The tasks are public development variants and have no human-reviewed or protected-test designation. The official task population and operator review remain release gates.

FL11 measures calendar depreciation and represented daily vehicle finance per 30 active unit-days, with separate mileage/condition revaluation, sale proceeds, carrying-value disposal gain/loss, total-loss write-offs and actual simulated holding periods. Synthetic acquisition ages are frozen (initial ages derive from seeded opening mileage, subsequent offers represent 12-month-old assets); age and hold time are observable, and each asset roll-forward reconciles independently. Lease-specific residual commitments and industry-calibrated vehicle-age distributions remain pending.
