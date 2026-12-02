# Budget CRUD — design

Approved 2026-12-02.

## Intent

Let the user manage Toshl budgets from their agent: define, set limits, scope to
categories/tags/accounts, edit and remove. Today budgets are read-only
(`budget_list`, `budget_get`, `budget_history`).

## Goals / non-goals

- Goals: `budget_create`, `budget_update`, `budget_delete`.
- Non-goals: a "split a total across categories" helper; `move` / `reorder`.
- Anti-goal: an edit silently rewriting past budget periods.

## Constraints (from `docs/api/schema/budget-schema.json`)

- Toshl has no sub-budgets. `parent` is read-only and marks a recurrence series.
  Scoping to categories = a budget's `categories` / `!categories` (and tags, accounts).
- `PUT /budgets/{id}` takes `?update=one|tail|all`; Toshl defaults to `all`, which
  rewrites past periods. PUT requires the full object incl. `modified`.
- `DELETE /budgets/{id}` has no documented scope; its effect on a recurrence series
  is undocumented.

## Approaches

1. **Mirror the category write tools** (picked): fetch-then-merge PUT, read-back
   after create, annotations entry per tool. Matches existing code and review policy.
2. Thin passthrough of raw Toshl bodies: less code, but the agent must assemble the
   full object and `modified`, and the `all` default would leak through.
3. CRUD + split helper: rejected by the user — plain CRUD is enough.

## Design

- `budget_create` — required: `name`, `limit`, `currency`, `type`
  (`regular|percent|delta`), `recurrence` (`frequency`, `start`; optional
  `interval`, `end`). Optional: `rollover`, `percent` (required for `percent`),
  `delta` (required for `delta`), `categories`, `!categories`, `tags`, `!tags`,
  `accounts`, `!accounts`. Returns the budget read back from Toshl.
- `budget_update` — `id` plus changed fields; fetches, merges, PUTs. `scope`
  `tail` (default) | `one` | `all`; only `all` rewrites past periods and the
  description says so. Annotated destructive.
- `budget_delete` — `id`; reads the budget first so the response reports what was
  deleted and whether it was recurring. Annotated destructive. No entry-count guard:
  deleting a budget does not touch entries.
- Tests: mocked unit tests in `tests/tools/` (merge, scope passthrough, validation,
  annotations coverage). `tests/api/**` untouched.

## Security invariants

None touched: no new host, no new dependency, token handling unchanged.

## Left to the builder

Exact validation messages, response shape for delete, file layout within
`budgets.ts` / `budget-tools.ts`.
