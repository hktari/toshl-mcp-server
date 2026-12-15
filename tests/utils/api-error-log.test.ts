import { jest } from '@jest/globals';
import { AxiosError, AxiosHeaders } from 'axios';
import logger from '../../src/utils/logger.js';
import { handleApiError, summarizeApiError } from '../../src/utils/error-handler.js';

// A fixture, not a credential: only its distinctiveness matters.
const TOKEN = 'example-not-a-real-token-1111111111';

/** The failure axios hands to a catch block: request config with Authorization, and a response. */
const axiosFailure = (response?: { status: number; data: unknown }) => {
    const config = {
        url: '/accounts/42?include=everything',
        method: 'put',
        headers: new AxiosHeaders({ Authorization: `Bearer ${TOKEN}` }),
        data: JSON.stringify({ name: 'Debt', initial_balance: -100 }),
    };
    return new AxiosError(
        response ? `Request failed with status code ${response.status}` : 'timeout of 12000ms exceeded',
        response ? 'ERR_BAD_REQUEST' : 'ECONNABORTED',
        config as never,
        {},
        response
            ? { ...response, statusText: '', headers: { 'set-cookie': ['session=abc'] }, config: config as never }
            : undefined,
    );
};

describe('API error logging', () => {
    let spy: ReturnType<typeof jest.spyOn>;

    beforeEach(() => {
        spy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    });

    afterEach(() => {
        spy.mockRestore();
    });

    const logged = () => {
        expect(spy).toHaveBeenCalledWith('API error occurred', expect.anything());
        return spy.mock.calls.find((call: unknown[]) => call[0] === 'API error occurred')?.[1] as Record<string, unknown>;
    };

    test('logs only status, method, path and Toshl\'s message', () => {
        expect(() => handleApiError(axiosFailure({ status: 400, data: { id: 'error.data', description: 'Data error.' } })))
            .toThrow();

        expect(logged()).toEqual({ status: 400, method: 'PUT', path: '/accounts/42', message: 'Data error.' });
    });

    test('the token, request body and response headers never reach the logger', () => {
        expect(() => handleApiError(axiosFailure({ status: 401, data: { description: 'Unauthorized' } }))).toThrow();

        const text = JSON.stringify(spy.mock.calls);
        expect(text).not.toContain(TOKEN);
        expect(text).not.toContain('Authorization');
        expect(text).not.toContain('initial_balance');
        expect(text).not.toContain('session=abc');
    });

    test('a request with no response logs axios\'s message and no status', () => {
        expect(() => handleApiError(axiosFailure())).toThrow();

        expect(logged()).toEqual({ status: undefined, method: 'PUT', path: '/accounts/42', message: 'timeout of 12000ms exceeded' });
    });

    test('Toshl field errors are part of the message', () => {
        const summary = summarizeApiError(axiosFailure({
            status: 400,
            data: { description: 'Invalid input.', fields: [{ field: 'name', error: 'Too long.' }] },
        }));

        expect(summary.message).toBe('Invalid input. name: Too long.');
    });

    test('an absolute URL is reduced to its path', () => {
        expect(summarizeApiError({ config: { url: 'https://api.toshl.com/entries?from=2026-01-01' } }).path).toBe('/entries');
    });

    test('a non-axios error still logs without throwing in the summary', () => {
        expect(summarizeApiError(new Error('boom'))).toEqual({
            status: undefined, method: undefined, path: undefined, message: 'boom',
        });
    });
});
