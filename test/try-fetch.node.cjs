const assert = require('node:assert/strict');
const { beforeEach, mock, test } = require('node:test');
const axios = require('axios');

// Replace the HTTP boundary before loading the polling modules. No instance
// or credentials are needed: both the parser and retry logic below are real.
const get = mock.fn();
const create = mock.method(axios, 'create', () => ({ get }));
const { doFetch } = require('../src/lib/do-fetch');
const { tryFetch } = require('../src/lib/try-fetch');
create.mock.restore();

function options(overrides = {}) {
    return {
        start: Date.now(),
        interval: 0,
        timeout: 5,
        instanceUrl: 'https://example.invalid',
        toolId: 'test-tool',
        username: '',
        passwd: '',
        token: 'test-token',
        jobname: 'Test',
        githubContextStr: JSON.stringify({
            repository: 'example/repo',
            workflow: 'test',
            run_id: 1,
            run_attempt: 1
        }),
        abortOnChangeStepTimeout: true,
        prevPollChangeDetails: {},
        changeCreationTimeOut: 5,
        abortOnChangeCreationFailure: true,
        changeCreationStartTime: Date.now(),
        ...overrides
    };
}

function response(status, details) {
    return { status, data: { result: { details } } };
}

beforeEach(() => {
    get.mock.resetCalls();
    get.mock.mockImplementation(async () => response(200, { status: 'approved' }));
});

test('reports the original plain error rather than a JSON parsing error', async () => {
    get.mock.mockImplementation(async () => ({ status: 201, data: { result: {} } }));

    let original;
    await assert.rejects(doFetch(options()), (error) => {
        original = error;
        return error instanceof TypeError && error.message.includes('status');
    });
    await assert.rejects(tryFetch(options()), (error) => {
        assert.equal(error.name, original.name);
        assert.equal(error.message, original.message);
        return true;
    });
    assert.equal(get.mock.callCount(), 2, 'unexpected errors are not retried');
});

test('reports structured errors from the server unchanged', async () => {
    const err = new Error('HTTP error');
    err.response = { status: 400, data: { result: { errorMessage: 'Change validation failed' } } };
    get.mock.mockImplementation(async () => { throw err; });

    await assert.rejects(tryFetch(options()), { message: 'Change validation failed' });
    assert.equal(get.mock.callCount(), 1);
});

test('preserves the existing HTTP status error mapping', async () => {
    const err = new Error('HTTP error');
    err.response = { status: 500 };
    get.mock.mockImplementation(async () => { throw err; });

    await assert.rejects(tryFetch(options()), {
        message: 'Internal server error. An unexpected error occurred while processing the request.'
    });
    assert.equal(get.mock.callCount(), 1);
});

test('continues polling through structured pending decisions', async () => {
    let attempts = 0;
    get.mock.mockImplementation(async () => {
        attempts += 1;
        return attempts === 1
            ? response(201, { status: 'pending_decision' })
            : response(200, { status: 'approved' });
    });

    await tryFetch(options());
    assert.equal(get.mock.callCount(), 2);
});

test('continues polling after the existing numeric 201 signal', async () => {
    let attempts = 0;
    get.mock.mockImplementation(async () => {
        attempts += 1;
        return attempts === 1
            ? response(201, { status: 'waiting' })
            : response(200, { status: 'approved' });
    });

    await tryFetch(options());
    assert.equal(get.mock.callCount(), 2);
});

test('succeeds immediately on an approved change', async () => {
    await tryFetch(options());
    assert.equal(get.mock.callCount(), 1);
});
