// Routes des commandes et billets (TP en autonomie).
import { Router } from 'express';
import { validateBody } from '../middleware/validate.js';
import { OrderCreate, OrderPatch } from '../schemas.js';
import { toOrder, toTicket } from '../services/orders.js';
import { Problem } from '../errors.js';

export function ordersRouter(orders) {
  const r = Router();

  r.post('/orders', validateBody(OrderCreate), async (req, res) => {
    const result = await orders.create(req.body, req.get('Idempotency-Key'));
    res.set(result.headers);
    if (result.replayed) res.set('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  r.get('/orders/:id', async (req, res) => {
    const { order, tickets } = await orders.get(req.params.id);
    res.json(toOrder(order, tickets));
  });

  r.patch('/orders/:id', validateBody(OrderPatch), async (req, res) => {
    const { order, tickets } = await orders.cancel(req.params.id);
    res.json(toOrder(order, tickets));
  });

  r.get('/orders/:id/tickets', async (req, res) => {
    const tickets = await orders.listTickets(req.params.id);
    res.json({ data: tickets.map(toTicket) });
  });

  r.get('/tickets/:id', async (req, res) => {
    const ticket = await orders.getTicket(req.params.id);
    res.json(toTicket(ticket));
  });

  const methodNotAllowed = (allow) => () => {
    throw new Problem(405, 'method-not-allowed', 'Méthode non autorisée', `Méthodes autorisées : ${allow}`).withHeader('Allow', allow);
  };
  r.all('/orders', methodNotAllowed('POST'));
  r.all('/orders/:id', methodNotAllowed('GET, PATCH'));
  r.all('/orders/:id/tickets', methodNotAllowed('GET'));
  r.all('/tickets/:id', methodNotAllowed('GET'));

  return r;
}
