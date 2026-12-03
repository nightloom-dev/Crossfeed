## What and why

<!-- One logical change. Link the plan task (ballast-plan.md) it belongs to. -->

## Self-review

- [ ] Re-read the whole diff
- [ ] Invariants (`ballast-tech.md`, section 2) are untouched, or their tests were updated and this is called out above
- [ ] Negative tests added; attack tests added if the on-chain program changed
- [ ] No venue parameters hardcoded (risk params, fees, limits, addresses come from chain or config)
- [ ] Docs updated where relevant: README, ADR, journal (`ballast-tech.md`, section 15), references, user docs
- [ ] If a transaction changed: CU and size measured and recorded
- [ ] `make check` passes locally
