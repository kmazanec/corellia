---
type: iteration
title: "28.21 — Console: events of a bounded size, and the lines each file changed"
description: The last two buildable parts of the operator console — a cap on the size of the events it streams and serves, with the whole event on demand and nothing queued for a slow reader, and a diff per changed file that the engine records when a run ends, with credentials withheld.
tags: [console, events, sse, back-pressure, diff, secrets, review, adr-050, adr-051]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.21 — Bounded events and per-file diffs

Finishes the buildable part of
[operator-console-ui](../../issues/operator-console-ui.md). The sizes and the slow-reader
rule are recorded in [ADR-051](../../adrs/ADR-051-control-plane-worker-split.md) § Liveness.

## What landed

- **Smaller events.** `console/server/src/events/wire-event.ts` cuts an event over
  16 KiB for both list routes and the job stream. `GET /jobs/{id}/events/{seq}` serves
  one whole. List answers stop at 4 MiB and say whether there is `more`.
- **Slow readers.** `console/server/src/api/live-stream.ts` runs every stream. It makes a
  message only when the last was taken, and disconnects a reader that takes nothing for
  30 seconds. Access is checked again during a long replay too.
- **The diff.** `src/engine/change-diff.ts` records a new event, `diff-recorded`, when a
  tree is collected and when it is kept. `GET /jobs/{id}/artifacts/diff?path=` serves one
  file's, and the job's changed files open to it.

## Decisions

- **The diff comes from git when the run ends.** The worktree and its base are both there
  then. A push would be too late: many jobs never push, and a blocked one is where the
  lines matter most.
- **It is a new event, not a field.** Old logs parse as before, and neither `conform` nor
  `replay` looks at it.
- **Every line shown is searched for credentials**, removed and unchanged ones included,
  because the secret gate judges only what a change adds, and a tree it refused is recorded
  too. Both versions of the file are searched whole, with the scan that already decides
  what may go to an embedding provider. A line that may hold one says so in place of its
  text. The line git quotes after a hunk header is dropped. A file named like a credential
  store is not opened; code and prose about credentials is read line by line.
- **Limits:** 1,000 characters a line, 32 Ki characters a file, 256 Ki a tree, 200 files,
  and no file over 2 MiB. Whatever is cut or left out says why. Binary files are named.
- **Git attributes are not believed.** A repo could otherwise mark a text file binary to
  hide its change.
- **A resumed stream starts one id earlier.** An event exactly 1,000 ids late was still
  being waited for, but was not replayed.

- **A snapshot sees an edit made right after an add.** `snapshotWorkingTree`, which the
  secret gate and the review manifest read too, copied git's index under a newer time. An
  edit of the same length, in the same second as the last add, then passed for no change.

## Proof

- `console/server/test/large-events.test.ts`: shortened and marked on each route, whole on
  its own, the same tree and spend, events built to resist cutting, and a real socket that
  stops reading and is then resumed without a gap.
- `tests/engine/change-diff.test.ts`: a credential on a removed, added, unchanged, and
  heading line, the middle of a private key, limits, binaries, renames, and kept trees.
- `console/server/test/authorization.test.ts`: both new routes answer 404 for a hidden job.
- `tests/library/git-snapshot.test.ts`: the edit made right after an add.
- `tests/replay/replay-run.test.ts`: a log with the new event replays the same.
- Looked at in Chromium at 1280 and 390 pixels, on a log written by the engine's own
  finalization.

## What remains

- **Live proof** against a run with a real model.
- **The control plane still holds the whole log in memory.** The cap is on what it sends.
- **A diff lists its first 200 files.** Later ones show their line counts, or, when the work
  was kept and not gathered, only how many there are.
