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
import { PackageRecipeError } from '@/lib/package-components-db';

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

export async function getPackageAssemblyHistoryAction(packageId: string): Promise<AssemblyLogRow[]> {
  try {
    return await getAssemblyHistory(packageId);
  } catch (e) {
    console.error('[PackageAssembly] Could not load assembly history:', e);
    return [];
  }
}
