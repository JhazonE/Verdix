'use client';

import { getAppName } from '@/lib/app-name';
import { forwardRef } from 'react';
import { format, isValid, parseISO } from 'date-fns';
import { formatQuantity } from '@/lib/utils';
import { formatSINumber } from '@/lib/si-number';
import { receiptLineQuantity } from '@/lib/receipt-uom';
import { largeInvoiceFlag, largeInvoiceLayout } from '@/lib/large-invoice-options';
import { slipCustomerName } from '@/lib/buyer';
import { SupplierFooter } from '@/components/supplier-footer';
import { useReceipt } from './use-receipt';
import type { ReceiptViewProps } from './receipt-types';

// Mirrors the "Print to template" layout from SalesInvoicePrintView.tsx
// (handlePrintTemplate) so the two invoice templates look identical —
// this one is just fed from POS sale data instead of a Sale order object.
export const LargeInvoiceView = forwardRef<HTMLDivElement, ReceiptViewProps>(({ saleDetails, settings }, ref) => {
    const { items, totalDue, change, paymentMethod, payments } = saleDetails;
    const { subTotal, totalDiscount, totalVatExemption, currentDate } = useReceipt({
        items,
        totalDue,
        saleDetails,
        settings,
    });

    const invoiceNumber = saleDetails.birOrNumber || formatSINumber(saleDetails.siNumber || saleDetails.orderNumber);
    // The amount actually due: shelf subtotal less any VAT removed on SC/PWD
    // lines and less discounts.
    const grandTotal = totalDue;
    const hasDeductions = totalVatExemption > 0 || totalDiscount > 0;

    // Counts in the unit each line was SOLD in, matching the Qty column: a case of
    // 12 counts as 1 thing to hand over, not 12. Fractional lines (0.5 kg) are
    // floored out of the count since they are weighed, not counted.
    const countedItems = items.reduce((acc, item) => {
        const qty = Number(item.quantity || 0);
        return acc + (Number.isInteger(qty) ? qty : 0);
    }, 0);

    // The page width less the margins set in POS Setup (8in by default).
    const invoiceWidthIn = largeInvoiceLayout(settings).widthIn;

    const showBusinessName = largeInvoiceFlag(settings?.largeInvoiceShowBusinessName);
    const showCountedItems = largeInvoiceFlag(settings?.largeInvoiceShowCountedItems);
    const showChange = largeInvoiceFlag(settings?.largeInvoiceShowChange);
    const showPayment = largeInvoiceFlag(settings?.largeInvoiceShowPayment);
    const showCashier = largeInvoiceFlag(settings?.largeInvoiceShowCashier);
    const showTerminal = largeInvoiceFlag(settings?.largeInvoiceShowTerminal);

    // Due Date is always printed. A Charge shows its real due date; a cash or
    // walk-in sale is settled on the spot, so it is due on the sale date itself
    // (the same day its mirror invoice is filed due).
    const isCharge = paymentMethod?.toUpperCase() === 'CHARGE'
        || !!payments?.some(p => p.method?.toUpperCase() === 'CHARGE');
    const chargeDueDate = isCharge && saleDetails.dueDate
        ? (typeof saleDetails.dueDate === 'string' ? parseISO(saleDetails.dueDate) : saleDetails.dueDate)
        : null;
    const dueDate = chargeDueDate && isValid(chargeDueDate) ? chargeDueDate : currentDate;
    const dueDateText = format(dueDate, 'MMM dd, yyyy');

    return (
        <div
            ref={ref}
            className="printable-area bg-white text-black"
            // No minHeight: the printed sheet must be only as tall as its content.
            // A real printer keeps an unprintable strip at the top and bottom of
            // the page, so a sheet padded out to near the form's full height spilled
            // its empty tail onto a second page, which a dot-matrix printer feeds as
            // a blank form. The preview dialog draws the full-sheet outline instead.
            // Top/bottom padding is small for the same reason: the printer already
            // leaves its own margin there.
            style={{ fontFamily: 'Arial, Helvetica, sans-serif', fontSize: '13px', padding: '3mm 8mm', width: `${invoiceWidthIn}in`, boxSizing: 'border-box' }}
        >
            <div className="text-center" style={{ marginBottom: '8px' }}>
                {showBusinessName && (
                    <div className="font-bold uppercase" style={{ fontSize: '13px' }}>{settings?.businessName || getAppName().toUpperCase()}</div>
                )}
                {settings?.address && <div style={{ fontSize: '13px' }}>{settings.address}</div>}
                {settings?.contactNumber && <div style={{ fontSize: '13px' }}>{settings.contactNumber}</div>}
                {/* Same marker the thermal receipt carries, so a copy printed later
                    can never pass for the original invoice. */}
                {saleDetails.isReprint && (
                    <div style={{ marginTop: '4px' }}>
                        <div className="font-bold" style={{ fontSize: '13px' }}>*** REPRINT ***</div>
                        <div style={{ fontSize: '13px' }}>Reprinted: {format(new Date(), 'MMM dd, yyyy h:mm a')}</div>
                    </div>
                )}
            </div>

            <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />

            {/* One header row: Reference #, Bill To, Date, Due Date and Cashier
                (optional) side by side — Date sits beside Due Date so the two
                dates read together, and the item table starts higher on the
                short continuous-form sheet. It never wraps: a long customer name
                is cut short with an ellipsis, since Bill To is the only field of
                unbounded length. */}
            <div className="flex" style={{ fontSize: '13px', marginTop: '8px', columnGap: '12px', justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                {([
                    ['Reference #', invoiceNumber],
                    ['Bill To', slipCustomerName(saleDetails.customer)],
                    ['Date', format(currentDate, 'MMM dd, yyyy')],
                    // Due Date takes the slot Cashier used to hold; Cashier is
                    // now optional and follows it when switched on.
                    ['Due Date', dueDateText],
                    ...(showCashier ? [['Cashier', saleDetails.cashierName || 'Admin']] : []),
                    ...(showTerminal && saleDetails.terminalName ? [['Terminal', saleDetails.terminalName]] : []),
                ] as [string, string][]).map(([label, value]) => (
                    <div
                        key={label}
                        style={label === 'Bill To'
                            ? { whiteSpace: 'nowrap', minWidth: 0, flexShrink: 1, overflow: 'hidden', textOverflow: 'ellipsis' }
                            : { whiteSpace: 'nowrap', flexShrink: 0 }}
                    >
                        <span>{label}: </span>
                        <span className="font-bold">{value}</span>
                    </div>
                ))}
            </div>

            <table className="w-full" style={{ borderCollapse: 'collapse', margin: '8px 0', fontSize: '13px' }}>
                <thead>
                    <tr>
                        <th style={{ padding: '3px 4px', borderTop: '1px solid #000', borderBottom: '1px solid #000', textTransform: 'uppercase', textAlign: 'left' }}>Description</th>
                        <th style={{ padding: '3px 4px', borderTop: '1px solid #000', borderBottom: '1px solid #000', textTransform: 'uppercase', textAlign: 'center', width: '0.9in' }}>Qty</th>
                        <th style={{ padding: '3px 4px', borderTop: '1px solid #000', borderBottom: '1px solid #000', textTransform: 'uppercase', textAlign: 'right', width: '1in' }}>Price</th>
                        <th style={{ padding: '3px 4px', borderTop: '1px solid #000', borderBottom: '1px solid #000', textTransform: 'uppercase', textAlign: 'right', width: '1.1in' }}>Amount</th>
                    </tr>
                </thead>
                <tbody>
                    {items.map((item, index) => {
                        const lineQty = receiptLineQuantity(item);
                        // A non-base unit keeps its equivalence beside the name
                        // ("1 cs"); the base unit needs none, since the Qty column
                        // now carries the abbreviation itself.
                        const soldAs = lineQty.soldAs
                            ? `${formatQuantity(lineQty.soldAs.qty)} ${lineQty.soldAs.uom}`
                            : '';
                        return (
                            <tr key={index}>
                                <td style={{ padding: '3px 4px' }}>{item.name}{soldAs ? ` (${soldAs})` : ''}</td>
                                <td style={{ padding: '3px 4px', textAlign: 'center' }}>{formatQuantity(lineQty.qty)}{lineQty.uom ? ` ${lineQty.uom}` : ''}</td>
                                <td style={{ padding: '3px 4px', textAlign: 'right' }}>{Number(item.price || 0).toFixed(2)}</td>
                                <td style={{ padding: '3px 4px', textAlign: 'right' }}>{(Number(item.price || 0) * Number(item.quantity || 0)).toFixed(2)}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>

            {/* Counted items sits opposite the totals, so the sheet can be checked
                against what was physically handed over without re-reading the table. */}
            <div className="flex" style={{ marginTop: '8px', alignItems: 'flex-start' }}>
                {showCountedItems && (
                    <div className="font-bold" style={{ fontSize: '13px', paddingTop: '4px' }}>
                        Counted Items: {countedItems}
                        {' '}({items.length} {items.length === 1 ? 'line' : 'lines'})
                    </div>
                )}

                <div style={{ width: '3.2in', marginLeft: 'auto' }}>
                    {/* Subtotal only when something is deducted; otherwise it would
                        just repeat Total. */}
                    {hasDeductions && (
                        <div style={{ fontSize: '13px', borderTop: '1px solid #000', paddingTop: '4px' }}>
                            <div className="flex justify-between"><span>Subtotal</span><span>{subTotal.toFixed(2)}</span></div>
                            {totalVatExemption > 0 && (
                                <div className="flex justify-between"><span>Less VAT</span><span>-{totalVatExemption.toFixed(2)}</span></div>
                            )}
                            {totalDiscount > 0 && (
                                <div className="flex justify-between"><span>Less Discount</span><span>-{totalDiscount.toFixed(2)}</span></div>
                            )}
                        </div>
                    )}
                    <div className="flex justify-between font-bold" style={{ fontSize: '13px', borderTop: '1px solid #000', paddingTop: '4px' }}>
                        <span>Total</span>
                        <span>{grandTotal.toFixed(2)}</span>
                    </div>

                    {!showPayment ? null : payments && payments.length > 0 ? (
                        payments.map((p, idx) => (
                            <div key={idx}>
                                <div className="flex justify-between" style={{ fontSize: '13px', padding: '1px 0' }}>
                                    <span>{p.method.toUpperCase() === 'CASH' ? 'Cash' : p.method}</span>
                                    <span>{Number(p.amount || 0).toFixed(2)}</span>
                                </div>
                                {p.reference && (
                                    <div className="flex justify-between" style={{ fontSize: '13px', padding: '1px 0' }}>
                                        <span>Ref No.</span>
                                        <span>{p.reference}</span>
                                    </div>
                                )}
                            </div>
                        ))
                    ) : (
                        <>
                            <div className="flex justify-between" style={{ fontSize: '13px', padding: '1px 0' }}>
                                <span>{paymentMethod?.toUpperCase() === 'CASH' ? 'Cash' : paymentMethod}</span>
                                <span>{Number(saleDetails.amountTendered ?? (totalDue + change)).toFixed(2)}</span>
                            </div>
                            {saleDetails.paymentReference && (
                                <div className="flex justify-between" style={{ fontSize: '13px', padding: '1px 0' }}>
                                    <span>Ref No.</span>
                                    <span>{saleDetails.paymentReference}</span>
                                </div>
                            )}
                        </>
                    )}

                    {showChange && change > 0 && (
                        <div className="flex justify-between font-bold" style={{ fontSize: '13px', padding: '1px 0' }}>
                            <span>Change</span>
                            <span>{Number(change).toFixed(2)}</span>
                        </div>
                    )}
                </div>
            </div>

            {/* The form is only 5.5in tall: every pixel of fixed space here is a
                line item that no longer fits, and anything past the form's foot
                makes the browser send a second page, which the dot-matrix
                printer feeds as a second blank form. 0.5in still leaves room to
                sign above the lines. */}
            <div className="flex justify-between" style={{ marginTop: '48px' }}>
                {['Prepared By', 'Checked By', 'Received By'].map(label => (
                    <div key={label} style={{ width: '31%', textAlign: 'center' }}>
                        <div style={{ borderTop: '1px solid #000', marginBottom: '3px' }}>&nbsp;</div>
                        <div style={{ fontSize: '13px', textTransform: 'uppercase' }}>{label}</div>
                    </div>
                ))}
            </div>
            <SupplierFooter settings={settings} inline />
        </div>
    );
});

LargeInvoiceView.displayName = 'LargeInvoiceView';
