import { z } from "zod";
import { AREA_UNITS } from "@/modules/portfolio/schema";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : undefined));

function isIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const createPropertyInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    propertyTypeCode: z.string().trim().min(1).max(60),
    addressLine1: z.string().trim().min(1).max(200),
    addressLine2: optionalText(200),
    city: z.string().trim().min(1).max(120),
    region: optionalText(120),
    postalCode: optionalText(20),
    countryCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .default("US"),
    timezone: z.string().trim().refine(isIanaTimeZone, "Must be an IANA time zone").optional(),
    yearBuilt: z.number().int().min(1600).max(2200).optional(),
    floorArea: z.number().positive().max(9_999_999_999).optional(),
    areaUnit: z.enum(AREA_UNITS).optional(),
    description: optionalText(4000),
  })
  .strict()
  .refine((value) => (value.floorArea === undefined) === (value.areaUnit === undefined), {
    message: "floorArea and areaUnit must be given together",
    path: ["areaUnit"],
  });

export type CreatePropertyInput = z.infer<typeof createPropertyInput>;

/** Pagination allowlist: limit 1-100, keyset cursor on the property reference. */
export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  after: z
    .string()
    .regex(/^[A-Z]+-\d{6,}$/)
    .optional(),
});

export const unitListQuery = z.object({
  propertyId: z.uuid(),
});
