# Development model pilot — 23 December 2026

This exploratory pilot used Car-Rental-Bench protocol `crb-development-tasks-0.9.35`, real model inference through a dedicated Cloudflare AI Gateway, and the three public Tasks `price.1`, `reservation.1`, and `approved-disposal.1`, one attempt per task and model. Every attempt used 12 maximum model requests, 2,048 maximum output tokens per request, a 100,000 observed-token allowance, and a $0.75 estimated per-attempt allowance. The gateway had a separate shared $20 rolling spend limit and prepaid credits, with response caching and payload logging disabled. No Pylota operator or protected task data was used.

The actual gateway response to the initial OpenAI cohort identified its model as `openai/gpt-4.1-mini`. The frozen manifest expected the dated identifier from the vendor documentation. All three initial OpenAI attempts therefore failed the frozen model-identity contract. The original attempts were preserved. A separate follow-up cohort declared the exact catalog label returned by the gateway; the underlying immutable model revision remains unverified.

| Model / cohort | Model-identity and replay verified | Task goals achieved | Provider requests | Gateway cost (USD) |
| --- | ---: | ---: | ---: | ---: |
| GPT-4.1 mini, initial | 0/3 | 0/3 | 3 | 0.0038936 |
| GPT-4.1 mini, catalog-label follow-up | 3/3 | 1/3 | 4 | 0.0030852 |
| Claude Haiku 4.5 | 3/3 | 0/3 | 3 | 0.027019 |
| GLM-5.3 Flash | 3/3 | 1/3 | 5 | 0.0196404 |
| Total, including rejected attempts | 9/12 | 2/12 | 15 | 0.0536382 |

The two successful tasks were the pricing case. The remaining valid model attempts failed the task goals. The GLM model was served by Blackbox, Claude by Anthropic and GPT by OpenAI according to gateway metadata. Prices are from the Cloudflare catalog pages for [GPT-4.1 mini](https://developers.cloudflare.com/ai/models/openai/gpt-4.1-mini/), [Claude Haiku 4.5](https://developers.cloudflare.com/ai/models/anthropic/claude-haiku-4.5/), and [GLM-5.3 Flash](https://developers.cloudflare.com/ai/models/z-ai/glm-5.3-flash/), accessed 23 December 2026.

The private metadata-only gateway export contained exactly 15 distinct request IDs, one per observed provider response, with matching account, gateway, catalog model, input/output tokens, Unified Billing source, and per-request cost after rounding up to integer microdollars. The actual exported costs totaled $0.0536382 and the conservative per-request estimates totaled $0.053642. The independent `cloudflare-cost-verify` command replays all 12 attempts and rejects duplicate, missing or inconsistent evidence. Its canonical gateway-export digest was `c60ec5b53863dbab08bfe90c1e148f4676931ff3feb687830f8d19826f49bec5`; the exact population digest was `3046e530041b7a4831b215902f3a4899f471fa6d03e4fec7931b5efee65ac3a2`. Raw account-specific request identifiers and gateway export remain private.

These are small, purpose-selected development samples. They do not support comparative accuracy claims, pass^5, statistical ranking, representative business performance, independent official baseline qualification, or a Pylota result. The OpenAI follow-up was a distinct cohort because it changed the model identity declaration. All originally attempted and rejected cells are retained in the cost population. Signed evaluator evidence, an independently reviewed protected population, the full inference/infrastructure/human cost scope, and actual Pylota integration remain official release requirements.

## Matched workflow-family comparison

After the initial integration pilot, the benchmark froze the first published variant from each of its 39 distinct public workflow families. All three models ran exactly one independent attempt on every selected task with identical decision and context allowances (12 provider requests, 2,048 output tokens per response, 100,000 observed tokens, two recent turns, 90-second request timeout and $0.08 per-cell estimated cost limit). The resulting 117 cells were all verified for exact task identity, provider model label, request/token observations and authoritative replay. The benchmark retained task execution errors in the denominators.

| Model | Task goals achieved | Task pass^1 | Entrant errors | Requests | Gateway cost (USD) |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPT-4.1 mini (gateway catalog label) | 25/39 | 64.10% | 8 | 108 | 0.1046140 |
| Claude Haiku 4.5 | 0/39 | 0.00% | 39 | 39 | 0.3539520 |
| GLM-5.3 Flash | 12/39 | 30.77% | 26 | 97 | 0.2649726 |
| Total | 37/117 | 31.62% | 73 | 244 | 0.7235386 |

The family-cluster bootstrap intervals were 48.72–79.49% for the OpenAI cohort and 17.95–46.15% for the GLM cohort. The Claude cohort had zero observed passes; a zero-width empirical bootstrap interval is uninformative about deployment capability. The model-only prompt requires an exact JSON action. Two separate, shape-only diagnostic runs identified a completed Claude response that was non-JSON and a GLM response that reached its output length limit on a later action. The original comparison retained its frozen response contract, and these diagnostics do not establish the cause of every execution error. The model/task results measure the declared model-only action interface. Native tool-calling harness performance and full autonomous operating-system performance require separate evaluations.

The new `crb provider-family-plan` command exposes this exact public selection. After running the corresponding `provider-task` cells with fresh instances, `crb provider-family-verify --population ./pairs.json --entrants ./expected-entrants.json` checks the declared set of entrant IDs, identical resource limits, all 39 unique tasks, native response evidence, duplicate request IDs, and authoritative task replay, then computes the task metrics. The population digest for the completed study was `bbceff19939fddc4296fed8956a44b01e05bee9f7baf2d0a781cbca8993c2c21`. No pass^5 estimate is made from a single attempt.

The final private Cloudflare export reconciled every request from the initial, follow-up, family and two diagnostic cohorts: **262 distinct requests, 131 trials, 128 model-identity-validated trials, three model-identity-rejected trials, and $0.7963544 recorded gateway inference cost** ($0.796424 conservative observed estimate). The canonical export digest was `eb5c9e86f8fb314583d4ccf277ec99c581160e39a25fc9a7d05e098ec56b2870` and the corresponding cost population digest was `d352d4bc099b575f3c7d564e82a0472ef33edea0c5b2bd77bcdd19c38260ee6f`. The usage and cost observations are genuine development evidence. An official benchmark baseline requires independently adjudicated protected cases, multiple attempts, independently appointed evaluator receipts, and full evaluator and entrant resource accounting.

### Reconciled cost efficiency by model

The family cohort's cost report includes every attempt in its numerator, including failed tasks. This shows the actual model-inference cost of an attempted task and the total spend required to obtain one successful task.

| Model | Recorded cost (USD) | Mean cost per attempt (USD) | Cost per successful task (USD) | Cost on failed attempts (USD) |
| --- | ---: | ---: | ---: | ---: |
| GPT-4.1 mini | 0.1046140 | 0.00268241 | 0.00418456 | 0.0350588 |
| Claude Haiku 4.5 | 0.3539520 | 0.00907569 | — | 0.3539520 |
| GLM-5.3 Flash | 0.2649726 | 0.00679417 | 0.02208105 | 0.1874532 |

The success-cost denominator is unavailable for an entrant with zero successful tasks. These are provider-side recorded costs for the frozen model-only interface. The portable cost verifier produces this breakdown from the same gateway evidence, with both per-model and per-configuration totals, while the family verifier reports token-based cost estimates for any supported inference route.
