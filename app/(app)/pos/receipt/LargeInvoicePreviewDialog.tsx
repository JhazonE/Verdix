'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useReactToPrint } from 'react-to-print';
import { AlertTriangle, CheckCircle2, FileText, Loader2, Printer, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { largeInvoiceLayout, largeInvoicePreviewGeometry } from '@/lib/large-invoice-options';
import {
    ESCP_CONDENSED_CPI,
    ESCP_CPI,
    ESCP_LPI,
    LARGE_INVOICE_PRINTER_KEY,
    encodeLargeInvoiceEscp,
    escpBase64,
    largeInvoiceText,
} from '@/lib/large-invoice-escp';
import { useToast } from '@/hooks/use-toast';
import { LargeInvoiceView } from './LargeInvoiceView';
import type { ReceiptViewProps } from './receipt-types';

interface LargeInvoicePreviewDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    saleDetails: ReceiptViewProps['saleDetails'] | null;
    settings: ReceiptViewProps['settings'];
    /** Runs after the print job is handed to the browser (e.g. finish checkout). */
    onPrinted?: () => void | Promise<void>;
}

const PX_PER_IN = 96; // the CSS reference resolution

/** How long a job may sit in the queue before the cashier is told to check the printer. */
const SLOW_JOB_MS = 15000;
const POLL_MS = 700;

// Where the current print stands, shown beside the buttons so the cashier can
// tell whether the invoice really came out.
type PrintState =
    | { kind: 'idle' }
    | { kind: 'sending' }
    | { kind: 'waiting'; jobId: number; printer: string; message: string; warn: boolean }
    | { kind: 'done' }
    | { kind: 'failed'; message: string };

// A pinfeed tractor strip: 0.5in wide, 5/32in holes every 0.5in centred 0.25in
// from the paper's edge, and the strip's tear line on its inner side.
const tractorStrip = (side: 'left' | 'right'): CSSProperties => ({
    position: 'absolute',
    top: 0,
    bottom: 0,
    [side]: 0,
    width: '0.5in',
    backgroundImage: 'radial-gradient(circle at 0.25in 0.25in, #d4d4d8 0.075in, transparent 0.08in)',
    backgroundSize: '0.5in 0.5in',
    [side === 'left' ? 'borderRight' : 'borderLeft']: '1px dashed #d4d4d8',
});

// Shared by checkout (TenderDialog) and the Recent Sales reprint so the two
// can never drift apart in layout or page setup.
export function LargeInvoicePreviewDialog({
    open,
    onOpenChange,
    saleDetails,
    settings,
    onPrinted,
}: LargeInvoicePreviewDialogProps) {
    const [scale, setScale] = useState(1);
    const [invoiceHeightPx, setInvoiceHeightPx] = useState(0);
    const fitObserverRef = useRef<ResizeObserver | null>(null);
    const invoiceObserverRef = useRef<ResizeObserver | null>(null);
    const invoiceRef = useRef<HTMLDivElement | null>(null);
    const [printState, setPrintState] = useState<PrintState>({ kind: 'idle' });
    // Bumped to stop following a job: on close, on cancel, on a new print.
    const trackRef = useRef(0);
    const { toast } = useToast();
    const isBusy = printState.kind === 'sending' || printState.kind === 'waiting';
    useEffect(() => () => { trackRef.current++; }, []); // stop polling on unmount

    // This terminal's dot-matrix printer (POS Terminal Settings). When one is
    // set, and the desktop app can reach the spooler, the invoice goes to it as
    // ESC/P text: the printer places every character itself, so the Windows
    // driver can no longer shift the page or cut the Amount column off.
    const [directPrinter, setDirectPrinter] = useState<string | null>(null);
    useEffect(() => {
        // Each opening starts clean; closing stops following any job (it stays
        // in the Windows queue and still prints).
        trackRef.current++;
        setPrintState({ kind: 'idle' });
        if (!open) return;
        const name = localStorage.getItem(LARGE_INVOICE_PRINTER_KEY)?.trim();
        setDirectPrinter(name && window.electronAPI?.printRawTo ? name : null);
    }, [open]);
    const textDoc = useMemo(
        () => (directPrinter && saleDetails ? largeInvoiceText(saleDetails, settings) : null),
        [directPrinter, saleDetails, settings],
    );

    // The paper chosen in POS Setup > General (9.5in x 5.5in continuous pinfeed
    // or Letter) and the margins that place the invoice on it.
    const layout = largeInvoiceLayout(settings);
    const { widthIn, pageWidthIn, pageHeightIn, marginTopIn } = layout;
    const geometry = largeInvoicePreviewGeometry(layout, invoiceHeightPx / PX_PER_IN);
    const { pageBodyHeightIn, invoiceLeftIn, visibleWidthIn } = geometry;
    // Text cannot run past the head: its lines are built to fit it.
    const clippedIn = textDoc ? 0 : geometry.clippedIn;
    const pages = textDoc
        ? Math.max(1, Math.ceil(textDoc.lines.length / textDoc.linesPerPage))
        : geometry.pages;

    const printInvoice = useReactToPrint({
        contentRef: invoiceRef,
        documentTitle: `Invoice-${new Date().getTime()}`,
        // The browser's own print dialog is open until these fire; whether the
        // page then printed is not something the browser reports.
        onAfterPrint: () => setPrintState({ kind: 'idle' }),
        onPrintError: () => setPrintState({ kind: 'failed', message: 'The print dialog could not be opened.' }),
        pageStyle: `
            ${layout.pageRule}
            @media print {
                body { -webkit-print-color-adjust: exact; margin: 0; padding: 0; }
                /* globals.css forces .printable-area to width:100% for the
                   back-office reports; that would stretch this sheet across the
                   whole page (and on continuous stock, into the tractor strips),
                   so it is pinned back to the width the invoice is laid out for. */
                .printable-area {
                    box-shadow: none !important;
                    margin: 0 !important;
                    width: ${widthIn}in !important;
                    /* The preview scales the paper to fit the dialog; that must
                       never follow it onto the paper. */
                    transform: none !important;
                    zoom: 1 !important;
                }
            }
        `
    });

    // The paper is drawn at its real size, so it has to be fitted to whatever width
    // the dialog ends up with: shrink it on a narrow screen rather than scroll
    // sideways, and enlarge it on a wide one so the sheet is actually readable.
    //
    // This is a callback ref, not a useEffect: the dialog mounts its content only
    // after it opens, so an effect keyed on the open flag runs while the node is
    // still null and never gets a second chance to measure.
    const fitRef = useCallback((el: HTMLDivElement | null) => {
        fitObserverRef.current?.disconnect();
        if (!el) return;

        const PAPER_WIDTH_PX = pageWidthIn * PX_PER_IN;
        const MAX_SCALE = 2; // past this the text is larger than it prints

        const fit = () => {
            // clientWidth includes the horizontal padding the paper cannot use.
            // Only width is fitted: constraining on height as well shrank the sheet
            // to fill a dialog that is deliberately not full height.
            const style = getComputedStyle(el);
            const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
            const available = el.clientWidth - padX;
            if (available <= 0) return;
            setScale(Math.min(MAX_SCALE, available / PAPER_WIDTH_PX));
        };

        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(el);
        fitObserverRef.current = observer;
    }, [pageWidthIn]);

    // The invoice node that is printed: handed to react-to-print, and measured
    // for its unscaled height, which grows with the line-item count and decides
    // how many pages the preview draws.
    const setInvoiceNode = useCallback((el: HTMLDivElement | null) => {
        invoiceObserverRef.current?.disconnect();
        invoiceRef.current = el;
        if (!el) {
            setInvoiceHeightPx(0);
            return;
        }

        const measure = () => setInvoiceHeightPx(el.offsetHeight);

        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        invoiceObserverRef.current = observer;
    }, []);

    // Follows a spooled job until it leaves the Windows queue, which is when
    // the printer has the whole invoice. Only then does checkout move on
    // (onPrinted); a printer that is off or out of paper keeps the dialog
    // open and says so, and the job prints by itself once the printer is ready.
    const trackJob = async (printer: string, jobId: number) => {
        const token = ++trackRef.current;
        const started = Date.now();
        while (trackRef.current === token) {
            let status: { state: string; message?: string } | undefined;
            try {
                status = await window.electronAPI!.printJobStatus(printer, jobId);
            } catch {
                status = undefined;
            }
            if (trackRef.current !== token) return;
            if (status?.state === 'done') {
                setPrintState({ kind: 'done' });
                toast({ title: 'Invoice printed', description: `${printer} has printed the invoice.` });
                await onPrinted?.();
                return;
            }
            if (status?.state === 'cancelled') {
                setPrintState({ kind: 'failed', message: status.message || 'The print job was cancelled.' });
                return;
            }
            const slow = Date.now() - started > SLOW_JOB_MS;
            const message = status?.state === 'error' && status.message
                ? status.message
                : slow
                    ? 'Still waiting in the print queue. Check that the printer is on, online and loaded with paper.'
                    : status?.state === 'printing' ? 'Printing…' : 'Waiting for the printer…';
            setPrintState({ kind: 'waiting', jobId, printer, message, warn: status?.state === 'error' || slow });
            await new Promise(resolve => setTimeout(resolve, POLL_MS));
        }
    };

    const handlePrint = async () => {
        if (textDoc && directPrinter) {
            trackRef.current++;
            setPrintState({ kind: 'sending' });
            try {
                const result = await window.electronAPI!.printRawTo(
                    directPrinter,
                    escpBase64(encodeLargeInvoiceEscp(textDoc)),
                    `Invoice-${Date.now()}`,
                );
                if (!result?.success) {
                    // Stay open so the cashier can fix the printer and retry.
                    setPrintState({ kind: 'failed', message: result?.error || `Could not send the invoice to ${directPrinter}.` });
                    return;
                }
                if (typeof result.jobId === 'number' && window.electronAPI?.printJobStatus) {
                    await trackJob(directPrinter, result.jobId);
                    return;
                }
                // An older desktop app that cannot report the job: sent is all we know.
                setPrintState({ kind: 'done' });
            } catch (error) {
                setPrintState({ kind: 'failed', message: String(error) });
                return;
            }
            await onPrinted?.();
            return;
        }
        setPrintState({ kind: 'sending' });
        printInvoice();
        await onPrinted?.();
    };

    // Takes the job out of the queue, so printing again cannot give two copies.
    const handleCancelPrint = async () => {
        if (printState.kind !== 'waiting') return;
        const { printer, jobId } = printState;
        trackRef.current++;
        const result = await window.electronAPI?.cancelPrintJob?.(printer, jobId);
        setPrintState(result?.success
            ? { kind: 'failed', message: 'Print cancelled. Nothing more will print from this job.' }
            : { kind: 'failed', message: 'Could not cancel the job. Check the Windows print queue before printing again, or it may print twice.' });
    };

    const paperHeightIn = pages * pageHeightIn;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* sm:max-w-[...] is required, not max-w-[...]: the base DialogContent
                sets sm:max-w-lg, which outranks an unprefixed class and would pin
                this preview to 512px. */}
            <DialogContent className="w-[96vw] sm:max-w-[1600px] max-h-[90vh] overflow-hidden flex flex-col p-0 gap-0">
                <DialogHeader className="px-6 py-4 border-b text-left space-y-0.5">
                    <DialogTitle className="text-lg font-bold flex items-center gap-2">
                        <FileText className="h-5 w-5 text-primary" />
                        Large Invoice Preview
                    </DialogTitle>
                    <DialogDescription>
                        Shown on the paper as it prints. Paper: {layout.label} · {pages} {pages === 1 ? 'page' : 'pages'}
                        {textDoc && <> · Sent as text to <span className="font-medium">{directPrinter}</span></>}
                    </DialogDescription>
                    {clippedIn > 0 && (
                        <p className="flex items-center gap-1.5 text-sm font-medium text-destructive">
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            The right {clippedIn}in of the invoice is past what the printer can reach and will not print.
                            Lower the Left margin in POS Setup &gt; General.
                        </p>
                    )}
                </DialogHeader>
                {/* Scaling is visual only — react-to-print reads the original node
                    through its ref, so the printed sheet is unaffected. The outer div
                    is sized to the scaled paper so it centres and leaves no dead
                    space under it. */}
                <div ref={fitRef} className="flex-1 overflow-y-auto overflow-x-hidden bg-muted/40 px-6 py-6">
                    <div
                        className="mx-auto"
                        style={{
                            width: pageWidthIn * PX_PER_IN * scale,
                            height: paperHeightIn * PX_PER_IN * scale,
                        }}
                    >
                        <div
                            className="relative bg-white shadow-md origin-top-left overflow-hidden"
                            style={{
                                width: `${pageWidthIn}in`,
                                height: `${paperHeightIn}in`,
                                transform: `scale(${scale})`,
                            }}
                        >
                            {/* One window per page, each showing the slice of the
                                invoice that page carries, inside its top and bottom
                                margins and cut at the printer's reach. Only page 1
                                holds the node that is printed; later pages are
                                copies, there for the picture only. */}
                            {/* Text mode: the exact lines the printer gets, at its
                                pitch (12 cpi, 1/6in lines) from where its head starts. */}
                            {textDoc && (
                                <div
                                    style={{
                                        position: 'absolute',
                                        left: `${layout.printerOriginIn + textDoc.leftCols / ESCP_CPI}in`,
                                        top: 0,
                                        fontFamily: '"Courier New", Courier, monospace',
                                        // Courier advances 0.6em, so this font size gives exactly 1/12in per character.
                                        fontSize: `${PX_PER_IN / ESCP_CPI / 0.6}px`,
                                        lineHeight: `${PX_PER_IN / ESCP_LPI}px`,
                                        whiteSpace: 'pre',
                                        color: '#000',
                                    }}
                                >
                                    {textDoc.lines.map((line, i) => (
                                        <div
                                            key={i}
                                            style={{
                                                height: `${PX_PER_IN / ESCP_LPI}px`,
                                                ...(line.condensed ? { fontSize: `${PX_PER_IN / ESCP_CONDENSED_CPI / 0.6}px` } : {}),
                                            }}
                                        >
                                            {line.runs.map((run, j) => (run.bold ? <b key={j}>{run.text}</b> : <span key={j}>{run.text}</span>))}
                                        </div>
                                    ))}
                                </div>
                            )}

                            {!textDoc && saleDetails && Array.from({ length: pages }, (_, page) => (
                                <div
                                    key={page}
                                    aria-hidden={page > 0 || undefined}
                                    style={{
                                        position: 'absolute',
                                        left: `${invoiceLeftIn}in`,
                                        top: `${page * pageHeightIn + marginTopIn}in`,
                                        width: `${visibleWidthIn}in`,
                                        height: `${pageBodyHeightIn}in`,
                                        overflow: 'hidden',
                                    }}
                                >
                                    <div style={{ width: `${widthIn}in`, marginTop: `-${page * pageBodyHeightIn}in` }}>
                                        <LargeInvoiceView
                                            ref={page === 0 ? setInvoiceNode : undefined}
                                            saleDetails={saleDetails}
                                            settings={settings}
                                        />
                                    </div>
                                </div>
                            ))}

                            {/* Drawn after the invoice so they sit on top of it: the
                                printer starts inside the left strip, and a hole is a
                                hole whatever the invoice's white background says. The
                                text itself starts past the strip, so nothing readable
                                is covered. */}
                            {layout.tractorStrips && (
                                <>
                                    <div style={tractorStrip('left')} />
                                    <div style={tractorStrip('right')} />
                                </>
                            )}

                            {/* Where one form ends and the next begins. */}
                            {Array.from({ length: pages - 1 }, (_, i) => (
                                <div
                                    key={`break-${i}`}
                                    className="absolute inset-x-0 border-t border-dashed border-zinc-400"
                                    style={{ top: `${(i + 1) * pageHeightIn}in` }}
                                />
                            ))}

                            {/* The strip the printer cannot reach, when the invoice
                                runs into it. */}
                            {clippedIn > 0 && (
                                <div
                                    className="absolute inset-y-0 border-l border-dashed border-red-500"
                                    style={{
                                        left: `${invoiceLeftIn + visibleWidthIn}in`,
                                        width: `${clippedIn}in`,
                                        background: 'repeating-linear-gradient(45deg, rgba(239,68,68,0.12) 0 6px, transparent 6px 12px)',
                                    }}
                                />
                            )}
                        </div>
                    </div>
                </div>
                <div className="p-4 border-t bg-background flex items-center justify-end gap-3">
                    {/* What happened to the print, in words the cashier can act on. */}
                    <div className="mr-auto flex min-w-0 items-center gap-2 text-sm" role="status" aria-live="polite">
                        {printState.kind === 'sending' && (
                            <>
                                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                                <span>{textDoc ? `Sending to ${directPrinter}…` : 'Opening the print dialog…'}</span>
                            </>
                        )}
                        {printState.kind === 'waiting' && (
                            <>
                                {printState.warn
                                    ? <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                                    : <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />}
                                <span className={printState.warn ? 'font-medium text-amber-700' : undefined}>{printState.message}</span>
                            </>
                        )}
                        {printState.kind === 'done' && (
                            <>
                                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                                <span className="font-medium text-emerald-700">Printed.</span>
                            </>
                        )}
                        {printState.kind === 'failed' && (
                            <>
                                <XCircle className="h-4 w-4 shrink-0 text-destructive" />
                                <span className="font-medium text-destructive">{printState.message}</span>
                            </>
                        )}
                    </div>
                    {printState.kind === 'waiting' && (
                        <Button variant="outline" size="lg" onClick={handleCancelPrint} className="text-destructive">
                            Cancel Print
                        </Button>
                    )}
                    <Button variant="outline" size="lg" onClick={() => onOpenChange(false)}>
                        Close
                    </Button>
                    <Button size="lg" onClick={handlePrint} disabled={!saleDetails || isBusy}>
                        {isBusy
                            ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            : <Printer className="mr-2 h-4 w-4" />}
                        {isBusy ? 'Printing…' : printState.kind === 'done' || printState.kind === 'failed' ? 'Print Again' : 'Print'}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
