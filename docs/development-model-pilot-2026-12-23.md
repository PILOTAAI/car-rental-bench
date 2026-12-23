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
