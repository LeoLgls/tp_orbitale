import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db/index.js';
import { createApp } from '../src/app.js';

const baseEvent = (overrides = {}) => ({
    title: 'Concert Orbitale',
    venue: 'Salle Orbitale, Lyon',
    startsAt: '2027-06-15T20:00:00Z',
    capacity: 100,
    price: 2500,
    status: 'published',
    ...overrides,
});

describe('API Orbitale — tests d\'intégration', () => {
    let db;
    let server;
    let baseUrl;

    const request = async (method, path, { body, headers = {} } = {}) => {
        const res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: {
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...headers,
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            // réponse non JSON
        }
        return { status: res.status, headers: res.headers, json, text };
    };

    beforeEach(async () => {
        db = await openDb('sqlite::memory:');
        const app = createApp(db);
        await new Promise((resolve) => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
    });

    afterEach(async () => {
        await new Promise((resolve) => server.close(resolve));
        await db.close();
    });

    test('1. Création puis lecture d\'un événement (201 + Location + 200)', async () => {
        const created = await request('POST', '/v1/events', { body: baseEvent() });
        assert.equal(created.status, 201);
        assert.ok(created.headers.get('location')?.endsWith(`/v1/events/${created.json.id}`));
        assert.ok(created.headers.get('etag'));

        const fetched = await request('GET', `/v1/events/${created.json.id}`);
        assert.equal(fetched.status, 200);
        assert.equal(fetched.json.id, created.json.id);
        assert.equal(fetched.json.title, 'Concert Orbitale');
        assert.equal(fetched.json.capacity, 100);
        assert.equal(fetched.json.price, 2500);
    });

    test('2. Champ inconnu refusé en 422 problem+json', async () => {
        const res = await request('POST', '/v1/events', {
            body: baseEvent({ soldOut: true }),
        });
        assert.equal(res.status, 422);
        assert.ok(res.headers.get('content-type')?.includes('application/problem+json'));
        assert.ok(Array.isArray(res.json.errors) && res.json.errors.length > 0);
    });

    test('3. PATCH avec If-Match périmé renvoie 412 Precondition Failed', async () => {
        const created = await request('POST', '/v1/events', { body: baseEvent() });
        const etag1 = created.headers.get('etag');

        const updated = await request('PATCH', `/v1/events/${created.json.id}`, {
            body: { venue: 'Olympia, Paris' },
            headers: { 'If-Match': etag1 },
        });
        assert.equal(updated.status, 200);
        assert.notEqual(updated.headers.get('etag'), etag1);

        const stale = await request('PATCH', `/v1/events/${created.json.id}`, {
            body: { venue: 'Bercy, Paris' },
            headers: { 'If-Match': etag1 },
        });
        assert.equal(stale.status, 412);
        assert.ok(stale.headers.get('content-type')?.includes('application/problem+json'));
    });

    test('4. Aucune survente avec 6 commandes simultanées pour 3 places', async () => {
        const created = await request('POST', '/v1/events', {
            body: baseEvent({ capacity: 3 }),
        });
        const eventId = created.json.id;

        const results = await Promise.all(
            Array.from({ length: 6 }, (_, i) =>
                request('POST', '/v1/orders', {
                    body: { eventId, quantity: 1, buyerEmail: `client${i}@orbitale.test` },
                }),
            ),
        );

        const statuses = results.map((r) => r.status).sort();
        assert.deepEqual(statuses, [201, 201, 201, 409, 409, 409]);

        const after = await request('GET', `/v1/events/${eventId}`);
        assert.equal(after.json.remaining, 0);
    });

    test('5. Un rejeu avec Idempotency-Key ne crée pas de seconde commande', async () => {
        const created = await request('POST', '/v1/events', {
            body: baseEvent({ capacity: 5 }),
        });
        const eventId = created.json.id;
        const key = randomUUID();
        const orderBody = { eventId, quantity: 2, buyerEmail: 'alice@orbitale.test' };

        const first = await request('POST', '/v1/orders', {
            body: orderBody,
            headers: { 'Idempotency-Key': key },
        });
        assert.equal(first.status, 201);

        const replay = await request('POST', '/v1/orders', {
            body: orderBody,
            headers: { 'Idempotency-Key': key },
        });
        assert.equal(replay.status, 201);
        assert.equal(replay.json.id, first.json.id);
        assert.equal(replay.headers.get('idempotent-replayed'), 'true');

        const after = await request('GET', `/v1/events/${eventId}`);
        assert.equal(after.json.remaining, 3);
    });

    test('6. La création d\'une commande renvoie bien ses billets', async () => {
        const created = await request('POST', '/v1/events', { body: baseEvent() });
        const res = await request('POST', '/v1/orders', {
            body: { eventId: created.json.id, quantity: 2, buyerEmail: 'bob@orbitale.test' },
        });
        assert.equal(res.status, 201);
        assert.equal(res.json.quantity, 2);
        assert.equal(res.json.total, 5000);
        assert.ok(Array.isArray(res.json.tickets));
        assert.equal(res.json.tickets.length, 2);

        const codes = new Set();
        for (const ticket of res.json.tickets) {
            assert.ok(ticket.id);
            assert.match(ticket.code, /^ORB-[0-9A-F]{12}$/);
            assert.equal(ticket.status, 'valid');
            codes.add(ticket.code);
        }
        assert.equal(codes.size, 2);
    });
});