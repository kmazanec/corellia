---
type: log
title: Corellia change log
description: Reverse-chronological log of Corellia's build. Completed work references an iteration or ADR; undone work lives in docs/issues/.
timestamp: 2026-12-30
---

# Corellia log

OKF change log — newest first. Each entry is terse: **completed** work points at
the [iteration](iterations/index.md) or [ADR](adrs/index.md) that owns the detail;
**undone** work lives as an [issue](issues/index.md) and is not narrated here.

This file replaces the former `STATUS.md`. Forward strategy is no longer a
standalone roadmap — it lives as open issues.

## 2026-12-30

- **The factory follows its pull requests** (ADR-066). A failing check, a reviewer's comment, or
  a conflict becomes a revision on the same branch until a person can merge it, and how it ended
  labels every run that built it. Two reviews found 27 problems, 26 of them fixed.
  `observe-pr-outcomes` and `follow-pr-through-review` → fixed-pending-live-proof. Filed:
  `tree-dependencies-follow-the-branch`, `replay-stops-at-structural-floor`.
  [Detail](iterations/2026-12-30-02-roadmap-wave/23-seeing-a-pull-request-through.md).
- **Bounded events and per-file diffs** landed in the console. Large events go out
  shortened, with the whole one on demand, and each changed file opens to its changed
  lines, credentials withheld. `operator-console-ui` → fixed-pending-live-proof.
  [Detail](iterations/2026-12-30-02-roadmap-wave/21-bounded-events-and-diffs.md).
- **A job names its model key, and a repo can be removed.** Org admins see which stored key
  a job ran on. Removing a repo ends its waiting jobs, and workers delete their clones of it.
  `org-model-api-keys` and `repo-selection-and-on-demand-workers` → fixed-pending-live-proof.
  [Detail](iterations/2026-12-30-02-roadmap-wave/22-the-jobs-key-and-removing-a-repo.md).
- **A refused model key ends the run**, whoever owns it (ADR-018). Live run 10 went on for
  two minutes after its key was refused, and logged verdicts no judge had given.
  [Detail](iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md).
- **Two security reviews** of the wave found 22 problems, all fixed. Ids decide who a person
  and a repo are, a job another worker took stops, a tool's path is judged by where it leads,
  the commit that was scanned is the one pushed, and a job's ceiling covers all its runs.
  `improvement-loop-on-the-queue` → fixed-pending-live-proof: an improvement job reads the
  product repo's memory before it adds to it. Filed: `git-lfs-files-not-delivered`.
  [Detail](iterations/2026-12-30-02-roadmap-wave/20-security-reviews.md).
- **Repo knowledge in deployment** landed (ADR-065). The daemon and workers map a repo
  before they plan, and later jobs reuse the map from any clone or worker. Learning is held
  to a third of a job's budget. `knowledge-gate-off-in-deployment` → partially-fixed: the
  measured comparison remains. [Detail](iterations/2026-12-30-02-roadmap-wave/19-knowledge-in-deployment.md).
- **Console settings screens** landed, live proof pending. Orgs, model keys, repos, spend
  caps, billing, the factory's markup, and the proposal queue have pages, so a script is no
  longer needed for them. Two checkouts at once now open one page.
  [Detail](iterations/2026-12-30-02-roadmap-wave/18-console-settings-screens.md).
- **Four issues proven by a run through the daemon**, and deleted
  ([28.00](iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md), run 8).
  `greenfield-criteria-grounding`: criteria for an empty directory froze without one
  read. `daemon-declared-scripts`: they cite the commission's own `smoke` script, which
  ran against the round's worktree. `factory-authors-iterations`: the delivery wrote its
  record, catalog row, and log line. `out-of-scope-edit-enforcement`: the delivery listed
  each file its goals touched against the scope; run 6 had shown writes outside it refused.
- **Three issues closed**, two of them by the live runs in
  [28.00](iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md).
  `event-log-conformance-check`: `corellia conform` passes on five real logs.
  `descriptive-commit-messages`: both collected commits name the intent and the goals
  behind it. `tier-band-semantics`: settled by ADR-061 and held by lint, so no run was
  needed.
- **Spend caps and metered billing** landed as an API (ADR-063). Monthly caps on an org,
  its users, and its house-key use hold jobs at claim and lower their ceilings. An org
  with a payment method can run on the house key at cost plus a markup, billed through
  Stripe. Issue `metered-billing-house-key` awaits a run against a Stripe test account.
  [Detail](iterations/2026-12-30-02-roadmap-wave/17-metered-billing-and-caps.md).
- **The loop tells the truth** landed (ADR-008, 010, 031, 032 amended; live proof
  pending). A commission's own checks bind, failures older than the tree are reported
  and not charged to it, and a question for a person waits 24 hours for one, in the
  daemon and on the job queue alike.
  [Detail](iterations/2026-12-30-02-roadmap-wave/14-the-loop-tells-the-truth.md).
- **Console work views** landed (live proof pending). Each job has an artifacts page
  built from its events, goal types have stats limited to the jobs the reader may see,
  queued jobs say why they wait, and the commission form takes outside needs and
  greenfield. `operator-console-ui` stays partially-fixed.
  [Detail](iterations/2026-12-30-02-roadmap-wave/15-console-work-views.md).
- **Listener channels and triage** landed (ADR-055, live proof pending). Findings of
  finished jobs, merges, failing CI, and labelled issues wait as proposals; approving
  one queues one job on the terms a commission would run on. A merge proposes a refresh
  of just the repo knowledge it outdated. `listener-missing-channels` →
  fixed-pending-live-proof.
  [Detail](iterations/2026-12-30-02-roadmap-wave/13-listener-channels.md).
- **The structure flywheel turns** (ADR-011 amended, live proof pending). A split that
  delivered is shown to the next goal of its shape, however worded; one whose trees
  failed is not. Memos hold no text from any repo, so every worker shares them.
  `corellia patterns` shows what is ready to sign. `structure-flywheel-barely-turns` →
  fixed-pending-live-proof.
  [Detail](iterations/2026-12-30-02-roadmap-wave/16-the-structure-flywheel.md).
- **Repo-agnostic workers** landed (ADR-064, live proof pending). A managed worker
  clones any registered repo with the job's own token and opens its PR against the
  registered default branch. An outage delays a job instead of blocking it.
  [Detail](iterations/2026-12-30-02-roadmap-wave/12-repo-agnostic-workers.md).
- **Org settings and the repo registry** landed as an API (ADR-054). Org admins save
  model keys, checked with the provider and sealed, and a factory admin grants the
  house key. Admins enable and configure repos, which follow GitHub's renames and
  revocations. A commission without an enabled repo and a usable key is refused before
  it is queued. Screens and the live proof remain.
  [Detail](iterations/2026-12-30-02-roadmap-wave/11-org-settings-and-repo-registry.md).
- **Observability and replay** landed. A LangSmith trace adapter shares one projection
  with OTLP. `corellia replay` re-runs today's engine over a recorded run and reports
  the first difference. Outcome labels reach the Postgres log and cover the whole tree.
  Issue `observability-pluggable-tracing` awaits a trace sent to a real backend.
  [Detail](iterations/2026-12-30-02-roadmap-wave/09-observability-and-replay.md).
- **Memory governance** landed (ADR-060, live proof pending). Leaves state lessons and
  name the memories they used, and only those are credited. Every write is checked
  for contradiction, and a trusted memory is never displaced by a new claim.
  `corellia consolidate` merges near-duplicates.
  [Detail](iterations/2026-12-30-02-roadmap-wave/10-memory-governance.md).
- **Semantic retrieval** landed (ADR-057, live proof pending). Leaves can search the
  target repo by meaning and get ranked pointers. Off until an embedding model is
  configured, because it sends repo text to a provider.
  [Detail](iterations/2026-12-30-02-roadmap-wave/08-semantic-retrieval.md).
- **Greenfield and the deploy kit** landed (ADR-059). `greenfield: true` takes an
  empty directory to a scaffolded, test-green branch; `prepare-deploy` writes a
  config, a script, and a checklist that a human runs. `greenfield-bootstrap` →
  fixed-pending-live-proof; `deployment-to-live-url` → partially-fixed (a provider
  adapter remains). [Detail](iterations/2026-12-30-02-roadmap-wave/06-greenfield-and-deploy-kit.md).
- **Four deterministic gates** landed (live proof pending): a secret-value scan on
  build leaves, pushes, and emission; risk matching by path segment; a review
  manifest in the log and the PR body; and grounded criterion anchors that may move
  once on evidence (ADR-062). Issues `secret-value-diff-gate`,
  `collect-review-manifest`, and `frozen-anchor-criteria-guess-identifiers` →
  fixed-pending-live-proof. [Detail](iterations/2026-12-30-02-roadmap-wave/04-gates.md).
- **Improvement loop on the queue** landed (ADR-056): a blocked job queues one
  improvement job, which waits for product work and stops with the envelope.
  `improve-factory` can reach a PR (scripted model). Repo-specific lessons are not
  yet stored; no live run yet. [Detail](iterations/2026-12-30-02-roadmap-wave/03-improvement-loop-on-the-queue.md).
- **The outside world** landed (ADR-058, live proof pending). `fetch_resource`
  vendors a file from an allow-listed host; `ground-fact` records a value with a
  verified citation. Issues `external-asset-acquisition` and
  `ground-fact-external-knowledge` → fixed-pending-live-proof.
  [Detail](iterations/2026-12-30-02-roadmap-wave/05-external-world.md).
- **GitHub App identity** landed (live proof pending). People sign in to the
  console with GitHub and see or steer only the jobs of repos they can read or
  push to. The deploy stack publishes on loopback only. ADR-052.
  [Detail](iterations/2026-12-30-02-roadmap-wave/01-github-app-identity.md).
- **Per-job credentials** landed (ADR-053, live proof pending). A worker runs
  each org job on that org's model key and a GitHub token for its one repo; a
  missing or refused credential ends the job `blocked` with a reason. The
  console half of `org-model-api-keys` remains.
  [Detail](iterations/2026-12-30-02-roadmap-wave/02-per-job-credentials.md).
- **The factory runs its own backlog** (live proof pending). Issues are
  commissioned by slug, deliveries record their evidence, and lint checks docs
  routing, catalogs, and goal-type bands (ADR-061; ADR-034/035 amended).
  [Detail](iterations/2026-12-30-02-roadmap-wave/07-factory-runs-its-own-backlog.md).
- **The milestone loop ran live.** One commission delivered and one halted
  honestly on an impossible requirement; seven engine defects found and fixed.
  The pull request half of the proof remains.
  [Detail](iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md).
- **A plan for autonomy** — [autonomy.md](autonomy.md) ranks what would make the
  factory run itself, from an audit of the design against the code; 15 issues.
- **Resolved issue `test-suite-parallel-load-timeouts`** — the suite's deadline
  is now one 60s hang detector instead of a dozen per-test speed limits, and
  every test file runs in its own process so env mutation cannot cross files.
  Three full suites run at the same time on a four-core machine all exit 0.

## 2026-09-24

- **Iteration 27 — The fleet in containers** landed (live proof pending). A
  control plane image, a `fleet` compose profile (control plane plus worker
  replicas) in both compose files, CI publishing `corellia-console`, and
  `scripts/deploy.sh --fleet`. Running it in Docker found and fixed two bugs: a
  parked job's affinity outlived its worker, so a redeploy stranded it; and the
  containerized daemon never set `CORELLIA_REPO_ROOT` to its mounted repo.
  Issue `fleet-compose-deploy` → fixed-pending-live-proof.
  [Detail](iterations/2026-09-24-03-fleet-compose/index.md).

## 2026-09-23

- **Iteration 26 — Job queue and single-job workers** landed (live proof
  pending). ADR-051 Phase 2: a Postgres job queue behind a `WorkerLink` /
  `JobQueue` contract (memory, raw-pg, and Drizzle implementations held to one
  suite), a `npm run worker` process that runs one whole job at a time through
  its own Listener, job/worker-stamped events with NOTIFY, and console
  commands to commission, answer, and cancel jobs, with a fleet view. Filed
  `improvement-loop-on-the-queue` and `fleet-compose-deploy`.
  [Detail](iterations/2026-09-23-04-job-queue-and-workers/index.md).
- **Iteration 25 — Operator console, read side** landed (live proof pending).
  ADR-050 puts the console in `console/*` workspaces so the factory stays
  zero-dep; ADR-051 sets the deploy shape: one control plane, many single-job
  workers over shared Postgres. The goal tree is now a shared data projection
  (`src/eventlog/goal-tree.ts`). A Hono + Drizzle control plane serves jobs,
  trees, events, and goal detail over REST + resumable SSE, and a React SPA in
  the Plate aesthetic shows them live. Issue `operator-console-ui` →
  partially-fixed.
  [Detail](iterations/2026-09-23-03-operator-console-read-side/index.md).
- **Backlog audit + issue lifecycle enforced.** 18 issues had fix notes on main
  but still said `open`; the catalog carried no status. Issue status is now a
  closed lifecycle (`open` → `partially-fixed` → `fixed-pending-live-proof` →
  deleted + logged), every non-open issue carries a `## Resolution` section, and
  the catalog shows each issue's status. `npm run lint` fails on drift
  (`src/library/issue-backlog.ts`). The factory moves issues with the new
  brokered `update_issue` tool (`src/engine/issue-updates.ts`). Statuses
  re-audited against the code: 19 moved to fixed-pending-live-proof, 7 to
  partially-fixed, 3 resolved (below). Detail:
  [issues/index.md § Lifecycle](issues/index.md).
- **Resolved issue `auto-prune-blocked-worktrees`** — the boot-time worktree
  reaper was live-proved when an accidental SIGTERM hit daemon proof run 5
  (2026-07-07 entry below).
- **Resolved issue `knowledge-self-validation-gaps`** — all seven knowledge
  categories self-validate at promotion (`src/library/knowledge-checks.ts`:
  deps, credentials, design-system added), with broken-artifact tests for each.
- **Resolved issue `behavioral-fixture-library`** — five fixture pairs in
  `fixtures/` each prove a deterministic gate catches the defect and passes the
  clean twin in the normal vitest suite, with `fixtures/README.md` naming the
  gate each pins (the secret-value pair rides on
  [secret-value-diff-gate](issues/secret-value-diff-gate.md)).
- **Iteration 24 — shell scope escapes** (the two residual C1 holes). A
  `run_command` that changes files outside the leaf's scope is now logged as
  `scope-escaped` and named back to the leaf. A milestone round with a stray
  out-of-scope path commits its in-scope work instead of silently freezing HEAD
  for every later round. Surfaced, not reverted (siblings share the worktree).
  Detail: [iteration 24](iterations/2026-09-23-02-shell-scope-escape/index.md).
- **Iteration 23 — per-tree declared scripts** (hand-built fix for
  daemon-declared-scripts). A commission's `declaredScripts`/`declaredCaptures`
  now ride the root goal and layer over the engine's defaults for that tree;
  the daemon's defaults come from `CORELLIA_DECLARED_SCRIPTS`. The step-7 proof
  target `example-word-count` declares an operator-owned `smoke` check, so its
  convergence can be judged on behavior. Live proof pending (with iteration 22).
  Detail: [iteration 23](iterations/2026-09-23-01-daemon-declared-scripts/index.md).
- **Iteration 22 — greenfield criteria grounding** (hand-built fix for the runs
  4-6 stuck point). The criteria leaf wasn't just over-reading: it was told to
  write files it had no tool for, never shown the declared check names the gate
  enforces, and never told its scope didn't exist. All three fixed in the step
  loop; live proof pending. Filed
  daemon-declared-scripts (daemon trees can
  mint only `{ file }` criteria). Detail:
  [iteration 22](iterations/2026-09-23-00-greenfield-criteria-grounding/index.md).

## 2026-07-07 (proof runs 4-6 — the daemon gauntlet)

- **Six daemon proof runs hardened four mechanisms and isolated one design
  gap.** Runs 4-6 (`proof-word-count-{4,5b,6}`, ~$2 each) on the merged wave:
  the qwen cheapest-in-band defaults stalled structured calls 4-12 min, so the
  catalog got its first signal-driven correction (qwen re-tagged `weak`, a
  `BASELINE_NEEDS` minToolCalling floor on automatic resolution, defaults back
  to the proven deepseek trio — ADR-044 amendment); the high band finally got
  the 300s request headroom the ee51401d note assumed; the tree deadline now
  bounds every run exactly (31-34 min on 30-min grants vs the 105-min overrun
  of run 1); and a two-stage read-without-emit steer joined the explore
  economy. An accidental SIGTERM mid-run-5 also live-proved ADR-026
  preservation and the boot-time worktree reaper. **The remaining gap is
  design, not robustness:** the implement leaf built and judge-passed the
  greenfield CLI in ~2 min in every completing round, but
  `author-acceptance-criteria` cannot ground verify-on-read criteria for an
  empty-scope deliverable — it surveys the host repo 50-92 reads until the
  deadline (0/0 criteria, six runs). Filed as
  greenfield-criteria-grounding
  (severity high; the spec-grounded greenfield mode is the proposed fix).
  Destroyed three fully-proven issues per OKF discipline:
  deploy-the-factory-end-to-end, per-project-event-log-path,
  model-capability-signal.

- **Remote deploy proven on devforward-web-1.** `scripts/deploy.sh` took the
  GHCR image to the Hetzner box end-to-end: pull → drain → recreate →
  `/status` 200; a Postgres marker survived container replacement; rollback to
  the prior tag verified. The first attempt surfaced (and fixed) a real
  packaging bug: postgres:18 refuses the legacy `/var/lib/postgresql/data`
  mount (compose files corrected). GHCR access is via host-side `docker login`
  (package still private).

## 2026-07-07 (merge + live proofs)

- **Iteration 21 merged to main** (`bfaf6a4`, rebased over the runs-13–22
  robustness wave; full suite green, 2,146 tests, exit 0) and the deployment
  proofs ran: the first CI run built and pushed
  `ghcr.io/kmazanec/corellia:{latest,sha-bfaf6a4}` (2,146 tests green on the
  runner), and a live daemon commission (`proof-word-count`, POST /intents →
  autonomous tree) proved the front door, the per-repo default event-log path,
  `corellia logs --follow` on a live run, and the OTLP exporter end-to-end
  (real spans over HTTP: one trace, nested child spans, honest ERROR status —
  the ADR-047 repair rung visibly fired mid-run). The run itself BLOCKED and
  exposed an ADR-046 enforcement hole: the tree deadline was only checked
  between attempts, so a leaf grinding provider stalls ran ~90 min past a
  15-min grant, and the milestone loop kept starting rounds of instantly-dead
  children. Fixed same-day (ADR-046 amendment): the step loop checks the tree
  deadline at every step boundary and the milestone loop halts with
  `halt-deadline` at the round boundary. Remote-host deploy proof deferred:
  no Hetzner host reachable from this machine; needs the operator to name the
  target (one command once named — see docs/deploy.md).

## 2026-07-07 (later)

- **Runs 20–22 — every goal green; 9/11 criteria; only anchor guesses left.**
  Two final transport-classification leaks fixed: a timed-out EMIT call lost
  its error kind through stringification (`runNoToolBrainStep` now carries a
  transport flag into the step-loop failure), and undici's "terminated"
  (socket destroyed mid-body-read, thrown OUTSIDE the request retry) matched
  no heuristic — one shared `isTransportErrorLike` predicate in the contract
  now covers every seam, and response-body reads retry like requests. **Run 22
  then ran clean end to end: zero blocks, all five goals passed (criteria,
  implement, judge-acceptance, open-pr, fix round), 9/11 criteria met across
  two milestone rounds.** The two unmet are round-0 anchor guesses about
  identifier names the implementation legitimately named differently — filed
  as [frozen-anchor-criteria-guess-identifiers](issues/frozen-anchor-criteria-guess-identifiers.md).
  Deliverable preserved on `keep/live-tail-run22` (+1,376 lines: live-tail,
  live-view, log-view, three test files, CLI wiring, OKF close-out).

- **Runs 13–19 — the criteria-emit hang finally isolated and fixed; the
  milestone loop iterates for the first time.** The `author-acceptance-criteria`
  emit had hung at every tier in every run since run 1. Isolated by elimination
  across runs 13–17: not the schema's `oneOf` (flattened, run 13 still hung),
  not `strict` grammar (relaxed, run 14 still hung), not `json_schema` at all
  (switched to `json_object` + schema-in-prompt, run 15 still hung) — the hang
  was **tool-call history sent in a tool-less request**; providers' chat
  templating wedges on that shape. Tool-less requests now render history as
  plain text. Supporting fixes: one same-tier retry for a transport failure at
  the top rung (single-rung types were one hang from death); a step timeout
  recovers in-loop (evict + forced emit) instead of failing the attempt.
  **Run 18 then minted 11 criteria and iterated the milestone loop at 7/11
  passing — the first criteria assessment in eighteen runs** — with 8 goals
  passing including code-shape critique and open-pr. Its 4 dead criteria drove
  two author-time fixes: `{script}` names validate against the declared set
  (as `{capture}` already did), and bare `{file}` existence checks tolerate
  directories. Run 19 confirmed: criteria minted first-try, all runnable, the
  suite-green criterion genuinely running the full suite in the worktree; it
  died on a strict-judge characterize non-convergence plus a flaky test (now
  given a real timeout).

## 2026-07-06

- **The cloud-ready wave (iteration 21, `feat/cloud-ready`, ADR-044…048).**
  Nine features hand-built in one orchestrated pass on parallel worktree
  branches, reviewed and folded with linear history — closing the gap between
  the factory and unattended cloud operation. Shipped: the end-to-end deploy
  path (dockerignore, docker scripts, first CI → GHCR, published-image compose,
  SSH deploy/rollback script, ops runbook — ADR-045); the capability/cost-tagged
  model catalog replacing the three hardwired tier env vars, with per-model
  endpoints for local models, authoritative pins, and a per-tier tool-call
  failure signal (ADR-044); wall-clock as one tree-wide deadline, ending
  per-leaf starvation in wide fan-outs (ADR-046); `corellia logs --follow` +
  the EventSink fan-out with stdout and dependency-free OTLP exporters; the
  integrate-edge repair rung (ADR-047); the structural floor for null
  comprehension dives; ship-what's-green partial delivery (ADR-048);
  empty-artifact diagnosis in `produce()`; and five ergonomics fixes
  (duplicate-read cache, per-repo log path, worktree reaper, descriptive
  collect commits, files-touched-vs-scope event). Every touched issue is
  fixed-pending-live-proof; the proving runs (commission through the daemon,
  CI→GHCR push, clean-host deploy, OTLP into a real collector) are operator
  steps. Detail: [iteration 21](iterations/2026-07-06-19-cloud-ready-wave/index.md).
  New issue filed: `test-suite-parallel-load-timeouts`.

- **Live-tail commission runs 10–12 — the provider-robustness wave.** Each run
  died one layer deeper, each layer fixed and committed: run 10 confirmed the
  `author-acceptance-criteria` emit hangs at every tier — root cause the `oneOf`
  union in `ACCEPTANCE_CRITERIA_SCHEMA`, which providers wedge on under strict
  decoding (flattened, same posture as `DECISION_SCHEMA`); run 11 died on
  non-JSON HTTP response envelopes (now classified `transport`, laddered instead
  of failing the leaf); run 12 delivered its walking skeleton and
  characterization, then a timeout inside `brain.repair` — the last unguarded
  brain call — escaped as `child threw` (now falls through to tier escalation).
  Provider weather was the dominant failure source all day; every structural
  crash path surfaced by twelve runs is now guarded. Preserved partial:
  `tree/observability-live-tail-286fcc5a` (walking skeleton + live-tail module);
  run 7's fuller deliverable remains on `keep/live-tail-run7`.

- **Live-tail commission runs 8–9 + the transport-failure fix wave.** The
  judge-input fix landed (judges now assess the worktree's delivered state —
  the merged files artifact derives from the branch diff, one authoritative
  content per path). Run 9 validated it: characterize, implement,
  judge-integration ("finished-run view unchanged"), and open-pr all passed;
  what killed the root was provider flakiness — step-loop timeouts and empty
  judge responses isomorphic-blocking. Fixed:
  `provider-timeout-isomorphic-block` (transport failures classify as
  `transport`, never isomorphic-block, and non-convergence blocks carry their
  cause), plus empty LLM responses fall back to the mid model. The
  worktree-invisible issue's judge half is now closed in code; both issues are
  pending live re-proof.

## 2026-07-05

- **Live-tail commission runs 4–7** (folded into
  [iteration 20](iterations/2026-07-01-16-live-tail-commission-fixes/index.md)):
  three more robustness fixes at the decide/judge seams (schema-minimal
  decisions retry instead of killing the tree; unparseable judge verdicts
  degrade to a gating FAIL instead of crashing the runner), plus a flaky
  npm-spawn test timeout fix. Run 7 hit 6/7 acceptance criteria with the full
  deliverable on its preserved branch — the remaining gaps are the two open
  issues (worktree work invisible to the integration judge; provider timeouts
  isomorphic-blocking) and are now decisively evidenced.

## 2026-07-01

- **Iteration 20 — acceptance-floor fixes**
  ([iteration 20](iterations/2026-07-01-16-live-tail-commission-fixes/index.md)).
  Driving the `observability-live-tail` commission exposed four defects that made
  its acceptance bar structurally unpassable and crashed the runner's report:
  `{file}` acceptance criteria now read the round's worktree
  (`sandboxFileContains`, per ADR-031 §4.3) instead of the emitted artifact list;
  factory-initiated check scripts get a realistic 10-min ceiling instead of the
  30s model-tool cap; `code-shape` joins the default declared scripts; and
  `commission:run` mirrors returned artifacts under its out dir instead of
  throwing on repo-relative paths. New issues:
  `worktree-work-invisible-to-artifact-judges`,
  `provider-timeout-isomorphic-block`; fresh starvation evidence appended to
  `comprehension-region-wallclock-exhaustion`. The commission itself did not yet
  ship its live view — re-run pending on these fixes.

## 2026-06-30

- **Iteration 19 — runtime/visual verification rung**
  ([iteration 19](iterations/2026-06-30-17-runtime-visual-verification/index.md),
  [ADR-042](adrs/ADR-042-runtime-visual-verification.md)). The factory can now
  verify an acceptance criterion the script runner cannot — a rendered document,
  a running UI, or a driven endpoint — via a third `{ capture }` AcceptanceCheck
  arm backed by captures declared up front, with the same deterministic floor
  (`captureSucceeded`) and the same safety discipline (worktree-pinned, scrubbed
  env, time-bounded, loopback-only, constitution-linted `capture.run`) as
  declared scripts. A `fixtures/runtime-capture/` fixture proves pass-on-correct /
  fail-on-defect with no human eyeball. Also bounds the split-integration judge
  input that crashed run 9b at the 8 MB provider ceiling
  ([ADR-043](adrs/ADR-043-bound-integration-judge-input.md):
  `summarizeJudgeSubject` + degrade-on-terminal-error), and makes a live
  commission run observable (per-run event logs + `commission:watch`). Closed and
  deleted two issues: `visual-runtime-verification` and
  `judge-integration-input-size-blowout`.

## 2026-06-28

- **Iteration 18 — make-leaf progress**
  ([iteration 18](iterations/2026-06-28-20-make-leaf-progress/index.md)). Stops a
  make leaf from reading-but-never-delivering and then blocking with nothing
  salvaged: output-mode steering, a read-without-write nudge
  (`make-progress-nudge.ts`), a non-isomorphic retry that carries the prior
  rejection reason into the next prompt (`priorRejectionBlock`), worktree salvage
  on both the success path and the hard-block path
  (`worktree-salvage.ts` → blocked reports carry the partial diff instead of
  null), and an error-signature → fix repair-hint library (`repair-hints.ts`).
  Closed and deleted three issues: `freeze-contract-step-loop-stall`,
  `salvage-on-repeated-failure`, and `error-signature-repair-hints`.

## 2026-06-27

- **Iteration 17 — commission-run fixes**
  ([iteration 17](iterations/2026-06-27-21-commission-run-fixes/index.md)).
  Three bootstrap-driven fixes from driving the `visual-runtime-verification`
  commission through the front door: the per-commission spend ceiling is now
  threaded onto the root goal (a declared `ceilingUsd` is live, not dead
  metadata); `commission:run` wires a real broker/sandbox via `buildLiveEngine`
  so leaves get file/script tools (the first run had built nothing and
  false-passed); and a deterministic refusal floor
  (`src/engine/attempt/delivery-refusal.ts`) fails an artifact that states it
  cannot deliver, before any judge can pass it — preserving the ADR-032
  deterministic floor. Closed and deleted the `commission-runner-wires-no-broker`
  and `judge-passes-delivery-refusal` issues. The commission itself still does
  not deliver — it now blocks honestly on a `freeze-contract` step-loop stall,
  captured as [freeze-contract-step-loop-stall](issues/freeze-contract-step-loop-stall.md).

- **Iteration 16 — factory code-quality patterns**
  ([iteration 16](iterations/2026-06-27-18-code-quality-patterns/index.md)).
  Added deterministic code-shape evidence (`npm run code-shape -- <scope...>`)
  and injects scoped pressure hints into make-goal step-loop harnesses when the
  sandbox contains oversized files or functions. The shared build guidance now
  carries the lessons from the engine refactor: orchestration as table of
  contents, domain-verb modules, adapters for repeated callback wiring, explicit
  context objects where they clarify flow, and tests following ownership
  boundaries. Closed and deleted the `factory-code-quality-patterns` issue per
  OKF discipline.

## 2026-06-26

- **Bound a leaf's CONTEXT, not its read COUNT** ([ADR-041](adrs/ADR-041-bound-context-not-read-count.md)).
  Removed the explore-then-emit read-ceiling (force-emit after 16 reads): now that the
  working-memory bound keeps context bounded regardless of read count, the ceiling was
  redundant AND harmful — it force-emitted a partial RegionFacts from ~16 reads of a
  33-file region (tests/engine), which failed its dive-anchor gate → step-loop:failed →
  null → cascade-block (runs 15/16/17, deterministic not flaky). A leaf now reads what
  the region needs and emits when ready; non-termination is still backstopped by the
  warn-only tool-call cap and the tokens/dollar/wall-clock bounds. Reframed
  `_explore-economy.md` from a hard count to relevance guidance.

- **The build-leaf working-memory bound stops thrashing — bigger cap, summarize-on-evict,
  ranged reads.** A fully-fed implement leaf read 170 files across 46 evictions with 0
  writes (slice-C run 16): the ADR-036 bound evicted after ~6 of corellia's large files,
  blind-stubbed ~85% of context per pass, and read_file was whole-file only. Three fixes:
  raise `TRANSCRIPT_TOKEN_CAP` 60K→140K (+ keep 8 recent reads); add an optional
  `Brain.summarize` (low tier) so an evicted read leaves a distilled gist behind instead
  of a bare re-read invite (`evictTranscriptWithSummary`, engine-wired with token debit,
  blind-stub fallback); and give `read_file` `offset`/`limit` with a 400-line auto-bound
  so one giant file can't blow the cap. Partially closes
  [build-leaf-context-thrash](issues/build-leaf-context-thrash.md) (live re-proof pending).

- **The deep-dive size-split signal measures bytes, not only file count.**
  `repoShapeHint` fired only on `files >= 40`, missing a few-but-huge region:
  `tests/engine` (33 files but ~642KB / ~17K lines) deep-dived as one node, ballooned,
  evicted, and `step-loop:failed`, cascade-blocking every build leaf (slice-C run 15,
  $2.02, no code written). `countRegion` now sums bytes (cheap statSync) and the hint
  fires on EITHER bar (`files >= 40` OR `bytes >= ~450KB`) — the byte bound sits above
  `src/engine` (332KB, dives fine) and below `tests/engine`. Advances
  [comprehension-region-wallclock-exhaustion](issues/comprehension-region-wallclock-exhaustion.md).
  Also (run 15): the bare control-token form `<｜DSML｜` (no closing `>`) now strips
  (`884e8d9`), and the dive-anchor repair rung was proven — `dive-src-engine` repaired
  its hallucinated anchor in-attempt and emitted REAL (run-14's killer).

- **A mechanically-repairable deterministic failure routes through the repair rung
  instead of escalating the tier.** `DeterministicCheck.run` gained an optional
  `prescription`; `diveAnchorCheck` supplies one on a bad anchor, so a hallucinated
  `path:line` is re-grounded in-attempt (ADR-006) rather than re-rolled at the next
  tier into the same hallucination (the dominant wall in slice-C run 14). Partially
  closes [dive-anchor-hallucination-blocks-region](issues/dive-anchor-hallucination-blocks-region.md)
  (structural floor + model-capability signal still open). Also fixed a pre-existing
  full-suite flake: the two subprocess-heavy convergence flows
  (`convergence-eyes`/`convergence-taste`) timed out under parallel contention at the
  default 5s — given a 30s file timeout.

- **Iteration 15 — explore-then-emit consolidation** ([ADR-039](adrs/ADR-039-explore-then-emit-is-a-bounded-shape-and-scope-is-load-bearing.md);
  [iteration 15](iterations/2026-06-26-00-explore-then-emit-consolidation/index.md)).
  Three independent audits traced a string of slice-C stalls to ONE root cause — an
  explore-then-emit leaf reads the repo forever because its force-emit ceiling and
  read-economy teaching were comprehend-private by accident, compounded by scope never
  being load-bearing. Fixed at the design's altitude: ceiling keyed off SHAPE
  (`isExploreThenEmitLeaf`), read-economy shape-injected (`_explore-economy.md`), scope
  load-bearing via a per-type `requiresScope` property (zero test churn), safe step-loop
  dedup with the big collapse deferred (the mechanisms are each load-bearing). Plus five
  robustness fixes from driving slice C live: re-decided-satisfy no longer bypasses the
  mustDecompose guard, the decide prompt scopes producing children, the malform-reprompt
  fetch got its abort timeout, and a timed-out step is a transport incident
  (`StepTransportError`/`step-loop:transport`) not a logical `step-loop:failed`. **Proven
  live** (`live-self-6060bbf1`, $0.92): the author leaf that read 140 files to a timeout
  now bounds at exactly 16 reads; the root decomposes with scoped children; no wedge. The
  former `author-leaf-first-step-failure` issue is resolved + deleted. Slice C still
  unbuilt — knocked out by a slow provider endpoint, not a design pathology.

- **Provider control tokens stripped from tool-call args, not only content** (`ba4a9d1`).
  GLM/DeepSeek leak `<｜DSML｜>`-style tokens into the structured-emit tool-call
  arguments, not just the message-content fallback; `stripControlTokens` now runs on
  `tool_calls[].function.arguments` before parse. Found in slice-C run 14
  (`live-self-a6963719`): a contaminated `RegionFacts` emit collapsed `dive-src-engine`
  to a null artifact, starving the dependent build leaf. The run's *dominant* wall —
  a dive hallucinating `path:line` anchors the dive-anchor check rightly rejects — is
  filed as [dive-anchor-hallucination-blocks-region](issues/dive-anchor-hallucination-blocks-region.md);
  slice C remains unbuilt.

## 2026-06-25

- **Expert-persona layer for minted subagents** ([ADR-038](adrs/ADR-038-expert-persona-layer.md)).
  Cloned 12 domain-expert personas into `src/library/personas/` under generic names
  (go-expert, rust-expert, typescript-expert, …; provenance kept in frontmatter), added one
  shared pure selector (`src/library/personas.ts` — scope+type → ordered persona keys, LLM-free)
  and wired `renderPersonaBlock(goal)` into both mint paths: the brain's four roles via
  `systemPrompt` and the step-loop leaf's harness context. Derived from the goal, so no
  `BrainContext` plumbing. 23 selector tests; issue `expert-persona-subagents` deleted per the
  ephemeral-issue rule. Hand-built on main; not yet proven through a live run.

- **Iteration 14 — cascade + decide-robustness fixes from driving slice C**
  ([iteration 14](iterations/2026-06-25-21-cascade-and-decide-fixes/index.md)). Bundles
  ADR-037 + the mustDecompose re-decide (below) and the live runs that surfaced them.
  Fixed issues deleted per the ephemeral-issue rule (comprehension-oversplit-cascade,
  mustdecompose-satisfy-terminal-block, implement-read-paralysis — folded into the
  iteration record + ADRs). Re-run `live-self-481afacb` ($0.78, isolated store): the
  root **cleared and split correctly** into a slice-C decomposition (5 dives → author →
  2 implement → open-pr), ADR-037's fatal branch fired correctly — but
  `author-acceptance-criteria` **died at its first step** (`step-loop:failed`, 0 steps /
  0 tools / 0 produced), cascade-blocking the builders. New wall filed as
  author-leaf-first-step-failure (later resolved by
  [iteration 15](iterations/2026-06-26-00-explore-then-emit-consolidation/index.md)).
  Slice C is one wall further along, still unbuilt.
- **Build run `live-self-2e2ece33`** ($1.56, polluted shared store) — re-commissioned
  slice C to prove ADR-037. It did **not** reach ADR-037: the `deliver-intent` root
  returned `satisfy` on its **first** decision (8 completion tokens, defying the
  prompt that omits the satisfy shape), and the `mustDecompose` guard terminal-blocked
  it before any split formed. Surfaced a new gap (filed +fixed below); ADR-037 stays
  committed but unproven live. (Orphaned worktrees from this + an interrupted attempt
  cleaned up; primary `main` undisturbed. Aside: `out/events.jsonl` is a shared store
  across runs — pollutes the tree view/cost; noted for a per-run-store cleanup.)
- **mustDecompose guard re-decides once instead of terminal-blocking**
  ([iteration 14](iterations/2026-06-25-21-cascade-and-decide-fixes/index.md)).
  A `mustDecompose` root that returns `satisfy` is now **re-decided once** with a
  corrective nudge (`BrainContext.decideCorrection`); only a *repeated* satisfy
  terminal-blocks. The guard moved before the SPLIT EVAL so a corrected split is
  validated normally. `src/engine/engine.ts`, `src/contract/brain.ts`,
  `src/brains/llm.ts`; tests in `tests/engine/engine.test.ts`. Next: re-commission
  slice C (should now clear the root decision and finally exercise ADR-037).
- **ADR-037 — degraded dependency does not cascade-block** (the run-#9 fix). The
  dependency cascade (`src/engine/engine.ts`) gated on "does this dependency have a
  blocker"; it now gates on the dependency's **artifact**: a dependency that blocked
  but still produced a usable partial (run #9's `dive-tests` merged a valid
  `RegionFacts` despite one sub-dive's coverage nit) no longer hard-blocks its
  dependents — they proceed on the partial, the blocker is carried forward as a
  finding, and a `dependency-degraded` event records the decision. Only a dependency
  that produced **nothing** (`artifact === null`) still hard-blocks. Closes the
  cascade half of the former comprehension-oversplit-cascade issue (folded into
  [iteration 14](iterations/2026-06-25-21-cascade-and-decide-fixes/index.md))
  and the upstream half of [partial-delivery-on-blocked-dependency](issues/partial-delivery-on-blocked-dependency.md);
  unblocks slice C. Tests: `tests/engine/engine.test.ts` (degraded + fatal cases).
  The comprehension **over-split** itself is deferred (ADR-037 makes it non-fatal,
  not absent). Next: re-commission slice C through the factory.
- **Build run #9** (`live-self-76943fcd`, $0.48) — re-proved ADR-036 on slice C.
  **ADR-036 held**: the comprehension leaf that DID run (`dive-src-engine`, 34
  reads) stayed bounded at **74K tokens (run #8 ballooned to 117K), eviction fired
  3×, no truncation crash, and it EMITTED a converged artifact** — the exact run-#8
  failure mode is fixed. BUT slice C still didn't build, for a DIFFERENT reason: the
  root over-split (`tests` → 4 sub-dives), one sub-dive blocked, and the cascade
  starved the two implement leaves (`impl-steps`/`impl-wire`) before they ever ran
  (only `emitted` block events, 0 step execution). So `write_file=0` this run is the
  partial-delivery cascade + comprehension over-split, NOT the balloon. The
  hollow-emit gate correctly caught the characterization-not-code emit. ADR-036
  proven on the path it touched; the next wall is the cascade (already filed). Note:
  the leaf never used the `note` tool (0 notes) — eviction carried the bound alone.
- **Build run #8** (`live-self-cb6abfc2`, $0.56) — commissioned slice C ALONE (the
  engine integration steps). The implement leaf **read extensively (11 steps, 50
  reads) but wrote 0 files** before blocking (`step-loop:failed`) — no budget
  exhaustion, no salvageable code. Same can't-produce result as run #7's slice C.
  **Slice C is the genuine stuck point**: real engine surgery in the delivery hot
  path (modify engine.ts + a new module + tests, all consistent) that the factory
  comprehends but cannot produce across two attempts. The other 3 of 4 ADR-034/035
  mechanisms are built; this one is a hand-build candidate per the bootstrap loop.
  Worktree torn down; main undisturbed.
- **Build run #7** (`live-self-744d415d`, $2.51, 80% cache) — **the hollow-emit gate
  worked.** Commissioned the 3 remaining ADR-034/035 mechanisms; this time the
  slices did REAL write_file work (slice A: 6 writes + 20 script runs; slice B: 12 +
  10) instead of run #6's fake "pass" (slice A then did 0 writes). The judges caught
  slice C's absence honestly ("hollow emit — no actual code files written"). Salvaged
  + verified + landed **2 of 3 mechanisms** (commit 4ae7ced): the OKF **docs lint**
  (`scripts/lint-docs.ts`, wired into `npm run lint`, runs clean on our real docs/)
  and the **issue→CommissionInput reader** (`parseIssueToCommissionSeed`). 31
  factory-written tests pass; fixed 2 strictness gaps the blocked leaf left. Slice C
  (engine integration steps) was not built — still to do. Worktree torn down.
- **Hollow-emit gate added** (`src/engine/engine.ts`, commit 9bd1037) — the
  parent-eval gap Keith flagged: a make root could "succeed" while its children
  emitted plausible text / called open_pr without building anything (run #6's slice
  A). The integration judge reads text and can be fooled; now a deterministic gate
  at tree emission blocks a make root that produced NO real change (no in-scope
  worktree diff since the tree's base commit AND no files artifact). Counts changes
  vs. the BASE sha, not the moving HEAD, so committed milestone rounds still count
  (a first cut wrongly blocked legit convergence). 1506 green.
- **Build run #6** (`live-self-a2397f0f`, $1.17, 80% cache) — commissioned the 3
  remaining ADR-034/035 mechanisms (docs lint, issue→CommissionInput reader, engine
  integration steps) as explicit slices. **All 8 comprehension dives succeeded** (the
  wall-clock floor is proven), but **0 of 3 mechanisms were actually built**: slice A
  ("docs lint") did NO `write_file` calls (only `open_pr` ×2 + a 70-char text emit) —
  its ✓ was a hollow ship-wrapper, not the lint; slice B wrote 2 files then blocked;
  slice C never ran. (An initial read claimed the engine "reset away passing lint
  work" — that was a MISDIAGNOSIS: the engine `preserveTree`'d correctly, and the
  reflog reset was the operator's own teardown. Corrected on the
  [partial-delivery issue](issues/partial-delivery-on-blocked-dependency.md).) The
  real gap is the empty/no-real-work emit. Worktree torn down; main undisturbed.
- **PR [#7](https://github.com/kmazanec/corellia/pull/7) merged — the factory's
  `file_issue` tool shipped.** Build run #5 (`live-self-bd479522`, $2.46) opened
  the first real factory PR. It built a complete, sound 319-line `file_issue` tool
  (ADR-034) but its `implement` leaf emitted an EMPTY artifact, failed
  `artifact-present`, blocked, and the code was stranded uncollected. The tool was
  folded onto main (commit 37e898b) with the missing `docs.issues.write` grant on
  `investigate`, 11 tests, and **a fix to the gate that stranded it**:
  `artifact-present` now passes an empty artifact when the leaf actually WROTE
  files within scope (a tool-driven implement delivers via `write_file`, not
  returned text). 1506 tests green. Note: only the `file_issue` mechanism of
  ADR-034/035 is built; the engine integration steps, issue→CommissionInput
  reader, and OKF docs lint remain unbuilt.
- **ADR-034/035 build run #4** (`live-self-63daa9cf`, $3.21, 2.4M tokens) — went
  furthest yet: split into ~13 children, the **milestone loop ran 3 rounds**
  trying to converge, 8 of 12 dives succeeded. Blocked on the refined root cause:
  comprehension dives are **wall-clock-starved** — once the root fans out wide,
  ADR-030's subdivision gives each dive only ~94s, and 5 timed out (incl.
  `src/contract` at 14 files — NOT a size problem). The region-split fix (22a411e)
  didn't help because size wasn't the cause. Finding recorded on
  [the wall-clock issue](issues/comprehension-region-wallclock-exhaustion.md):
  comprehension needs a non-subdividing wall-clock floor (or narrower fan-out).
  Worktree torn down; main undisturbed.
- **ADR-034/035 build run #3** (`live-self-4b84f2d2`, $1.05) — the breakthrough
  run: the satisfy-prevention worked, the root SPLIT (no satisfy), `judge-split`
  PASSED first try into 6 proper vertical slices (4 `implement` + 2
  `improve-factory` — the factory correctly typed the self-modification slices),
  and it built far past the prior dead-ends. It blocked downstream: the `docs/`
  comprehension dive exhausted its wall-clock (~112s — `docs/` is now large after
  the OKF reorg) and that one failed dependency cascade-blocked all 6 build slices.
  Filed as [issue](issues/comprehension-region-wallclock-exhaustion.md) (a large
  region should split, not time out; + the cascade has no degraded path). Four
  engine fixes this session (decide-json, satisfy-guard, satisfy-prevention,
  CORELLIA_REFS) took the factory from "blocks at decision #1" → "splits and builds
  6 slices." Worktree torn down; main undisturbed.
- **Cannot-satisfy guard + decide-time prevention** for `mustDecompose` types
  (`mustDecompose` on `GoalTypeDef`/`deliver-intent`; engine guard + constitution
  lint; `BrainContext.mustDecompose` so the decide prompt omits `satisfy`). A
  re-commission of the ADR-034/035 build (`live-self-9e845f36`, $0.02) showed the
  guard working — but the brain decided `satisfy` on its FIRST decision, so the
  prevention was added on top: the decide prompt no longer offers `satisfy` to a
  root that cannot produce. Guard blocks the dead-end; prevention stops the brain
  reaching for it. Issue implemented and deleted; tests green.
- **improve-factory build of ADR-034/035 via `live:self`** (intent
  `live-self-3bf0f5b2`, $0.08) — commissioned the full design implementation.
  Decide cleared (the decide-json fix held under a large reference payload), and
  `judge-split` correctly rejected the first split for not being vertical slices.
  But the re-decide **collapsed to `satisfy`** — invalid for a `deliver-intent`
  root (no code tools), so it looped to a `step-loop:failed` block: no PR, nothing
  built, worktree at main's SHA. Filed as
  [issue](issues/deliver-intent-satisfy-coercion-block.md) — a real engine
  robustness gap (a code-tool-less root must never satisfy). Worktree torn down;
  primary `main` undisturbed.
- **Design-first self-build via `live:self`** (intent `live-self-8ac028ee`, $0.70,
  62% cache) — the factory designed its own issue/iteration OKF participation. It
  cleared the decide-json wall (dense intent + 5 attached references decided and
  split cleanly), then split into two `design-arch` ADRs. `a1` converged:
  **[ADR-034](adrs/ADR-034-issue-and-iteration-records-not-new-goal-types.md)** —
  `file-issue`/`author-iteration-record` do NOT earn goal-type status (granularity
  rule); mechanisms are a brokered `file_issue` tool + engine integration steps +
  improve-factory content. `a2` terminally blocked on an empty artifact → no PR;
  ADR-034 was salvaged to `main` and its sibling
  **[ADR-035](adrs/ADR-035-okf-conformance-and-routing-rules.md)** hand-built to
  complete the design. The empty-artifact block was filed as
  [issue](issues/design-arch-empty-artifact-block.md). Proves the decide-json fix
  live; surfaces a real partial-delivery robustness gap.
- **decide-json-robustness fixed** (`src/brains/llm.ts`). A large free-text root
  intent no longer blocks the tree at decision #1: the goal spec is rendered as
  readable labeled text in the decide/produce/judge prompt instead of an escaped
  JSON blob the model echoed back malformed, plus a meaning-preserving JSON-repair
  pass before any re-ask. Clears the named blocker on commissioning large
  factory-self-modification intents through `live:self`. The issue was implemented
  and deleted (ephemeral); 1482 tests green.
- **Docs reorganized to OKF.** Iterations became date-prefixed migration-style
  dirs with a catalog ([iterations/index.md](iterations/index.md)); an ephemeral
  [issues/](issues/index.md) backlog was stood up (21 issues seeded from the
  tiutni gap audit, the roadmap's future work, and the milestone-loop's unbuilt
  steps); `STATUS.md` → this log; `ROADMAP.md`, `gaps-from-tiutni.md`,
  `milestone-loop-SPEC.md`, and `prototype-build-notes.md` were folded into
  iterations/issues and deleted. See
  [corellia: docs OKF migration](iterations/2026-06-24-03-milestone-loop/index.md)
  context.

## 2026-06-24

- **Milestone loop steps 1–6 + ADR-033 landed on main.** `deliver-intent` gains a
  re-enterable split body (the four-guard halt); budget reframed as a non-steering
  safeguard; a signature-less split re-decide now terminates as non-convergence.
  Steps 7 (live proof) and 8 (slice-nesting) remain open —
  [step-7](issues/milestone-loop-step-7-prove-live.md),
  [step-8](issues/milestone-loop-step-8-slice-nesting.md). Detail:
  [iteration 13](iterations/2026-06-24-03-milestone-loop/index.md),
  [ADR-031](adrs/ADR-031-milestone-iteration.md),
  [ADR-032](adrs/ADR-032-acceptance-criteria-verify-on-read.md),
  [ADR-033](adrs/ADR-033-budget-is-a-non-steering-safeguard.md).
- **The `commission` front door shipped and was proven** end to end (a dogfood run
  also reproduced the milestone-loop block in ~$0.20 single-file form). Detail:
  [iteration 12](iterations/2026-06-24-02-commission-frontdoor/index.md).
- **Gap audit from driving tiutni** (an external greenfield product) through the
  factory. Captured as the [issues backlog](issues/index.md). Detail:
  [iteration 11](iterations/2026-06-24-01-gap-audit-tiutni/index.md).
- **AC-4 PROVEN** — the factory delivers to a FOREIGN repo (cats) and opens a
  clean PR autonomously ([PR #3](https://github.com/kmazanec/cats/pull/3), $0.13,
  no `.venv` leak, did not self-merge). 9 live runs, each buying one engine/harness
  fix. Detail: [iteration 10](iterations/2026-06-24-00-deliver-foreign/index.md).
- **AC-3 PROVEN — the strange loop is closed.** The factory built a feature on its
  OWN repo and opened a real PR ([PR #6](https://github.com/kmazanec/corellia/pull/6),
  $0.39). This was the named blocker on AC-3/AC-4 since iteration 06. Detail:
  [iteration 09](iterations/2026-06-23-00-comprehension-scoping/index.md).

## 2026-06-23

- **AC-2 PROVEN LIVE** — a scoped intent converged end-to-end on a real foreign
  repo (cats), $0.59. Comprehension scoping (ADR-029 Decisions 2+4) + soft budgets
  (ADR-030) + transport timeout + decide-skill injection + `head_sha` + comprehend
  hardening + native tracing. 1409 tests green. Detail:
  [iteration 09](iterations/2026-06-23-00-comprehension-scoping/index.md),
  [ADR-029](adrs/ADR-029-comprehension-recursion.md),
  [ADR-030](adrs/ADR-030-soft-budgets-until-proven.md).

## 2026-06-20

- **Recursion landed on main** (ADR-029 Decisions 1+3): `leafOnly` removed so
  comprehension obeys the split law; a structured integrate-merge composes child
  artifacts. Mechanism proven live; comprehension-over-fires finding deferred to
  iteration 09. Detail: [iteration 08](iterations/2026-06-12-21-recursion/index.md).

## 2026-06-12

- **Iteration 07 — Conventions** shipped: layered global + host conventions
  (ADR-028). 1335 tests. [Detail](iterations/2026-06-12-13-conventions/index.md).
- **Iteration 06 — Self-hosting** shipped: hosted front door + improvement loop;
  the loop closes (AC-2 1/5 — comprehension can't yet recurse → iter 08). 1345
  tests. [Detail](iterations/2026-06-12-01-loop/index.md).

## 2026-06-11

- **Iteration 05 — Taste** shipped: all 19 goal types, structured emission, intent
  dial, golden capture, learning retries. 1076 tests.
  [Detail](iterations/2026-06-11-17-taste/index.md).
- **Iteration 04 — Eyes** shipped (PR #4): brownfield comprehension + impact-aware
  splitting. 826 tests. [Detail](iterations/2026-06-11-14-eyes/index.md).

## 2026-06-10

- **Iteration 03 — Hands** shipped (PR #3): agentic leaf execution; live
  convergence at $0.07. 555 tests. [Detail](iterations/2026-06-10-21-hands/index.md).
- **Iteration 02 — Substrate** shipped (PR #2): Postgres, gates, listener,
  flywheel, live brain. [Detail](iterations/2026-06-10-10-substrate/index.md).
- **Iteration 01 — Walking skeleton** shipped (PR #1): engine, evals, budgets,
  event log. [Detail](iterations/2026-06-10-01-walking-skeleton/index.md).
