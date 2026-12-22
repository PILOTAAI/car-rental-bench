# Research roadmap

**Status: proposed, pre-release · 22 December 2026**

Car-Rental-Bench is intended to become an industry reference for evaluating autonomous vehicle rental operations. The project begins with a working simulator and aims to establish transparent, reproducible evaluation standards under open governance.

## Milestones

| Milestone | Deliverables | Exit criteria |
|---|---|---|
| Standalone environment | Independent simulator, deterministic reference operators, licensed source, own lockfile and tests | Fresh clone runs without product dependencies or external services. Historical reports retain their provenance and qualification. |
| Environment validity | Rental lifecycle, economic correctness, authorization, independent market dynamics, deterministic event time, verifier isolation | Integrity, replay, fault, mutation and adversarial tests pass. Reference strategies are reviewed. |
| Development suite | Reviewed reservation, fleet, financial, service, maintenance, risk and coordination scenarios | Every task has an executable verifier, positive and negative traces, and documented provenance. |
| Evaluation pilot | Provider-neutral entrant contract, human and scripted reference policies, controlled multi-model comparison | Complete pilot with measured variance, costs, scenario quality and review findings. |
| First official release | Versioned Tasks and 30-day Operations protocols, protected evaluation sets and qualified reports | Protocol frozen before runs, independent verification, reproducible evidence and transparent limitations. |
| Advanced tracks | Teams, robustness and 365-day operations | Separate versioned protocols, matched control experiments, bounded resources, complete evidence. |
| External adoption | Community contributions, public submission process, research publication and independent replications | Third parties can reproduce, challenge and extend the evaluation standard. |

## Research governance

Pylota Engineering Research is the founding steward. The benchmark is designed for systems from any vendor. A public evaluation committee and contribution process will include rental practitioner and independent research participation. Protocol changes, evaluator corrections, conflicts of interest and result qualification will be documented.

The public development environment and verification methodology will be open. Protected official evaluation scenarios will have a separate release policy to reduce contamination and discourage optimization against fixed test instances.

## Related research

- [SWE-bench](https://www.swebench.com/) — verifiable real-world tasks and versioned benchmark variants.
- [Microsoft STATE-Bench](https://github.com/microsoft/STATE-Bench) — stateful enterprise workflows, simulated users and repeatability.
- [Vending-Bench 3](https://andonlabs.com/evals/vending-bench-3) — long-horizon business operation and agent collaboration.
- [Prosus Vending Bench](https://github.com/ProsusAI/vending-bench) — open simulation, MCP and Harbor packaging.
- [StoreBench](https://arxiv.org/abs/2610.10942) — operational shocks, reference strategies, human comparisons and reward integrity.
- [Agentic Benchmark Checklist](https://arxiv.org/abs/2507.02825) — evaluation validity and rigor.

See the [proposed evaluation protocol](evaluation-protocol-draft.md) for planned measurement rules. Milestones are release goals. Official scores are pending validation.
