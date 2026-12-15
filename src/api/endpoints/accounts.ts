import { ToshlApiClient } from '../toshl-client.js';
import { ToshlAccount } from '../../utils/types.js';
import { assertResourceId } from '../../utils/resource-id.js';
import logger from '../../utils/logger.js';

/** Fields account_update can change. currency and goal are merged into the existing objects. */
export interface AccountChanges {
    name?: string;
    type?: string;
    initial_balance?: number;
    limit?: number | null;
    currency?: { code?: string; rate?: number; fixed?: boolean };
    goal?: { amount?: number; start?: string; end?: string };
}

/**
 * Builds the PUT body for an account update
 *
 * Starts from the account as Toshl returned it, so fields the caller did not pass are sent back
 * unchanged. modified always comes from the GET. balance is never sent: Toshl computes it as
 * initial_balance plus the sum of entries, and it is read-only.
 *
 * @param existing The account as fetched from Toshl
 * @param changes The fields to change
 * @returns The request body
 */
export const buildAccountUpdate = (existing: ToshlAccount, changes: AccountChanges): Record<string, unknown> => {
    const body: Record<string, unknown> = { ...existing };

    for (const key of ['name', 'type', 'initial_balance', 'limit'] as const) {
        if (changes[key] !== undefined) {
            body[key] = changes[key];
        }
    }
    if (changes.currency !== undefined) {
        body.currency = { ...(existing.currency ?? {}), ...changes.currency };
    }
    if (changes.goal !== undefined) {
        body.goal = { ...(existing.goal ?? {}), ...changes.goal };
    }

    body.modified = existing.modified;
    delete body.balance;
    return body;
};

/**
 * Client for the Toshl Accounts API
 */
export class AccountsClient {
    private client: ToshlApiClient;

    /**
     * Creates a new accounts client
     * @param client The Toshl API client
     */
    constructor(client: ToshlApiClient) {
        this.client = client;
        logger.debug('Accounts client initialized');
    }

    /**
     * Gets a list of all accounts
     * @returns List of accounts
     */
    async listAccounts(): Promise<ToshlAccount[]> {
        logger.debug('Fetching accounts list');

        const response = await this.client.get<ToshlAccount[]>('/accounts');
        return response.data;
    }

    /**
     * Gets a specific account by ID
     * @param id Account ID
     * @returns Account details
     */
    async getAccount(id: string): Promise<ToshlAccount> {
        logger.debug('Fetching account details', { id });

        const response = await this.client.get<ToshlAccount>(`/accounts/${assertResourceId(id)}`);
        return response.data;
    }

    /**
     * Updates an account: fetches it, applies only the given changes, and PUTs it back
     * @param id Account ID
     * @param changes Fields to change
     * @param current The account as already fetched by the caller. Pass it when the changes were
     *   computed from it, so the PUT carries that read's modified timestamp and Toshl refuses the
     *   update if the account changed in between.
     * @returns The updated account
     */
    async updateAccount(id: string, changes: AccountChanges, current?: ToshlAccount): Promise<ToshlAccount> {
        const safeId = assertResourceId(id);
        logger.debug('Updating account', { id: safeId, fields: Object.keys(changes) });

        // Fetch first so the PUT carries the current modified timestamp (Toshl's
        // optimistic concurrency check) and every field the caller did not touch
        const existing = current ?? await this.getAccount(safeId);
        const body = buildAccountUpdate(existing, changes);

        const response = await this.client.put<ToshlAccount>(`/accounts/${safeId}`, body);
        return response.data;
    }
}

/**
 * Creates an accounts client using the default Toshl API client
 * @param client Optional custom Toshl API client
 * @returns Accounts client
 */
export async function createAccountsClient(client?: ToshlApiClient): Promise<AccountsClient> {
    // If no client is provided, import the default one
    if (!client) {
        // Using dynamic import to avoid circular dependency
        const { default: defaultClient } = await import('../toshl-client.js');
        return new AccountsClient(defaultClient);
    }

    return new AccountsClient(client);
}
