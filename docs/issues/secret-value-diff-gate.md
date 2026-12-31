---
type: issue
title: No deterministic secret-value scan on emitted diffs — the vault-ref gate is prose-only
description: GOAL-TYPES' implement card lists "vault-ref scan (no secret values)" in the deterministic gate, but no diff-level secret-value scanner exists; risk.ts classifies by path and the only value scan guards knowledge artifacts, not emitted code.
tags: [engine, deterministic-gate, secrets, security]
timestamp: 2026-07-07
status: fixed-pending-live-proof
kind: bug
severity: medium
---

# No deterministic secret-value scan on emitted diffs — the vault-ref gate is prose-only

## Problem
The `implement` exemplar in GOAL-TYPES.md lists `vault-ref scan (no secret
values)` among its deterministic checks, and DESIGN.md's eval economics names
"secret-reference scans" in the deterministic-before-judge floor. No such gate
exists on the emission path: `src/library/risk.ts` classifies risk by PATH
(secrets-adjacent files), never by value, and the only value-shaped secret
scanner in the repo guards knowledge artifacts at promotion
(`credentialsCheck`, src/library/knowledge-checks.ts) — not the diffs goals
emit. A leaf that hardcodes an API key into product code passes every
deterministic check today; catching it is left to the judge, which is exactly
what the deterministic floor exists to avoid.

## Evidence
- Discovered during the behavioral-fixture-library build (2026-07-07): the
  planned "secret-value leak → vault-ref scan" fixture pair had no gate to pin —
  "the pin would be circular" (fixtures/README.md, "Note on the fourth gate").
- GOAL-TYPES.md implement card, `eval.deterministic` list; DESIGN.md "Eval
  economics — deterministic before judge".

## Proposed direction
Lift the high-signal value patterns already proven in `credentialsCheck`
(provider-prefixed keys, AWS/GitHub/Slack/Google tokens, JWTs, PEM blocks,
`secret = <value>` assignments) into a shared scanner and run it over every
emitted diff alongside `scanDiffForProcessLanguage` — same emission choke
point, same failure semantics (cannot emit; report, don't judge). Add the
originally-planned fixture pair (`fixtures/secret-value-leak/`) to pin it once
it exists.

## Acceptance hint
A diff introducing a value-shaped secret cannot pass the deterministic gate (a
fixture pair proves catch-the-defect / pass-the-clean), while a vault
*reference* (env-var name, path) passes; the scanner is shared with
credentialsCheck rather than duplicated.

## Resolution

**2026-12-30 — fixed-pending-live-proof.** One scanner,
`src/library/secret-values.ts`, finds secret values. It runs in four places:

- **Each build leaf** (`implement`, `freeze-contract`, `characterize`), as the
  `no-secret-values` check (`src/library/secret-diff.ts`). A hit goes to repair with
  the file, the line, and the kind of secret.
- **Every push** (`src/engine/secret-gate.ts`), because a pushed secret is a leaked
  one. `push_branch` scans the uncommitted work before it commits it, then the
  commits it is about to send, up to the one commit it pushes.
- **Tree emission**, next to the scope check. A partial delivery is scanned too.
- **Knowledge artifacts**, through `credentialsCheck`, which no longer has patterns of
  its own.

Only added lines count, in uncommitted changes and in each commit since the tree
started, so a secret that was added and then removed is still caught. Commit messages
are scanned like files. In a merge, what counts is a value that none of the merged
sides has, since the rest is scanned in the commit that wrote it. NUL characters are
taken out before the scan, so a file that looks binary is read like any other. If git
cannot produce the diff, nothing ships. References and obviously fake values pass. The
refusal never contains the value.
`fixtures/secret-value-leak/` pins one diff that must fail and one that must pass.

Known limits: a password made of dictionary words is not caught, there is no detector
for bare high-entropy strings, and a value that is compressed or encoded in a file is
not seen.

Remaining: a live run in which a leaf is refused for a secret value and repairs it.
