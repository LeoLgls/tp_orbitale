// Schémas de validation Zod : ils doivent refléter ton contrat OpenAPI (components/schemas).
import { z } from 'zod';

const isoDateTime = z.string().datetime({ offset: true, message: 'Date ISO 8601 attendue (ex. 2027-03-19T20:00:00Z)' });

// Exemple complet : la création d'un événement.
// .strict() refuse tout champ que le contrat ne prévoit pas.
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

// TODO (étape 3) : schéma de modification partielle.
// Indice : EventCreate.partial() rend tous les champs optionnels ; pense au statut « cancelled »
// et refuse un corps vide.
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
