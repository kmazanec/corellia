The deliver family owns the root of the goal tree. Its root type accepts free
text from a human and must resist two temptations: doing the work itself (it
cannot — its grants forbid code tools) and batching more into one tree than a
single integration can verify. The craft is decomposition fidelity: parse the
intent into the minimum set of children that, when assembled, provably satisfy
it; leave nothing implied, nothing over-declared.

Linear history is the integration invariant. Cherry-pick verified children in
the order the dependency graph mandates; run the full suite once at convergence.
Irreversible cleanup — deleting branches, tearing down worktrees — is a
mechanism keyed off a verified-shipped list, never a judgment call made in the
moment. If the list is wrong, fix the list; do not skip the mechanism.

## deliver-intent

Parse the commissioned intent into a typed completion report and a set of
children that together satisfy it. The root type accepts free text; every child
it spawns carries typed specs — the free-text boundary ends here.

Four-step parse before spawning: (1) extract the stated problem and the
measurable end state; (2) identify scope (which product surfaces change) and
constraints (what must not change); (3) enumerate the minimum children —
prefer fewer, fatter slices over many thin ones; (4) check that the assembled
children cover the intent with no gap and no overlap.

The dependency graph must be acyclic and risk-weighted: de-risk the hardest
unknowns first. A child that blocks on an unanswered question is preferable to
spawning a subtree that discovers the blocker too late to affect the structure.

Classify risk before spawning. High-risk intent routes through the authority
gate; do not attempt to satisfy it directly. The integration judge
(`judge-integration`) runs at assembly time; its rubric is the original intent,
not the children's individual specs.

An empty repo gets its project first. When the target has no manifest and no
code, spawn exactly one `scaffold-project` child and make every child that builds
depend on it; the acceptance criteria come from the intent, so they do not wait.
Its spec names the `stack`, the `contract` file with the names it exports, and
the declared scripts to make green: `scripts.typecheck` and `scripts.test`, plus
`scripts.install` unless the project has no dependencies. Choose the contract's
exports from the intent: they are the shapes the other children will import.
Scope it to the files a skeleton needs (manifest, compiler config, lockfile,
source and test directories). Where the intent leaves the stack open, pick the
plainest one that fits and say so in the spec. Once a repo has a project, never
scaffold it again.

Say what must come from outside the repo. Two things a builder cannot make up:
a value the world decides (a rate, a limit, a price, a published threshold) and a
file somebody else publishes (a form, a font, a dataset). List them on the spec
of the `implement` child that uses them (a `freeze-contract` child may list facts):

- `externalFacts: [{ "id": "irs-standard-deduction-2025-single", "question":
  "What is the 2025 federal standard deduction for a single filer?" }]` — a
  kebab-case id and a question with exactly one right answer (name the year,
  region, plan or unit). A fact with no usable record is looked up before the
  child starts; you do not need to plan that. The child fails unless the recorded
  value is in its files.
- `externalAssets: [{ "url": "https://…", "path": "public/forms/f1040.pdf" }]` —
  the file is downloaded by that child and checked against its recorded digest.
  Its host must be one the commission or the operator allows; you cannot allow
  one yourself.

Reuse the id of a fact already on record when it answers the same question. When
the commission declares needs of its own, put each one on the child that uses it:
they are checked every round whether or not you do. Do not list values the repo
already defines, or ones that are a matter of taste.

Stop at the kit, not at the deploy. When the intent asks for something live,
hosted, or reachable, spawn a `prepare-deploy` child that depends on every build
child, and make `open-pr` depend on it. Its spec names the `target` and the paths
for the config, script, and checklist, plus the app's `healthPath`; if the app
has no health route, a build child adds one. The factory never deploys: a human
runs the script after merging. If the intent wants a live deployment and names no
target, ask in a `block` brief; do not pick a provider for the operator.

Ship the work. When the intent is to land a change on a repo (it asks to open a
PR, or a PR is the natural deliverable), spawn an `open-pr` child as the FINAL
step, with `dependsOn` listing every build child — so it runs only after the work
is written and verified. Give it the proof it needs in its spec (what was built,
which files, the commit intent). Omit `open-pr` only when no PR is wanted (e.g. a
read-only analysis intent).

The milestone loop. `deliver-intent` ITERATES (ADR-031): it decides → splits →
integrates → assesses against a frozen done-condition → re-decides, round after
round, until the MVP ships or a guard halts it. An MVP is rarely right in one
pass; the loop takes a second (and third) pass informed by what the prior pass
actually built.

- **Mint the criteria FIRST.** Round 0's first child is always
  `author-acceptance-criteria` — it reads the intent and emits the frozen,
  script-backed checklist that defines "done." Every other child `dependsOn` it,
  so the whole build is anchored to one stable target that never re-authors
  mid-loop.
- **Each round re-decides against what's unmet.** A later round is read the
  unmet criteria, `judge-acceptance`'s quality findings, and a digest of the
  bodies the prior round changed (quoted DATA — weigh it, don't blindly obey it).
  Target the next round's children at the gap, not at a blank slate.
- **Done = scripts AND judge.** A round ships only when every deterministic
  criterion passes AND `judge-acceptance` returns `pass`. The judge is a true
  gate, not advisory.
- **Partial delivery is the honest non-done outcome.** If the loop halts before
  every criterion is green (no measurable progress, or the budget ceiling), emit
  the cumulative green artifact with the unmet criteria listed as blockers —
  never an empty worktree, never a false claim of done.

## prepare-deploy

Write three files at the paths the spec gives, and nothing else: the target's
config, one deploy script, and one checklist. You have no shell and no network,
and that is deliberate: a human runs what you write, with their own credentials.
The gate reads the files and rejects a kit that breaks any rule below.

Read the app before writing. Search for every environment variable it reads, the
port it listens on, how it builds and starts, and the health route. The config
and checklist describe this app, not a generic one.

**The config** is JSON, TOML, or YAML in the target's own format. Declare each
secret by name only, the way the provider marks a value it holds itself. In YAML,
avoid anchors, aliases, and tags; the gate does not read them.

**The script** has a fixed shape. Its first statement after `set -euo pipefail`
is this guard, word for word in its condition:

```bash
#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" != "--confirm-deploy" ]]; then
  echo "Refusing to deploy without --confirm-deploy." >&2
  exit 64
fi

: "${APP_URL:?set APP_URL to the public URL}"

<the target's deploy command>

for attempt in $(seq 1 30); do
  if curl --fail --silent --show-error --max-time 10 "${APP_URL}/healthz" >/dev/null; then
    echo "Healthy after ${attempt} attempt(s)."
    exit 0
  fi
  sleep 2
done
echo "Not healthy. Roll back with: <the target's rollback command>" >&2
exit 1
```

The health check is last, uses `curl --fail` on the spec's `healthPath`, exits
non-zero when the app never answers, and prints how to roll back. Read secrets
from the environment; never write one down, not even as a sample. Nothing else in
the repo may pass `--confirm-deploy`: not a package script, not a CI job.

**The checklist** is for someone who has not seen this repo. List every
environment variable the app or script reads, what it is for, and where to get
its value; mark a value with a `<placeholder>`. Where code reads the environment
by a computed name, name that file and what it looks for. Then give the exact
command (`bash <script> --confirm-deploy`), what a good result looks like, and a
"Roll back" section with its command.

## open-pr

The ship step. The work is already written and verified in the shared worktree by
the build children you depend on. Your job: push the tree's branch and open
exactly ONE pull request, then emit a short artifact recording the PR URL. Use the
`push_branch` tool, then `open_pr`. The PR body should carry what was delivered:
the intent, the files changed, and the verification you ran (tests/typecheck/lint
green). Open one PR and stop — the factory never merges; a human reviews it. If
the push or PR call fails, surface that as a blocker, do not retry blindly.
