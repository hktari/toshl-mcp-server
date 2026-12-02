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

    test('update offers no recurrence field, since Toshl ignores it on update', () => {
        expect(byName.budget_update.inputSchema.properties).not.toHaveProperty('recurrence');
        expect(byName.budget_update.description).toContain('delete it and create it again');
        expect(byName.budget_create.inputSchema.properties.recurrence.required).toEqual(['frequency', 'start']);
    });

    test('update refuses a recurrence change before any request', async () => {
        const result = await handleBudgetUpdateTool({ id: '7', recurrence: { end: '2027-06-30' } });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('delete it and create it again');
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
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

describe('budget_update refusals', () => {
    test('refuses an update that changes nothing', async () => {
        const result = await handleBudgetUpdateTool({ id: '7', scope: 'one' });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe('No fields to change were given');
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
    });

    test('refuses percent type without percent before any request', async () => {
        const result = await handleBudgetUpdateTool({ id: '7', type: 'percent' });

        expect(result.isError).toBe(true);
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
    });

    test.each([0, -5])('refuses percent %p', async (percent) => {
        const result = await handleBudgetCreateTool({ ...VALID, type: 'percent', percent });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('percent must be greater than 0');
        expect(mockPost).not.toHaveBeenCalled();
    });

    test('refuses a malformed id before any request', async () => {
        const update = await handleBudgetUpdateTool({ id: '1/../2', limit: 5 });
        const remove = await handleBudgetDeleteTool({ id: '1/../2' });

        expect(update.isError).toBe(true);
        expect(remove.isError).toBe(true);
        expect(update.content[0].text).toContain('Invalid resource id');
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
        expect(mockDelete).not.toHaveBeenCalled();
    });
});

describe('budget tool descriptions', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { setupBudgetTools } = require('../../src/tools/budget-tools.js');
    const update = setupBudgetTools().find((t: any) => t.name === 'budget_update');

    test('scope "one" is described as the period with this id, not the current one', () => {
        expect(update.description).toContain('"one" only the period with this id');
        expect(update.description).not.toContain('only the current period');
        expect(update.inputSchema.properties.scope.description).not.toContain('current period');
    });

    test('the currency field says a repeating budget changes currency only with scope "all"', () => {
        expect(update.inputSchema.properties.currency.description).toContain('scope "all"');
    });
});

describe('budget_delete', () => {
    test('does not delete when reading the budget first fails', async () => {
        mockGet.mockRejectedValue(new Error('Request failed with status code 404'));

        const result = await handleBudgetDeleteTool({ id: '7' });

        expect(result.isError).toBe(true);
        expect(mockDelete).not.toHaveBeenCalled();
    });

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
