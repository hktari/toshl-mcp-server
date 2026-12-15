import { jest } from '@jest/globals';

// entry_create validates before any request: a refused call must leave Toshl untouched.
// The HTTP layer is stubbed so no request leaves the process.
type Call = (...args: any[]) => Promise<any>;
const mockGet = jest.fn<Call>();
const mockPost = jest.fn<Call>();
jest.mock('../../src/api/toshl-client.js', () => ({
    __esModule: true,
    default: { get: mockGet, post: mockPost },
    ToshlApiClient: class {},
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleEntryCreateTool, setupEntryTools } = require('../../src/tools/entry-tools.js');

const ok = (data: unknown) => ({ data, status: 200, headers: {} });

const EXPENSE = {
    amount: -12.5,
    currency: { code: 'EUR' },
    date: '2026-12-15',
    account: 'acc-1',
    category: 'cat-food',
};

const TRANSFER = {
    amount: -100,
    currency: { code: 'EUR' },
    date: '2026-12-15',
    account: 'acc-1',
    transaction: { account: 'acc-2', currency: { code: 'EUR' } },
};

const created = () => {
    mockPost.mockResolvedValue({ status: 201, headers: { location: '/entries/900' } });
    mockGet.mockResolvedValue(ok({ id: '900' }));
};

beforeEach(() => {
    jest.resetAllMocks();
});

describe('entry_create: transfers without a category', () => {
    test('a transfer with no category is sent to Toshl', async () => {
        created();

        const result = await handleEntryCreateTool(TRANSFER);

        expect(result.isError).toBeFalsy();
        const body = mockPost.mock.calls[0][1] as Record<string, unknown>;
        expect(body).toMatchObject({ transaction: { account: 'acc-2' } });
        expect(body).not.toHaveProperty('category');
    });

    test('a transfer with an empty category drops it instead of failing', async () => {
        created();

        const result = await handleEntryCreateTool({ ...TRANSFER, category: '' });

        expect(result.isError).toBeFalsy();
        expect(mockPost.mock.calls[0][1]).not.toHaveProperty('category');
    });

    test('a transfer with a category still passes it through', async () => {
        created();

        await handleEntryCreateTool({ ...TRANSFER, category: 'cat-x' });

        expect(mockPost.mock.calls[0][1]).toMatchObject({ category: 'cat-x' });
    });

    test('an expense without a category is still refused', async () => {
        const { category: _omit, ...rest } = EXPENSE;

        const result = await handleEntryCreateTool(rest);

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe('Missing required parameter: category');
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('an expense with an empty category is refused, naming only category', async () => {
        const result = await handleEntryCreateTool({ ...EXPENSE, category: '' });

        expect(result.content[0].text).toBe('Missing required parameter: category');
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('the schema no longer lists category as required', () => {
        const tool = setupEntryTools().find((t: { name: string }) => t.name === 'entry_create');

        expect(tool.inputSchema.required).toEqual(['amount', 'currency', 'date', 'account']);
    });
});

describe('entry_create: validation names only what failed', () => {
    test('one missing field is named alone', async () => {
        const { date: _omit, ...rest } = EXPENSE;

        const result = await handleEntryCreateTool(rest);

        expect(result.content[0].text).toBe('Missing required parameter: date');
    });

    test('several missing fields are each named, and present ones are not', async () => {
        const result = await handleEntryCreateTool({ currency: { code: 'EUR' }, category: 'cat-food' });

        expect(result.content[0].text).toBe('Missing required parameters: amount, date, account');
    });

    test('a missing currency code is named as currency.code', async () => {
        const result = await handleEntryCreateTool({ ...EXPENSE, currency: {} });

        expect(result.content[0].text).toBe('Missing required parameter: currency.code');
    });

    test('a non-numeric amount is reported as invalid, not missing', async () => {
        const result = await handleEntryCreateTool({ ...EXPENSE, amount: '12' });

        expect(result.content[0].text).toBe('Invalid parameter: amount must be a number');
    });

    test('a transfer missing its destination names transaction.account only', async () => {
        const result = await handleEntryCreateTool({
            ...TRANSFER,
            transaction: { currency: { code: 'EUR' } },
        });

        expect(result.content[0].text).toBe('Missing required parameter: transaction.account');
    });

    test('a transfer missing the destination currency code names it', async () => {
        const result = await handleEntryCreateTool({
            ...TRANSFER,
            transaction: { account: 'acc-2', currency: {} },
        });

        expect(result.content[0].text).toBe('Missing required parameter: transaction.currency.code');
    });

    test('missing and invalid fields are reported together', async () => {
        const result = await handleEntryCreateTool({ ...EXPENSE, amount: 'x', account: undefined });

        expect(result.content[0].text).toBe('Missing required parameter: account. Invalid parameter: amount must be a number');
        expect(mockPost).not.toHaveBeenCalled();
    });
});
