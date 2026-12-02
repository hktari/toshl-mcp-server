# Budget CRUD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `budget_create`, `budget_update` and `budget_delete` MCP tools backed by Toshl's `/budgets` write endpoints.

**Architecture:** Three new methods on `BudgetsClient` (`src/api/endpoints/budgets.ts`), mirroring `CategoriesClient`: POST + `readBackCreated`, fetch-then-merge PUT with an `update` query param, DELETE through `assertResourceId`. Three tool definitions + handlers in `src/tools/budget-tools.ts`, routed by the existing `budget_` prefix dispatch in `src/server/server.ts`; annotations in `src/tools/annotations.ts`.

**Tech Stack:** TypeScript (NodeNext ESM, `.js` local imports), MCP SDK, axios, Jest + ts-jest.

**Spec:** `docs/superpowers/specs/2026-12-02-budget-crud-design.md`

## Global Constraints

- Local imports carry the `.js` extension.
- `.clinerules` style: 4-space indent, single quotes, semicolons, arrow functions, `async`/`await`.
- Never log headers, request configs, whole error objects, or `process.env`-derived values. Log `{ id, scope }`-style args only.
- No new dependencies; `api.toshl.com` stays the only host.
- Tool descriptions describe; they never instruct the assistant.
- Toolchain: `npx -y yarn@1.22.22` (the `yarn` on PATH is v4 and breaks the v1 lockfile).
- Test command (credential-free only): `npx -y yarn@1.22.22 test --testPathIgnorePatterns 'node_modules' 'tests.api.'`
- Typecheck gate: `npx -y yarn@1.22.22 build`

## Review Focus

1. `budget_update` without `scope` must send `?update=tail`, never rely on Toshl's `all` default. → Task 1 test `defaults update scope to tail`.
2. An invalid `scope` value (e.g. `"everything"`) must be refused before any request. → Task 2 test `refuses an unknown scope`.
3. A malformed id (`"1/../2"`) on update/delete must be refused before any request. → Task 1 test `rejects a path-carrying id`.
4. `percent` type without `percent`, or `delta` type without `delta`, must be refused before POST. → Task 2 tests.
5. A create whose read-back GET fails must name the created id (no duplicate on retry). → Task 1 test `names the created id when read-back fails`.

---

### Task 1: BudgetsClient write methods

**Files:**
- Modify: `src/api/endpoints/budgets.ts`
- Modify: `src/utils/types.ts` (add `BudgetUpdateScope`, `BudgetInput`)
- Test: `tests/endpoints/budget-writes.test.ts`

**Interfaces:**
- Produces (in `src/utils/types.ts`):
  - `export type BudgetUpdateScope = 'one' | 'tail' | 'all';`
  - `export interface BudgetInput { name?: string; limit?: number; currency?: { code: string }; type?: 'regular' | 'percent' | 'delta'; percent?: number; delta?: number; rollover?: boolean; recurrence?: { frequency: 'one-time' | 'daily' | 'weekly' | 'monthly' | 'yearly'; interval?: number; start: string; end?: string }; categories?: string[]; '!categories'?: string[]; tags?: string[]; '!tags'?: string[]; accounts?: string[]; '!accounts'?: string[]; }`
- Produces (on `BudgetsClient`):
  - `createBudget(budget: BudgetInput): Promise<ToshlBudget>` — POST `/budgets`, id from `location` header, `readBackCreated('budget', id, () => this.getBudget(id))`; missing header throws like `createCategory`.
  - `updateBudget(id: string, changes: BudgetInput, scope: BudgetUpdateScope = 'tail'): Promise<ToshlBudget>` — `getBudget(id)`, spread `changes` over it, PUT `/budgets/${assertResourceId(id)}` with params `{ update: scope }`.
  - `deleteBudget(id: string): Promise<void>` — DELETE `/budgets/${assertResourceId(id)}`.

- [ ] **Step 1: Write failing tests** in `tests/endpoints/budget-writes.test.ts`, mocking `../../src/api/toshl-client.js` default export `{ get, post, put, delete }` with `jest.fn` the way `tests/tools/entry-split.test.ts` does, and obtaining the client via `createBudgetsClient()`:
  - `createBudget posts the body and returns the read-back budget` — post resolves `{ status: 201, headers: { location: '/budgets/42' } }`, get resolves `{ data: { id: '42', name: 'Food' } }`; expect `post` called with `('/budgets', body)` and result `id === '42'`.
  - `names the created id when read-back fails` — get rejects; expect rejection message toContain `'id 42'` and `'instead of creating it again'`.
  - `updateBudget merges changes over the fetched budget` — get returns `{ id: '7', name: 'Old', limit: 100, modified: 'm1' }`; `updateBudget('7', { limit: 250 }, 'one')`; expect `put` called with `('/budgets/7', { id: '7', name: 'Old', limit: 250, modified: 'm1' }, { update: 'one' })`.
  - `defaults update scope to tail` — `updateBudget('7', { name: 'New' })`; expect third `put` arg `{ update: 'tail' }`.
  - `deleteBudget deletes by id` — expect `delete` called with `'/budgets/7'`.
  - `rejects a path-carrying id` — `updateBudget('1/../2', {})` and `deleteBudget('1/../2')` reject; `put` and `delete` not called.

- [ ] **Step 2: Run** `npx -y yarn@1.22.22 test tests/endpoints/budget-writes.test.ts` — expect FAIL (`createBudget is not a function`).

- [ ] **Step 3: Implement** the types and the three methods per the Interfaces block.

- [ ] **Step 4: Run** the same command — expect PASS.

- [ ] **Step 5: Commit**
```bash
git add src/api/endpoints/budgets.ts src/utils/types.ts tests/endpoints/budget-writes.test.ts
git commit -m "feat: budget create/update/delete in BudgetsClient"
```

### Task 2: budget_create / budget_update / budget_delete tools

**Files:**
- Modify: `src/tools/budget-tools.ts`
- Modify: `src/tools/annotations.ts`
- Modify: `tests/tools/annotations.test.ts` (add `budget_update`, `budget_delete` to the destructive list)
- Test: `tests/tools/budget-crud.test.ts`

**Interfaces:**
- Consumes: Task 1 `createBudget`, `updateBudget`, `deleteBudget`, `getBudget`, `BudgetInput`, `BudgetUpdateScope`.
- Produces: `handleBudgetCreateTool(args)`, `handleBudgetUpdateTool(args)`, `handleBudgetDeleteTool(args)` exported from `budget-tools.ts`, wired into `handleBudgetTool`'s switch. All return `{ content: [{ type: 'text', text }], isError? }` like the existing handlers.

Tool definitions (add to `setupBudgetTools()`):
- `budget_create` — description: `'Create a budget in Toshl Finance. A budget can be limited to specific categories, tags or accounts, or exclude them. Toshl has no sub-budgets: to divide spending across categories, create one budget per group of categories.'` Required: `name`, `limit` (number), `currency` (string, ISO code, sent as `{ code }`), `type` (enum `regular|percent|delta`), `recurrence` (object: `frequency` enum `one-time|daily|weekly|monthly|yearly`, `start` YYYY-MM-DD required; `interval` 1–127, `end` optional). Optional: `percent`, `delta`, `rollover`, and the six include/exclude id arrays named `categories`, `exclude_categories`, `tags`, `exclude_tags`, `accounts`, `exclude_accounts` (mapped to Toshl's `!categories` etc. in the handler).
- `budget_update` — description: `'Update a budget in Toshl Finance. Only the fields given are changed. For a repeating budget, scope picks which periods change: "tail" (default) changes this and future periods, "one" only the current period, "all" every period including past ones, overwriting their history. Toshl notes that some changes can discard edits made to individual periods.'` Required: `id`. Optional: every create field (none required) plus `scope` enum `one|tail|all`, default `tail`.
- `budget_delete` — description: `'Permanently delete a budget in Toshl Finance. Entries are not affected. What deleting one period of a repeating budget does to the rest of the series is not documented by Toshl; the result reports whether the budget was repeating.'` Required: `id`.

Annotations (`TOOL_ANNOTATIONS`): `budget_create: create('Create a budget')`, `budget_update: change('Update a budget', true)` with a comment that `scope: all` rewrites past periods, `budget_delete: change('Delete a budget', true)`. Add all three to `RETURNS_UNTRUSTED_TEXT`.

Handler rules:
- Validate before any request; on failure return `isError: true` with the message, no client call.
- create: missing any required field → `Missing required parameter: <name>`; `type === 'percent'` without numeric `percent` → `percent is required when type is "percent"`; same for `delta`.
- update: missing `id` → `Missing required parameter: id`; `scope` not in `one|tail|all` → `scope must be one of: one, tail, all`; same percent/delta rule only when `type` is given.
- delete: `getBudget(id)` first, then `deleteBudget(id)`; reply text `Deleted budget "<name>" (id <id>).` followed by ` It was a repeating budget (<frequency>); check the remaining periods in Toshl.` when `recurrence?.frequency` is set and not `'one-time'`.
- Errors: `catch` logs `{ args }`-free message (`logger.error('Error handling budget_x tool', { id: args.id })`) and returns `Error <verb> budget: <message>` with `isError: true`, matching existing handlers.

- [ ] **Step 1: Write failing tests** in `tests/tools/budget-crud.test.ts`, mocking the toshl-client default export as in Task 1 and requiring the handlers:
  - `create maps exclude_* to Toshl's ! fields and currency to { code }` — call with `exclude_categories: ['c2'], categories: ['c1'], currency: 'EUR'`; expect posted body `toMatchObject({ categories: ['c1'], '!categories': ['c2'], currency: { code: 'EUR' } })` and no `exclude_categories` key.
  - `create refuses percent type without percent` — `isError` true, text contains `percent is required`; `post` not called.
  - `create refuses delta type without delta` — same pattern.
  - `create refuses a missing name` — text `Missing required parameter: name`.
  - `update passes scope through` — `scope: 'all'`; expect put params `{ update: 'all' }`.
  - `refuses an unknown scope` — `scope: 'everything'`; `isError` true; `get` and `put` not called.
  - `delete reports a repeating budget` — get returns `{ id: '7', name: 'Food', recurrence: { frequency: 'monthly' } }`; text contains `Deleted budget "Food"` and `repeating budget (monthly)`.
  - `delete of a one-time budget does not mention repetition` — text not contains `repeating`.
  - In `tests/tools/annotations.test.ts`, add `'budget_update', 'budget_delete'` to the destructive-names array.

- [ ] **Step 2: Run** `npx -y yarn@1.22.22 test tests/tools/budget-crud.test.ts tests/tools/annotations.test.ts` — expect FAIL.

- [ ] **Step 3: Implement** definitions, handlers, switch cases and annotations as specified above.

- [ ] **Step 4: Run** the same command — expect PASS. Then run the full credential-free suite and `npx -y yarn@1.22.22 build` — expect all green, tsc exit 0.

- [ ] **Step 5: Commit**
```bash
git add src/tools/budget-tools.ts src/tools/annotations.ts tests/tools/budget-crud.test.ts tests/tools/annotations.test.ts
git commit -m "feat: budget_create, budget_update, budget_delete tools"
```
