import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { AccountChanges, createAccountsClient } from '../api/endpoints/accounts.js';
import logger from '../utils/logger.js';

const ACCOUNT_TYPES = ['custom', 'depository', 'credit_card', 'loan', 'mortgage', 'brokerage', 'investment', 'savings', 'other'];
const CURRENCY_CODE = /^[A-Z0-9_]{2,10}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UPDATABLE_FIELDS = ['name', 'type', 'initial_balance', 'limit', 'currency', 'goal'] as const;

const errorResult = (text: string) => ({
    content: [
        {
            type: 'text',
            text,
        },
    ],
    isError: true,
});

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Checks account_update arguments and turns them into the changes to apply
 * @param args Tool arguments
 * @returns The changes, or an error message naming what is wrong
 */
export const validateAccountUpdate = (args: any): { ok: true; changes: AccountChanges } | { ok: false; error: string } => {
    if (!isPlainObject(args) || typeof args.id !== 'string' || args.id.trim() === '') {
        return { ok: false, error: 'Missing required parameter: id' };
    }
    if (args.balance !== undefined) {
        return {
            ok: false,
            error: 'Invalid parameter: balance is read-only. Toshl computes it as initial_balance plus the sum of entries; change initial_balance instead.',
        };
    }
    if (!UPDATABLE_FIELDS.some((field) => args[field] !== undefined)) {
        return { ok: false, error: `Missing parameters: at least one of ${UPDATABLE_FIELDS.join(', ')} must be provided` };
    }

    const invalid: string[] = [];
    const changes: AccountChanges = {};

    if (args.name !== undefined) {
        if (typeof args.name !== 'string' || args.name.trim() === '' || args.name.length > 100) {
            invalid.push('name must be a non-empty string of at most 100 characters');
        } else {
            changes.name = args.name;
        }
    }
    if (args.type !== undefined) {
        if (typeof args.type !== 'string' || !ACCOUNT_TYPES.includes(args.type)) {
            invalid.push(`type must be one of ${ACCOUNT_TYPES.join(', ')}`);
        } else {
            changes.type = args.type;
        }
    }
    if (args.initial_balance !== undefined) {
        if (!isFiniteNumber(args.initial_balance)) {
            invalid.push('initial_balance must be a number');
        } else {
            changes.initial_balance = args.initial_balance;
        }
    }
    if (args.limit !== undefined) {
        if (args.limit !== null && !isFiniteNumber(args.limit)) {
            invalid.push('limit must be a number or null');
        } else {
            changes.limit = args.limit;
        }
    }
    if (args.currency !== undefined) {
        const currency = args.currency;
        if (!isPlainObject(currency)) {
            invalid.push('currency must be an object');
        } else {
            const next: NonNullable<AccountChanges['currency']> = {};
            if (currency.code !== undefined) {
                if (typeof currency.code !== 'string' || !CURRENCY_CODE.test(currency.code)) {
                    invalid.push('currency.code must be 2-10 uppercase letters, digits or _');
                } else {
                    next.code = currency.code;
                }
            }
            if (currency.rate !== undefined) {
                if (!isFiniteNumber(currency.rate) || currency.rate <= 0) {
                    invalid.push('currency.rate must be a number greater than 0');
                } else {
                    next.rate = currency.rate;
                }
            }
            if (currency.fixed !== undefined) {
                if (typeof currency.fixed !== 'boolean') {
                    invalid.push('currency.fixed must be true or false');
                } else {
                    next.fixed = currency.fixed;
                }
            }
            if (Object.keys(next).length === 0 && invalid.length === 0) {
                invalid.push('currency must contain at least one of code, rate, fixed');
            }
            changes.currency = next;
        }
    }
    if (args.goal !== undefined) {
        const goal = args.goal;
        if (!isPlainObject(goal)) {
            invalid.push('goal must be an object');
        } else {
            const next: NonNullable<AccountChanges['goal']> = {};
            if (goal.amount !== undefined) {
                if (!isFiniteNumber(goal.amount) || goal.amount <= 0) {
                    invalid.push('goal.amount must be a number greater than 0');
                } else {
                    next.amount = goal.amount;
                }
            }
            for (const key of ['start', 'end'] as const) {
                if (goal[key] !== undefined) {
                    if (typeof goal[key] !== 'string' || !ISO_DATE.test(goal[key] as string)) {
                        invalid.push(`goal.${key} must be a date in YYYY-MM-DD format`);
                    } else {
                        next[key] = goal[key] as string;
                    }
                }
            }
            if (Object.keys(next).length === 0 && invalid.length === 0) {
                invalid.push('goal must contain at least one of amount, start, end');
            }
            changes.goal = next;
        }
    }

    if (invalid.length > 0) {
        return { ok: false, error: `Invalid parameter${invalid.length > 1 ? 's' : ''}: ${invalid.join('; ')}` };
    }
    return { ok: true, changes };
};

/**
 * Sets up account tools
 * @returns List of account tools
 */
export function setupAccountTools() {
    return [
        {
            name: 'account_list',
            description: 'List all accounts in Toshl Finance',
            inputSchema: {
                type: 'object',
                properties: {},
                required: [],
            },
        },
        {
            name: 'account_get',
            description: 'Get details of a specific account in Toshl Finance',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Account ID',
                    },
                },
                required: ['id'],
            },
        },
        {
            name: 'account_update',
            description: 'Update an account in Toshl Finance: name, type, initial_balance, limit, currency or savings goal. '
                + 'Fetches the account, changes only the fields passed, and sends the rest back unchanged. '
                + 'The balance itself is not writable: Toshl computes it as initial_balance plus the sum of all entries in the account. '
                + 'Toshl does not apply a changed initial_balance to past dates: it keeps initial_balance as it was and adds an entry '
                + 'in the reconciliation category, dated today, for the difference, so the balance changes from today on. '
                + 'Each call that changes initial_balance adds such an entry, so repeating the call moves the balance again. '
                + 'To bring an account to a known balance, account_set_balance is safer: it computes the difference and does nothing when the balance already matches.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Account ID',
                    },
                    name: {
                        type: 'string',
                        description: 'New account name (max 100 characters)',
                    },
                    type: {
                        type: 'string',
                        description: 'Account type',
                        enum: ACCOUNT_TYPES,
                    },
                    initial_balance: {
                        type: 'number',
                        description: 'Starting balance of the account. Toshl turns a change into a reconciliation entry dated today for the difference from the current initial_balance.',
                    },
                    limit: {
                        type: ['number', 'null'],
                        description: 'Account limit, e.g. a credit or overdraft limit. The Toshl app stores it as a negative number (a 5000 limit is -5000). null removes it.',
                    },
                    currency: {
                        type: 'object',
                        description: 'Currency changes, merged into the account\'s current currency',
                        properties: {
                            code: {
                                type: 'string',
                                description: 'Currency code (e.g. EUR, USD)',
                            },
                            rate: {
                                type: 'number',
                                description: 'Exchange rate to the main currency (greater than 0)',
                            },
                            fixed: {
                                type: 'boolean',
                                description: 'Whether the exchange rate is fixed',
                            },
                        },
                    },
                    goal: {
                        type: 'object',
                        description: 'Savings goal changes, merged into the account\'s current goal',
                        properties: {
                            amount: {
                                type: 'number',
                                description: 'Amount to save (greater than 0)',
                            },
                            start: {
                                type: 'string',
                                description: 'Goal start date (YYYY-MM-DD)',
                            },
                            end: {
                                type: 'string',
                                description: 'Goal end date (YYYY-MM-DD)',
                            },
                        },
                    },
                },
                required: ['id'],
            },
        },
    ];
}

/**
 * Handles the account_list tool
 * @returns Tool response
 */
export async function handleAccountListTool() {
    logger.debug('Handling account_list tool');

    try {
        const accountsClient = await createAccountsClient();
        const accounts = await accountsClient.listAccounts();

        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify(accounts, null, 2),
                },
            ],
        };
    } catch (error) {
        logger.error('Error handling account_list tool', { error });

        return {
            content: [
                {
                    type: 'text',
                    text: `Error listing accounts: ${(error as Error).message}`,
                },
            ],
            isError: true,
        };
    }
}

/**
 * Handles the account_get tool
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleAccountGetTool(args: { id: string }) {
    logger.debug('Handling account_get tool', { args });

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
        const accountsClient = await createAccountsClient();
        const account = await accountsClient.getAccount(args.id);

        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify(account, null, 2),
                },
            ],
        };
    } catch (error) {
        logger.error('Error handling account_get tool', { args, error });

        return {
            content: [
                {
                    type: 'text',
                    text: `Error getting account: ${(error as Error).message}`,
                },
            ],
            isError: true,
        };
    }
}

/**
 * Handles the account_update tool
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleAccountUpdateTool(args: any) {
    logger.debug('Handling account_update tool', { id: args?.id });

    const checked = validateAccountUpdate(args);
    if (!checked.ok) {
        return errorResult(checked.error);
    }

    try {
        const accountsClient = await createAccountsClient();
        const account = await accountsClient.updateAccount(args.id, checked.changes);

        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify(account, null, 2),
                },
            ],
        };
    } catch (error) {
        logger.error('Error handling account_update tool', { id: args.id, message: (error as Error).message });

        return errorResult(`Error updating account: ${(error as Error).message}`);
    }
}

/**
 * Handles account tools
 * @param toolName Tool name
 * @param args Tool arguments
 * @returns Tool response
 */
export async function handleAccountTool(toolName: string, args: any) {
    switch (toolName) {
        case 'account_list':
            return handleAccountListTool();
        case 'account_get':
            return handleAccountGetTool(args as { id: string });
        case 'account_update':
            return handleAccountUpdateTool(args);
        default:
            throw new McpError(
                ErrorCode.MethodNotFound,
                `Tool not found: ${toolName}`
            );
    }
}
