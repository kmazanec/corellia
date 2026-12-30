---
type: adr
title: "ADR-059: the first commit is opt-in and fixed; the last mile stops at a kit a human runs"
description: The factory delivered increments and nothing else — it could not start a repo, and it stopped at a PR. An explicit greenfield flag now gives an empty directory one deterministic first commit, and the root split of a tree that forks from that commit must scaffold the project before anything builds on it. At the other end a prepare-deploy goal writes a config, a deploy script, and a checklist, and a gate proves their safety by reading them. The factory still holds no deploy grant and never runs the script.
tags: [adr, greenfield, scaffold, bootstrap, deploy, front-door, split, goal-types, security]
timestamp: 2026-12-30T00:00:00Z
---

# ADR-059: the first commit is opt-in and fixed; the last mile stops at a kit a human runs

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (one optional field on `CommissionInput`)
**Relates to:** ADR-016 (one worktree per tree), ADR-020 (stack-agnostic text
scans), ADR-026 (`CommissionInput`), ADR-031/032 (milestone loop, runnable
criteria), ADR-045 (deploying the factory itself, a separate matter)

## Context

A tree's worktree forks from the target repo's HEAD, so a target with no commits
has nothing to fork. And the factory's last act is a PR, so "deployed and
reachable" was outside its model. A human did both ends by hand.

Three things make the front end awkward:

- **Creating a repo is destructive when aimed wrongly.** A `git init` in a
  mistyped path, or nested in another repo, is hard to notice and hard to undo.
- **Declared scripts are checked at admission**, but a scaffold creates the
  scripts. Acceptance criteria are minted before any code exists, and may cite
  only declared scripts.
- **Every build goal in an empty repo needs files no one has written.** A split
  that forgets this fans out into work that cannot succeed.

At the back end, the constitution forbids any grant matching `deploy`, and the
PRD lists deploying as out of scope.

## Decision

### The first commit

- `CommissionInput.greenfield: true` asks for it. It is never inferred. Over HTTP
  it must be a boolean, so the string `"false"` is an error and not consent.
- `bootstrapRepo` creates no directory. It refuses a path that is missing, is not
  a directory, has anything in it, is inside another repo, is a linked worktree,
  or already has commits, other refs, or staged files. A refusal writes nothing.
- The commit is the same in every repo: fixed content (a `.gitignore`), identity,
  and date, built from plumbing commands that run no hooks. Its SHA is a constant.
  A retried commission recognises its own bootstrap, and the decide path
  recognises an empty project, with no marker file and no new event.
- `openTreeWorktree` refuses a target with no commit, and writes nothing there.

### The scaffold

- `scaffold-project` (build) writes the least project that installs, typechecks,
  and tests green around one contract file. Its gate runs the project's own
  scripts in the worktree, in that order, and rejects a script that cannot fail,
  a contract that does not export what the spec names, and a contract no test uses.
- A greenfield tree declares `setup`, `typecheck`, and `test` as npm scripts by
  default; a commission's own entries win. Admission does not check that they
  exist. This is how criteria can cite a script the tree has yet to write.
- When a root goal's tree forks from the bootstrap commit, the engine holds its
  split to "scaffold first". It adds missing dependency edges itself, because
  their answer is determined. It sends back a split with no scaffold, with two,
  with a build child ahead of it, or with undeclared script names, because those
  are decisions. The knowledge-coverage gate is skipped: there is nothing to know.

### The deploy kit

- `prepare-deploy` (deliver) writes three files for a target the commission
  names. It holds `fs.read` and `fs.write` only.
- The gate never runs the script, not even to watch it refuse, because a script
  with a broken guard is the one that would deploy. The guard has one accepted
  form, checked from the text, with nothing but `set` options ahead of it.
- No other file but prose may contain `--confirm-deploy`, so no package script,
  test, or CI job can give a human's confirmation. The leaf shell refuses a
  command that contains it.
- Findings give a file, a line, and a kind, never the text found there. They go
  to the event log, and the kit under inspection may hold the secret.

## Tradeoffs

- **One guard form** rejects scripts that are safe but written differently. The
  skill file gives the exact text, so the cost is a retry.
- **The TOML and YAML readers are our own**, since `src/` takes no dependencies.
  They cover what provider configs use and reject the rest (YAML anchors and
  tags, multi-line flow values). A valid file can be refused; a broken one should
  not pass.
- **Env and secret scans are text patterns.** Env reads are over-inclusive: a
  mention in a comment asks for a checklist line. A read by a computed name cannot
  be listed, so the checklist must name the file. A secret with an ordinary name
  and no known shape can still get through; `critique-code` and the PR review
  stand behind the scan.
- **The shell refusal is a second barrier, not a proof.** A leaf with a shell
  could assemble the flag from pieces. What stops a real deploy is that leaves run
  without the factory's secrets.
- **The scaffold's install runs package code**, with network access and with the
  factory's secrets removed from its environment, as for any declared script.

## Consequences

- The factory still never merges. After a greenfield run the human merges the
  tree's branch and installs, and later commissions drop the flag.
- A greenfield repo has no remote, so `open-pr` cannot succeed until a human adds
  one.
- The daemon answers 202 before admission finishes, so a refused greenfield
  commission over HTTP is not reported to the caller, as with a missing declared
  script today. `commission:run` reports it. The console's form does not offer
  the flag.
- **A ladder may repeat a tier.** Retry position was looked up by tier name, so a
  ladder such as `[high, high]` returned to its first rung on every failure. Only
  the repeated-failure guard could end it, and that needs two identical findings,
  which script output with timings never gives. Position is now counted from the
  rung that failed. This also bounds `improve-factory`, which has the same ladder.
- Not built: a provider adapter that performs a deploy. That needs a deploy grant,
  and so a change to the constitution and the PRD.
