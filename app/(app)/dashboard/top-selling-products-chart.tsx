"use client"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { RankedBarList, type RankedItem } from "./chart-utils"

/**
 * Top products by revenue, as a ranked list. It used to be a bar chart with the
 * product name printed in white INSIDE each bar, so a short bar or a long name
 * clipped the name and the amount had no centavos.
 */
export function TopSellingProductsChart({ data, periodLabel = "all time" }: { data?: any[]; periodLabel?: string }) {
  const items: RankedItem[] = (data || []).map((item) => ({
    name: item.name,
    value: Number(item.sales ?? item.totalRevenue ?? 0),
  }))

  return (
    <Card className="glass-card border-none shadow-sm h-full">
      <CardHeader>
        <CardTitle>Top Selling Products</CardTitle>
        <CardDescription>Top 5 by revenue · {periodLabel}</CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No sales in this period.</p>
        ) : (
          <RankedBarList items={items} maxRows={5} />
        )}
      </CardContent>
    </Card>
  )
}
