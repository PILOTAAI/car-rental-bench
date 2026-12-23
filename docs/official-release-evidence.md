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

Release attestations bind the entire candidate to the same independent review requirements as individual tasks. The audit requires a signed, independently reviewed hosted qualification tied to the exact frozen corpus and task and Operations populations. The evaluation gate must reference the content-addressed qualification. All official baseline receipts must bind its digest, evaluator authority and evaluator image. The development runner's local replay evidence cannot satisfy this contract without externally observed and independently approved hosted evidence.

The audit intentionally exits with an error for the draft candidate. This is expected during development. No protected evaluation tasks, reviewer endorsements or official model scores are distributed with the draft.

## Hosted qualification evidence

The [qualification schema](../schemas/hosted-qualification.schema.json) binds the frozen release to one approved evaluator, host and image. Its six required control records cover hosted protected Tasks, hosted Operations, independent replay, protected evaluator separation, evaluator resource metering and restart provenance. Each control records the observation time, nonzero exposure, zero control failures and the digest of the actual observed result artifact. Store the observed artifacts and control records by SHA-256 in restricted evaluator storage. A trusted evaluator signs the full qualification; a rental practitioner and independent researcher from distinct organizations, also independent of the evaluator host, review the actual evidence and sign the evaluator's signed qualification. Synthetic controls are used only in code tests.

```sh
crb hosting-qualification-expected --manifest release-candidate.json > hosting-expected.json
crb hosting-qualification-payload --qualification hosting-qualification.json > hosting-evaluator-payload.json
crb hosting-qualification-review-payload --qualification hosting-qualification.json > hosting-review-payload.json
crb hosting-qualification-verify --qualification hosting-qualification.json --expected hosting-expected.json --evidence-dir evidence
```

The pinned policies must already contain the independent public keys. The evaluator completes and signs the evidence before reviewer signatures are collected. Set the candidate's `hostingQualificationDigest` to the SHA-256 digest of the completed qualification JSON, include that digest in the evaluation gate's artifacts, and include it in every official evaluation receipt as `hostQualificationDigest`. Missing, inconsistent, mutated or unreviewed host evidence prevents qualification. This code validates the evidence contract; it does not provision hosting or substitute local tests for independent observed controls.
