'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { createHash } = require('node:crypto');
const jwt = require('jsonwebtoken');
const createAuth = require('../auth');
const createGraphRoutes = require('../routes/graphs');

test('authentication refuses missing or weak JWT signing secrets', () => {
    const originalSecret = process.env.JWT_SECRET;
    try {
        delete process.env.JWT_SECRET;
        assert.throws(() => createAuth({}), /JWT_SECRET must be configured/);

        process.env.JWT_SECRET = 'short-secret';
        assert.throws(() => createAuth({}), /at least 32 bytes/);

        process.env.JWT_SECRET = 'secure-test-secret-with-at-least-32-bytes';
        assert.doesNotThrow(() => createAuth({}));
    } finally {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    }
});

const createUserModel = () => {
    const records = [];
    return {
        records,
        findOne: async ({ where }) => records.find((user) => (
            Object.entries(where).every(([key, value]) => user[key] === value)
        )) || null,
        findByPk: async (id) => records.find((user) => user.id === id) || null,
        create: async (data) => {
            const user = {
                ...data,
                id: records.length + 1,
                refreshToken: null,
                update: async function update(values) { Object.assign(this, values); }
            };
            records.push(user);
            return user;
        },
        update: async (values, { where }) => {
            const user = records.find((record) => (
                Object.entries(where).every(([key, value]) => record[key] === value)
            ));
            if (!user) return [0];
            Object.assign(user, values);
            return [1];
        }
    };
};

test('JWT sessions use typed HS256 tokens, HttpOnly rotating refresh cookies and revocation', async (t) => {
    const originalSecret = process.env.JWT_SECRET;
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-random-looking-bytes';
    process.env.NODE_ENV = 'production';
    t.after(() => {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
        if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalNodeEnv;
    });

    const users = createUserModel();
    const actionRecords = [];
    const UserActionLog = {
        create: async (record) => { actionRecords.push(record); }
    };
    const { router, verifyAccessToken } = createAuth(users, UserActionLog);
    const app = express();
    app.use(express.json());
    app.use('/auth', router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${server.address().port}/auth`;

    const registerResponse = await fetch(`${baseUrl}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'test-user', password: 'strong-password' })
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(registerResponse.status, 201);
    const registerBody = await registerResponse.json();
    assert.equal('refreshToken' in registerBody, false);
    assert.equal(users.records[0].refreshToken.length, 64);
    assert.notEqual(users.records[0].refreshToken, registerBody.accessToken);

    const initialCookie = registerResponse.headers.get('set-cookie');
    assert.match(initialCookie, /HttpOnly/);
    assert.match(initialCookie, /Secure/);
    assert.match(initialCookie, /SameSite=Strict/);
    assert.match(initialCookie, /Path=\/api\/auth/);
    const firstRefreshCookie = initialCookie.split(';')[0];
    const decodedAccess = jwt.decode(registerBody.accessToken, { complete: true });
    assert.equal(decodedAccess.header.alg, 'HS256');
    assert.equal(decodedAccess.payload.type, 'access');
    assert.equal(decodedAccess.payload.iss, 'webpart2');
    assert.equal(decodedAccess.payload.aud, 'webpart2-client');
    assert.ok(decodedAccess.payload.exp - decodedAccess.payload.iat <= 15 * 60);
    assert.deepEqual(verifyAccessToken(registerBody.accessToken), { userId: 1 });

    const refreshResponse = await fetch(`${baseUrl}/refresh`, {
        method: 'POST',
        headers: { Cookie: firstRefreshCookie }
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(refreshResponse.status, 200);
    const refreshBody = await refreshResponse.json();
    assert.equal('refreshToken' in refreshBody, false);
    const rotatedCookie = refreshResponse.headers.get('set-cookie').split(';')[0];
    assert.notEqual(rotatedCookie, firstRefreshCookie);
    assert.equal(users.records[0].refreshToken, createHash('sha256')
        .update(decodeURIComponent(rotatedCookie.slice('refreshToken='.length)))
        .digest('hex'));

    const replayResponse = await fetch(`${baseUrl}/refresh`, {
        method: 'POST',
        headers: { Cookie: firstRefreshCookie }
    });
    assert.equal(replayResponse.status, 401);

    const logoutResponse = await fetch(`${baseUrl}/logout`, {
        method: 'POST',
        headers: { Cookie: rotatedCookie }
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(logoutResponse.status, 204);
    assert.equal(users.records[0].refreshToken, null);
    assert.match(logoutResponse.headers.get('set-cookie'), /Max-Age=0/);

    const revokedResponse = await fetch(`${baseUrl}/refresh`, {
        method: 'POST',
        headers: { Cookie: rotatedCookie }
    });
    assert.equal(revokedResponse.status, 401);
    assert.ok(actionRecords.some((record) => (
        record.action === 'auth.register' && record.user_id === 1
    )));
    assert.ok(actionRecords.some((record) => (
        record.action === 'auth.refresh' && record.user_id === 1
    )));
    assert.ok(actionRecords.some((record) => (
        record.action === 'auth.logout' && record.user_id === 1
    )));
});

test('authentication examples cover registration, login and protected graph requests', async (t) => {
    const originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-random-looking-bytes';
    t.after(() => {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    });

    const users = createUserModel();
    const { router, authenticate } = createAuth(users);
    const graph = {
        _id: { toString: () => '64b000000000000000000010' },
        name: 'Граф 1',
        description: 'Пример для проверки обходов',
        directed: false,
        vertices: [
            { id: 'A', label: 'A', x: 100, y: 80 },
            { id: 'B', label: 'B', x: 250, y: 80 },
            { id: 'C', label: 'C', x: 100, y: 220 },
            { id: 'D', label: 'D', x: 400, y: 80 },
            { id: 'E', label: 'E', x: 250, y: 220 }
        ],
        edges: [
            { source: 'A', target: 'B' },
            { source: 'A', target: 'C' },
            { source: 'B', target: 'D' },
            { source: 'C', target: 'E' }
        ],
        owner_id: 1
    };
    const Graph = {
        find: () => ({
            sort() { return this; },
            lean: async () => [graph]
        }),
        create: async (values) => Object.assign(graph, values)
    };
    const app = express();
    app.use(express.json());
    app.use('/auth', router);
    app.use('/graphs', createGraphRoutes(Graph, authenticate));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const postJson = (url, body, headers = {}) => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
    });

    const createdResponse = await postJson(`${baseUrl}/auth/register`, {
        username: 'student1',
        password: 'secret12'
    });
    assert.equal(createdResponse.status, 201);
    const registration = await createdResponse.json();
    assert.equal(registration.user.username, 'student1');
    assert.ok(registration.accessToken);

    const duplicateResponse = await postJson(`${baseUrl}/auth/register`, {
        username: 'student1',
        password: 'secret12'
    });
    assert.equal(duplicateResponse.status, 409);

    const shortUsernameResponse = await postJson(`${baseUrl}/auth/register`, {
        username: 'ab',
        password: 'secret12'
    });
    assert.equal(shortUsernameResponse.status, 400);

    const loginResponse = await postJson(`${baseUrl}/auth/login`, {
        username: 'student1',
        password: 'secret12'
    });
    assert.equal(loginResponse.status, 200);
    assert.ok((await loginResponse.json()).accessToken);

    const wrongPasswordResponse = await postJson(`${baseUrl}/auth/login`, {
        username: 'student1',
        password: 'wrongpass'
    });
    assert.equal(wrongPasswordResponse.status, 401);

    const unauthorizedGraphResponse = await fetch(`${baseUrl}/graphs`);
    assert.equal(unauthorizedGraphResponse.status, 401);

    const graphResponse = await postJson(`${baseUrl}/graphs`, {
        name: graph.name,
        description: graph.description,
        directed: graph.directed,
        vertices: graph.vertices,
        edges: graph.edges
    }, { Authorization: `Bearer ${registration.accessToken}` });
    assert.equal(graphResponse.status, 201);
    const createdGraph = await graphResponse.json();
    assert.deepEqual(createdGraph.vertices.map((vertex) => vertex.id), ['A', 'B', 'C', 'D', 'E']);
    assert.deepEqual(createdGraph.edges, graph.edges);
});
