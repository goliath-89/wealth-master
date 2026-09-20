# ADR 002 — Per-device files and per-record merge

**Date** 20 September 2026
**Status** Accepted
**Supersedes** ADR 001's single-writer model, and only that
**Revives** FR-7.3 and FR-7.4, marked superseded since ADR 001

---

## Context

ADR 001 chose a file-based store with a **single-writer model**: one data file, every save
stamped with `deviceId` and `updatedAt`, and a blocking warning when an older file would
overwrite newer local work. It listed an accepted loss:

> Accepted losses: concurrent edits on two devices between syncs force a conscious choice and
> lose one side, rather than merging per record.

It also named the condition for reopening the decision:

> **Revisit if** Phone entry becomes routine rather than occasional; **two devices are
> regularly edited between syncs**; or the file handoff proves more irritating than a weekly
> OAuth re-consent.

The owner now wants two people keeping one household's finances, each entering figures from
their own device. That is the second clause, and it makes the accepted loss unacceptable: a
loss that costs the owner a re-entry becomes a loss of someone else's work, discovered later
and unattributable.

ADR 001 anticipated this. It kept `updatedAt`, `deviceId` and tombstones in the schema
specifically so that a merge could be added later "without a schema migration", and the blank
state has carried an unused `conflictLog` list since v3.

One thing has changed in the app's favour. ADR 001 deferred sync because sync meant **Google
Sheets**, and Sheets meant a Cloud project, an OAuth client, a consent screen and a test-user
list before any storage code ran. Merging files in a folder needs none of that. The cost that
caused the deferral is not part of this decision.

## Decision

**Each device writes only its own file. Every device reads and merges all of them.**

The owner picks a *folder* rather than a file — `showDirectoryPicker()` in place of
`showOpenFilePicker()`. Within it, a device writes only `wm-<deviceId>.json` and never touches
another device's file. On load, and on demand, the app reads every `wm-*.json` present and
merges them into working state.

No two writers ever touch the same file, so OneDrive, iCloud Drive and Dropbox are never asked
to reconcile concurrent writes to one document — which they do by picking a winner and
discarding the loser, silently and without understanding the contents. The sync provider is
demoted to what it is good at: moving whole files between machines.

**Merge is per record, last write wins on `updatedAt`, ties broken by `deviceId`** so that
every device reaches the same answer from the same inputs. Tombstones merge by the same rule,
so a delete propagates like any other change.

**A genuine collision is logged, not dropped.** When two devices have both changed the same
record since they last agreed, the losing version is written to `conflictLog` with its device
and timestamp. The owner can see what was superseded. FR-7.4 as originally specified.

## Consequences

The single-writer import guard stays, and keeps its job for the case it was built for:
importing an unrelated or older file wholesale. It stops being the only protection.

**Record-level granularity is an accepted, stated loss.** Two people editing different fields
of the same record in the same window will lose one field. Field-level merge roughly triples
the complexity for a case that, in a two-person household editing monthly figures, should be
rare. The conflict log means the losing version is demoted rather than destroyed, and the
screen says so.

**Clock skew is the real risk.** Last-write-wins is only as good as the clocks it compares.
Two laptops disagreeing by minutes will pick the wrong winner without anything looking wrong.
FR-13.8 requires reporting a merged file whose newest stamp is ahead of the local clock.

**A merge that goes wrong is worse than an import that goes wrong**, because it touches every
entity at once and runs automatically. It therefore ships last in the P11 sequence, behind the
manual features, and is undoable in one step like every other write in this app.

`sync.status` finds its first real use since it was added. FR-7.3's offline mutation queue is
**not** revived: with per-device files there is nothing to queue, because a device writing its
own file is never blocked.

Google Sheets remains deferred, and this decision does not depend on it. G6 is intact: no
server, no recurring cost, no third party holding the data.

## Revisit if

A third and fourth device appear and folder scanning becomes slow; or field-level conflicts
turn out to be common rather than rare in the conflict log — which is the point of keeping it.
