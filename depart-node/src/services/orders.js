// Couche service des commandes et billets (TP en autonomie).
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { Problem, notFound } from '../errors.js';

const now = () => new Date().toISOString();

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function validateIdempotencyKey(key) {
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY_RE.test(key)) {
    throw new Problem(
      400,
      'invalid-idempotency-key',
      'Clé d\'idempotence invalide',
      'Idempotency-Key doit contenir entre 8 et 64 caractères alphanumériques (tirets et underscores autorisés)',
    );
  }
}

export function hashBody(body) {
  const ordered = Object.keys(body)
    .sort()
    .reduce((acc, k) => {
      acc[k] = body[k];
      return acc;
    }, {});
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

// Code de billet lisible par une borne : ORB- suivi de 12 caractères hexadécimaux
export const ticketCode = () => 'ORB-' + randomBytes(6).toString('hex').toUpperCase();

export function toTicket(t) {
  return {
    id: t.id,
    orderId: t.order_id,
    eventId: t.event_id,
    code: t.code,
    status: t.status,
    usedAt: t.used_at ?? null,
  };
}

export function toOrder(o, tickets = []) {
  return {
    id: o.id,
    eventId: o.event_id,
    buyerEmail: o.buyer_email,
    quantity: o.quantity,
    total: o.total_cents,
    currency: o.currency,
    status: o.status,
    tickets: tickets.map(toTicket),
    createdAt: o.created_at,
  };
}

export function ordersService(db) {
  return {
    async create({ eventId, quantity, buyerEmail }, idempotencyKey) {
      if (idempotencyKey !== undefined) {
        validateIdempotencyKey(idempotencyKey);
      }

      return db.tx(async (tx) => {
        const reqHash = idempotencyKey !== undefined ? hashBody({ eventId, quantity, buyerEmail }) : null;
        if (idempotencyKey !== undefined) {
          const prev = await tx.get(
            'SELECT * FROM idempotency_keys WHERE idem_key = ? AND scope = ?',
            [idempotencyKey, buyerEmail],
          );
          if (prev) {
            if (prev.request_hash !== reqHash) {
              throw new Problem(
                422,
                'idempotency-key-reused',
                'Clé d\'idempotence déjà utilisée',
                'Cette clé d\'idempotence a déjà été utilisée avec un autre corps de requête',
              );
            }
            return {
              replayed: true,
              status: prev.status,
              headers: JSON.parse(prev.headers),
              body: JSON.parse(prev.body),
            };
          }
        }

        const ev = await tx.get('SELECT * FROM events WHERE id = ?', [eventId]);
        if (!ev || ev.status !== 'published') {
          throw new Problem(
            422,
            'event-not-available',
            'Événement indisponible',
            "L'événement n'existe pas ou n'est pas publié",
          );
        }

        const ts = now();
        const reserved = await tx.run(
          'UPDATE events SET sold = sold + ?, updated_at = ? WHERE id = ? AND sold + ? <= capacity',
          [quantity, ts, eventId, quantity],
        );
        if (reserved.changes === 0) {
          throw new Problem(
            409,
            'sold-out',
            'Places insuffisantes',
            'Il ne reste pas assez de places disponibles pour cet événement',
          );
        }

        const orderId = randomUUID();
        const totalCents = ev.price_cents * quantity;
        await tx.run(
          `INSERT INTO orders (id, event_id, buyer_email, quantity, total_cents, currency, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [orderId, eventId, buyerEmail, quantity, totalCents, ev.currency, 'confirmed', ts],
        );

        for (let i = 0; i < quantity; i++) {
          await tx.run(
            `INSERT INTO tickets (id, order_id, event_id, code, status)
             VALUES (?, ?, ?, ?, ?)`,
            [randomUUID(), orderId, eventId, ticketCode(), 'valid'],
          );
        }

        const order = await tx.get('SELECT * FROM orders WHERE id = ?', [orderId]);
        const tickets = await tx.all('SELECT * FROM tickets WHERE order_id = ? ORDER BY id', [orderId]);
        const body = toOrder(order, tickets);
        const headers = { Location: `/v1/orders/${order.id}` };

        if (idempotencyKey !== undefined) {
          await tx.run(
            `INSERT INTO idempotency_keys (idem_key, scope, request_hash, status, headers, body, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [idempotencyKey, buyerEmail, reqHash, 201, JSON.stringify(headers), JSON.stringify(body), ts],
          );
        }

        return { replayed: false, status: 201, headers, body };
      });
    },

    async get(id) {
      const order = await db.get('SELECT * FROM orders WHERE id = ?', [id]);
      if (!order) throw notFound('Commande');
      const tickets = await db.all('SELECT * FROM tickets WHERE order_id = ? ORDER BY id', [id]);
      return { order, tickets };
    },

    async listTickets(orderId) {
      const order = await db.get('SELECT id FROM orders WHERE id = ?', [orderId]);
      if (!order) throw notFound('Commande');
      return db.all('SELECT * FROM tickets WHERE order_id = ? ORDER BY id', [orderId]);
    },

    async getTicket(id) {
      const ticket = await db.get('SELECT * FROM tickets WHERE id = ?', [id]);
      if (!ticket) throw notFound('Billet');
      return ticket;
    },

    async cancel(id) {
      return db.tx(async (tx) => {
        const order = await tx.get('SELECT * FROM orders WHERE id = ?', [id]);
        if (!order) throw notFound('Commande');

        if (order.status === 'cancelled') {
          const tickets = await tx.all('SELECT * FROM tickets WHERE order_id = ? ORDER BY id', [id]);
          return { order, tickets };
        }

        const ts = now();
        await tx.run('UPDATE orders SET status = ? WHERE id = ?', ['cancelled', id]);
        await tx.run('UPDATE tickets SET status = ? WHERE order_id = ?', ['cancelled', id]);
        await tx.run(
          'UPDATE events SET sold = sold - ?, updated_at = ? WHERE id = ?',
          [order.quantity, ts, order.event_id],
        );

        const updated = await tx.get('SELECT * FROM orders WHERE id = ?', [id]);
        const tickets = await tx.all('SELECT * FROM tickets WHERE order_id = ? ORDER BY id', [id]);
        return { order: updated, tickets };
      });
    },
  };
}
