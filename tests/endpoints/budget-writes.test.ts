import { jest } from '@jest/globals';

// Budget writes go through the default Toshl client, stubbed here so no request leaves
// the process. The cases that matter most: an update must never fall through to Toshl's
// own default scope (`all`, which rewrites past periods), and a malformed id must be
// refused before a request exists.
type Call = (...args: any[]) => Promise<any>;
const mockGet = jest.fn<Call>();
const mockPost = jest.fn<Call>();
const mockPut = jest.fn<Call>();
const mockDelete = jest.fn<Call>();
jest.mock('../../src/api/toshl-client.js', () => ({
    __esModule: true,
    default: { get: mockGet, post: mockPost, put: mockPut, delete: mockDelete },
    ToshlApiClient: class {},
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createBudgetsClient } = require('../../src/api/endpoints/budgets.js');

const ok = (data: unknown, headers: Record<string, string> = {}) => ({ data, status: 200, headers });

beforeEach(() => {
    jest.resetAllMocks();
});

describe('BudgetsClient writes', () => {
    test('createBudget posts the body and returns the read-back budget', async () => {
        const body = { name: 'Food', limit: 300, currency: { code: 'EUR' }, type: 'regular' };
        mockPost.mockResolvedValue({ status: 201, headers: { location: '/budgets/42' } });
        mockGet.mockResolvedValue(ok({ id: '42', name: 'Food' }));

        const client = await createBudgetsClient();
        const budget = await client.createBudget(body);

        expect(mockPost).toHaveBeenCalledWith('/budgets', body);
        expect(budget.id).toBe('42');
    });

    test('names the created id when read-back fails', async () => {
        mockPost.mockResolvedValue({ status: 201, headers: { location: '/budgets/42' } });
        mockGet.mockRejectedValue(new Error('timeout'));

        const client = await createBudgetsClient();
        const attempt = client.createBudget({ name: 'Food' });

        await expect(attempt).rejects.toThrow('id 42');
        await expect(attempt).rejects.toThrow('instead of creating it again');
    });

    test('updateBudget merges changes over the fetched budget', async () => {
        mockGet.mockResolvedValue(ok({ id: '7', name: 'Old', limit: 100, modified: 'm1' }));
        mockPut.mockResolvedValue(ok({ id: '7' }));

        const client = await createBudgetsClient();
        await client.updateBudget('7', { limit: 250 }, 'one');

        expect(mockPut).toHaveBeenCalledWith(
            '/budgets/7',
            { id: '7', name: 'Old', limit: 250, modified: 'm1' },
            { update: 'one' },
        );
    });

    test('defaults update scope to tail', async () => {
        mockGet.mockResolvedValue(ok({ id: '7', name: 'Old', modified: 'm1' }));
        mockPut.mockResolvedValue(ok({ id: '7' }));

        const client = await createBudgetsClient();
        await client.updateBudget('7', { name: 'New' });

        expect(mockPut.mock.calls[0][2]).toEqual({ update: 'tail' });
    });

    test('deleteBudget deletes by id', async () => {
        mockDelete.mockResolvedValue({ status: 204, headers: {} });

        const client = await createBudgetsClient();
        await client.deleteBudget('7');

        expect(mockDelete).toHaveBeenCalledWith('/budgets/7');
    });

    test('rejects a path-carrying id', async () => {
        const client = await createBudgetsClient();

        await expect(client.updateBudget('1/../2', {})).rejects.toThrow('Invalid resource id');
        await expect(client.deleteBudget('1/../2')).rejects.toThrow('Invalid resource id');
        expect(mockPut).not.toHaveBeenCalled();
        expect(mockDelete).not.toHaveBeenCalled();
    });
});
