import { jest } from '@jest/globals';

// account_set_balance computes a new initial_balance and PUTs it, then checks whether Toshl
// added a reconciliation entry. The HTTP layer is stubbed so no request leaves the process.
type Call = (...args: any[]) => Promise<any>;
const mockGet = jest.fn<Call>();
const mockPost = jest.fn<Call>();
const mockPut = jest.fn<Call>();
jest.mock('../../src/api/toshl-client.js', () => ({
    __esModule: true,
    default: { get: mockGet, post: mockPost, put: mockPut },
    ToshlApiClient: class {},
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleAccountSetBalanceTool, setupAccountTools } = require('../../src/tools/account-tools.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleEntryCreateTool, setupEntryTools, RECONCILIATION_REFUSAL } = require('../../src/tools/entry-tools.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TOOL_ANNOTATIONS } = require('../../src/tools/annotations.js');

const ok = (data: unknown) => ({ data, status: 200, headers: {} });

// balance 250 = initial_balance 100 + entries 150
const BEFORE = {
    id: '42',
    name: 'Debt',
    balance: 250,
    initial_balance: 100,
    currency: { code: 'EUR', rate: 1, fixed: false },
    modified: '2026-12-15 10:00:00.000',
    recalculated: true,
};

interface Scenario {
    after?: Record<string, unknown> | Error;
    entriesBefore?: unknown[] | Error;
    entriesAfter?: unknown[] | Error;
    before?: Record<string, unknown>;
}

const setup = ({ before = BEFORE, after, entriesBefore = [], entriesAfter = [] }: Scenario = {}) => {
    let accountReads = 0;
    let entryReads = 0;
    mockGet.mockImplementation(async (path: string) => {
        if (path === '/accounts/42') {
            accountReads += 1;
            if (accountReads === 1) { return ok(before); }
            if (after instanceof Error) { throw after; }
            return ok(after ?? { ...before, initial_balance: 50, balance: 200 });
        }
        if (path === '/entries') {
            entryReads += 1;
            const list = entryReads === 1 ? entriesBefore : entriesAfter;
            if (list instanceof Error) { throw list; }
            return ok(list);
        }
        throw new Error(`unexpected GET ${path}`);
    });
    mockPut.mockImplementation(async (_path: string, body: unknown) => ok(body));
};

const parse = (result: any) => JSON.parse(result.content[0].text);

beforeEach(() => {
    jest.resetAllMocks();
});

describe('account_set_balance: calculation and request', () => {
    test('sets initial_balance = target - (balance - initial_balance)', async () => {
        setup();

        const result = await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        expect(result.isError).toBeFalsy();
        const body = mockPut.mock.calls[0][1] as Record<string, unknown>;
        expect(body.initial_balance).toBe(50);
        expect(body).not.toHaveProperty('balance');
    });

    test('reads the account once before the PUT and sends that read\'s modified', async () => {
        setup();

        await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        const accountGetsBeforePut = mockGet.mock.invocationCallOrder.filter((order, i) =>
            mockGet.mock.calls[i][0] === '/accounts/42' && order < mockPut.mock.invocationCallOrder[0]);
        expect(accountGetsBeforePut).toHaveLength(1);
        expect((mockPut.mock.calls[0][1] as Record<string, unknown>).modified).toBe(BEFORE.modified);
    });

    test('handles negative balances and removes float noise', async () => {
        setup({ before: { ...BEFORE, balance: 0.3, initial_balance: 0.1 } });

        await handleAccountSetBalanceTool({ id: '42', balance: -9986.92 });

        // entries = 0.2, so initial_balance = -9986.92 - 0.2
        expect((mockPut.mock.calls[0][1] as Record<string, unknown>).initial_balance).toBe(-9987.12);
    });

    test('returns old and new balance and initial_balance', async () => {
        setup();

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 200 }));

        expect(out).toMatchObject({
            changed: true,
            old_balance: 250,
            new_balance: 200,
            old_initial_balance: 100,
            new_initial_balance: 50,
            reconciliation_entry_created: false,
            new_entries_today: [],
        });
        expect(out).not.toHaveProperty('notes');
    });

    test('lists today\'s entries for that account only', async () => {
        setup();

        await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        const entryCall = mockGet.mock.calls.find((call) => call[0] === '/entries');
        const params = entryCall?.[1] as Record<string, unknown>;
        expect(params.accounts).toBe('42');
        expect(params.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(params.from).toBe(params.to);
    });

    test('target equal to the current balance changes nothing', async () => {
        setup();

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 250 }));

        expect(out).toMatchObject({ changed: false, balance: 250, initial_balance: 100 });
        expect(mockPut).not.toHaveBeenCalled();
    });
});

describe('account_set_balance: reconciliation check', () => {
    test('reports a reconciliation entry Toshl added', async () => {
        const existing = { id: 'e1', amount: -5, category: 'cat-food', date: '2026-12-15' };
        const added = { id: 'e2', amount: -50, category: 'reconciliation', date: '2026-12-15' };
        setup({ entriesBefore: [existing], entriesAfter: [existing, added] });

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 200 }));

        expect(out.reconciliation_entry_created).toBe(true);
        expect(out.new_entries_today).toEqual([added]);
    });

    test('a new non-reconciliation entry is listed but not counted', async () => {
        const added = { id: 'e3', amount: -1, category: 'cat-food', date: '2026-12-15' };
        setup({ entriesAfter: [added] });

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 200 }));

        expect(out.reconciliation_entry_created).toBe(false);
        expect(out.new_entries_today).toEqual([added]);
    });

    test('an entry listing that fails makes the answer unknown, not an error', async () => {
        setup({ entriesAfter: new Error('503') });

        const result = await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        expect(result.isError).toBeFalsy();
        const out = parse(result);
        expect(out.reconciliation_entry_created).toBeNull();
        expect(out.notes.join(' ')).toContain('unknown');
    });

    test('a failed read-back after the PUT is reported, not raised', async () => {
        setup({ after: new Error('timeout') });

        const result = await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        expect(result.isError).toBeFalsy();
        const out = parse(result);
        expect(out.new_balance).toBeNull();
        expect(out.new_initial_balance).toBe(50);
        expect(out.notes[0]).toContain('could not be read back');
    });

    test('a balance already on target is not flagged while Toshl is still recalculating', async () => {
        setup({ after: { ...BEFORE, initial_balance: 100, balance: 200, recalculated: false } });

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 200 }));

        expect(out).not.toHaveProperty('notes');
    });

    test('a balance off target during recalculation says so', async () => {
        setup({ after: { ...BEFORE, balance: 250, recalculated: false } });

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 200 }));

        expect(out.notes[0]).toContain('had not finished recalculating');
    });

    test('a balance that does not land on the target is flagged', async () => {
        setup({ after: { ...BEFORE, initial_balance: 50, balance: 199 } });

        const out = parse(await handleAccountSetBalanceTool({ id: '42', balance: 200 }));

        expect(out.notes[0]).toContain('not the target 200');
    });
});

describe('account_set_balance: refused before any write', () => {
    test('missing id', async () => {
        const result = await handleAccountSetBalanceTool({ balance: 1 });
        expect(result.content[0].text).toBe('Missing required parameter: id');
        expect(mockGet).not.toHaveBeenCalled();
    });

    test('missing balance', async () => {
        const result = await handleAccountSetBalanceTool({ id: '42' });
        expect(result.content[0].text).toBe('Missing required parameter: balance');
        expect(mockGet).not.toHaveBeenCalled();
    });

    test('non-numeric balance', async () => {
        const result = await handleAccountSetBalanceTool({ id: '42', balance: '200' });
        expect(result.content[0].text).toBe('Invalid parameter: balance must be a number');
        expect(mockGet).not.toHaveBeenCalled();
    });

    test('an account Toshl is still recalculating', async () => {
        setup({ before: { ...BEFORE, recalculated: false } });

        const result = await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('still recalculating');
        expect(mockPut).not.toHaveBeenCalled();
    });

    test('a failed PUT is an error', async () => {
        setup();
        mockPut.mockRejectedValue(new Error('Conflict'));

        const result = await handleAccountSetBalanceTool({ id: '42', balance: 200 });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe('Error setting account balance: Conflict');
    });
});

describe('account_set_balance: declaration', () => {
    const tool = setupAccountTools().find((t: { name: string }) => t.name === 'account_set_balance');

    test('requires id and balance', () => {
        expect(tool.inputSchema.required).toEqual(['id', 'balance']);
    });

    test('description states the formula and the reconciliation entry Toshl adds', () => {
        expect(tool.description).toContain('initial_balance = target - (balance - initial_balance)');
        expect(tool.description).toContain('reconciliation category');
        expect(tool.description).toContain('Past balances are unchanged');
    });

    test('is annotated as an idempotent, non-destructive write', () => {
        expect(TOOL_ANNOTATIONS.account_set_balance).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    });
});

describe('entry_create: reconciliation category', () => {
    const ENTRY = { amount: -10, currency: { code: 'EUR' }, date: '2026-12-15', account: 'acc-1' };

    test.each(['reconciliation', 'Reconciliation', ' reconciliation '])('refuses %p client-side', async (category) => {
        const result = await handleEntryCreateTool({ ...ENTRY, category });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe(RECONCILIATION_REFUSAL);
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('the refusal points to account_set_balance', () => {
        expect(RECONCILIATION_REFUSAL).toContain('account_set_balance');
        expect(RECONCILIATION_REFUSAL).toContain('Data error');
    });

    test('the entry_create description says so', () => {
        const tool = setupEntryTools().find((t: { name: string }) => t.name === 'entry_create');
        expect(tool.description).toContain('use account_set_balance');
    });
});
