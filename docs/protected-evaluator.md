# Protected evaluator authoring and execution

This contract supports internal case pilots and subsequent independently reviewed protected evaluation. Private scenarios, verifier definitions, source lineage and positive and negative traces live outside the public code repository. The evaluator reads those artifacts by SHA-256. The entrant receives only the task instruction, permitted tool descriptors, remaining action and simulated-time budget, and the preceding tool result. Each case and attempt has a fresh remote session.

## Authoring and review

The evaluator accepts declarative private cases with a seeded scenario, contiguous setup days, bounded simulated advances, validated setup tools, synthetic counterparty enquiries and scoped trusted authority opportunities. A verifier declares required state, collection counts, event evidence, causal ordering, unaffected state paths and non-overlapping effect authorization. Every write must match a bound effect rule and maximum successful call count. Unsupported or out-of-scope actions consume the attempt and are independently recorded. The evaluator verifies positive traces, negative traces and inaction against the same judge before staging an artifact. Duplicate semantic definitions that differ only by case ID, seed or instruction are rejected.

The following commands run from the evaluator environment using its private evidence directory:

```sh
crb private-case-stage --input private-case.json --evidence-dir /private/evidence --output descriptor.json
crb private-corpus-check --manifest /private/manifest.json --evidence-dir /private/evidence
crb private-reviewed-check --manifest /private/manifest.json --evidence-dir /private/evidence
```

The staging input contains `scenario`, `verifier`, `domain`, `sourceGroupFile`, `provenance`, `positive`, `negative` and `metricIds`. It writes content-addressed private files and a descriptor with an empty reviewer roster. The `private-reviewed-check` path requires the repository-pinned independent reviewer keys, at least 200 protected and 40 separately reviewed development scenarios, all eleven protected domains and valid content, provenance and independent signatures. Pylota internal authoring is eligible for development pilots only until the independent review is completed.

## Entrant execution

A remote entrant provides a configured HTTPS `/turn` endpoint. A request body carries `protocol: "crb-entrant-http-1"`, `sessionId`, a monotonic `turn` number, and the observed `view`. The response is JSON containing exactly `sessionId`, `turn` and `action` (a normal tool/action envelope or `null`). The evaluator validates response size, session and turn binding, uses bounded timeouts, and never executes entrant code inside the evaluator process. A new session is created for each attempt. Optional transport authorization is read from a service-configured environment variable, with no token in the endpoint URL or result manifest. The evaluator records its own timing observations and replays every underlying trace, while vendor-native inference costs require authenticated provider observation on the evaluator side.

```sh
crb private-candidate-run --manifest /private/manifest.json --evidence-dir /private/evidence \
  --remote-entrant-manifest /private/entrant.json --remote-auth-env CRB_ENTRANT_TOKEN \
  --attempts 5 --output /private/results/pylota-pilot.json
crb private-candidate-verify --manifest /private/manifest.json --evidence-dir /private/evidence \
  --bundle /private/results/pylota-pilot.json
```

The remote entrant manifest contains `id`, `modelRevision`, `endpoint` and `timeoutMs`. Protected attempts and result bundles stay in the private store. Privileged author-reference and idle controls are available through `private-author-baseline`. A `private-reviewed-run` requires the reviewed corpus and uses exactly five attempts per task. It still requires separately authenticated usage, receipts, host attestation and release evaluation.

## Evaluator container

The pinned public-code Dockerfile is `deploy/protected-evaluator.Dockerfile`. Its CI build includes no private scenarios, entrant credentials or signer keys. The runtime image includes compiled evaluator code and public schemas, runs as a non-root user and has no runtime npm dependencies. CI runs an offline control with networking disabled and a read-only root filesystem. For hosted runs, provision a dedicated evaluator worker, mount the corpus and manifest read-only and the private evidence output volume read-write, supply only the remote entrant's service credential, and configure host egress to the approved entrant endpoints. Never mount the evaluator corpus into the entrant. Keep signed result material and private evaluator keys in the evaluator-controlled infrastructure. The deployed host's isolation, audit and metering must be independently demonstrated before official qualification.

## Pylota integration requirements

Pylota's existing real coordinator/specialist evaluation seam accesses operator tenants and live tool dispatch. It cannot be treated as a simulator baseline simply by passing benchmark instructions to it. A Pylota benchmark adapter must register simulator-backed equivalents of the coordinator and specialist business tools, preserve the actual routing, prompts, approval decisions and provider session behavior, and isolate every attempt from production tenants, payment providers and communications. The remote entrant interface preserves that separation: the Pylota integration receives observed synthetic state and proposes an approved benchmark action. An independent metering path records actual provider requests, model revisions, roles, tokens and cost. A prompt-only reproduction or a scripted authoring reference remains a different entrant. Until the simulator-backed Pylota deployment is available, internal author-trace results validate the harness and corpus but provide no evidence of Pylota performance.

### Native agent harness callback bridge

The published `createAgentBridge` adapter accepts a real asynchronous agent driver with an evaluator-scoped `callTool` callback. The driver can keep its normal model, routing, specialist coordination, memory and approval logic. Concurrent tool requests are queued in arrival order, with a maximum of 32 pending calls, and each action is executed by the existing authoritative evaluator dispatcher. The callback receives the actual tool result, including failed operations. The native operations view retains the last manual tool receipt across day changes and weekly decision pauses; tasks provide their existing structured tool result. The driver must not dispatch directly to the production business service. `endDay()` yields to the simulated clock and is available only to operations drivers.

For a hosted agent system, `RemoteAgentSessions` is the entrant-side handler for the existing `crb-entrant-http-1` request envelope. Bind its `handle` method to the authenticated `/turn` route of the entrant's HTTPS service, with a request-body limit consistent with the evaluator transport. Configure finite session capacity, idle expiration, turn timeout and a driver factory which creates fresh runtime state per session. The manager enforces sequential session turns, rejects unexpected private fields, forwards only the observed view and cleans up abandoned drivers via an abort signal. Call `closeAll()` when the service terminates. The evaluator and its private corpus remain in its separate process or host.

Pylota integration uses this boundary to inject the simulator callback into the actual coordinator and specialist tool executor after the model-independent harness exposes that binding. Provider sessions, specialist identity and routing must come from the shipping Pylota runtime. No live operator database, real payment service or customer communication channel may be mounted in a benchmark entrant. The included callback controls verify the bridge using synthetic business calls; an actual Pylota driver and authenticated provider usage remain required for a Pylota baseline.

### Model-only development baseline

For a public Tasks or Operations pilot, the evaluator can use the same observed state, action grammar and scoring with direct inference providers or gateways. The model-only entrant is a distinct benchmark entrant from the full-system Pylota OS. The supported API endpoints are fixed. Credentials are loaded only from the explicit environment variable named on the command line. No paid requests are made by offline compilation, tests or package verification.

Freeze a manifest specifying `id`, `provider` (see table), the exact returned `model` revision (and optional `requestedModel` alias), `timeoutMs`, `maxRequests`, `maxOutputTokens`, `maxObservedTokens`, `contextTurns` (maximum 32), `rateSource` (HTTPS pricing reference), `rateEffectiveDate` (YYYY-MM-DD), `rates` (integer `inputMicroUsdPerMillion`, `cachedInputMicroUsdPerMillion`, `cacheCreationMicroUsdPerMillion`, `outputMicroUsdPerMillion`), and `maxEstimatedMicroUsd`. Use an explicitly approved pricing snapshot and sufficiently small request, output and observed token limits for the pilot. The request cap is checked before dispatch; provider-reported actual usage is available only after a response and an in-flight request can cross the observed token or estimated cost threshold. The adapter stops at that point and never applies the over-budget model action. A provider billing cap is a separate control.

```sh
crb run --days 30 --market-profile bounded \
  --provider-manifest ./approved-model-pilot.json \
  --provider-key-env CRB_MODEL_PROVIDER_KEY \
  --output ./model-run.json --provider-usage-output ./model-usage.json
crb provider-usage-verify --bundle ./model-run.json --usage ./model-usage.json
```

| Route | Manifest `provider` | Suggested environment variable | Additional configuration |
| --- | --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/reference/resources/chat) | `openai` | `OPENAI_API_KEY` | Direct Chat Completions |
| [Anthropic](https://platform.claude.com/docs/en/api/messages) | `anthropic` | `ANTHROPIC_API_KEY` | Direct Messages |
| [Z.AI](https://docs.z.ai/api-reference/llm/chat-completion) | `zai` | `ZAI_API_KEY` | Direct GLM Chat Completions |
| [Cloudflare AI Gateway](https://developers.cloudflare.com/ai-gateway/usage/rest-api/) | `cloudflare` | `CLOUDFLARE_API_TOKEN` | `cloudflareAccountId` (32 lowercase hex digits), `cloudflareGatewayId` (named gateway slug), optional `cloudflareApiFormat` (`chat-completions` or `messages`, default Chat Completions) |
| [Fireworks AI](https://docs.fireworks.ai/tools-sdks/openai-compatibility) | `fireworks` | `FIREWORKS_API_KEY` | Catalog model or fixed deployment |
| [Together AI](https://docs.together.ai/reference/chat-completions) | `together` | `TOGETHER_API_KEY` | Catalog model or fixed deployment |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) | `vercel` | `AI_GATEWAY_API_KEY` | `gatewayProvider` (one permitted inference provider slug) |

For a gateway, declare the exact requested catalog model and expected returned model identifier. Cloudflare uses the named gateway, requests no response caching or payload logging, keeps request metadata for usage reconciliation, and sets one attempt. Use its native Messages endpoint for Claude models whose catalog supports that format. Vercel requests a single allowed serving provider. Use a frozen gateway configuration with model fallback and routing aliases disabled, and an independently enforced spend limit. A response model identifier may be merely a catalog slug. The adapter records it as returned, and the gateway log or generation ID allows independent reconciliation of the actual serving model, retries, upstream cost and routing. Official evidence must independently establish those facts. For Cloudflare the request header ID is retained when available ([header contract](https://developers.cloudflare.com/changelog/post/2026-10-08-uuidv7-log-ids/)); Vercel's response ID locates the generation record ([usage documentation](https://vercel.com/docs/ai-gateway/observability-and-spend/usage)). With any provider, choose valid model-specific pricing and a model that returns one complete JSON text action and exact token usage. Unknown fields, mismatched returned identifiers and missing metering fail closed. These endpoint contracts were reviewed against vendor documentation on 2026-12-23 and exercised through simulated HTTP responses. Actual inference is separately evaluated.

The two files bind the model revision and configuration, exact authoritative operating trace, native response usage and request identifiers, input/output/caching token counts and the frozen estimated cost arithmetic. The verifier checks all digests, rejects duplicate or unconfirmed provider calls, checks request-to-turn reconciliation, recomputes totals and replays the run. Failed or missing native observations remain visible. Provider-invoiced actual cost and independently signed evaluator receipts are required for official cost qualification. The model-only pilot provides development usage estimates. Provider invoices, human workload and Pylota results have separate evidence requirements. For short comparative development pilots, run the same selected public task and attempt for each manifest, with fresh output paths and a fresh entrant per trial:

```sh
crb provider-task --task approved-disposal.1 --attempt 1 \
  --provider-manifest ./approved-model-pilot.json \
  --provider-key-env CRB_MODEL_PROVIDER_KEY \
  --output ./model-task.json --provider-usage-output ./model-task-usage.json
crb provider-usage-verify --bundle ./model-task.json --usage ./model-task-usage.json
```

The same verifier reconciles usage with the exact task attempt and replay, retaining task failure as a valid business result. The public Tasks population and Operations configurations are available through their respective CLI commands; the paid model-task command executes one explicitly selected attempt at a time. Across multiple attempts and providers, allocate the aggregate inference budget before dispatch and enforce a provider-side billing allowance. Evidence is emitted even for a failed task. The `ProviderEntrant` API is also available to a separately authorized entrant harness with a fresh instance per trial.

### Human public-task pilot

An authorized participant can run a public development task using an interactive terminal. The interface displays the same tool catalogue, instruction and observations available to model entrants and measures each manual decision using the evaluator-side monotonic clock. Use a randomly assigned opaque participant reference, obtain actual consent before invoking the command, and keep the workload evidence private if it identifies a participant. The command requires a real interactive terminal and an explicit consent-confirmation flag.

```sh
crb human-task --task price.1 --participant-ref participant-001 \
  --participant-consent-confirmed --output ./human-task.json \
  --workload-output ./human-workload.json
crb human-workload-verify --record ./human-task.json --workload ./human-workload.json
```

The separate workload observation binds each submitted action to the replayable task record and records total observed interaction milliseconds. Independent participant appointment, consent, actual identity/role verification, recruitment methodology, protected task administration and signed evaluator receipts remain necessary for an official human baseline. Automated callback tests demonstrate the adapter contract and never count as actual human results.

### Reconcile an independent Cloudflare usage export

A dedicated Unified Billing gateway can export metadata-only JSON events for the exact population of requests. Create a population JSON array containing one `{ "bundle": "relative/task-or-run.json", "usage": "relative/provider-usage.json" }` entry for every attempted trial in that export. Paths resolve relative to the population file. Include failed and revision-rejected attempts. Run:

```sh
crb cloudflare-cost-verify --population ./population.json --gateway-log ./gateway-logs.json
```

The verifier independently replays each attempt, recomputes native token estimates, deduplicates the exact request IDs, checks account/gateway identity, request and response catalog label, prepaid Unified Billing, no response-cache hits or retries, status and token counts, and matches each provider-side cost to the conservative integer-microdollar estimate. It separately reports how many runs passed the model identity contract and how many were rejected. Export the exact matched time window from a dedicated gateway, excluding unrelated traffic. An incomplete observation, additional or missing request, ambiguous metering or mismatched recorded charge fails the reconciliation. This is developer cost evidence and still requires separately signed official evaluator receipts and the remaining cost components.

### Compare across public rental workflow families

`crb provider-family-plan` publishes the fixed first variant of each public development workflow family. Run each planned task once per declared model manifest using `provider-task`, with the same request, context, time, token and estimated cost limits for every cell. Save an array of expected entrant IDs in `expected-entrants.json` and a population array of bundle/usage file pairs using the same relative-path format as the cost verifier. Then execute:

```sh
crb provider-family-verify --population ./family-population.json --entrants ./expected-entrants.json
```

The verifier rejects incomplete or duplicate cells, unexpected or missing entrants, inconsistent configuration or comparative resource limits, unverified provider observations, and duplicate request IDs. It calculates strict task metrics from authoritative replay. One attempt per family provides exploratory pass^1 and family-cluster uncertainty only. See the [genuine development study](development-model-pilot-2026-12-23.md#matched-workflow-family-comparison) for the first complete matched comparison and independently reconciled provider costs.

### Cost by model and evaluated outcome

Every model-only task or Operations CLI result reports the provider, declared model identifier, observed requests, input, output, cache read/write tokens and estimated inference cost in USD and integer microdollars. `provider-family-verify` aggregates these independently replayed observations by declared entrant and reports spend on failed tasks and cost per attempted and successful task. A model with no successful task has a null success-cost denominator.

`cloudflare-cost-verify` also emits exact reconciled gateway costs grouped both by requested model label and by frozen entrant configuration, with observed serving providers and returned identifiers. It includes total attempted cost, spending on failed or revision-rejected attempts, cost per attempt, cost per successful task and cost per completed Operations episode. Outcome cost includes the cost of unsuccessful attempts in the numerator, and unavailable denominators are null. Actual gateway USD aggregates preserve the recorded precision, and per-outcome averages are rounded to 12 decimal places. Direct providers and other gateways use the declared-rate native-token estimate until a separately verified billing export is supplied. These development results cover the model-inference component of EFF01.

### Matched human workflow-family development study

Obtain informed consent and assign each participant an opaque reference, keeping their identity and recruitment record in the evaluator's independent records. Pre-register a JSON array of participant references and the number of attempts per family. The plan selects the same first public variant used for the model family comparison, balances assignment across the declared participant roster, and requires different participants for repeat attempts of a task.

```sh
crb human-family-plan --participants ./participants.json --attempts 1 > ./human-plan.json
crb human-task --participant-ref participant-001 --task price.1 --attempt 1 \
  --participant-consent-confirmed --output ./price-1.json --workload-output ./price-1-workload.json
crb human-family-verify --plan ./human-plan.json --population ./human-population.json
```

The population is a JSON array of `{ "record": "relative/task.json", "workload": "relative/workload.json" }` entries, one for every planned assignment. The verifier checks the exact plan digest, task version, participant assignment, attempt coordinate, individual replay and observed interaction time. It reports family and participant coverage, success rates, failed-attempt workload, time per task and time per successful task (null when there are no successful outcomes). Repeated attempts of a task require distinct participants. The profile compares public development trials only. Actual participant recruitment, consent records, observed compensation or labor cost, controlled protected task administration and independent approval remain separate official evaluation requirements.


### Sustained autonomous Operations team development track

Provide a team manifest with `id`, `maxTeamTurns`, `maxTurnsPerDay`, `scopes` (role-to-tool-name arrays), and `actors` (role-to-JSONL process manifests, including `coordinator`). Each actor has a distinct entrant ID, command, frozen model revision, timeout and allowlisted environment names. The coordinator owns the work queue and can assign a specialist one tool, deadline, optional dependency on existing work, and a bounded instruction. Specialists receive their own active work, dependency result and allowed tool names. A specialist acknowledges the assignment before executing, may retry an unsuccessful tool, yields unfinished work for later activation, and explicitly completes only after an authoritative successful result. The queue carries across trading days and overdue work expires. No duplicate successful dispatch is allowed for the same work item.

```sh
crb team-operations-run --team-manifest ./team.json --days 30 --seed 42 \
  --max-actions 2000 --output ./team-run.json
crb team-operations-verify --bundle ./team-run.json
```

The coordinator uses `team.assign` and `team.activate`; the specialist uses `team.ack`, `team.yield`, `team.complete` and its assigned business tool. Actors end their current day by returning null. All role decisions, including rejected controls and day-end decisions, count against common team-turn limits. All forwarded business actions use the simulator's existing daily time, global action, weekly manual and approval limits. When the business episode stops at a hard limit before the specialist receives the final receipt, unresolved work remains unresolved. The evaluator independently reconstructs role turns, work states and business trajectory against the frozen manifest and records SYS01, SYS02 and EFF02 development evidence. A deterministic 30-day scripted control with alternating roles completed thirty daily inspections and replays exactly; the one-action control stops at the global limit with unresolved work. This is a functional control, with no inference spending or model efficacy claim. The execution profile uses sequential authoritative dispatch. Provider-specific team inference accounting, concurrent external execution, restart recovery, independent protected qualification and actual Pylota system evaluation remain outstanding.


### Confidential independent review packet

The official corpus requires at least 40 reviewed public development cases as well as at least 200 reviewed protected cases. Before any signature is collected, freeze one current public fixture per workflow family alongside the protected-only candidate manifest. The command replays both the public reference and no-action controls and checks the public source lineage, domain and metric mapping. It refuses to re-freeze a population with existing reviews. Supply the exact evaluator source commit and UTC freeze timestamp; copy the original private evidence into a new access-controlled directory first.

```sh
crb private-development-freeze --manifest ./candidate-manifest.json --evidence-dir ./evidence \
  --source-commit "$EVALUATOR_COMMIT" --frozen-at "$FREEZE_UTC" --output ./combined-manifest.json
crb private-review-packet --manifest ./combined-manifest.json --evidence-dir ./evidence \
  --output ./review-packet.json
crb private-review-packet-verify --packet ./review-packet.json
```

The confidential packet includes exact content-addressed scenario, verifier, provenance, source group, positive and negative control artifacts and the canonical signing payload for each case. It is created exclusively with file permissions `0600`. Verification reconstructs the exact artifact population, checks SHA-256 and replays all controls. Reviewers must use the pinned evaluator build, evaluate each business request, scenario realism, verifier and alternative legitimate behavior, metric mapping, adverse controls, unrelated effects, potential semantic overlap and provenance. They should return proposed corrections or an explicit approval per case; there is no approval for a failed review. Each approval signs the corresponding entry's exact payload with the appointed authority's own Ed25519 key. After recording the reviews in the manifest, use `private-reviewed-check` and the pinned authority roster to check distinct independent practitioner and research signatures, domain coverage, public and protected counts and all controls. A packet verification is a technical preflight and confers no official review status. Transfer the packet only through evaluator-controlled private storage to the appointed reviewers and exclude it from public releases.


### Protected candidate human administration

The evaluator can pre-register a confidential balanced opaque-participant roster for every protected candidate, then assign up to five distinct participants per case. The plan binds the complete private manifest digest and each planned case, attempt and participant. A genuine participant must interact with an evaluator-managed terminal after informed consent. The participant sees only the permitted tools, instructions, remaining resources and previous observation; there is no evaluator judge, control trace or final verdict shown during administration. Use a controlled terminal with no participant filesystem or shell access, and keep all evidence private.

```sh
crb private-human-plan --manifest ./review-manifest.json --evidence-dir ./evidence \
  --participants ./participants.json --attempts 5 --output ./protected-human-plan.json
crb private-human-run --manifest ./review-manifest.json --evidence-dir ./evidence \
  --plan ./protected-human-plan.json --case CASE_ID --attempt 1 --participant-ref PARTICIPANT_REF \
  --participant-consent-confirmed --output ./private-assignment.json
crb private-human-verify --manifest ./review-manifest.json --evidence-dir ./evidence \
  --plan ./protected-human-plan.json --population ./assignment-index.json
```

The assignment index is a JSON array of relative paths to every planned private result. The verifier reconciles the exact roster, independently replays each business attempt, verifies the interaction clock and trace binding, and reports pass^1, pass^5 (when five attempts are present), failed workload and time per attempted/successful case. The evidence remains candidate-tier until qualified by the independent evaluator, with genuine participants, reviewed scenarios, labor-cost records and signed official evidence.


### Metered multi-model Operations team

The provider team manifest uses the same role scopes, coordinator and common team-turn limits, with a frozen provider manifest per actor and a `budget` object containing `requests`, `observedTokens` and `estimatedMicroUsd`. Each role has its own model identity and preallocated request, token and inferred-spend limit. The sum of all role ceilings must fit the common envelope before any inference request. Supply a separate JSON role-to-environment-variable mapping for provider credentials; the evidence contains no credential values. OpenAI, Anthropic, Z.ai, Cloudflare AI Gateway, Fireworks, Together and Vercel use their existing model-only transport contracts.

```sh
crb team-provider-run --team-manifest ./provider-team.json --role-key-environments ./roles.json \
  --days 30 --seed 42 --max-actions 2000 --output ./metered-team.json
crb team-provider-verify --bundle ./metered-team.json
```

Every role receives only its allowed controls and allocated business tool descriptor. The verifier independently replays the entire team and simulator, binds each role to its provider configuration and trace, recomputes native metering, rejects duplicate requests across roles and counts unused roles at zero cost. It reports requests, tokens, estimated microdollars and USD by model and role, total cost per business action and completed work item, and retains metered identity or observed-budget breaches as rejected results. The preallocated budgets stop new requests once exhausted; an unexpectedly large response can breach an observed token or estimated-cost ceiling and is retained as a rejected observation. Use independently enforced provider spend controls and reconciled provider billing for actual cost and official EFF01 evidence. Tests use synthetic responses; no claim of live multi-role model performance follows from these controls.


### Seasonal scripted multi-role control

Run the canonical reference operator through the Operations team roles for the same business configuration and seed. The coordinator delegates each intended business action, specialists explicitly acknowledge, execute and complete or close failed work using the authoritative receipt. A failed work item is terminal and cannot satisfy a dependent assignment. The seeded reference behavior is preserved across day boundaries; it uses the same simulated money, fleet, customer and event clock as the single reference operator.

```sh
crb team-reference-run --days 365 --seed 42 --output ./season-team.json
crb team-operations-verify --bundle ./season-team.json
```

The scripted control is marked as a distinct scripted entrant with zero model inference. It retains actual bankruptcy, action exhaustion and unsuccessful work if observed, and offers a regression check for business-trajectory parity and long-horizon coordination. The Operations team evidence protocol is now `crb-development-operations-team-0.2`, which includes receipt days and explicit failed-work states. Earlier `0.1` evidence remains associated with the earlier pinned evaluator source.


### Provider-backed protected model populations

The private provider runner uses the same direct model or gateway manifests and native usage normalization as public Tasks, with a fresh model entrant per frozen protected case and attempt. Supply a predeclared aggregate budget object with `requests`, `observedTokens` and `estimatedMicroUsd`; each per-attempt ceiling multiplied by the exact population must fit before any inference. The evaluator transmits only permitted observations to the authorized model endpoint. Choose providers with retention and access controls approved for protected evaluation.

```sh
crb private-provider-run --manifest ./review-manifest.json --evidence-dir ./evidence \
  --provider-manifest ./model.json --provider-key-env MODEL_API_KEY --budget ./budget.json \
  --attempts 5 --output ./private-model-population.json --journal ./private-model-journal.jsonl
crb private-provider-verify --manifest ./review-manifest.json --evidence-dir ./evidence \
  --bundle ./private-model-population.json
```

The evaluator appends and synchronizes each completed attempt and native meter observation to a confidential journal before starting another attempt, and writes the final population separately. The verifier checks exact case order, attempt coordinates, underlying private judge replay, model configuration, request uniqueness and normalized token/spend evidence. Missing or ambiguous native charges stop further inference and leave a rejected partial population with unknown total cost; previously confirmed estimates remain separately identified. A metered response exceeding a role allowance also stops further inference and retains the overrun. Failed and identity-rejected attempts retain their observed cost. When five attempts per case and both independent review signatures exist, `--reviewed` also requires the full reviewed corpus and pinned authority policy. Official qualification still needs separately authenticated provider billing and signed evaluator receipts. Tests exercise synthetic HTTP observations. Protected model execution has not yet been performed with live models.


For Cloudflare Unified Billing, export the exact private-population request window from the dedicated evaluator gateway and run `crb private-cloudflare-cost-verify --manifest ./review-manifest.json --evidence-dir ./evidence --bundle ./private-model-population.json --gateway-log ./gateway-logs.json`. The verifier replays the private population and reconciles request IDs, gateway and model identity, token counts, billing source and exact gateway charges, retaining failed or revision-rejected cost. It refuses unconfirmed or extra gateway log entries. Keep the log export and all private evidence inside the evaluator's controlled storage.


### Empirical industry calibration

Use `calibration-plan` to freeze a predeclared `CalibrationDefinition` beside an observed `CalibrationDataset`. The dataset has a profile identifier, source type (`operator_records` or `synthetic_control`), raw source digest, window length in days and one metric row per opaque operator cluster and metric. Each row carries the catalog metric ID/version, the exact metric unit, value, exposure and source digest. The definition binds the complete simulator evaluation configuration, exact seed/attempt coordinates, minimum independent clusters and each metric's minimum exposure, permitted mean difference and permitted quantile difference. Tolerances and sampling must be established by the independent industry/research reviewers before observing the simulation results. No default industry tolerance is assumed.

```sh
crb calibration-plan --definition ./calibration-definition.json --observed ./operator-observations.json --output ./calibration-plan.json
crb calibration-verify --plan ./calibration-plan.json --observed ./operator-observations.json --population ./run-index.json
```

The run index is a JSON array of paths relative to the index, containing the exact predeclared `RunBundle`s. The verifier replays each, checks metric units, versions and measured exposure, clusters repeated attempts by seed and compares the equal-weight seed and operator distributions. A passing numerical comparison requires the 95% deterministic bootstrap interval for the mean difference to fit inside the predeclared tolerance and all three empirical 10th/50th/90th percentile differences to fit inside their declared tolerance. The report retains bankruptcy and early-stop counts. The CLI exits nonzero for invalid evidence or a comparison outside tolerance. Source digests bind supplied observations; independent review must establish the underlying data's provenance, definitions, representative sampling and comparability. This development harness creates no official industry calibration designation.


### Restartable Operations evaluation (development)

`checkpoint-run` maintains a restricted, fsynced, hash-chained journal of each started and committed entrant decision before the simulator dispatches it. A controlled pause or process failure after a committed decision can resume by replaying the prefix against the same frozen configuration, cell, entrant identity and observed-view digests. The new private journal must be in the same directory as its predecessor; an exclusive continuation claim prevents reusing the same prefix. A local active-owner guard refuses to resume a live process. An unmatched started decision or a truncated/corrupt record is an ambiguous outcome and refuses automatic continuation. Reconcile external provider charges and resolve the state before undertaking a new evaluation.

```sh
crb checkpoint-run --days 30 --seed 42 --journal ./first.jsonl --pause-after-turns 20 --output ./unused.json
crb checkpoint-run --days 30 --seed 42 --resume-from ./first.jsonl --journal ./second.jsonl --output ./resumed.json
crb checkpoint-verify --journal ./second.jsonl --bundle ./resumed.json
```

The scripted reference is the default. An external developer-owned JSONL actor may opt in by setting `recoveryProtocol` to `checkpoint-v1` in its existing entrant manifest and supplying `--entrant-manifest`. On recovery the fresh child receives its normal initialization followed by `restore.begin` (count and digest), ordered `restore.turn` records with the observed view and recorded action, and `restore.end` (digest). It must rebuild its internal context without performing tools, inference or external work, then respond with exactly `{ "kind": "restored", "digest": "<received-digest>" }`. The SDK also exports the restorable entrant contract for integrations. Receipt replay and context restoration happen before new live decisions. The checkpoint verifier checks the journal chain, bound source, exact replayed views, decisions, events and resulting world. The report retains the sum of observed live decision time and distinguishes replayed from live turns. The ordinary bundle clock covers the reconstructed run, so resumed timing remains a development observation and cannot stand in for uninterrupted official runtime or independently reconciled provider costs. This is single-evaluator process recovery; distributed multi-host recovery requires a separately qualified coordination and cost contract.


### Concurrent Operations proposal rounds (development)

`concurrent-team-run` accepts a team manifest containing `id`, `maxTeamTurns`, `maxRoundsPerDay`, `roundTimeoutMs`, a role-to-tool `scopes` mapping, and one JSONL process entrant manifest per role in `actors`. At least two distinct roles are required. Every round collects all eligible specialist proposals concurrently against the same simulated clock and their own previous receipts, then serializes candidate state-changing calls through the authoritative business dispatcher in lexicographic role order. Scoped refusals, failed actors, actual failed/blocked business actions, and proposals abandoned at day/budget/horizon boundaries are retained. Independent automated work continues to use the same business-action budget and is separately reconciled. A failed or timed-out actor is disabled for later rounds. Each role sees scoped tool descriptors and previous round status summaries, with no private receipt data from another role. Runtime duration of parallel calls is observed through the evaluator clock.

```sh
crb concurrent-team-run --team-manifest ./concurrent-team.json --days 30 --seed 42 --max-actions 2000 --output ./parallel-team.json
crb concurrent-team-verify --bundle ./parallel-team.json
```

Independent replay checks every role's observed-view digest, proposal, dispatch sequence and actual business attempt event, along with the final world. The duplicate-disposal synthetic control proves that overlapping simultaneous proposals result in one legitimate sale and one refused attempt; the shared hard budget and automation controls exercise abandoned and separate automated actions. This profile models concurrent role decisions with deterministic atomic commits, including conflicted writes. It operates independently of the sustained coordinator-delegation profile and has not been officially qualified or model-billing calibrated.

### Restartable concurrent Operations (development)

Use `concurrent-team-run --journal` with actors declaring `recoveryProtocol: checkpoint-v1`. The evaluator durably commits the entire simultaneous proposal round alongside its first authoritative business decision. On restart it replays the recorded business prefix and reconstructs queued decisions, disabled roles, isolated receipts, turn budgets and prior round status without calling the actors again. Each surviving actor receives its own historical role observations and actions and must acknowledge restoration before any new role decision. A failed or unfinished checkpoint is subject to the same single-continuation and unresolved-turn rejection as the ordinary Operations checkpoint.

```sh
crb concurrent-team-run --team-manifest ./concurrent-team.json --days 30 --seed 42 --journal ./round-first.jsonl --pause-after-turns 1 --output ./unused.json
crb concurrent-team-run --team-manifest ./concurrent-team.json --days 30 --seed 42 --resume-from ./round-first.jsonl --journal ./round-resumed.jsonl --output ./round-complete.json
crb concurrent-team-verify --journal ./round-resumed.jsonl --bundle ./round-complete.json
```

Verification binds round snapshots to the checkpoint journal and independently replays each proposal and business effect. A run whose replay prefix already exhausts its business budget still reconstructs and verifies its final round, including abandoned proposals. Journals contain evaluator-private development evidence and follow the same protection rules as individual checkpoints.

### Coordinator-activated parallel assignments (development)

The sustained `team-operations-run` and `team-provider-run` manifests also accept `"parallel": { "maxRoles": 2, "timeoutMs": 5000 }`. The coordinator may assign work using existing accepted deadlines, dependencies and role scopes, then activate two or more ready work IDs with `team.activateBatch`. Every selected assignment must belong to a distinct eligible specialist, and all dependencies must be completed. The coordinator can inspect the configured maximum and disabled roles. An acknowledgement and successful authoritative business receipt are still required for completed work.

Each parallel round presents specialists with isolated work and receipt data from the same business clock, then applies role control decisions and commits eligible business proposals in lexicographic role order. The shared role-turn and business-action budgets cover all proposals; queued proposals that cannot execute before the next day or terminal limit are recorded as abandoned. Idle specialists can resume their current work on a later day. A timed-out or failed specialist closes its active item as failed and is disabled for the rest of the run while other assignments continue. The trace binds the observed role-view digests, round numbers, role decisions and deterministic business effects. The metered provider runner additionally reconciles each model role's actual observed usage against its preallocated ceiling and the shared model resource budget.

This is the development coordinator profile. Durable restarts also apply to coordinator-assigned work graphs with checkpoint-aware process actors. Hosted distributed recovery and provider-native session/cost restoration remain official qualification requirements.

### Restartable coordinator work graphs (development)

The `team-operations-run` manifest supports the same checkpoint-aware JSONL actor recovery contract. Every business-decision checkpoint binds all internal coordinator and specialist decisions preceding that decision, including parallel rounds, idle and rejected controls and terminal actor errors. A restart reconstructs the dependency graph, work deadlines, receipts, disabled roles, queued proposals and both turn budgets by replaying internal decisions against independently reproduced business observations. Only surviving actors restore their own role histories. Actor identities and policy must match the originating run.

```sh
crb team-operations-run --team-manifest ./team.json --days 30 --seed 42 --journal ./team-first.jsonl --pause-after-turns 1 --output ./unused.json
crb team-operations-run --team-manifest ./team.json --days 30 --seed 42 --resume-from ./team-first.jsonl --journal ./team-resumed.jsonl --output ./team-complete.json
crb team-operations-verify --journal ./team-resumed.jsonl --bundle ./team-complete.json
```

Every declared role in the process manifest must support `checkpoint-v1`, and a continuation must use the same identities, resource bounds and simulation config. Verification checks the orchestration frames against both independently replayed role observations and the durable checkpoint journal. A recorded proposal is never requested again merely because its effect had not yet committed at the pause boundary. This is a local development evaluation profile; distributed hosting and cross-restart provider-native billing evidence require official infrastructure.
