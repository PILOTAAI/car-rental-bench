# Official release evidence

The official evaluator is still under development. The audit below is an executable release checklist and fails while any mandatory evidence is missing. It never promotes a development run into an official result.

## Review and protected corpus

Prepare at least 40 public and 200 protected scenario descriptors using the [corpus manifest schema](../schemas/corpus-review.schema.json). Every protected domain must be exercised. Keep protected scenario bodies, verifiers and traces in the independent evaluator's evidence storage. Source lineage identifies the original scenario template or source dataset, so variants from a shared source must belong to the same split. Each descriptor binds the scenario, verifier, positive and negative trace, provenance and applicable metric IDs.

The maintained reviewer roster in `fixtures/review-authorities.json` uses approved public Ed25519 keys. Each task needs a rental practitioner and independent researcher from distinct organizations, neither affiliated with the sponsor. The checked-in roster has no appointed authorities yet. Reviewers inspect the actual scenario and reference and counterexample traces, verify realism and unambiguous success criteria, and sign the exact bytes emitted by the command below. Private signing keys stay with their respective reviewers.

```sh
pnpm crb review-payload --manifest /path/to/corpus.json --task TASK_ID > review-payload.json
pnpm crb corpus-check --manifest /path/to/corpus.json --evidence-dir /path/to/evidence
```

The signature is the base64 representation of an Ed25519 signature over the emitted bytes. The task/version, source commit, freeze timestamp and all descriptor digests are bound by the review. Revisions invalidate prior approval for changed evidence and require fresh review. The official review authority roster changes only through documented research governance and review.

## Candidate audit

The [candidate template](../fixtures/release-candidate.draft.json) enumerates the 12 mandatory gates. Complete it with all 66 metric implementations and golden positive/negative traces, all 40 conformance groups, verified human/scripted/model baseline reports, and the frozen task and 30-day Operations populations. The signed release candidate binds the dataset, source commit, evaluation population, resource budgets, statistical analysis plan and service thresholds before official evaluation. Each evidence file is named by its lowercase SHA-256 digest in the evidence directory. The checker verifies the bytes, not a declared checksum alone. Store restricted material outside this public repository.

Official baseline reports must identify the exact protocol, source commit and frozen population digest, include every required measured metric, account for the exact expected measured trials, and record the actual start and completion times. Metering evidence separately describes model, counterparties, infrastructure, wall clock, tokens and human workload. Weak or unsafe agent performance remains a valid measured outcome provided the environment and population integrity checks pass.

```sh
pnpm crb release-review-payload --manifest /path/to/release-candidate.json > release-payload.json
pnpm crb release-check --manifest /path/to/release-candidate.json --evidence-dir /path/to/evidence
```

Release attestations bind the entire candidate to the same independent review requirements as individual tasks. The audit also requires an independently verified official evaluator-hosted execution and signed result pipeline. The current developer runner and local process adapter cannot provide that evidence. Until it is implemented and independently exercised, the audit reports a blocking finding even if other artifacts are available.

The audit intentionally exits with an error for the draft candidate. This is expected during development. No protected evaluation tasks, reviewer endorsements or official model scores are distributed with the draft.
