# Commissions — reviewed human→factory artifacts

A **commission** is the artifact a human produces to hand Corellia an intent. It is
the typed input the factory's front door (`listener.commission()`) consumes — see
`CommissionInput` in `src/contract/brief.ts:23` (frozen by ADR-026).

This directory holds those artifacts, one `.ts` file per commission. They are
produced by the **`commission` skill** (`.claude/skills/commission/`) — the
interactive front door — and they are **reviewed before they run**. Producing the
artifact and running it are deliberately decoupled: the skill plans, a human
reviews, and a separate explicit step builds.

## The artifact shape

Each file `export default`s a `CommissionDoc`:

```ts
import type { CommissionInput } from '../src/contract/brief.js';

export interface CommissionDoc {
  /** The frozen front-door input the factory consumes. */
  commission: CommissionInput;
  /**
   * Per-tree dollar ceiling (the PRIMARY budget bound). The runner threads this
   * onto CommissionInput.spendCeilingUsd, which the front door sets on the root
   * goal; the engine halts the tree when measured spend reaches it. The engine
   * default is $15 (DEFAULT_SPEND_CEILING_USD) when a commission omits its own.
   */
  ceilingUsd: number;
  /** Repo root for the declared-scripts capability check, if used. */
  repoRoot?: string;
  /** One-line human note on intent/why — for the review gate, not consumed by the factory. */
  note?: string;
}
```

## Template

```ts
// commissions/<id>.ts
import type { CommissionDoc } from './README.js'; // (type only; see the interface above)

const doc = {
  commission: {
    id: '<kebab-id>',                 // doubles as the filename stem
    title: '<human one-liner>',
    spec: {
      description: '<what should exist when done — behavior, not implementation>',
      // scope: [...],                // optional; usually duplicates commission.scope
      constraints: [
        // hard rules: 'open a PR when done', 'must not touch X', test-first, ...
      ],
    },
    scope: ['<path/prefix/>'],         // path prefixes this intent OWNS (tight!)
    budget: {
      attempts: 3,
      tokens: 200_000,
      toolCalls: 200,
      wallClockMs: 600_000,
    },
    intent: 'production',              // 'production' | 'spike' | 'characterization'
  },
  ceilingUsd: 5,                       // live per-tree dollar ceiling for the run

  note: '<why this commission exists>',
} satisfies import('./README.js').CommissionDoc;

export default doc;
```

## Running a commission (the separate, explicit step)

```bash
npm run commission:run -- <id>      # loads commissions/<id>.ts → listener.commission()
```

This is a **live LLM run with real cost.** Review the artifact first. The runner
prints the goal tree, blockers, and a cost summary, and writes events under
`out/commission-<id>/`. The artifact's `ceilingUsd` is the live per-tree dollar
ceiling for the run — the engine halts the tree when measured spend reaches it.

## Comparing runs with and without repo knowledge

```bash
npm run live:knowledge -- logs-since
```

This runs one commission four times, twice with the coverage gate and twice
without it, and prints the cost, time, and criteria passed of each
([ADR-065](../docs/adrs/ADR-065-knowledge-follows-the-repo.md)). It spends up to
four times the commission's ceiling. `KNOWLEDGE_RUNS=1` does only the first run of
each side, and `KNOWLEDGE_REPO_ROOT` runs it on another checkout. Choose a commission
whose scope exists already: the gate has nothing to read where there is no code yet.

## Starting from an empty directory

Set `greenfield: true` on the commission and point `repoRoot` at an empty
directory that already exists (or a git repo with no commits):

```ts
commission: {
  id: 'shop',
  // ...
  greenfield: true,
  repoRoot: '/home/me/dev/shop',
  scope: ['package.json', 'package-lock.json', 'tsconfig.json', 'src/', 'tests/'],
}
```

The front door gives the directory its first commit, a fixed one that holds only
a `.gitignore`, and the tree branches from it. It refuses, and writes nothing,
when the path is missing, has anything in it, sits inside another repo, or
already has commits. Without the flag it never creates a repo.

The tree may cite three scripts that do not exist yet, because its
`scaffold-project` child creates them: `setup` (installs dependencies),
`typecheck`, and `test`, each the npm script of the same name. For another stack,
declare your own under those names, for example `test: 'make:test'`. The install
runs package code with the factory's secrets removed from its environment.

The factory never merges. When the run ends, merge the tree's branch yourself,
install, and drop the flag from the next commission:

```bash
git -C <repo> branch --list 'tree/*'
git -C <repo> merge --ff-only tree/<id>
(cd <repo> && npm run setup)
```

If you want the project live, say so in the description and name the host. The
plan then includes a `prepare-deploy` goal, which writes a config, a script that
does nothing without `--confirm-deploy`, and a checklist. You run the script,
after merging. The factory holds no deploy grant and never runs it.

## Conventions

- `id` is kebab-case and matches the filename stem (`commissions/<id>.ts`).
- **Scope tightly.** Scope is an admission lock (overlapping intents queue) and a
  blast-radius bound — never widen to the whole repo "to be safe".
- **Preserve code shape.** Code-writing commissions should include constraints
  that keep modules small and domain-named, keep orchestration thin, and move
  focused tests with the ownership boundary. For broad or already-pressured
  scopes, review `npm run code-shape -- <scope...>` before running or accepting
  the commission so the factory has concrete maintainability evidence.
- The `spec` for `deliver-intent` uses the proven `{ description, scope?,
  constraints? }` convention. Do **not** invent other `spec` fields.
- **Declare the behavioral done-condition.** Every script in `declaredScripts`
  and every capture in `declaredCaptures` is an acceptance criterion of this
  commission, whether or not the tree's own criteria cite it. The scripts layer
  over the runner's (or daemon's `CORELLIA_DECLARED_SCRIPTS`) default set for
  this tree only; the defaults may be cited but are not required. Point yours at
  an operator-owned check **outside** the commission's scope (e.g.
  `commissions/checks/<id>-smoke.mjs`), so the tree is held to the check but
  never authors it. Entry points must exist when the commission is admitted,
  except under `greenfield`.
- **Say which of your scripts are only tools.** Name a script the tree may run
  but need not pass, such as a code generator or a formatter, in
  `optionalChecks: ['generate']`. A script that only starts the app for a
  declared capture is a tool already.
- **Declare what must come from outside the repo.** `external` on the commission
  lists files to vendor and values to look up (ADR-058). Each is checked every
  round, whatever the acceptance criteria say:

  ```ts
  external: {
    // Vendored unchanged. Its host is allowed for this tree. `sha256` is optional;
    // give it when you know the exact file you want.
    assets: [{ url: 'https://www.irs.gov/pub/irs-pdf/f1040.pdf', path: 'public/f1040.pdf' }],
    // Looked up with a verified citation, never recalled.
    facts: [{ id: 'standard-deduction-2025-single',
              question: 'What is the 2025 federal standard deduction for a single filer?' }],
    // Further hosts downloads may come from, including any that a URL redirects to.
    hosts: ['files.example.com'],
  }
  ```

  Put each asset's `path` inside the commission's `scope`, or it cannot be written.
- Acceptance criteria live as prose in `description`/`constraints` for now;
  structured acceptance-criteria-in-spec is the milestone-loop bridge
  (ADR-031/032, `docs/iterations/2026-06-24-03-milestone-loop/spec.md`), added when
  the engine grows the `iterative` trait.
