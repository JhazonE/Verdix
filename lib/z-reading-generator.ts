
import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder';
import { format, addYears } from 'date-fns';
import { ZReadingData } from './types';
import { supplierFooterLines } from './supplier-footer';
import { accumulatedSales, periodStartLabel, totalVatAdjustment } from './z-reading-period';
import { hasOrRange } from './or-range';

// Characters per line: 58mm thermal paper = 32, 80mm = 48 (matches
// ReceiptGenerator.getLayout, so a terminal set to 80mm prints every slip
// at the same width).
const widthFor = (paperSize?: string) => (paperSize === '80mm' ? 48 : 32);

type BusinessSettings = {
    businessName?: string;
    address?: string;
    tin?: string;
    operatedBy?: string;
    minNumber?: string;
    serialNumber?: string;
    vatRegistration?: 'VAT' | 'NON_VAT';
    paperSize?: string;
    [key: string]: any;
};

export class ZReadingGenerator {
    private encoder: any;

    constructor() {
        this.encoder = new ReceiptPrinterEncoder({
            language: 'esc-pos',
            codepageMapping: 'epson',
            width: widthFor(),
        });
    }

    public generate(data: ZReadingData, settings?: BusinessSettings | null, isReprint?: boolean): Uint8Array {
        const W = widthFor(settings?.paperSize);
        this.encoder = new ReceiptPrinterEncoder({
            language: 'esc-pos',
            codepageMapping: 'epson',
            width: W,
        });
        const enc = this.encoder.initialize().codepage('cp437');

        const row = (left: string, right: string) => {
            const spaces = W - left.length - right.length;
            if (spaces <= 0) return (left + ' ' + right).substring(0, W);
            return left + ' '.repeat(spaces) + right;
        };

        const fmt = (n: number) =>
            n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        const dash = '-'.repeat(W);

        const bizName = settings?.businessName || "POS SYSTEM";
        const address = settings?.address || "Address";
        const tin = settings?.tin || "000-000-000-000";
        const operatedBy = settings?.operatedBy || "";
        const minNumber = data.terminalMin || settings?.minNumber || "1234567890";
        const serialNumber = data.terminalSerialNumber || settings?.serialNumber || "0987654321-11";
        const accreditationNo = data.terminalAccreditationNo || "";
        const permitNo = data.terminalPermitNo || "";

        // ── HEADER ──────────────────────────────────────────────────────────
        enc.raw([0x1b, 0x61, 0x31]); // Native Center
        enc.line(bizName);
        if (operatedBy) enc.line(`Operated by: ${operatedBy}`);
        enc.line(address);
        enc.line(`${settings?.vatRegistration === 'NON_VAT' ? 'NON-VAT REG TIN' : 'VAT REG TIN'}: ${tin}`);
        enc.line(`MIN: ${minNumber}`);
        enc.line(`S/N: ${serialNumber}`);
        if (accreditationNo) enc.line(`ACCR NO: ${accreditationNo}`);
        if (permitNo)        enc.line(`PTU NO: ${permitNo}`);
        if (data.terminalName) enc.line(`Terminal: ${data.terminalName}`);
        
        // ── TITLE ────────────────────────────────────────────────────────────
        enc.line('Z-READING REPORT');
        enc.raw([0x1b, 0x61, 0x30]); // Native Left

        // ── REPRINT WATERMARK ──────────────────────────────────────────────
        if (isReprint) {
            enc.align('center');
            enc.bold(true).line('*** REPRINT ***').bold(false);
            enc.line(`Reprinted: ${format(new Date(), 'PP p')}`);
            enc.align('left');
        }

        // ── DATE SECTION ─────────────────────────────────────────────────────
        const reportDate = data.reportDate ? new Date(data.reportDate) : new Date();

        enc.line(row('Report Date:', format(reportDate, 'MMMM d, yyyy')));
        enc.line(row('Report Time:', format(reportDate, 'h:mm a')));
        enc.line(row('Start:', periodStartLabel(data.intervalStartDate)));
        enc.line(row('End:',   format(reportDate, 'MM/dd/yy h:mm a')));

        // ── COUNTER SECTION ──────────────────────────────────────────────────
        enc.line(row('Beg. SI #:',        String(data.minSaleId || '000000')));
        enc.line(row('End. SI #:',        String(data.maxSaleId || '000000')));
        // OR lines only when the period holds Official Receipts filed before OR
        // issuance stopped; otherwise they would print a meaningless OR-000000.
        if (hasOrRange(data.minSaleOrId, data.maxSaleOrId)) {
            enc.line(row('Beg. OR #:',        String(data.minSaleOrId || 'OR-000000')));
            enc.line(row('End. OR #:',        String(data.maxSaleOrId || 'OR-000000')));
        }
        enc.line(row('Beg. VOID #:',      String(data.minVoidId || '000000')));
        enc.line(row('End. VOID #:',      String(data.maxVoidId || '000000')));
        if (hasOrRange(data.minVoidOrId, data.maxVoidOrId)) {
            enc.line(row('Beg. VOID OR #:',   String(data.minVoidOrId || 'OR-000000')));
            enc.line(row('End. VOID OR #:',   String(data.maxVoidOrId || 'OR-000000')));
        }
        enc.line(row('Beg. RETURN #:',    String(data.minReturnId || '000000')));
        enc.line(row('End. RETURN #:',    String(data.maxReturnId || '000000')));
        if (hasOrRange(data.minReturnOrId, data.maxReturnOrId)) {
            enc.line(row('Beg. RETURN OR #:', String(data.minReturnOrId || 'OR-000000')));
            enc.line(row('End. RETURN OR #:', String(data.maxReturnOrId || 'OR-000000')));
        }
        enc.line(row('Reset Counter No.', String(data.resetCounter || 0)));
        enc.line(row('Z Counter No. :',   String(data.zCounter || 0)));

        // ── SALES TOTALS ─────────────────────────────────────────────────────
        enc.line(dash);
        enc.line(row('Present Sales:',     fmt(accumulatedSales(data))));
        enc.line(row('Previous Sales:',    fmt(data.previousReading || 0)));
        enc.bold(true).line(row('Sales for the Day:', fmt(data.netSales || 0))).bold(false);

        // ── BREAKDOWN OF SALES ───────────────────────────────────────────────
        enc.line(dash);
        enc.align('center').bold(true).line('BREAKDOWN OF SALES').bold(false).align('left');
        enc.line(row('VATABLE SALES :',   fmt(data.vatSales  || 0)));
        enc.line(row('VAT AMOUNT:',       fmt(data.vatAmount || 0)));
        enc.line(row('VAT EXEMPT SALES:', fmt(data.vatExempt || 0)));
        enc.line(row('ZERO RATED SALES:', fmt(data.zeroRated || 0)));

        // ── GROSS → NET ──────────────────────────────────────────────────────
        enc.line(dash);
        enc.line(row('Gross Amount:',        fmt(data.grossSales    || 0)));
        enc.line(row('Less Discount:',       fmt(data.discounts     || 0)));
        enc.line(row('Less Return:',         fmt(data.returns       || 0)));
        enc.line(row('Less Void:',           fmt(data.voidAmount    || 0)));
        enc.line(row('Less VAT Adjustment:', fmt(data.vatAdjustment || 0)));
        enc.bold(true).line(row('Net Amount:', fmt(data.netSales || 0))).bold(false);

        // ── DISCOUNT SUMMARY ─────────────────────────────────────────────────
        enc.line(dash);
        enc.align('center').bold(true).line('DISCOUNT SUMMARY').bold(false).align('left');
        
        const ds = data.discountSummary || [];
        
        let scAmt = 0;
        let pwdAmt = 0;
        let naacAmt = 0;
        let soloAmt = 0;
        let otherAmt = 0;

        ds.forEach(d => {
            const type = d.type?.toLowerCase();
            if (type === 'senior') scAmt += d.amount;
            else if (type === 'pwd') pwdAmt += d.amount;
            else if (type === 'naac') naacAmt += d.amount;
            else if (type === 'solo_parent') soloAmt += d.amount;
            else otherAmt += d.amount;
        });

        enc.line(row('SC Disc. :', fmt(scAmt)));
        enc.line(row('PWD Disc. :', fmt(pwdAmt)));
        enc.line(row('NAAC Disc. :', fmt(naacAmt)));
        enc.line(row('Solo Parent Disc. :', fmt(soloAmt)));
        enc.line(row('Other Disc. :', fmt(otherAmt)));

        // ── BY CASHIER ───────────────────────────────────────────────────────
        const cashierBreakdown = data.cashierBreakdown || [];
        if (cashierBreakdown.length > 0) {
            enc.line(dash);
            enc.align('center').bold(true).line('BY CASHIER').bold(false).align('left');
            cashierBreakdown.forEach(c => {
                enc.line(row(c.cashierName, fmt(c.salesTotal)));
                enc.line(`  ${c.shiftCount} shift${c.shiftCount === 1 ? '' : 's'}, ${c.transactionCount} txn${c.transactionCount === 1 ? '' : 's'}`);
            });
        }

        // ── SALES ADJUSTMENT ─────────────────────────────────────────────────
        enc.line(dash);
        enc.align('center').bold(true).line('SALES ADJUSTMENT').bold(false).align('left');
        enc.line(row('VOID :',   fmt(data.salesAdjustment?.void.amount || 0)));
        enc.line(row('RETURN :', fmt(data.salesAdjustment?.return.amount || 0)));

        // ── VAT ADJUSTMENT ───────────────────────────────────────────────────
        enc.line(dash);
        enc.align('center').bold(true).line('VAT ADJUSTMENT').bold(false).align('left');
        enc.line(row('VAT ADJ. ON SC/PWD :',  fmt(data.vatAdjustment || 0)));
        enc.line(row('VAT ADJ. ON RETURN :',  fmt(data.vatOnReturns || 0)));
        enc.bold(true).line(row('Total VAT Adj. :', fmt(totalVatAdjustment(data)))).bold(false);


        // ── TRANSACTION SUMMARY ──────────────────────────────────────────────
        enc.line(dash);
        enc.align('center').bold(true).line('TRANSACTION SUMMARY').bold(false).align('left');
        (data.paymentMethods || []).forEach((method: any) => {
            enc.line(row(`${method.name.toUpperCase()}:`, fmt(method.amount || 0)));
        });
        enc.line(row('Opening Fund:',    fmt(data.startingCash || 0)));
        // Both halves of cash_transfers. A deposit raises the expected cash the
        // cashiers are measured against just as a withdrawal lowers it, so
        // showing only the withdrawal left the summary's arithmetic unreadable.
        enc.line(row('Add Deposit:',     fmt(data.cashDeposit || 0)));
        enc.line(row('Less Withdrawal:', fmt(data.cashPickup || 0)));
        const totalPayments = (data.paymentMethods || [])
            .reduce((acc: number, m: any) => acc + (m.amount || 0), 0);
        enc.bold(true).line(row('Payments Received:', fmt(totalPayments))).bold(false);

        // ── SHORT/OVER ───────────────────────────────────────────────────────
        enc.line(dash);
        // shifts.cash_difference (counted cash minus expected), already summed
        // over this reading's window by the route. This was a hardcoded '0.00'
        // while the route had been supplying `variance` all along, so a real
        // cash discrepancy never reached the filed report.
        enc.line(row('SHORT/OVER:', fmt(data.variance || 0)));
        enc.line(dash);

        // ── FOOTER ───────────────────────────────────────────────────────────
        enc.newline();
        enc.align('center');
        if (permitNo) {
            enc.line('This Receipt shall be valid for');
            enc.line('five (5) years from the date of');
            const validUntil = data.terminalPermitDateIssued
                ? format(addYears(new Date(data.terminalPermitDateIssued), 5), 'MM/dd/yyyy')
                : null;
            enc.line(validUntil ? `the permit to use (until ${validUntil}).` : 'the permit to use.');
        }
        const supplierLines = supplierFooterLines(settings, W);
        if (supplierLines.length) {
            enc.newline();
            supplierLines.forEach((line) => enc.line(line));
        }
        enc.newline();
        enc.bold(true).line('THIS IS NOT AN OFFICIAL RECEIPT').bold(false);

        enc.newline().newline().newline();
        enc.cut();

        return enc.encode();
    }
}
