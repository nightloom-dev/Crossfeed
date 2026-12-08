## What and why

<!-- One logical change: what it does and why. Link the issue, ADR or runbook it belongs to. -->

## Checklist

- [ ] Re-read the whole diff
- [ ] The invariants (`docs/security/audit-package.md`, "4. Invariants") still hold; if one of them or its tests changed, it is called out above
- [ ] Negative tests added; attack tests added if the on-chain program changed
- [ ] No venue risk parameter, fee or limit hardcoded: they are read from the venues' accounts or the configuration
- [ ] If a transaction changed: its compute units and size measured (`make compute-reference`, `docs/reference/compute.md`)
- [ ] Docs updated where relevant: READMEs, ADRs, `docs/reference/`, runbooks in `docs/ops/`
- [ ] `make check` passes locally
