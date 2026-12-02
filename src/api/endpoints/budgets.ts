import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { ToshlApiClient } from '../toshl-client.js';
import { readBackCreated } from '../../utils/created-resource.js';
import { BudgetInput, BudgetUpdateScope, ToshlBudget } from '../../utils/types.js';
import { assertResourceId } from '../../utils/resource-id.js';
import logger from '../../utils/logger.js';

/**
 * Client for the Toshl Budgets API
 */
export class BudgetsClient {
    private client: ToshlApiClient;

    /**
     * Creates a new budgets client
     * @param client The Toshl API client
     */
    constructor(client: ToshlApiClient) {
        this.client = client;
        logger.debug('Budgets client initialized');
    }

    /**
     * Gets a list of all budgets
     * @param from Start date in YYYY-MM-DD format (optional)
     * @param to End date in YYYY-MM-DD format (optional)
     * @returns List of budgets
     */
    async listBudgets(from?: string, to: string = this.getDefaultToDate()): Promise<ToshlBudget[]> {
        logger.debug('Fetching budgets list', { from, to });

        const params: Record<string, string> = { to };
        if (from) {
            params.from = from;
        }

        const response = await this.client.get<ToshlBudget[]>('/budgets', params);
        return response.data;
    }

    /**
     * Gets default to date (last day of current month)
     * @returns Date string in YYYY-MM-DD format
     */
    private getDefaultToDate(): string {
        const date = new Date();
        const year = date.getFullYear();
        const month = date.getMonth() + 1;
        // Get the last day of the current month
        const lastDay = new Date(year, month, 0).getDate();
        return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    }

    /**
     * Gets a specific budget by ID
     * @param id Budget ID
     * @param from Start date in YYYY-MM-DD format (optional)
     * @param to End date in YYYY-MM-DD format (optional)
     * @returns Budget details
     */
    async getBudget(id: string, from?: string, to: string = this.getDefaultToDate()): Promise<ToshlBudget> {
        logger.debug('Fetching budget details', { id, from, to });

        const params: Record<string, string> = { to };
        if (from) {
            params.from = from;
        }

        const response = await this.client.get<ToshlBudget>(`/budgets/${assertResourceId(id)}`, params);
        return response.data;
    }

    /**
     * Gets the history of a specific budget
     * @param id Budget ID
     * @param from Start date in YYYY-MM-DD format (optional)
     * @param to End date in YYYY-MM-DD format (optional)
     * @returns Budget history
     */
    async getBudgetHistory(id: string, from?: string, to: string = this.getDefaultToDate()): Promise<any[]> {
        logger.debug('Fetching budget history', { id, from, to });

        const params: Record<string, string> = { to };
        if (from) {
            params.from = from;
        }

        const response = await this.client.get<any[]>(`/budgets/${assertResourceId(id)}/history`, params);
        return response.data;
    }

    /**
     * Creates a new budget
     * @param budget Budget fields, in Toshl's field names
     * @returns The created budget, read back from Toshl
     */
    async createBudget(budget: BudgetInput): Promise<ToshlBudget> {
        logger.debug('Creating budget');

        const response = await this.client.post<ToshlBudget>('/budgets', budget);
        const id = response.headers['location']?.split('/').pop();
        if (!id) {
            logger.debug('Response', { status: response.status });
            throw new Error('Invalid response. Expected location header to contain budget ID');
        }

        return await readBackCreated('budget', id, () => this.getBudget(id));
    }

    /**
     * Updates an existing budget
     *
     * The scope is always sent. Left out, Toshl applies the change to `all` periods,
     * rewriting past ones, so the default here is `tail`.
     *
     * @param id Budget ID
     * @param changes Fields to change
     * @param scope Which periods of a repeating budget to change
     * @returns The updated budget
     */
    async updateBudget(id: string, changes: BudgetInput, scope: BudgetUpdateScope = 'tail'): Promise<ToshlBudget> {
        logger.debug('Updating budget', { id, scope });

        if (changes.recurrence !== undefined) {
            throw new McpError(ErrorCode.InvalidParams, RECURRENCE_NOT_UPDATABLE);
        }

        // Fetch first so the PUT carries the full object and the current modified
        // timestamp (Toshl uses it for optimistic concurrency)
        const existing = await this.getBudget(id);
        // For a percent or delta budget the stored limit is one Toshl calculated. Kept
        // on a switch to regular, it would become a fixed limit nobody chose.
        if (changes.type === 'regular' && existing.type !== 'regular' && changes.limit === undefined) {
            throw new McpError(ErrorCode.InvalidParams, 'limit is required when changing type to "regular"');
        }
        const updated = mergeBudgetForUpdate(existing, changes);

        const response = await this.client.put<ToshlBudget>(
            `/budgets/${assertResourceId(id)}`,
            updated,
            { update: scope },
        );
        return response.data;
    }

    /**
     * Deletes a budget
     * @param id Budget ID
     */
    async deleteBudget(id: string): Promise<void> {
        logger.debug('Deleting budget', { id });

        await this.client.delete<void>(`/budgets/${assertResourceId(id)}`);
    }
}

/**
 * Toshl's PUT /budgets/{id} has no `recurrence` property and ignores one if sent
 * (verified live 2026-12-02: the end date was dropped and the PUT still succeeded).
 * Refusing it keeps an update from reporting a change that never happened.
 */
export const RECURRENCE_NOT_UPDATABLE =
    'Toshl does not change a budget\'s schedule (recurrence) on update. To change it, delete it and create it again with the new schedule.';

/**
 * Fields a GET returns that are not echoed back on a PUT. Most are read-only and
 * calculated by Toshl. `rollover_amount` and `rollover_override` are writable, but
 * the schema says a client that sets `rollover_amount` stops rollovers from earlier
 * periods carrying over, so echoing the fetched value on, say, a rename could freeze
 * the carry-over. They are sent only when the caller sets them.
 */
const NOT_ECHOED = [
    'amount',
    'planned',
    'limit_planned',
    'history_amount_median',
    'from',
    'to',
    'status',
    'recalculated',
    'deleted',
    'problem',
    'parent',
    'rollover_amount',
    'rollover_override',
    'rollover_amount_planned',
] as const;

/**
 * Builds the PUT body for a budget update from the fetched budget and the changes.
 *
 * `currency` keeps its rate and fixed flag while the code stays the same; a
 * new code replaces it, since the old rate belongs to the old currency.
 *
 * @param existing Budget as fetched from Toshl
 * @param changes Fields to change
 * @returns Body for PUT /budgets/{id}
 */
export const mergeBudgetForUpdate = (existing: ToshlBudget, changes: BudgetInput): Record<string, unknown> => {
    const base: Record<string, unknown> = { ...existing };
    for (const field of NOT_ECHOED) {
        delete base[field];
    }

    const merged: Record<string, unknown> = { ...base, ...changes };

    if (changes.type === 'regular') {
        delete merged.percent;
        delete merged.delta;
    }
    if (changes.currency && existing.currency?.code === changes.currency.code) {
        merged.currency = { ...existing.currency, ...changes.currency };
    }

    return merged;
};

/**
 * Creates a budgets client using the default Toshl API client
 * @param client Optional custom Toshl API client
 * @returns Budgets client
 */
export async function createBudgetsClient(client?: ToshlApiClient): Promise<BudgetsClient> {
    // If no client is provided, import the default one
    if (!client) {
        // Using dynamic import to avoid circular dependency
        const { default: defaultClient } = await import('../toshl-client.js');
        return new BudgetsClient(defaultClient);
    }

    return new BudgetsClient(client);
}
