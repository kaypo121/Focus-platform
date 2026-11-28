import { z } from 'zod';
import { RESTRICTION_CATEGORIES } from './categories';
import { normalizeDomainRule } from './domain';

export const RESTRICTION_KINDS = ['domain', 'category'] as const;
export type RestrictionKind = (typeof RESTRICTION_KINDS)[number];

export const restrictionSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(RESTRICTION_KINDS),
  value: z.string(),
  label: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Restriction = z.infer<typeof restrictionSchema>;

export const domainValueSchema = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .transform((value, ctx) => {
    const normalized = normalizeDomainRule(value);
    if (!normalized) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid domain, for example instagram.com.' });
      return z.NEVER;
    }
    return normalized;
  });

export const createRestrictionRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('domain'), value: domainValueSchema }),
  z.object({ kind: z.literal('category'), value: z.enum(RESTRICTION_CATEGORIES) }),
]);
export type CreateRestrictionRequest = z.infer<typeof createRestrictionRequestSchema>;

export const restrictionListSchema = z.object({ restrictions: z.array(restrictionSchema) });
export type RestrictionList = z.infer<typeof restrictionListSchema>;
