// Couche service : les règles métier des événements, sans rien savoir d'Express ni de HTTP.
import { randomUUID } from 'node:crypto';
import { notFound, Problem } from '../errors.js';

const now = () => new Date().toISOString();

// Représentation exposée par l'API (contrat) ≠ ligne en base (snake_case, colonnes internes)
export function toEvent(ev) {
  return {
    id: ev.id,
    title: ev.title,
    description: ev.description ?? null,
    venue: ev.venue,
    startsAt: ev.starts_at,
    capacity: ev.capacity,
    remaining: ev.capacity - ev.sold,
    price: ev.price_cents,
    currency: ev.currency,
    status: ev.status,
    createdAt: ev.created_at,
    updatedAt: ev.updated_at,
  };
}

export function toV2(ev) {
  const { title, price, currency, ...rest } = toEvent(ev);
  return { ...rest, name: title, price: { amount: price, currency } };
}

export function fromV2(input) {
  const out = {};
  if (input.name !== undefined) out.title = input.name;
  if (input.description !== undefined) out.description = input.description;
  if (input.venue !== undefined) out.venue = input.venue;
  if (input.startsAt !== undefined) out.startsAt = input.startsAt;
  if (input.capacity !== undefined) out.capacity = input.capacity;
  if (input.price !== undefined) {
    out.price = input.price.amount;
    if (input.price.currency !== undefined) out.currency = input.price.currency;
  }
  if (input.status !== undefined) out.status = input.status;
  return out;
}

export const etagOf = (ev) => `"ev-${ev.id.slice(0, 8)}-v${ev.version}"`;

const PATCH_COLUMNS = {
  title: 'title',
  description: 'description',
  venue: 'venue',
  startsAt: 'starts_at',
  capacity: 'capacity',
  price: 'price_cents',
  currency: 'currency',
  status: 'status',
};

function encodeCursor(startsAt, id) {
  return Buffer.from(JSON.stringify({ s: startsAt, i: id })).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed?.s !== 'string' || typeof parsed?.i !== 'string' || !parsed.s || !parsed.i) {
      throw new Error('invalid');
    }
    return { startsAt: parsed.s, id: parsed.i };
  } catch {
    throw new Problem(422, 'invalid-cursor', 'Curseur invalide', 'Le paramètre cursor est illisible ou mal formé');
  }
}

export function eventsService(db) {
  return {
    async list(query = {}) {
      const limit = query.limit ?? 20;
      const desc = query.sort === '-startsAt';
      const op = desc ? '<' : '>';
      const dir = desc ? 'DESC' : 'ASC';
      const where = [];
      const params = [];

      if (query.status) {
        where.push('status = ?');
        params.push(query.status);
      }

      if (query.from) {
        where.push('starts_at >= ?');
        params.push(new Date(query.from).toISOString());
      }

      if (query.to) {
        where.push('starts_at <= ?');
        params.push(new Date(query.to).toISOString());
      }

      if (query.q) {
        const escaped = query.q.replace(/[\\%_]/g, '\\$&');
        where.push("LOWER(title) LIKE LOWER(?) ESCAPE '\\'");
        params.push(`%${escaped}%`);
      }

      if (query.cursor) {
        const { startsAt, id } = decodeCursor(query.cursor);
        where.push(`(starts_at ${op} ? OR (starts_at = ? AND id ${op} ?))`);
        params.push(startsAt, startsAt, id);
      }

      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      params.push(limit + 1);
      const rows = await db.all(
        `SELECT * FROM events ${whereSql} ORDER BY starts_at ${dir}, id ${dir} LIMIT ?`,
        params,
      );

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const last = items.at(-1);
      const nextCursor = hasMore && last ? encodeCursor(last.starts_at, last.id) : null;

      return { items, page: { limit, nextCursor } };
    },

    async get(id) {
      const ev = await db.get('SELECT * FROM events WHERE id = ?', [id]);
      if (!ev) throw notFound('Événement');
      return ev;
    },

    // TODO (étape 2) : insérer l'événement et le renvoyer.
    // Génère l'id avec randomUUID(), normalise startsAt avec new Date(...).toISOString(),
    // remplis created_at et updated_at avec now().
    async create(input) {
      const id = randomUUID();
      const ts = now();
      const startsAt = new Date(input.startsAt).toISOString();
      await db.run(
        `INSERT INTO events
          (id, title, description, venue, starts_at, capacity, 
          price_cents, currency, status, created_at, updated_at) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.title,
          input.description ?? null,
          input.venue,
          startsAt,
          input.capacity,
          input.price,
          input.currency ?? 'EUR',
          input.status ?? 'draft',
          ts,
          ts,
        ],
      );

      return this.get(id);
    },

    // TODO (étape 3) : modification partielle. Ne mets à jour que les champs reçus.
    async update(id, patch, ifMatch) {
      const ev = await this.get(id);

      if (ifMatch !== etagOf(ev)) {
        throw new Problem(
          412,
          'precondition-failed',
          'Version périmée',
          'La ressource a été modifiée depuis ta dernière lecture. Recharge-la avant de réessayer.',
        ).withHeader('ETag', etagOf(ev));
      }

      if (patch.capacity !== undefined && patch.capacity < ev.sold) {
        throw new Problem(
          409,
          'capacity-below-sold',
          'Capacité insuffisante',
          `Impossible de réduire la capacité (${patch.capacity}) en dessous des billets déjà vendus (${ev.sold})`,
        );
      }

      const sets = [];
      const params = [];
      for (const [field, col] of Object.entries(PATCH_COLUMNS)) {
        if (patch[field] !== undefined) {
          sets.push(`${col} = ?`);
          params.push(field === 'startsAt' ? new Date(patch[field]).toISOString() : patch[field]);
        }
      }
      sets.push('version = version + 1', 'updated_at = ?');
      params.push(now(), id, ev.version);

      const res = await db.run(
        `UPDATE events SET ${sets.join(', ')} WHERE id = ? AND version = ?`,
        params,
      );
      if (res.changes === 0) {
        const current = await this.get(id);
        throw new Problem(
          412,
          'precondition-failed',
          'Version périmée',
          'La ressource a été modifiée concurremment. Recharge-la avant de réessayer.',
        ).withHeader('ETag', etagOf(current));
      }

      return this.get(id);
    },

    // TODO (étape 4) : suppression. Que faire si des billets ont été vendus ?
    async remove(id) {
      const ev = await this.get(id);
      const linked = await db.get('SELECT COUNT(*) AS count FROM orders WHERE event_id = ?', [id]);
      if (ev.sold > 0 || linked.count > 0) {
        throw new Problem(
          409,
          'event-has-sales',
          'Suppression impossible',
          'Cet événement a déjà des commandes ou des billets vendus. Utilise PATCH avec status="cancelled" pour l\'annuler.',
        );
      }
      await db.run('DELETE FROM events WHERE id = ?', [id]);
    },
  };
}
