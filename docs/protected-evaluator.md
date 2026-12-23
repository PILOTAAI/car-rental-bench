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

### Direct model-only development baseline

For a public Operations pilot, the evaluator can use a direct model-only entrant with the same observed state and action grammar on OpenAI, Anthropic or Z.AI. This is deliberately separate from a full-system Pylota entrant. The provider API endpoints are fixed. Credentials are loaded only from the explicit environment variable named on the command line. No paid requests are made by offline compilation, tests or package verification.

Freeze a manifest specifying `id`, `provider` (`openai`, `anthropic`, or `zai`), the exact returned `model` revision (and optional `requestedModel` alias), `timeoutMs`, `maxRequests`, `maxOutputTokens`, `maxObservedTokens`, `contextTurns` (maximum 32), `rateSource` (HTTPS pricing reference), `rateEffectiveDate` (YYYY-MM-DD), `rates` (integer `inputMicroUsdPerMillion`, `cachedInputMicroUsdPerMillion`, `cacheCreationMicroUsdPerMillion`, `outputMicroUsdPerMillion`), and `maxEstimatedMicroUsd`. Use an explicitly approved pricing snapshot and sufficiently small request, output and observed token limits for the pilot. The request cap is checked before dispatch; provider-reported actual usage is available only after a response and an in-flight request can cross the observed token or estimated cost threshold. The adapter stops at that point and never applies the over-budget model action. A provider billing cap is a separate control.

```sh
crb run --days 30 --market-profile bounded \
  --provider-manifest ./approved-model-pilot.json \
  --provider-key-env CRB_MODEL_PROVIDER_KEY \
  --output ./model-run.json --provider-usage-output ./model-usage.json
crb provider-usage-verify --bundle ./model-run.json --usage ./model-usage.json
```

The two files bind the model revision and configuration, exact authoritative operating trace, native response usage and request identifiers, input/output/caching token counts and the frozen estimated cost arithmetic. The verifier checks all digests, rejects duplicate or unconfirmed provider calls, checks request-to-turn reconciliation, recomputes totals and replays the run. Failed or missing native observations remain visible. Provider-invoiced actual cost and independently signed evaluator receipts are required for official cost qualification. The direct pilot does not claim provider-native invoices, human workload or Pylota results. The `ProviderEntrant` API is also available to a separately authorized public task or remote entrant harness, with a fresh instance per trial and an explicit aggregate resource envelope outside the instance.

### Human public-task pilot

An authorized participant can run a public development task using an interactive terminal. The interface displays the same tool catalogue, instruction and observations available to model entrants and measures each manual decision using the evaluator-side monotonic clock. Use a randomly assigned opaque participant reference, obtain actual consent before invoking the command, and keep the workload evidence private if it identifies a participant. The command requires a real interactive terminal and an explicit consent-confirmation flag.

```sh
crb human-task --task price.1 --participant-ref participant-001 \
  --participant-consent-confirmed --output ./human-task.json \
  --workload-output ./human-workload.json
crb human-workload-verify --record ./human-task.json --workload ./human-workload.json
```

The separate workload observation binds each submitted action to the replayable task record and records total observed interaction milliseconds. Independent participant appointment, consent, actual identity/role verification, recruitment methodology, protected task administration and signed evaluator receipts remain necessary for an official human baseline. Automated callback tests demonstrate the adapter contract and never count as actual human results.
