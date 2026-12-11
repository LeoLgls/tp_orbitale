// Couche routes : traduit HTTP <-> appels de service. Aucune règle métier ici.
import { Router } from 'express';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { EventCreate, EventPatch, EventsListQuery } from '../schemas.js';
import { toEvent, etagOf } from '../services/events.js';
import { Problem } from '../errors.js';

export function eventsRouter(events) {
  const r = Router();

  r.get('/', validateQuery(EventsListQuery), async (req, res) => {
    const { items, page } = await events.list(req.validQuery);
    if (page.nextCursor) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(req.validQuery)) {
        if (v !== undefined && k !== 'cursor') qs.set(k, String(v));
      }
      qs.set('cursor', page.nextCursor);
      res.append('Link', `</v1/events?${qs.toString()}>; rel="next"`);
    }
    res.json({ data: items.map(toEvent), page });
  });

  r.get('/:id', async (req, res) => {
    const ev = await events.get(req.params.id);
    const etag = etagOf(ev);
    res.set('ETag', etag);
    if (req.get('If-None-Match') === etag) {
      return res.status(304).end();
    }
    res.json(toEvent(ev));
  });

  // TODO (étape 2) : POST /v1/events → 201 + en-tête Location + corps de l'événement créé
  r.post('/', validateBody(EventCreate), async (req, res) => {
    const ev = await events.create(req.body);
    res.status(201).location(`/v1/events/${ev.id}`).set('ETag', etagOf(ev)).json(toEvent(ev));
  });

  // TODO (étape 3) : PATCH /v1/events/:id → 200 + événement modifié
  r.patch('/:id', validateBody(EventPatch), async (req, res) => {
    const ifMatch = req.get('IF-Match');
    if (!ifMatch) {
      throw new Problem(428, 'precondition-required', 'Précondition requise', 'En-tête If-Match obligatoire');
    }
    const ev = await events.update(req.params.id, req.body, ifMatch);
    res.set('ETag', etagOf(ev)).json(toEvent(ev));
  });

  // TODO (étape 4) : DELETE /v1/events/:id → 204 sans corps
  r.delete('/:id', async (req, res) => {
    await events.remove(req.params.id);
    res.status(204).end();
  });

  return r;
}
