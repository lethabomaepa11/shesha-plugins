# Backfilling existing data — Phase 8

Moving an app's existing single-tenant rows into their tenant. The riskiest phase, and the only
one that mutates data you cannot regenerate.

## Order of operations is the whole design

1. **Take a database backup.** Phase 0 should already have done this; confirm it exists and is
   restorable, not merely that a file is present.
2. **Create the backup table** and populate it for the tables about to move.
3. **Generate the reversal script** from that table.
4. **Prove the reversal on a sample row** — move one row, reverse it, confirm it returned.
5. **Only then run the real move.**

Steps 3 and 4 come **before** step 5 and this is not negotiable. A reversal written after a
move has gone wrong is written under time pressure against a database you no longer understand,
and that is how a backfill becomes one-way.

## The backup table

```sql
CREATE TABLE dbo._TenantMoveBackup (
    TableName    nvarchar(200) NOT NULL,
    RowId        uniqueidentifier NULL,
    RowIdBigint  bigint NULL,
    OldTenantId  int NULL
);
```

Two id columns because identity tables (`AbpUsers`, `AbpUserAccounts`) key on `bigint` while app
entities key on `uniqueidentifier`. One nullable column each is simpler than casting, and makes
the reversal join obvious.

Populate it per table immediately before that table's `UPDATE`, capturing `OldTenantId` as it
was — including when it was null. Null is a real previous state and the reversal must restore
it.

## What moves and what stays

**Moves:** the app's business rows and the identity rows belonging to tenant users — the
entities Phase 3 made tenant-aware, plus `Person`, `Organisation`, `Account`, `Address`, notes,
notification messages, `AbpUsers`, `AbpUserAccounts`, and the join tables between them.

**Stays on host — do not move:**

- **The super-admin**: its `AbpUsers` row, its `Person` row, and its user account. Move it and
  you lose the account that can see across tenants, which is the one you need if the backfill
  goes wrong.
- **Framework configuration**: `AbpRoles`, `AbpPermissions`, `AbpSettings`, `AbpLanguages`,
  entity-change/audit tables.
- **Reference-list items** — they stay host-owned and are shared on read by the Phase 4b
  decorator. Stamping them per tenant is the wrong fix; see `host-and-sharing.md`.

Worked example from the reference migration: **332 rows** moved across app entities, core
identity tables, invoices and users. Post-move user distribution was host 1 / tenant A 3 /
tenant B 26 — the single host user being the super-admin, deliberately left behind.

## Two environment gotchas

Neither is guessable and both stop a backfill mid-run.

**`sqlcmd -i` with a path outside the working directory can fail** with an access-denied error
naming just the drive letter (`Error ... on file C:`). Copy the `.sql` next to the working
directory and use a relative path, or pipe the script in via stdin.

**Updates on tables carrying filtered indexes fail with Msg 1934** unless the session options
are set:

```sql
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
```

Put these at the top of every backfill script. The error message does not mention indexes and
sends you looking in the wrong place.

## Verifying the move

Check all three, not just the first:

1. **Counts per tenant** match the expected distribution.
2. **No orphans** — every moved child row's parent moved with it. A `Person` in tenant A whose
   `Organisation` stayed on host is invisible to its own tenant through the navigation.
3. **The host still sees everything**, via the Phase 7 filter. If it does not, stop — you have
   lost administrative visibility of the data you just moved.

## Rollback

Run the generated reversal script, which joins `_TenantMoveBackup` back to each table and
restores `OldTenantId` — including nulls.

Keep the backup table after a successful move. It is small, and it is the only record of what
the previous state was.

## Afterwards

Restart the backend. The reference-list item cache is per tenant and partitions cached before
the move will be stale.
