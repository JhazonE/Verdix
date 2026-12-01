import { z } from 'zod';
import type { ProductType } from '@/lib/product-type';
import { packageComponentRowSchema } from '../add-product/product-schema';

/**
 * Only name, barcode, description, unit of measure and price are required on
 * this form. Cost, brand, category and warehouse are all optional now, and
 * none of them differ between Standard and Service, so the shape is the same
 * for both.
 *
 * A Package is the one type that adds rules: its recipe (`packageComponents`)
 * must have at least one row, and it needs a warehouse because its components
 * are matched against it. The Edit dialog has no type toggle — the STORED type
 * decides — so those rules are switched on by the type passed in rather than
 * by a discriminator field. Accepts the old boolean (isService) too.
 */
export function buildProductSchema(typeOrIsService: boolean | ProductType) {
  const type: ProductType =
    typeof typeOrIsService === 'boolean'
      ? (typeOrIsService ? 'service' : 'standard')
      : typeOrIsService;
  const costField = z.coerce.number().nonnegative('Cost cannot be negative').optional();

  return z.object({
    name: z.string().min(1, 'Product name is required'),
    brand: z.string().optional(),
    department: z.string().optional(),
    barcode: z.string().min(1, 'Barcode is required'),
    description: z.string().min(1, 'Description is required'),
    additionalDescription: z.string().optional(),
    category: z.string().optional(),
    subcategory: z.string().optional(),
    warehouse: z.string().optional(),
    shelfLocationIds: z.array(z.string()).optional(),
    isSerialized: z.boolean().default(false),
    unitOfMeasure: z.string().min(1, 'Unit of measure is required'),
    reorderPoint: z.coerce.number().int().nonnegative().optional().default(0),
    price: z.coerce.number().positive("Price must be a positive number"),
    cost: costField,
    incomeAccount: z.string().optional(),
    expenseAccount: z.string().optional(),
    conversionFactor: z.coerce.number().positive('Conversion factor must be positive').optional(),
    conversionFactors: z.array(z.object({
      unit: z.string(),
      factor: z.coerce.number().positive('Conversion factor must be positive'),
    })).transform(arr => arr.filter(cf => cf.unit.trim() !== '')),
    /**
     * Extra ways this product can be sold, beyond its base unit.
     *
     * The base unit is excluded here and edited through the product's own
     * unit/price/cost fields; updateProduct keeps its factor at 1 and is_base at 1.
     */
    sellingUnits: z.array(z.object({
      id: z.string().optional(),
      name: z.string().min(1, 'Unit name is required'),
      factor: z.coerce.number().positive('Quantity must be greater than 0'),
      barcode: z.string().optional(),
      cost: z.coerce.number().nonnegative('Cost cannot be negative').optional(),
      price: z.coerce.number().nonnegative('Price must be non-negative'),
      /**
       * This unit's own price-level overrides. A blank price on the form means
       * no override at all — never a coerced 0 — so this array simply omits
       * that level's entry rather than carrying a 0-valued row.
       *
       * `minQuantity` is the quantity tier the override applies from, counted
       * in THIS unit's terms (3 Cases, not 180 pieces). Blank or 0 means no
       * tier, so the override applies from quantity 1.
       */
      priceLevels: z.array(z.object({
        levelId: z.string(),
        price: z.number().min(0).optional(),
        minQuantity: z.coerce.number().int('Minimum quantity must be a whole number').nonnegative('Minimum quantity cannot be negative').optional(),
      })).optional(),
    })).optional(),
    priceLevels: z.array(z.object({
      levelId: z.string().min(1, 'Level is required'),
      price: z.coerce.number().nonnegative('Price must be non-negative'),
      minQuantity: z.coerce.number().int('Minimum quantity must be a whole number').nonnegative('Minimum quantity cannot be negative').optional(),
    })).optional(),
    vatStatus: z.string().default('YES (Subject to 12% VAT)'),
    availability: z.string().default('Available'),
    earnsPoints: z.boolean().default(true),
    isPerishable: z.boolean().optional(),
    /** Package products only — see packageComponentRowSchema. */
    packageComponents: z.array(packageComponentRowSchema).optional(),
  }).superRefine((v, ctx) => {
    if (type !== 'package') return;
    if (!v.packageComponents || v.packageComponents.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['packageComponents'],
        message: 'A package needs at least one component.',
      });
    }
    if (!v.warehouse) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['warehouse'],
        message: 'Pick the warehouse this package is sold from',
      });
    }
  });
}

/**
 * The standard-product shape, for callers that don't know the product's type.
 * Prefer `buildProductSchema` directly when the product's type is known.
 */
export const productSchema = buildProductSchema('standard');

export type ProductFormValues = z.infer<ReturnType<typeof buildProductSchema>>;
