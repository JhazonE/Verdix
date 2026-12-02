'use client';

import { useState } from 'react';
import { Boxes, CalendarClock, ClipboardCheck, MoreHorizontal, MoveHorizontal, PackageOpen, Pencil } from 'lucide-react';

import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn, formatStockQuantity } from '@/lib/utils';
import { formatUnitBreakdown } from '@/lib/unit-quantity';
import type { Product } from '@/lib/types';
import { isPackage, isService } from '@/lib/product-type';

import { PackageAssemblyDialog } from '../products/package-assembly-dialog';
import { adjustableStockView, packageAvailabilityText } from './package-stock';
import { SetExpirationDialog } from './set-expiration-dialog/SetExpirationDialog';
import { StockAdjustmentDialog } from './stock-adjustment-dialog/StockAdjustmentDialog';
import { StockTransferDialog } from './stock-transfer-dialog/StockTransferDialog';
import { useStockStatus } from './use-stock-status';
import { WarehouseLabel } from './WarehouseLabel';

export function ProductCard({ product, hasChildren = false, onSuccess, requireAdjustmentConfirmation, requireTransferConfirmation, lowStockThreshold }: { product: Product, hasChildren?: boolean, onSuccess?: () => void, requireAdjustmentConfirmation?: boolean, requireTransferConfirmation?: boolean, lowStockThreshold?: number }) {
  const [isAdjustOpen, setIsAdjustOpen] = useState(false);
  const [isCountOpen, setIsCountOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isExpirationOpen, setIsExpirationOpen] = useState(false);
  const [assemblyMode, setAssemblyMode] = useState<'assemble' | 'disassemble' | null>(null);

  // Services have no stock to adjust, count, or transfer — the API rejects
  // these anyway (defense in depth), but hide the dead-end menu items too.
  // A package's wrapped (assembled) stock can be adjusted and counted, and it
  // gains Assemble / Disassemble; transfer and expiration stay off for it.
  // Same rules as ProductRowActions — this grid menu duplicates that one.
  const isProductService = isService(product);
  const isProductPackage = isPackage(product);
  const canAdjust = !isProductService;
  const holdsOwnStock = !isProductService && !isProductPackage;
  const adjustable = adjustableStockView(product);
  const packageAvailability = packageAvailabilityText(product);

  const displayStock = product.stock;
  const sellingUnits = product.sellingUnits ?? [];
  const hasUnitBreakdown = holdsOwnStock && sellingUnits.length > 1;

  const { badgeVariant, badgeTextFull: badgeText } = useStockStatus(
    displayStock,
    product.reorderPoint,
    product.type,
    lowStockThreshold,
  );

  return (
    <Card className="relative h-full min-h-[220px] flex flex-col shadow-sm hover:shadow-md transition-all duration-300">
      <CardContent className="p-4 flex-1 flex flex-col">
        <div className="flex justify-between items-start">
          <div className="flex-1">
            <h3 className="font-medium text-lg flex items-center gap-2 pr-8">
              {product.name}
              {hasChildren && (
                <Badge variant="outline" className="text-xs px-2 py-0.5 whitespace-nowrap">
                  Group
                </Badge>
              )}
            </h3>
            {(product.sellingUnits?.find((su) => su.isBase)?.barcode || product.barcode) && (
              <p className="text-sm text-muted-foreground font-mono">
                Barcode: {product.sellingUnits?.find((su) => su.isBase)?.barcode || product.barcode}
              </p>
            )}
            {/* Two warehouses holding the same item are two product rows with
                the same name, so the card has to say which one this is. */}
            <div className="mt-1.5">
              <WarehouseLabel product={product} />
            </div>
          </div>
          <div className={cn("flex items-center gap-2", hasChildren && "mr-10")}>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8">
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="sr-only">Actions</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Actions</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {isProductPackage && (
                  <>
                    <DropdownMenuItem onSelect={() => setAssemblyMode('assemble')}>
                      <Boxes className="mr-2 h-4 w-4 text-muted-foreground" />
                      <span>Assemble</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setAssemblyMode('disassemble')}>
                      <PackageOpen className="mr-2 h-4 w-4 text-muted-foreground" />
                      <span>Disassemble</span>
                    </DropdownMenuItem>
                  </>
                )}
                {canAdjust && (
                  <>
                    <DropdownMenuItem onSelect={() => setIsAdjustOpen(true)}>
                      <Pencil className="mr-2 h-4 w-4 text-muted-foreground" />
                      <span>Adjust Stock</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setIsCountOpen(true)}>
                      <ClipboardCheck className="mr-2 h-4 w-4 text-muted-foreground" />
                      <span>Physical Count</span>
                    </DropdownMenuItem>
                  </>
                )}
                {holdsOwnStock && (
                  <>
                    <DropdownMenuItem onSelect={() => setIsTransferOpen(true)}>
                      <MoveHorizontal className="mr-2 h-4 w-4 text-muted-foreground" />
                      <span>Transfer Stock</span>
                    </DropdownMenuItem>
                    {/* Grid view duplicates this menu rather than reusing
                        ProductRowActions, so Set Expiration has to be added in
                        both places — it was missing here entirely, which made
                        the action invisible in the DEFAULT view. */}
                    <DropdownMenuItem onSelect={() => setIsExpirationOpen(true)}>
                      <CalendarClock className="mr-2 h-4 w-4 text-muted-foreground" />
                      <span>Set Expiration</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {canAdjust && (
          <>
            <StockAdjustmentDialog
              product={adjustable}
              onSuccess={onSuccess}
              requireConfirmation={requireAdjustmentConfirmation}
              open={isAdjustOpen}
              onOpenChange={setIsAdjustOpen}
            />
            <StockAdjustmentDialog
              product={adjustable}
              defaultReason="Physical Count"
              onSuccess={onSuccess}
              requireConfirmation={requireAdjustmentConfirmation}
              open={isCountOpen}
              onOpenChange={setIsCountOpen}
            />
          </>
        )}
        {isProductPackage && assemblyMode && (
          <PackageAssemblyDialog
            product={product}
            mode={assemblyMode}
            open
            onOpenChange={(o) => { if (!o) setAssemblyMode(null); }}
            onSuccess={onSuccess}
          />
        )}
        {holdsOwnStock && (
          <>
            <StockTransferDialog
              product={product}
              onSuccess={onSuccess}
              requireConfirmation={requireTransferConfirmation}
              open={isTransferOpen}
              onOpenChange={setIsTransferOpen}
            />
            {/* No requireConfirmation: a date edit moves no stock and has no
                financial impact, so it applies immediately (see the API route). */}
            <SetExpirationDialog
              product={product}
              onSuccess={onSuccess}
              open={isExpirationOpen}
              onOpenChange={setIsExpirationOpen}
            />
          </>
        )}

        <div className="mt-auto pt-4 flex flex-wrap items-center gap-4 border-t border-muted/30 text-xs sm:text-sm">
          <span className="text-sm">
            {hasUnitBreakdown ? (
              <span className="font-medium">{formatUnitBreakdown(displayStock, sellingUnits)}</span>
            ) : (
              <><span className="font-medium">{formatStockQuantity(displayStock, product.unitOfMeasure)}</span> {product.unitOfMeasure}</>
            )}
          </span>
          <Badge variant={badgeVariant} className="text-xs">{badgeText}</Badge>
          {product.type === 'service' && (
            <Badge variant="secondary" className="text-xs">Service</Badge>
          )}
          {product.type === 'package' && (
            <Badge variant="secondary" className="text-xs">Package</Badge>
          )}
          {packageAvailability && (
            <span className="text-sm text-muted-foreground" data-testid="package-availability">
              {packageAvailability}
            </span>
          )}
          {product.hasPendingApproval && (
            <Badge variant="outline" className="text-xs border-amber-500 text-amber-500 bg-amber-500/10">
              Pending Approval
            </Badge>
          )}
          <span className="text-sm text-muted-foreground">
            Reorder at: {formatStockQuantity(product.reorderPoint, product.unitOfMeasure)}
          </span>
          {product.conversionFactors && product.conversionFactors.length > 0 && (
            <>
              <span className="text-sm text-muted-foreground">Conversion Factors:</span>
              {product.conversionFactors.map((cf, index) => (
                <Badge key={index} variant="outline" className="text-xs">
                  {cf.unit} ×{cf.factor}
                </Badge>
              ))}
            </>
          )}
          {(!product.conversionFactors || product.conversionFactors.length === 0) && (
            <>
              <span className="text-sm text-muted-foreground">Conversion Factor:</span>
              <Badge variant="outline" className="text-xs">
                ×{product.conversionFactor || 1}
              </Badge>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
