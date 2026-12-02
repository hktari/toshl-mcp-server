import { jest } from '@jest/globals';

// The budget write tools validate before any request: a refused call must leave Toshl
// untouched. The HTTP layer is stubbed so no request leaves the process.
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
const { handleBudgetCreateTool, handleBudgetUpdateTool, handleBudgetDeleteTool } = require('../../src/tools/budget-tools.js');

const ok = (data: unknown, headers: Record<string, string> = {}) => ({ data, status: 200, headers });

const VALID = {
    name: 'Food',
    limit: 300,
    currency: 'EUR',
    type: 'regular',
    recurrence: { frequency: 'monthly', start: '2026-12-01' },
};

beforeEach(() => {
    jest.resetAllMocks();
});

describe('budget_create', () => {
    test("create maps exclude_* to Toshl's ! fields and currency to { code }", async () => {
        mockPost.mockResolvedValue({ status: 201, headers: { location: '/budgets/42' } });
        mockGet.mockResolvedValue(ok({ id: '42', name: 'Food' }));

        const result = await handleBudgetCreateTool({ ...VALID, categories: ['c1'], exclude_categories: ['c2'] });

        expect(result.isError).toBeFalsy();
        const body = mockPost.mock.calls[0][1] as Record<string, unknown>;
        expect(body).toMatchObject({ categories: ['c1'], '!categories': ['c2'], currency: { code: 'EUR' } });
        expect(body).not.toHaveProperty('exclude_categories');
    });

    test('create refuses percent type without percent', async () => {
        const result = await handleBudgetCreateTool({ ...VALID, type: 'percent' });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('percent is required');
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('create refuses delta type without delta', async () => {
        const result = await handleBudgetCreateTool({ ...VALID, type: 'delta' });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('delta is required');
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('create refuses a missing name', async () => {
        const { name: _omit, ...rest } = VALID;
        const result = await handleBudgetCreateTool(rest);

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe('Missing required parameter: name');
        expect(mockPost).not.toHaveBeenCalled();
    });
});

describe('budget_create recurrence', () => {
    test('create refuses a recurrence without frequency or start', async () => {
        const noStart = await handleBudgetCreateTool({ ...VALID, recurrence: { frequency: 'monthly' } });
        const noFrequency = await handleBudgetCreateTool({ ...VALID, recurrence: { start: '2026-12-01' } });

        expect(noStart.content[0].text).toBe('Missing required parameter: recurrence.start');
        expect(noFrequency.content[0].text).toBe('Missing required parameter: recurrence.frequency');
        expect(mockPost).not.toHaveBeenCalled();
    });
});

describe('budget tool schemas', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { setupBudgetTools } = require('../../src/tools/budget-tools.js');
    const byName = Object.fromEntries(setupBudgetTools().map((t: any) => [t.name, t]));

    test('update lets a recurrence edit name only the fields it changes', () => {
        expect(byName.budget_update.inputSchema.properties.recurrence.required).toBeUndefined();
        expect(byName.budget_create.inputSchema.properties.recurrence.required).toEqual(['frequency', 'start']);
    });
});

describe('budget_update', () => {
    test('update passes scope through', async () => {
        mockGet.mockResolvedValue(ok({ id: '7', name: 'Food', modified: 'm1' }));
        mockPut.mockResolvedValue(ok({ id: '7', name: 'Food', limit: 400 }));

        const result = await handleBudgetUpdateTool({ id: '7', limit: 400, scope: 'all' });

        expect(result.isError).toBeFalsy();
        expect(mockPut.mock.calls[0][2]).toEqual({ update: 'all' });
    });

    test('refuses an unknown scope', async () => {
        const result = await handleBudgetUpdateTool({ id: '7', limit: 400, scope: 'everything' });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('scope must be one of: one, tail, all');
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
    });
});

describe('budget_delete', () => {
    test('delete reports a repeating budget', async () => {
        mockGet.mockResolvedValue(ok({ id: '7', name: 'Food', recurrence: { frequency: 'monthly' } }));
        mockDelete.mockResolvedValue({ status: 204, headers: {} });

        const result = await handleBudgetDeleteTool({ id: '7' });

        expect(result.isError).toBeFalsy();
        expect(result.content[0].text).toContain('Deleted budget "Food"');
        expect(result.content[0].text).toContain('repeating budget (monthly)');
        expect(mockDelete).toHaveBeenCalledWith('/budgets/7');
    });

    test('delete of a one-time budget does not mention repetition', async () => {
        mockGet.mockResolvedValue(ok({ id: '8', name: 'Trip', recurrence: { frequency: 'one-time' } }));
        mockDelete.mockResolvedValue({ status: 204, headers: {} });

        const result = await handleBudgetDeleteTool({ id: '8' });

        expect(result.content[0].text).not.toContain('repeating');
    });
});
