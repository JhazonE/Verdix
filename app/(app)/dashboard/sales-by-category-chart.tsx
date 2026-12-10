"use client"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { RankedBarList, formatPeso, type RankedItem } from "./chart-utils"

/**
 * Revenue by category with each category's share of the total. A ranked list
 * replaces the old donut: close shares are unreadable as slices, and the donut
 * printed no per-category amount at all without hovering.
 */
export function SalesByCategoryChart({ data, periodLabel = "all time" }: { data?: any[]; periodLabel?: string }) {
  const items: RankedItem[] = (data || []).map((item) => ({
    name: item.name,
    value: Number(item.value || 0),
  }))
  const total = items.reduce((s, r) => s + r.value, 0)

  return (
    <Card className="glass-card border-none shadow-sm h-full">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <CardTitle>Sales by Category</CardTitle>
            <CardDescription>Share of revenue · {periodLabel}</CardDescription>
          </div>
          {items.length > 0 && (
            <div className="text-right">
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                {items.length} {items.length === 1 ? "category" : "categories"}
              </div>
              <div className="text-base font-semibold">{formatPeso(total)}</div>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No sales in this period.</p>
        ) : (
          <RankedBarList items={items} maxRows={6} showShare />
        )}
      </CardContent>
    </Card>
  )
}
