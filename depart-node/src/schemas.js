// Schémas de validation Zod : ils doivent refléter ton contrat OpenAPI (components/schemas).
import { z } from 'zod';

const isoDateTime = z.string().datetime({ offset: true, message: 'Date ISO 8601 attendue (ex. 2027-03-19T20:00:00Z)' });

export const EventCreate = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().max(2000).optional(),
    venue: z.string().trim().min(2).max(120),
    startsAt: isoDateTime,
    capacity: z.number().int().min(1).max(100_000),
    price: z.number().int().min(0).max(1_000_000), // en centimes
    currency: z.enum(['EUR']).optional(),
    status: z.enum(['draft', 'published']).optional(),
  })
  .strict();

export const EventPatch = EventCreate.partial()
  .extend({
    status: z.enum(['draft', 'published', 'cancelled']).optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Au moins un champ doit être fourni',
  });

export const OrderCreate = z
  .object({
    eventId: z.string().uuid(),
    quantity: z.number().int().min(1).max(10),
    buyerEmail: z.string().trim().email(),
  })
  .strict();

export const OrderPatch = z
  .object({
    status: z.literal('cancelled'),
  })
  .strict();

export const EventsListQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().max(200).regex(/^[A-Za-z0-9_-]+$/).optional(),
    status: z.enum(['draft', 'published', 'cancelled']).optional(),
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
    q: z.string().trim().min(1).max(60).optional(),
    sort: z.enum(['startsAt', '-startsAt']).default('startsAt'),
  })
  .strict();

const PriceV2 = z
  .object({
    amount: z.number().int().min(0).max(1_000_000),
    currency: z.enum(['EUR']).default('EUR'),
  })
  .strict();

export const EventCreateV2 = z
  .object({
    name: z.string().trim().min(3).max(120),
    description: z.string().max(2000).optional(),
    venue: z.string().trim().min(2).max(120),
    startsAt: isoDateTime,
    capacity: z.number().int().min(1).max(100_000),
    price: PriceV2,
    status: z.enum(['draft', 'published']).optional(),
  })
  .strict();

export const EventPatchV2 = EventCreateV2.partial()
  .extend({
    status: z.enum(['draft', 'published', 'cancelled']).optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Au moins un champ doit être fourni',
  });
