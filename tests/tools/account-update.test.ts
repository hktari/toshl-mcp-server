import { jest } from '@jest/globals';

// account_update reads the account, merges only the passed fields and PUTs it back.
// The HTTP layer is stubbed so no request leaves the process.
type Call = (...args: any[]) => Promise<any>;
const mockGet = jest.fn<Call>();
const mockPut = jest.fn<Call>();
jest.mock('../../src/api/toshl-client.js', () => ({
    __esModule: true,
    default: { get: mockGet, put: mockPut },
    ToshlApiClient: class {},
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleAccountUpdateTool, setupAccountTools } = require('../../src/tools/account-tools.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TOOL_ANNOTATIONS } = require('../../src/tools/annotations.js');

const ok = (data: unknown) => ({ data, status: 200, headers: {} });

const EXISTING = {
    id: '42',
    name: 'Debt',
    type: 'custom',
    balance: -350,
    initial_balance: -100,
    limit: null,
    currency: { code: 'EUR', rate: 1, main_rate: 1, fixed: false },
    status: 'active',
    order: 3,
    modified: '2026-12-15 10:00:00.000',
    goal: { amount: 1000, start: '2026-01-01', end: '2026-12-31' },
    extra: { note: 'kept' },
};

const putBody = () => mockPut.mock.calls[0][1] as Record<string, any>;

beforeEach(() => {
    jest.resetAllMocks();
    mockGet.mockResolvedValue(ok(EXISTING));
    mockPut.mockImplementation(async (_path: string, body: unknown) => ok(body));
});

describe('account_update: request', () => {
    test('GETs the account, then PUTs to the same id', async () => {
        const result = await handleAccountUpdateTool({ id: '42', name: 'Debts' });

        expect(result.isError).toBeFalsy();
        expect(mockGet.mock.calls[0][0]).toBe('/accounts/42');
        expect(mockPut.mock.calls[0][0]).toBe('/accounts/42');
    });

    test('changes only the passed field and keeps everything else', async () => {
        await handleAccountUpdateTool({ id: '42', name: 'Debts' });

        const body = putBody();
        expect(body.name).toBe('Debts');
        expect(body.initial_balance).toBe(-100);
        expect(body.type).toBe('custom');
        expect(body.goal).toEqual(EXISTING.goal);
        expect(body.extra).toEqual({ note: 'kept' });
    });

    test('keeps modified from the GET', async () => {
        await handleAccountUpdateTool({ id: '42', initial_balance: 0, modified: 'forged' });

        expect(putBody().modified).toBe(EXISTING.modified);
    });

    test('never sends balance', async () => {
        await handleAccountUpdateTool({ id: '42', initial_balance: 50 });

        expect(putBody()).not.toHaveProperty('balance');
        expect(putBody().initial_balance).toBe(50);
    });

    test('merges currency into the existing currency', async () => {
        await handleAccountUpdateTool({ id: '42', currency: { rate: 1.2, fixed: true } });

        expect(putBody().currency).toEqual({ code: 'EUR', rate: 1.2, main_rate: 1, fixed: true });
    });

    test('merges goal into the existing goal', async () => {
        await handleAccountUpdateTool({ id: '42', goal: { amount: 2000 } });

        expect(putBody().goal).toEqual({ amount: 2000, start: '2026-01-01', end: '2026-12-31' });
    });

    test('creates a goal on an account that has none', async () => {
        const { goal: _omit, ...noGoal } = EXISTING;
        mockGet.mockResolvedValue(ok(noGoal));

        await handleAccountUpdateTool({ id: '42', goal: { amount: 500, start: '2027-01-01', end: '2027-06-30' } });

        expect(putBody().goal).toEqual({ amount: 500, start: '2027-01-01', end: '2027-06-30' });
    });

    test('sets and clears limit', async () => {
        await handleAccountUpdateTool({ id: '42', limit: 1500 });
        expect(putBody().limit).toBe(1500);

        mockPut.mockClear();
        await handleAccountUpdateTool({ id: '42', limit: null });
        expect(putBody().limit).toBeNull();
    });

    test('returns the account Toshl sends back', async () => {
        mockPut.mockResolvedValue(ok({ ...EXISTING, name: 'From Toshl' }));

        const result = await handleAccountUpdateTool({ id: '42', name: 'Debts' });

        expect(JSON.parse(result.content[0].text).name).toBe('From Toshl');
    });

    test('a failed PUT is reported as an error', async () => {
        mockPut.mockRejectedValue(new Error('Invalid request: Data error'));

        const result = await handleAccountUpdateTool({ id: '42', name: 'Debts' });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe('Error updating account: Invalid request: Data error');
    });
});

describe('account_update: refused before any request', () => {
    const refused = async (args: unknown, text: string) => {
        const result = await handleAccountUpdateTool(args);
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe(text);
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
    };

    test('missing id', () => refused({ name: 'x' }, 'Missing required parameter: id'));

    test('nothing to change', () => refused(
        { id: '42' },
        'Missing parameters: at least one of name, type, initial_balance, limit, currency, goal must be provided',
    ));

    test('balance is refused as read-only', async () => {
        const result = await handleAccountUpdateTool({ id: '42', balance: 10 });
        expect(result.content[0].text).toContain('balance is read-only');
        expect(mockPut).not.toHaveBeenCalled();
    });

    test('unknown type', () => refused(
        { id: '42', type: 'wallet' },
        'Invalid parameter: type must be one of custom, depository, credit_card, loan, mortgage, brokerage, investment, savings, other',
    ));

    test('non-numeric initial_balance', () => refused(
        { id: '42', initial_balance: '100' },
        'Invalid parameter: initial_balance must be a number',
    ));

    test('empty name', () => refused(
        { id: '42', name: '' },
        'Invalid parameter: name must be a non-empty string of at most 100 characters',
    ));

    test('bad currency code and rate are both named', () => refused(
        { id: '42', currency: { code: 'eur', rate: 0 } },
        'Invalid parameters: currency.code must be 2-10 uppercase letters, digits or _; currency.rate must be a number greater than 0',
    ));

    test('bad goal date', () => refused(
        { id: '42', goal: { end: '31.12.2026' } },
        'Invalid parameter: goal.end must be a date in YYYY-MM-DD format',
    ));

    test('malformed id is refused by the id guard', async () => {
        const result = await handleAccountUpdateTool({ id: '../me', name: 'x' });

        expect(result.isError).toBe(true);
        expect(mockPut).not.toHaveBeenCalled();
    });
});

describe('account_update: declaration', () => {
    const tool = setupAccountTools().find((t: { name: string }) => t.name === 'account_update');

    test('description states how balance is computed and what Toshl does with initial_balance', () => {
        expect(tool.description).toContain('initial_balance plus the sum of all entries');
        expect(tool.description).toContain('reconciliation category, dated today');
        expect(tool.description).toContain('repeating the call moves the balance again');
    });

    test('schema does not offer balance', () => {
        expect(tool.inputSchema.properties).not.toHaveProperty('balance');
        expect(tool.inputSchema.required).toEqual(['id']);
    });

    test('is annotated as a non-idempotent, non-destructive write', () => {
        expect(TOOL_ANNOTATIONS.account_update).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    });
});
