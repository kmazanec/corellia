---
type: issue
title: "A3. Duplicate-read refusal (F-64) blocks progress without offering the cached value inline"
description: F-64 returns a refusal the model must reason around instead of handing back the prior read's result.
tags: [in-run-stall, engine, broker]
timestamp: 2026-06-25
status: fixed-pending-live-proof
kind: bug
severity: low
---

# A3. Duplicate-read refusal (F-64) blocks progress without offering the cached value inline

## Problem
F-64 correctly prevents wasteful re-reads, but it returns a *refusal* the model
must reason around, sometimes stalling, instead of handing back the result.

## Evidence
Run 1 (tiutni), ×2: `"Duplicate read refused (F-64): an identical call to
list_dir/read_file … was already executed this attempt."` Source:
the gap-audit iteration (docs/iterations/2026-06-24-01-gap-audit-tiutni/index.md).

## Proposed direction
When refusing a duplicate read, **return the prior result's content** (or a pointer
the broker auto-expands) rather than only an error.

## Acceptance hint
A duplicate read returns the cached content (or an auto-expanding pointer) instead
of a bare refusal, and the leaf proceeds without stalling.

## Resolution

> **Fixed-pending-live-proof (2026-07-06):** the F-64 duplicate-read guard now
> caches each read-only tool's successful output (keyed by dupKey) and, on a
> byte-identical repeat, hands that content back inline behind a
> `[duplicate read — cached result …]` prefix instead of a bare refusal, so the
> leaf proceeds. The tool-call event stays `outcome:'refused'` (still not
> dispatched, not budget-debited) with a reason noting the cache was served. The
> cache is released in lockstep with the dedup guard on eviction and
> write-invalidation, so no stale content is served after a write.

**2026-12-30 — two gaps found by live runs, and fixed.** In
[runs 4 and 6](../iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md),
33 repeated reads got their cached answer and 16 got the bare refusal. All 16 repeated a
read of a path that did not exist: a failure armed the guard and
left nothing to serve. A failed read may now be asked again. The guard also outlived the
answer it held: after a write, a read of a line range or a directory listing still
returned the old content. A write now releases every read whose answer it may have
changed.

Remaining proof: a live run whose repeated reads are all served or run again.
