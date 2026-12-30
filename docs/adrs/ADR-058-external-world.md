---
type: adr
title: "ADR-058: the outside world — vendored files with a recorded digest, and facts with a verified citation"
description: Give the factory two ways to bring something in from outside the repo and refuse to take its word for either. fetch_resource downloads one https file from a host the commission or the operator allowed, through one guarded fetch shared with web_fetch, and records its digest. ground-fact looks up one value and is only believed when its quoted passage is on the page the factory itself fetched. Both are declared up front, so a deterministic check can hold the work to them; an undeclared constant remains the code judge's to catch.
tags: [adr, engine, tool, web, security, knowledge, grounding, verify-on-read, goal-type]
timestamp: 2026-12-30T02:40:00Z
---

# ADR-058: the outside world

**Status:** Accepted, built, not yet proven live · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (`Goal.external`, `ExternalNeeds`, event `fact-checked`)
**Relates to:** ADR-016 (one worktree per tree, declared entry points), ADR-019
(verify-on-read), ADR-023 (structured emission), ADR-026 (the commission shape),
ADR-031/032 (milestone loop, frozen criteria), ADR-039 (explore, then emit)

## Context

The factory could only edit text it already saw. Two kinds of work were out of
reach, and it was honest about only one of them:

- **A file somebody else publishes** — a tax form, a font, a dataset. No tool could
  bring one in, so the work stopped, or a leaf wrote a stand-in.
- **A value the world decides** — a tax rate, a vendor's limit. Here nothing
  stopped. The model wrote a plausible number from memory, and every gate passed,
  because no gate knew the number had to come from anywhere.

`web_fetch` existed for research, but its result was prose in a report. Nothing
tied a value in the product to a page that states it.

## Decision

### Declare the need, then check it

A need from outside is declared before the work starts. Declaring is what makes
it checkable without a judge.

- A **commission** declares its needs in `external`: `hosts`, `assets`
  (`{ url, path, sha256? }`) and `facts` (`{ id, question, sources? }`). It rides
  the root goal. No model writes that field.
- A **child goal** declares its own on its spec, as `externalAssets` and
  `externalFacts`. The decomposer writes these on the `implement` child that uses
  them; a `freeze-contract` child may declare facts but not files.

`implement` is held to its spec's declarations by two deterministic checks
(`external:assets-vendored`, `external:facts-cited`); `freeze-contract` by the
second. The commission's declarations are checked every milestone round beside
the acceptance criteria and count toward the round being done, whether or not the
author of the criteria mentioned them.

### `fetch_resource`: one file, byte for byte

- **Who.** The grant is `asset.fetch`. Among the starter types only `implement`
  holds it: the type that writes product files.
- **Where from.** An exact list of hosts: the commission's, the hosts of the files
  it declares, and the operator's `CORELLIA_ASSET_HOSTS`. The list is empty until
  one of them says otherwise, and an empty list refuses every download with a
  message that says how to allow one. What a child writes on its spec never adds a
  host.
- **Where to.** The same sandbox and scope check as `write_file`, in the broker and
  in the tool. A path git ignores is refused, because the file would silently miss
  the pull request.
- **What is recorded.** An `asset-acquired` event with URL, path, sha256, size and
  content type. The bytes never enter a prompt, a transcript or the log.
- **What is refused.** A URL that carries a credential, a file over 25 MB, an empty
  body, a web page served where a file was asked for, and a digest other than the
  one declared. A refusal leaves no file.

### One guarded fetch

`web_fetch`, `web_search`, `fetch_resource` and the re-reading of sources all go
through `guardedFetch` (`src/engine/guarded-fetch.ts`). It is https only, sends no
credentials, resolves the host itself, refuses private, loopback, link-local,
metadata and translated addresses, and then connects to the addresses it vetted,
so a second DNS answer cannot move the connection. Every redirect hop is vetted
again, allow-list included. The size limit is enforced while the body streams and
one deadline covers the whole exchange.

### `ground-fact`: one value, one passage

A leaf in the research family, read-only. It drafts an id, a claim, a value, a URL
and a quoted passage. The factory then decides, by reading:

1. the URL is a page this goal fetched;
2. the passage is on that page, ignoring differences in whitespace;
3. the passage states the value (numbers compare by value, so `$15,750` and
   `15750` agree);
4. the passage is more than the bare value.

The digest and time on the recorded fact come from the factory's own fetch. The
model has no field to write them in. Then `critique-doc` judges what reading
cannot settle: whether the passage answers the question that was asked, and
whether the source has standing to say so. A passing fact is appended as
`fact-grounded`.

### Fetched text is data

Everything that came from outside is labelled as quoted data where a model reads
it: the tool result, the fact handed to a builder, the skill text of the builder,
the researcher and the judges. A recorded claim and excerpt are each capped at 600
characters, so a page cannot carry much more than its value into a later goal.

### Facts are looked up when needed, and re-read when old

When a goal splits, each declared fact with no usable record becomes a
`ground-fact` child that the children declaring it wait for. The decomposer says
what a child relies on; whether it must still be looked up is computed. A child
receives its facts as memories just before it runs: value, source, passage. The
judge of that child sees the same memories.

A fact is relied on for 30 days (`CORELLIA_FACT_FRESH_DAYS`). After that, the
first use in a tree reads the source again and appends `fact-checked`:

| Source now | Outcome | Effect |
|---|---|---|
| same digest | `unchanged` | the window starts again |
| different, passage still there | `still-cited` | the window starts again |
| passage gone | `changed` | unusable; looked up again |
| cannot be read | `unreachable` | still usable, handed over as provisional |

### What is mechanical and what is judgment

| Question | Decided by |
|---|---|
| Is a declared file there, unmodified? | digest comparison |
| Is a cited passage real, and does it state the value? | reading the fetched page |
| Is a declared fact on record, and is its value in the work? | reading the log and the files |
| Does the passage answer the question asked? | `critique-doc` |
| Is there a load-bearing outside value **nobody declared**? | `critique-code` |

The last row is the weak one. No check can tell a tax rate from a page size, so an
undeclared constant is caught only if the judge asks where it came from. Its
rubric makes an uncited one a gating finding and forbids vouching for the number
from memory.

### A downloaded file is not something the factory wrote

An unmodified download is exempt from the rules about factory language, both in
the leaf's gate and before a push: a publisher may use any words. The exemption is
by digest, so one edited byte ends it. Wherever files are quoted into an artifact
or a prompt, a binary file appears as its size and digest.

The pre-push check has to hold for large files too. A diff it cannot read refuses
the push. The first push of a branch is compared with the newest commit the remote
already has, so the check covers what the push adds and nothing older.

## Tradeoffs

- **Presence is weaker than use.** The check proves the recorded value is somewhere
  in the goal's files, not that the right line uses it. For a short value such as
  `5` that proves little. The judge has the citation and reads the code.
- **A page can be wrong.** A verified citation shows that a source says it, not
  that it is so. `sources` on a declared fact lets the commission name the page.
- **Excerpts are matched against extracted text**, not raw HTML, because that is
  what the model reads. The digest is of the raw body. A page that renders its
  figures with scripts, or a PDF, cannot be cited.
- **A digest change alone is not a changed fact.** Pages carry dates and banners.
  Only a missing passage invalidates one. A page that adds a correction elsewhere
  and leaves the passage standing is not noticed.
- **An unreachable source does not stop work.** A site being down says nothing about
  the value. The fact is handed over as provisional.
- **"The same project" means the same event log.** Repos that share a Postgres
  database share facts, as they share project memory today.
- **Exact hosts, no wildcards.** A file behind a CDN needs the CDN's host listed
  too. That is a nuisance, and it is the point.

## Consequences

- `CommissionInput` and `Goal` gain an optional `external`. `CheckContext` gains the
  evidence deterministic checks read. The event union gains `fact-checked`.
- A malformed declaration is refused at the front door, before any spend. A bad
  `CORELLIA_ASSET_HOSTS` stops the process at boot.
- The console's form and API, the daemon's API, and a commission file all take
  `external`, and all hold it to `externalNeedsProblem`.
- Not proven live: no real page has been fetched, and no real model has been held
  to the citation gate.
