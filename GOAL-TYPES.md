# Corellia — Goal-Type Library

Companion to `DESIGN.md`, which defines the architecture; this document defines
the **starter set of goal-types** — the factory's instruction set. Five
decisions shape it:

1. **Four locked kinds** — `make / learn / judge / evolve` — are architecture
   (human-locked); types are instances, addable by the improvement loop.
2. **The granularity rule** — a type exists iff its harness differs materially;
   types speciate when traces bifurcate.
3. **Families with exact grants** — static per-type tool grants; families share
   contract skeletons and skills through the factory repo, never through memory.
4. **Full-stack thin** — a starter set covering intent → PR end to end, one or
   two per family, deepened where traces demand it.
5. **Seeded, not blank** — the hand-built kmaz pipeline is this design's working
   prototype; its hardened skills are imported as the starter skill bundles
   (see "Seed harness content").

## The four kinds — the locked frame

A goal's report always centers on one of four things, and the four differ in
**what their eval can even be**. Since the eval is the keystone of a harness,
kinds are equivalence classes of eval shape — and each kind carries a
characteristic worst-case blast radius, which sets the **grant ceiling** the
constitution lints every member type against.

| Kind | A goal of this kind centers on | Eval shape | Grant ceiling (lint-time) | Blast radius |
| --- | --- | --- | --- | --- |
| **make** | an artifact that changes the product | deterministic gate → judge | read + write inside the worktree, within scope; never deploy/spend/merge | the product worktree |
| **learn** | a finding that changes what the factory knows | question answered; proposed facts verifiable-on-read | read-only on the world; *proposes* facts, never writes memory (spawner-mediated) | project memory, via parent promotion |
| **judge** | a verdict on another goal's output | **calibration only** — golden-set replay; no per-instance ground truth exists | strictly read-only; no write tools of any kind; `leaf_only: true` always | none — a verdict has no side effects |
| **evolve** | a change to the factory's own substrate | promotion eval / maintainer review — downstream health, not instance output | governed memory-store writes, or a factory-repo PR; never a product repo | type/global memory; the factory repo |

`learn` and `evolve` are the deliberate pair: **learn is the factory learning
about the world; evolve is the factory changing itself.**

Judges are always leaves: decomposing a large judgment is the *parent's* job
(spawn several narrow critiques), not the judge's — a judge that splits is a
judge whose verdict launders sub-verdicts nobody calibrated.

## Families — code-level compounding, memory-level cleanliness

A **family** is a code-reuse mechanism in the factory repo, *not* a memory
layer: a shared contract skeleton plus shared skills that member types include.
The compounding story splits along the epistemic rule:

- **Subject-specific operational lessons** compound in each type's own clean
  memory namespace (`critique-code` wisdom never dilutes `critique-ui`'s
  reinforcement signals).
- **Cross-subject general wisdom** ("compare against acceptance criteria before
  style") is general harness guidance — outcome-only-validatable — so it climbs
  into the **family skill** via the improvement loop's route-by-generality:
  versioned code, human-reviewed, inherited by every member type.

Grants are **exact and static per type** — lintable, blast radius readable off
the definition, evals writable against a fixed capability set. The kind ceiling
constrains them at PR time, not at runtime; the only runtime narrowing is
**scope**, which the design already enforces (`diff ⊆ scope`). Capability is
static (the type); reach is dynamic (the instance).

## The granularity rule

> **A type earns existence exactly when its harness differs materially** —
> tool grant, eval, contract shape, or tier. Two candidates sharing all harness
> dimensions are one type with different specs.

And its data-driven converse: **a type speciates when its traces bifurcate** —
when eval pass-rates or escalation rates cluster into two distinct populations,
one harness is demonstrably serving two kinds of work badly, and the
improvement loop proposes the split (a new sibling in the family, inheriting
the skeleton). The library starts coarse and splits on evidence, the same way
runtime splits harden into patterns.

## The type-definition schema

One fully worked exemplar — `implement`, the workhorse. Every other card below
compresses this same shape.

```yaml
type: implement
kind: make
family: build
core: false                            # core types cannot be removed by improvement PRs
leaf_only: true                        # a build too large for one leaf is split by its parent
# types are factory code: they ride the factory repo's version

input:
  spec: typed-spec                     # never free text below the root
  scope: impact-set                    # files/regions this goal may touch
  intent: production | spike | …       # inherited; modulates the judge below
  memories: pointers                   # provenance-labeled, spawner-injected

output:
  artifact: diff                       # within scope — enforced at emission
  report:                              # the standard return streams
    lessons: []
    memories_used: []
    blockers: []
    findings: []

proof:
  - impacted-slice tests green (impact(files) selects the slice)
  - tests added for new behavior
  - UI surfaces: before/after screenshots (mobile + desktop)

tools:                                 # exact, static — lintable
  - fs.read, fs.write                  # worktree only
  - test.run_impacted, repo.command
  - knowledge.find_symbol, knowledge.find_exemplar
  - knowledge.impact, knowledge.conventions_for, knowledge.stack_versions
  - asset.fetch                        # one https file from an allow-listed host (ADR-058)
  - knowledge.semantic_search          # only where an embedding provider is configured
  # never: deploy, spend, merge, memory.write

memory:
  namespace: implement
  reads: [project, type, global]       # retrieved and injected by the spawner

eval:
  deterministic:                       # always first; intent may never relax
    - module files and package.json parse  # compile, lint, typecheck, and tests are the
                                          # round's acceptance criteria (ADR-032)
    - diff ⊆ scope
    - vault-ref scan (no secret values in added lines; references to one pass)
    - process-reference grep (no goal IDs or factory language in code/comments)
    - declared external files present with their recorded digest (ADR-058)
    - declared external facts on record, their values in the work (ADR-058)
  judge: critique-code                 # delegated; intent modulates the bar. It is told which
                                       # of the author's own checks last failed
  calibration: golden pairs pinned at the SHA they shipped against

tier:                                  # demand bands, never model names (ADR-061)
  default: mid
  ladder: [mid, high]                  # then human, via the control loop

human:
  touchpoints: none                    # competence-gap escalation only
  # any declared touchpoint MUST carry on_timeout: deny | park | bounce
```

## The starter set

One table per kind, one row per registered type. `npm run lint` compares each
row with the type's definition in `src/library/types/` and fails when they
disagree, or when a type has no row; the message gives the row or the cell to
write. Three columns are exact:

- **Grants** — every backticked token is one of the type's grants, and every
  grant is there. A type with none says `none`. Unquoted words are commentary.
- **Tier** — the escalation ladder in demand bands, default first, joined by
  ` → `. After the last rung comes a human, so the cell does not say so. See
  [Tier bands](#tier-bands).
- **leaf_only** — `yes` or `no`.

To add a type, add its row under its kind. Cells after the ones above are prose.

### make

| Type (family) | Input → output | Proof | Grants | Eval | Tier | leaf_only |
| --- | --- | --- | --- | --- | --- | --- |
| **`deliver-intent`** (deliver) · **core** | commissioned intent (the *only* type that accepts free text) → integrated product increment as PR(s) + typed completion report | PR-View projection; full suite green at root | `retrieval.api`, `classify_risk`, `spawn` — **no code tools**: the root literally cannot satisfy directly; the grant enforces it | `judge-integration` against the parsed intent | high | no |
| **`prepare-deploy`** (deliver) | target + config, script, and checklist paths + health path → a deploy kit a human runs | the kit itself; nothing is deployed | `fs.read`, `fs.write` — no shell, no network, and **no deploy grant** | deterministic (config parses; `bash -n`; does nothing without `--confirm-deploy`; ends on a health check with rollback advice; no secret values; every env read is in the checklist) → `critique-code` | mid → high | yes |
| **`open-pr`** (deliver) | the tree's finished, verified branch → that branch pushed and exactly one PR opened | the PR's URL, recorded as an event | `repo.branch`, `repo.pr` | deterministic (a report is present) | high | yes |
| **`revise-pr`** (deliver) | one of the factory's own open PRs: what it was commissioned for, the acceptance criteria it met, and the review comments, failing checks, and conflict with its base to deal with → commits on its branch and an answer to each item | the first delivery's criteria and the new ones are green, the PR has all the work, and every item has a recorded answer (ADR-066) | `retrieval.api`, `classify_risk`, `spawn` — **no code tools**: like any root that can only spawn | the milestone loop's checks and `judge-acceptance`; `judge-integration` at assembly | high | no |
| **`update-pr`** (deliver) | a revision's finished work → that work pushed to the PR's branch as a fast-forward, with the merge of its base if they were in conflict, and each item answered | one `review-item-answered` event for each item | `repo.branch`, `repo.review` | deterministic (a report is present). `push_branch` refuses a conflict marker, and `answer_review` refuses `done` with nothing pushed to show for it | high | yes |
| **`author-acceptance-criteria`** (author) | a milestone goal's intent → a SHA-anchored acceptance-criteria checklist `[{id, claim, check}]` where every `check` names a runnable predicate (script command or file/anchor assertion) | `criteriaWellFormed`: rejects any criterion whose only check is a judge rubric line — the deterministic floor under the loop's done-condition (ADR-032). `anchorsGrounded`: rejects a file anchor found in neither the spec nor the worktree (ADR-062). `overrulesGrounded`: lets a revision drop a carried criterion only for a reviewer's comment (ADR-066) | `fs.read`, `retrieval.api` | `criteriaWellFormed`, `anchorsGrounded`, `overrulesGrounded` (deterministic; no judge) | high | yes |
| **`write-prd`** (author) | typed intent + injected research findings → numbered, behavior-focused PRD | every requirement traceable to intent or a finding | `fs.read`, `fs.write`, `retrieval.api` | schema/completeness lints → `critique-doc` (testability, no solutioning) | mid → high | yes |
| **`design-arch`** (author) | PRD slice + knowledge artifacts → design/ADR set | each decision lists alternatives considered + the requirement it serves — the scan's losing candidates, explored rather than retrofitted | `fs.read`, `fs.write`, `retrieval.api` | coverage lints (every requirement addressed) → **terraced scan by default**: k candidate architectures, one per lens and all at the type's band, ranked by `critique-doc`; the best goes on | high | yes |
| **`scaffold-project`** (build) | stack + contract file and its exports + the declared script names to make green → the first project files in an empty repo | the project's own install, typecheck, and tests pass in the worktree; the contract file exports every named shape and a test uses one | `fs.read`, `fs.write`, `test.run_scoped`, `repo.command` (no network) | deterministic (contract exported and tested; scripts declared, able to fail, and green in order) → `critique-code` | mid → high | yes |
| **`implement`** (build) | spec + scope + memories → diff within scope | impacted slice green; tests for new behavior; screenshots for UI | `fs.read`, `fs.write`, `test.run_impacted`, `repo.command`, `knowledge.find_symbol`, `knowledge.find_exemplar`, `knowledge.impact`, `knowledge.conventions_for`, `knowledge.stack_versions`, `asset.fetch` (allow-listed hosts only) | deterministic gate → `critique-code` | mid → high | yes |
| **`freeze-contract`** (build) | reconciled shared-shape spec (signature + every sibling's additive extension + exhaustive consumers) → the landed minimum-viable shape, committed **before any sibling fan-out** | scoped contract tests green; the diff contains **no feature behavior** — shapes and their exhaustive consumers only | `fs.read`, `fs.write`, `test.run_scoped`, `repo.command` | deterministic (scoped tests green; no-feature-behavior check; every consumer exhaustive over every case) → `critique-code` | high | yes |
| **`characterize`** (build) | thinly-covered region + coverage facts → baseline tests pinning current behavior (`intent: characterization`, fixed) | new tests run green against *unmodified* code; zero production-code diff (its scope is test dirs) | `fs.read`, `fs.write_test_dirs`, `test.run_impacted`, `repo.command` | deterministic (green on untouched code) → `critique-code` judged on capture fidelity, not mimicry | mid → high | yes |

> **`deliver-intent` iterates (ADR-031).** It carries the `iterative` trait, so its
> SPLIT dispatch routes through the milestone loop (`runMilestone`): it mints an
> `author-acceptance-criteria` checklist round-0, then re-decides round after round
> (decide → split → integrate → assess) until a round is DONE — all deterministic
> criteria pass **AND** `judge-acceptance` passes. The scripts and captures the
> commission itself declares are always among the criteria. A script that was
> already failing before the tree began, in the same way, is reported and not held
> against it. Termination is budget-bounded:
> the per-tree dollar ceiling and a no-progress halt (deterministic `passingCount`
> failing to strictly increase for two consecutive rounds), with `maxRounds`
> (default 50, per-commission overridable) as a runaway-backstop. Each round commits
> the worktree so verify-on-read anchors across rounds (ADR-032). The criteria are
> frozen, with one exception: a file anchor that guessed a name may move once to the
> name the code uses, on deterministic evidence and a passing judge (ADR-062).

> **`revise-pr` iterates the same way (ADR-066).** Its worktree starts at the pull
> request's branch, or, when that conflicts with its base, at the two merged with the
> conflicts left to resolve. Each round is held to the criteria the first delivery was held to,
> to any that an `author-acceptance-criteria` child writes for the items, and to the
> pull request having all the work and every item an answer. A carried criterion falls
> away only when that child names the reviewer's comment that overrules it, and the
> log says which. One that the branch already failed when the revision began is
> reported and not held against it.


> **An empty repo is scaffolded first (ADR-059).** When a tree forks from the
> bootstrap commit, the root split must hold exactly one `scaffold-project`
> child. The engine adds the missing "waits for the scaffold" edges itself and
> sends back a split with no scaffold, two, or a build child ahead of it.

### learn

| Type (family) | Input → output | Proof | Grants | Eval | Tier | leaf_only |
| --- | --- | --- | --- | --- | --- | --- |
| **`map-repo`** (comprehend) | repo + category (`architecture \| stack \| conventions \| design-system \| deps \| test-scaffold \| credentials`) → that category's knowledge artifact `{generated_at_sha, confidence, status, pointers}` | per-category self-validation: spot queries pass, scaffold runs green, versions match the build | `fs.read`, `retrieval.api`, `test.run_scoped` (sandboxed, to validate the scaffold) | deterministic self-validation | mid → high | no |
| **`deep-dive-region`** (comprehend) | region + question ("how does auth work / how guarded is it") → region facts (provisional) + coverage signal | every fact carries file:line anchors at SHA — self-checkable on read | `fs.read`, `retrieval.api` | facts verifiable-on-read; question answered | mid → high | no |
| **`research-external`** (research) | question + context → cited finding; proposed facts marked provisional | every claim carries a source; key claims spot-checked | `web.search`, `web.fetch` | sources present → optional adversarial spot-check (judge delegation) | mid → high | yes |
| **`ground-fact`** (research) | `{ id, question, sources? }` → an `ExternalFact`: one value, the passage that states it, and the digest of the page it was read from | the passage is on a page this goal fetched, and the value is in the passage — both checked by reading, not by a judge | `web.search`, `web.fetch` | `factCitationVerified` (deterministic) → `critique-doc` on whether the passage answers the question that was asked | mid → high | yes |
| **`investigate`** (diagnose) | anomaly/question + access pointers → synthesized root-cause finding with evidence chain | the evidence chain itself — each hypothesis, probe, observation as events | `fs.read`, `retrieval.api`, `spawn` (its probes are children: a region dive, external research, or a spike build for a repro), `docs.issues.write` (to file follow-on work it finds) | confidence threshold met; chain bounded by budget (the dependent-chain base case) | mid → high | no |

`map-repo` is also the refresh type: merge-triggered refresh mints `map-repo`
goals for drift-fired categories: one root whose spec lists the categories, which
the engine splits into one child for each (ADR-055). There is no separate bootstrap type —
discovery is just-in-time, and the split gate spawns these as dependencies.

`ground-fact` is spawned the same way. A child lists the outside values it relies
on as `externalFacts` on its spec; each one with no usable record becomes a
`ground-fact` sibling the child waits for. A passing fact goes on record for the
project, and its source is read again once the record is older than the freshness
window (ADR-058). It differs from `research-external` in its eval and its output:
that type returns findings a reader weighs, this one returns a value a product
will hold as a constant, so the citation is verified before anything uses it.

### judge

| Type (family) | Input → output | Grants | Calibration | Tier | leaf_only |
| --- | --- | --- | --- | --- | --- |
| **`judge-split`** (arbiter) · **core** | parent goal + proposed children + dependency structure (+ split-memo if consulted) → verdict `{sound, complete, dependency-correct}` + rationale | none — judges what it is handed | golden replays — where decomposition diverged from the human PR | mid → high | yes |
| **`judge-integration`** (arbiter) · **core** | original parent goal + assembled result + children reports → verdict + rationale | none — judges what it is handed | golden replays at pinned SHA | mid → high | yes |
| **`judge-contradiction`** (arbiter) | two claims from one memory namespace that the deterministic screen suspects → whether both can be followed (policy, not the judge, says which stands: ADR-060) | none — judges the two claims it is handed | golden replays of captured pairs | mid → high | yes |
| **`judge-acceptance`** (critique) | cumulative merged artifact + frozen acceptance criteria + this round's deterministic check RESULTS → gating verdict (its `pass` is load-bearing in the milestone ship gate, ADR-031) + quality findings that become next-round decide hints | none — judges what it is handed | acceptance golden sets | high | yes |
| **`critique-code`** (critique) | diff + spec + convention/exemplar pointers → verdict + findings (the mimicry bar: *could a team member have written this?*) | none — judges what it is handed | code golden sets | mid → high | yes |
| **`critique-ui`** (critique) | running UI / screenshots + spec + design-system pointers → verdict + findings | `fs.read`, `retrieval.api` | UI golden sets | mid → high | yes |
| **`critique-doc`** (critique) | PRD/ADR + upstream contract → verdict + findings | `fs.read`, `retrieval.api` | doc golden sets | mid → high | yes |

The split and integration evals are themselves library types — that is what
"the parent may delegate judging" requires. `intent` modulates every critique's
bar (a spike is judged on "does it answer the question"); it never touches the
deterministic gates, which live on the *judged* type, not the judge.

`judge-split` also referees the **terraced scan** (see DESIGN.md, "Memoized
splits"): for a novel spec-shape, k cheap candidate splits compete and
`judge-split` ranks them against one another before the winner is deepened —
a per-type policy, with k and the novelty trigger tuned from traces.
`critique-doc` referees the same tournament for `design-arch`, where the
losing candidates become the ADR's "alternatives considered" — the proof
artifact falls out of the scan for free.

### evolve

| Type (family) | Input → output | Grants | Eval | Tier | leaf_only |
| --- | --- | --- | --- | --- | --- |
| **`promote-memory`** (curate) | spec `{ layer, namespace?, lesson: { claim, evidence } }` → governed memory write (provisional) or rejection | `memory.write` — the curate family holds the only memory-write grants in the library | "general, true, non-harmful beyond this project?" + contradiction-check | mid | yes |
| **`consolidate-memory`** (curate; run by `corellia consolidate`) | spec `{ layer, namespace?, memories }` folded from the log by the spawner → near-duplicates merged, each source retired with a `memory-evicted` event ("dreaming") | `memory.write`, `event-log.read` | the memory tools check each merge: two or more sources on one subject, none opposed, a trusted memory retired only into a trusted one | mid → high | yes |
| **`propose-pattern`** (improve) | recurrence cluster from the event log (same goal shape, same steps) → split-memo draft, **provisional**: goal types and their order, no text from any goal | `event-log.read`, `pattern-store.write-provisional` — provisional only; **trusted requires the human signoff**: the authority gap | the split eval run against the memo's history of shapes | high | yes |
| **`improve-factory`** (improve) | blocker reports + stated rejection reasons implicating the harness → **factory-repo PR** (prompts, skills, scripts, eval sets, new type definitions), routed by generality | `spawn` only — an implement child writes the change, an open-pr child ships it, and a repo-specific lesson goes to a promote-memory child | its children's own gates → constitution lint (deterministic) → factory-maintainer review (the human gate) | high | no |

The `improve` family's shared skill is **generalize, don't cache** — both
members do abstraction work: take the specific recurrence or failure and
propose the most general artifact that covers it. `improve-factory` runs inside
the standing budget envelope; both terminate at a governed promotion or a
human-reviewed PR — the improvement loop never touches a product repo.

## Tier bands

A tier is a **demand band**: how much capability the work asks for, not which
model does it (ADR-061). A type declares bands; the model catalog
(`src/brains/model-catalog.ts`, ADR-044) places each model in one band by its
capability rating and serves a call with the cheapest model in the demanded band
that meets the call's needs. It looks upward when that band has none, and never
downward. Models can change without a single type changing.

| Band | The question that picks it | What it buys |
| --- | --- | --- |
| **low** | *Is there nothing to decide?* | mechanical extraction and reformatting that a deterministic check can fully verify |
| **mid** | *Is it specified well enough that the answer is determined?* | the working band: following a spec, a rubric, or evidence to the answer it implies |
| **high** | *Does this step require weighing alternatives?* | judgment where several answers are defensible and a bad one poisons what is built on it |

When unsure, pick the lower band unless a wrong answer is expensive and hard to
reverse. The corollary that matters: **specification quality, not stakes, picks
the band** — a high-stakes goal with a detailed approved plan runs mid because
the spec carries it; the same goal under-specified runs high, because someone
must weigh the alternatives.

**The ladder** starts at the type's default band and climbs one rung when an
attempt fails its eval and cannot be repaired in place. Every rung is a higher
band than the one before; the same band twice is not an escalation. After the
last rung the goal blocks to a human. A one-rung
ladder says a stronger model is not the answer: at high there is none, and
`promote-memory` stops at mid because a lesson that does not clearly pass its
gates should be rejected, which costs nothing, rather than argued for by a
stronger model.

No type runs at low today. `map-repo` did, until live runs showed its first
attempts burning the tree's budget on exploration before the mid retry started.
Assignments are defaults, not decrees: traces showing that a type's escalations
always rescue it, or never do, re-tier it.

## Constitution lints for the library

The factory repo's CI enforces these deterministically on every type
definition, existing or proposed by an improvement PR:

1. Every type declares exactly **one kind**; its grant ⊆ the kind's ceiling.
2. **judge** types: no write tools, no memory writes, `leaf_only: true`.
3. Memory-store write grants exist **only** in the curate family.
4. No type grants merge-to-main on a product repo, self-approval, or an
   untyped human exit.
5. Deterministic-gate declarations take no `intent` input.
6. Every declared human touchpoint carries `on_timeout: deny | park | bounce`.
7. **Core types** (`deliver-intent`, `judge-split`, `judge-integration`) cannot
   be removed or have their kind changed by improvement PRs; their prompts,
   skills, and eval sets may be refined.
8. Free text is accepted only by `deliver-intent`'s input contract.
9. A tier ladder starts at the default band and every rung is a higher band than
   the one before.
10. This document's tables match the registered types on kind, family, grants,
    ladder, and `leaf_only`.
11. `asset.fetch` is held only by **make** types; among the starter types, only by
    `implement`. Which hosts it may reach is not in the type: the commission and
    the operator say, and the list is empty until one of them does.
12. No type holds both `web.fetch` and a grant that reads the repo. A page can
    carry instructions and an address can carry text away, so what a research
    goal needs from the repo is put in its spec by the goal that spawns it.

## Seed harness content — imported field data

The library is not seeded from scratch. The hand-built kmaz pipeline
(`~/dev/dotmaz`) is this design's working prototype — a fixed DAG of typed
stages hardened by real builds — and its skills are the starter **skill
bundles** for the types below: imported as versioned factory code (family
skills), never as memory, and refined thereafter by the improvement loop.

| Type | Seed content (from the kmaz pipeline) |
| --- | --- |
| `write-prd` | the senior-PM interview: four pillars (problem / intent / scope / constraints), question rounds, teach-before-ask, "don't ask what research can answer," Given/When/Then near-executable acceptance criteria, revision-history-never-silent-changes |
| `design-arch` | the ADR format (context / options / decision / rationale / tradeoffs / consequences-for-the-build), `Contract: yes` flagging, supersede-never-edit, "the tradeoff is the tell," the mandatory security and non-functional rounds, the CTO-defensibility bar |
| `judge-split` | vertical-slice discipline (the one-sentence before→after test; no layer/infra/schema features; the walking skeleton as the first slice; fewer-fatter), the over-declared-dependency test ("implemented behavior, or just the frozen shape?"), the ≤1-starters serial-build warning, acyclicity, risk-weighted ordering (de-risk early) |
| `implement` | chunk structure (build-and-test slices ending in one tickable item, each naming its impacted test targets), the batched rhythm (write → run once → fix all → run once; ~1–2 runs and one commit per chunk), contract-drift-as-report-never-fork, the timeless-comment grep |
| `freeze-contract` | the contract barrier itself: land every shape with every extension and exhaustive consumer, scoped tests only, no feature behavior |
| `critique-code` | the six-dimension single-read rubric (spec / security / contrarian / robustness / efficiency-and-simplicity / convention), `selfVerified` discipline (omit what you can't confirm), a concrete localized fix per gating finding, the `escalated` flag |
| `critique-doc` | the defensibility probe ("why this way and not the obvious alternative?"); an empty tradeoffs section means the decision wasn't actually made |
| `research-external` | inline self-corroboration (≥2 independent sources for load-bearing claims), ONE batched skeptic for the unverified remainder (per-claim verifier fan-out was the measured blowup), confidence flags, load-bearing marking |
| `deliver-intent` (integration) | linear history by cherry-pick with `git log --merges` proof, the full suite once at convergence, deterministic teardown keyed off verified-shipped lists — irreversible cleanup is mechanism, never agent diligence |

## Deliberately deferred types

Added by the improvement loop (within the kinds) or by human design when traces
or demand justify them:

- **`design-ui`** (make/author) — visual design as a first-class type; v1 lets
  `implement` + `critique-ui` carry UI work.
- **`research-users`, `interview-stakeholder`, `inspect-analytics`**
  (learn/research) — the deeper PM layer; `research-external` + human-as-tool
  cover v1's thin top.
- **`migrate-data`** (make/build) — the migration type with its mandatory
  rollback-plan proof and instance-risk gate; until then, migrations route
  through `implement` and gate on instance risk.
- **`release`/`deploy`** (make) — irreversible external acts; deferred until
  the earned-autonomy machinery has trace history to stand on. `prepare-deploy`
  stops short of them: it writes the kit, and a human runs it (ADR-059).
- A **spike type** is deliberately *not* deferred — it is not a type at all.
  Spike-ness is an `intent` value on existing types; the group's "spike ticket
  class" dissolves into the intent dial.
