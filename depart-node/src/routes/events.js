// Couche routes : traduit HTTP <-> appels de service. Aucune règle métier ici.
import { Router } from 'express';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { EventCreate, EventPatch, EventCreateV2, EventPatchV2, EventsListQuery } from '../schemas.js';
import { toEvent, toV2, fromV2, etagOf } from '../services/events.js';
import { Problem } from '../errors.js';

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toXmlNode(key, value) {
  if (value === null || value === undefined) return `<${key}/>`;
  if (typeof value === 'object') {
    const inner = Object.entries(value)
      .map(([k, v]) => toXmlNode(k, v))
      .join('');
    return `<${key}>${inner}</${key}>`;
  }
  return `<${key}>${escapeXml(value)}</${key}>`;
}

function toEventXml(event) {
  const inner = Object.entries(event)
    .map(([k, v]) => toXmlNode(k, v))
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><event>${inner}</event>`;
}

export function eventsRouter(events, version = 1) {
  const r = Router();
  const isV2 = version === 2;
  const basePath = isV2 ? '/v2/events' : '/v1/events';
  const createSchema = isV2 ? EventCreateV2 : EventCreate;
  const patchSchema = isV2 ? EventPatchV2 : EventPatch;
  const serialize = isV2 ? toV2 : toEvent;
  const deserialize = isV2 ? fromV2 : (input) => input;

  const appendLink = (res, link) => {
    const prev = res.get('Link');
    res.set('Link', prev ? `${prev}, ${link}` : link);
  };

  if (!isV2) {
    r.use((req, res, next) => {
      res.set('Deprecation', '@1796947200');
      res.set('Sunset', 'Wed, 30 Jun 2027 00:00:00 GMT');
      appendLink(res, '</v2/events>; rel="successor-version"');
      next();
    });
  }

  r.get('/', validateQuery(EventsListQuery), async (req, res) => {
    const { items, page } = await events.list(req.validQuery);
    if (page.nextCursor) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(req.validQuery)) {
        if (v !== undefined && k !== 'cursor') qs.set(k, String(v));
      }
      qs.set('cursor', page.nextCursor);
      appendLink(res, `<${basePath}?${qs.toString()}>; rel="next"`);
    }
    res.json({ data: items.map(serialize), page });
  });

  r.get('/:id', async (req, res) => {
    const ev = await events.get(req.params.id);
    const etag = etagOf(ev);
    res.set('ETag', etag);
    if (req.get('If-None-Match') === etag) {
      return res.status(304).end();
    }
    const body = serialize(ev);
    res.format({
      'application/json': () => res.json(body),
      'application/xml': () => res.type('application/xml').send(toEventXml(body)),
      default: () => {
        throw new Problem(
          406,
          'not-acceptable',
          'Format non disponible',
          'Formats supportés : application/json, application/xml',
        );
      },
    });
  });

  r.post('/', validateBody(createSchema), async (req, res) => {
    const ev = await events.create(deserialize(req.body));
    res.status(201).location(`${basePath}/${ev.id}`).set('ETag', etagOf(ev)).json(serialize(ev));
  });

  r.patch('/:id', validateBody(patchSchema), async (req, res) => {
    const ifMatch = req.get('If-Match');
    if (!ifMatch) {
      throw new Problem(428, 'precondition-required', 'Précondition requise', 'En-tête If-Match obligatoire');
    }
    const ev = await events.update(req.params.id, deserialize(req.body), ifMatch);
    res.set('ETag', etagOf(ev)).json(serialize(ev));
  });

  r.delete('/:id', async (req, res) => {
    await events.remove(req.params.id);
    res.status(204).end();
  });

  const methodNotAllowed = (allow) => () => {
    throw new Problem(405, 'method-not-allowed', 'Méthode non autorisée', `Méthodes autorisées : ${allow}`).withHeader('Allow', allow);
  };
  r.all('/', methodNotAllowed('GET, POST'));
  r.all('/:id', methodNotAllowed('GET, PATCH, DELETE'));

  return r;
}
