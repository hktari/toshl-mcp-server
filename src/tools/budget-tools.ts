import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createBudgetsClient, RECURRENCE_NOT_UPDATABLE } from '../api/endpoints/budgets.js';
import { BudgetInput, BudgetUpdateScope } from '../utils/types.js';
import logger from '../utils/logger.js';

/**
 * Sets up budget tools
 * @returns List of budget tools
 */
export function setupBudgetTools() {
    return [
        {
            name: 'budget_list',
            description: 'List all budgets in Toshl Finance',
            inputSchema: {
                type: 'object',
                properties: {},
                required: [],
            },
        },
        {
            name: 'budget_get',
            description: 'Get details of a specific budget in Toshl Finance',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Budget ID',
                    },
                },
                required: ['id'],
            },
        },
        {
            name: 'budget_history',
            description: 'Get history of a specific budget in Toshl Finance',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Budget ID',
                    },
                },
                required: ['id'],
            },
        },
        {
            name: 'budget_create',
            description: 'Create a budget in Toshl Finance. A budget can be limited to specific categories, tags or accounts, or exclude them. Toshl has no sub-budgets: to divide spending across categories, create one budget per group of categories.',
            inputSchema: {
                type: 'object',
                properties: budgetFieldProperties(true),
                required: ['name', 'limit', 'currency', 'type', 'recurrence'],
            },
        },
        {
            name: 'budget_update',
            description: 'Update a budget in Toshl Finance. Only the fields given are changed. For a repeating budget, scope picks which periods change: "tail" (default) changes this and future periods, "one" only the period with this id, "all" every period including past ones, overwriting their history. Toshl notes that some changes can discard edits made to individual periods. The schedule (recurrence) cannot be changed by an update: to change it, delete it and create it again.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Budget ID',
                    },
                    ...budgetFieldProperties(false),
                    scope: {
                        type: 'string',
                        enum: [...UPDATE_SCOPES],
                        default: 'tail',
                        description: 'Which periods of a repeating budget to change: "tail" this and future periods, "one" only the period with this id, "all" every period including past ones.',
                    },
                },
                required: ['id'],
            },
        },
        {
            name: 'budget_delete',
            description: 'Permanently delete a budget in Toshl Finance. Entries are not affected. What deleting one period of a repeating budget does to the rest of the series is not documented by Toshl; the result reports whether the budget was repeating.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Budget ID',
                    },
                },
                required: ['id'],
            },
        },
    ];
}

const UPDATE_SCOPES: readonly BudgetUpdateScope[] = ['one', 'tail', 'all'];

const idList = (description: string) => ({
    type: 'array',
    items: { type: 'string' },
    description,
});

/**
 * Input schema properties shared by budget_create and budget_update
 * @param forCreate Create also takes the schedule (recurrence); Toshl does not change
 *   it on update, so update leaves it out
 * @returns JSON schema properties
 */
const budgetFieldProperties = (forCreate: boolean) => ({
    name: { type: 'string', description: 'Budget name' },
    limit: { type: 'number', description: 'Budget limit, in the budget currency. For a percent budget Toshl calculates it from income.' },
    currency: {
        type: 'string',
        description: forCreate
            ? 'ISO currency code, e.g. EUR'
            : 'ISO currency code, e.g. EUR. Toshl changes the currency of a repeating budget only with scope "all".',
    },
    type: {
        type: 'string',
        enum: ['regular', 'percent', 'delta'],
        description: '"regular" a fixed limit, "percent" a percentage of monthly income, "delta" the monthly budget plus or minus an amount',
    },
    percent: { type: 'number', description: 'Percent of monthly income. Required when type is "percent".' },
    delta: { type: 'number', description: 'Amount added to (or, if negative, taken from) the monthly budget. Required when type is "delta".' },
    rollover: { type: 'boolean', description: 'Carry whatever is left of the limit over to the next period' },
    ...(forCreate
        ? {
            recurrence: {
                type: 'object',
                description: 'How the budget repeats',
                properties: {
                    frequency: { type: 'string', enum: ['one-time', 'daily', 'weekly', 'monthly', 'yearly'] },
                    interval: { type: 'integer', minimum: 1, maximum: 127, description: 'Repeat every N periods' },
                    start: { type: 'string', description: 'Start date, YYYY-MM-DD' },
                    end: { type: 'string', description: 'End date, YYYY-MM-DD' },
                },
                required: ['frequency', 'start'],
            },
        }
        : {}),
    categories: idList('Category IDs included in the budget'),
    exclude_categories: idList('Category IDs excluded from the budget'),
    tags: idList('Tag IDs included in the budget'),
    exclude_tags: idList('Tag IDs excluded from the budget'),
    accounts: idList('Account IDs included in the budget'),
    exclude_accounts: idList('Account IDs excluded from the budget'),
});

/** Tool arguments for budget fields, as budget_create and budget_update take them. */
interface BudgetToolFields {
    name?: string;
    limit?: number;
    currency?: string;
    type?: BudgetInput['type'];
    percent?: number;
    delta?: number;
    rollover?: boolean;
    recurrence?: BudgetInput['recurrence'];
    categories?: string[];
    exclude_categories?: string[];
    tags?: string[];
    exclude_tags?: string[];
    accounts?: string[];
    exclude_accounts?: string[];
}

/**
 * Maps tool arguments to Toshl's budget fields: `exclude_x` becomes `!x`, the currency
 * code becomes `{ code }`. Fields not given are left out, so an update only changes
 * what was asked.
 * @param args Tool arguments
 * @returns Budget fields in Toshl's names
 */
const toBudgetInput = (args: BudgetToolFields): BudgetInput => {
    const input: BudgetInput = {};
    const copy = <K extends keyof BudgetInput>(key: K, value: BudgetInput[K] | undefined) => {
        if (value !== undefined) {
            input[key] = value;
        }
    };

    copy('name', args.name);
    copy('limit', args.limit);
    copy('currency', args.currency !== undefined ? { code: args.currency } : undefined);
    copy('type', args.type);
    copy('percent', args.percent);
    copy('delta', args.delta);
    copy('rollover', args.rollover);
    copy('recurrence', args.recurrence);
    copy('categories', args.categories);
    copy('!categories', args.exclude_categories);
    copy('tags', args.tags);
    copy('!tags', args.exclude_tags);
    copy('accounts', args.accounts);
    copy('!accounts', args.exclude_accounts);
    return input;
};

/**
 * Checks the fields a budget type depends on
 * @param args Tool arguments
 * @returns An error message, or undefined when the fields are consistent
 */
const typeFieldError = (args: BudgetToolFields): string | undefined => {
    if (args.type === 'percent' && typeof args.percent !== 'number') {
        return 'percent is required when type is "percent"';
    }
    if (args.type === 'delta' && typeof args.delta !== 'number') {
        return 'delta is required when type is "delta"';
    }
    if (args.percent !== undefined && !(typeof args.percent === 'number' && args.percent > 0)) {
        return 'percent must be greater than 0';
    }
    return undefined;
};

const errorResult = (text: string) => ({
    content: [{ type: 'text', text }],
    isError: true as const,
});

const textResult = (text: string) => ({
    content: [{ type: 'text', text }],
});

/**
 * Handles the budget_create tool
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleBudgetCreateTool(args: BudgetToolFields) {
    logger.debug('Handling budget_create tool');

    for (const field of ['name', 'limit', 'currency', 'type', 'recurrence'] as const) {
        if (args[field] === undefined || args[field] === null || args[field] === '') {
            return errorResult(`Missing required parameter: ${field}`);
        }
    }
    for (const field of ['frequency', 'start'] as const) {
        if (!args.recurrence?.[field]) {
            return errorResult(`Missing required parameter: recurrence.${field}`);
        }
    }
    const invalid = typeFieldError(args);
    if (invalid) {
        return errorResult(invalid);
    }

    try {
        const budgetsClient = await createBudgetsClient();
        const budget = await budgetsClient.createBudget(toBudgetInput(args));
        return textResult(JSON.stringify(budget, null, 2));
    } catch (error) {
        logger.error('Error handling budget_create tool', { message: (error as Error).message });
        return errorResult(`Error creating budget: ${(error as Error).message}`);
    }
}

/**
 * Handles the budget_update tool
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleBudgetUpdateTool(args: BudgetToolFields & { id: string; scope?: string }) {
    logger.debug('Handling budget_update tool', { id: args.id, scope: args.scope });

    if (!args.id) {
        return errorResult('Missing required parameter: id');
    }
    const scope = args.scope ?? 'tail';
    if (!UPDATE_SCOPES.includes(scope as BudgetUpdateScope)) {
        return errorResult(`scope must be one of: ${UPDATE_SCOPES.join(', ')}`);
    }
    if (args.recurrence !== undefined) {
        return errorResult(RECURRENCE_NOT_UPDATABLE);
    }
    const changes = toBudgetInput(args);
    if (Object.keys(changes).length === 0) {
        return errorResult('No fields to change were given');
    }
    const invalid = typeFieldError(args);
    if (invalid) {
        return errorResult(invalid);
    }

    try {
        const budgetsClient = await createBudgetsClient();
        const budget = await budgetsClient.updateBudget(args.id, changes, scope as BudgetUpdateScope);
        return textResult(JSON.stringify(budget, null, 2));
    } catch (error) {
        logger.error('Error handling budget_update tool', { id: args.id, message: (error as Error).message });
        return errorResult(`Error updating budget: ${(error as Error).message}`);
    }
}

/**
 * Handles the budget_delete tool
 *
 * Reads the budget first so the reply can say what was deleted, and whether it was
 * one period of a repeating series — Toshl does not document what deleting one does
 * to the rest.
 *
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleBudgetDeleteTool(args: { id: string }) {
    logger.debug('Handling budget_delete tool', { id: args.id });

    if (!args.id) {
        return errorResult('Missing required parameter: id');
    }

    try {
        const budgetsClient = await createBudgetsClient();
        const budget = await budgetsClient.getBudget(args.id);
        await budgetsClient.deleteBudget(args.id);

        const frequency = budget.recurrence?.frequency;
        let text = `Deleted budget "${budget.name}" (id ${args.id}).`;
        if (frequency && frequency !== 'one-time') {
            text += ` It was a repeating budget (${frequency}); check the remaining periods in Toshl.`;
        }
        return textResult(text);
    } catch (error) {
        logger.error('Error handling budget_delete tool', { id: args.id, message: (error as Error).message });
        return errorResult(`Error deleting budget: ${(error as Error).message}`);
    }
}

/**
 * Handles the budget_list tool
 * @returns Tool response
 */
export async function handleBudgetListTool() {
    logger.debug('Handling budget_list tool');

    try {
        const budgetsClient = await createBudgetsClient();
        const budgets = await budgetsClient.listBudgets();

        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify(budgets, null, 2),
                },
            ],
        };
    } catch (error) {
        logger.error('Error handling budget_list tool', { error });

        return {
            content: [
                {
                    type: 'text',
                    text: `Error listing budgets: ${(error as Error).message}`,
                },
            ],
            isError: true,
        };
    }
}

/**
 * Handles the budget_get tool
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleBudgetGetTool(args: { id: string }) {
    logger.debug('Handling budget_get tool', { args });

    if (!args.id) {
        return {
            content: [
                {
                    type: 'text',
                    text: 'Missing required parameter: id',
                },
            ],
            isError: true,
        };
    }

    try {
        const budgetsClient = await createBudgetsClient();
        const budget = await budgetsClient.getBudget(args.id);

        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify(budget, null, 2),
                },
            ],
        };
    } catch (error) {
        logger.error('Error handling budget_get tool', { args, error });

        return {
            content: [
                {
                    type: 'text',
                    text: `Error getting budget: ${(error as Error).message}`,
                },
            ],
            isError: true,
        };
    }
}

/**
 * Handles the budget_history tool
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleBudgetHistoryTool(args: { id: string }) {
    logger.debug('Handling budget_history tool', { args });

    if (!args.id) {
        return {
            content: [
                {
                    type: 'text',
                    text: 'Missing required parameter: id',
                },
            ],
            isError: true,
        };
    }

    try {
        const budgetsClient = await createBudgetsClient();
        const history = await budgetsClient.getBudgetHistory(args.id);

        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify(history, null, 2),
                },
            ],
        };
    } catch (error) {
        logger.error('Error handling budget_history tool', { args, error });

        return {
            content: [
                {
                    type: 'text',
                    text: `Error getting budget history: ${(error as Error).message}`,
                },
            ],
            isError: true,
        };
    }
}

/**
 * Handles budget tools
 * @param toolName Tool name
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleBudgetTool(toolName: string, args: any) {
    switch (toolName) {
        case 'budget_list':
            return handleBudgetListTool();
        case 'budget_get':
            return handleBudgetGetTool(args as { id: string });
        case 'budget_history':
            return handleBudgetHistoryTool(args as { id: string });
        case 'budget_create':
            return handleBudgetCreateTool(args);
        case 'budget_update':
            return handleBudgetUpdateTool(args);
        case 'budget_delete':
            return handleBudgetDeleteTool(args as { id: string });
        default:
            throw new McpError(
                ErrorCode.MethodNotFound,
                `Tool not found: ${toolName}`
            );
    }
}
