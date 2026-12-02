'use server';

/**
 * Server actions for assembling / disassembling package products. Thin
 * wrappers over lib/package-assembly.ts: each runs in its own transaction and
 * answers a refusal with `{ success: false, error }` — never a throw to the
 * client. `userId` follows the other product actions (breakPack, etc.): the
 * caller passes the signed-in user's uid, 'system' when absent.
 */
import { withTransaction } from '@/lib/mysql';
import {
  assemblePackage,
  disassemblePackage,
  getAssemblyHistory,
  PackageAssemblyError,
  type AssemblyLogRow,
  type AssemblyResult,
} from '@/lib/package-assembly';
import { loadPackageComponents, PackageRecipeError } from '@/lib/package-components-db';

/** What the Assemble / Disassemble preview needs to know about one component. */
export interface PackageComponentStockRow {
  componentProductId: string;
  componentName: string;
  sellingUnitName: string;
  factor: number;
  /** In the selling unit's terms. */
  quantity: number;
  /** The component's products.stock right now, in base units. */
  stock: number;
  availability: string | null;
}

export type PackageAssemblyActionResult =
  | ({ success: true } & AssemblyResult)
  | { success: false; error: string };

function refusal(e: unknown, fallback: string): { success: false; error: string } {
  if (e instanceof PackageAssemblyError || e instanceof PackageRecipeError) {
    return { success: false, error: e.message };
  }
  console.error(`[PackageAssembly] ${fallback}`, e);
  return { success: false, error: fallback };
}

export async function assemblePackageAction(
  packageId: string,
  quantity: number,
  notes?: string,
  userId: string = 'system',
): Promise<PackageAssemblyActionResult> {
  try {
    const result = await withTransaction((conn) =>
      assemblePackage(conn, { packageId, quantity: Number(quantity), userId, notes }),
    );
    return { success: true, ...result };
  } catch (e) {
    return refusal(e, 'There was an error assembling the package.');
  }
}

export async function disassemblePackageAction(
  packageId: string,
  quantity: number,
  notes?: string,
  userId: string = 'system',
): Promise<PackageAssemblyActionResult> {
  try {
    const result = await withTransaction((conn) =>
      disassemblePackage(conn, { packageId, quantity: Number(quantity), userId, notes }),
    );
    return { success: true, ...result };
  } catch (e) {
    return refusal(e, 'There was an error disassembling the package.');
  }
}

/**
 * The package's recipe with each component's CURRENT stock, for the dialog's
 * before → after preview. The product lists only carry the recipe, not the
 * components' stock, and a component may not be on the page that is loaded.
 * `null` when it could not be read — the dialog then shows quantities only.
 */
export async function getPackageComponentStockAction(
  packageId: string,
): Promise<PackageComponentStockRow[] | null> {
  try {
    const components = (await loadPackageComponents([String(packageId)])).get(String(packageId)) ?? [];
    return components.map((c) => ({
      componentProductId: c.componentProductId,
      componentName: c.componentName,
      sellingUnitName: c.sellingUnitName,
      factor: Number(c.factor),
      quantity: Number(c.quantity),
      stock: Number(c.stock),
      availability: c.availability ?? null,
    }));
  } catch (e) {
    console.error('[PackageAssembly] Could not load component stock:', e);
    return null;
  }
}

export async function getPackageAssemblyHistoryAction(packageId: string): Promise<AssemblyLogRow[]> {
  try {
    return await getAssemblyHistory(packageId);
  } catch (e) {
    console.error('[PackageAssembly] Could not load assembly history:', e);
    return [];
  }
}
