import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { type BusinessProfile, type Product, type PurchaseOrder } from '@/lib/types';
import { PoDocument } from './view-purchase-order/po-document';

// The PO is laid out at this fixed width (wide enough for all eight item
// columns), then zoomed down to fit the A4 printable width: 190mm ≈ 718 CSS px.
// Printing at the paper's raw width instead would squeeze the table columns
// and stop it looking like the preview.
const PAPER_WIDTH_PX = 1000;
const PRINT_ZOOM = 0.71;

const PAGE_CSS = `
  @page { size: A4 portrait; margin: 10mm; }
  html, body { margin: 0; padding: 0; background: #fff; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  #po-print { width: ${PAPER_WIDTH_PX}px; margin: 0 auto; }
  @media print { #po-print { zoom: ${PRINT_ZOOM}; margin: 0; } }
`;

// Prints the purchase order by rendering the SAME component the View dialog
// previews (PoDocument), styled by a copy of this page's stylesheets, so the
// printout and the preview cannot diverge. This replaced a hand-built HTML
// string that had its own, different layout.
export function printPurchaseOrder(
  order: PurchaseOrder,
  profile: BusinessProfile | null | undefined,
  products: Product[],
) {
  const printWindow = window.open('', '_blank', 'width=1100,height=800');
  if (!printWindow) {
    alert('Please allow popups to print.');
    return;
  }

  const doc = printWindow.document;
  doc.open();
  doc.write('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"></head><body></body></html>');
  doc.close();
  doc.title = `Purchase Order #${order.referenceNumber || order.id.substring(0, 8).toUpperCase()}`;

  // Copy the app's styles (Tailwind + theme variables) into the print window,
  // and wait for linked sheets to load before printing.
  const styleLoads: Promise<void>[] = [];
  document.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
    if (node.tagName === 'LINK') {
      const href = (node as HTMLLinkElement).href;
      if (!href) return;
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      styleLoads.push(
        new Promise<void>((resolve) => {
          link.onload = () => resolve();
          link.onerror = () => resolve();
          setTimeout(resolve, 5000);
        }),
      );
      doc.head.appendChild(link);
    } else {
      const style = doc.createElement('style');
      style.textContent = node.textContent;
      doc.head.appendChild(style);
    }
  });
  const pageStyle = doc.createElement('style');
  pageStyle.textContent = PAGE_CSS;
  doc.head.appendChild(pageStyle);

  // Same font as the app; deliberately NOT the `dark` class — paper is light.
  doc.body.className = document.body.className;

  // globals.css (copied above) hides EVERYTHING when printing except
  // `.printable-area` — without this wrapper the printout comes out blank.
  // It's a wrapper rather than the container itself because that rule also
  // forces `width: 100%`, which would undo the fixed paper width.
  const printableArea = doc.createElement('div');
  printableArea.className = 'printable-area';
  doc.body.appendChild(printableArea);

  const container = doc.createElement('div');
  container.id = 'po-print';
  // Same paper classes as the dialog's preview sheet, minus its scrolling.
  container.className = 'p-8 space-y-8 bg-white text-slate-900 text-sm';
  printableArea.appendChild(container);

  const root = createRoot(container);
  flushSync(() => {
    root.render(<PoDocument order={order} profile={profile} products={products} />);
  });

  Promise.all(styleLoads)
    .then(() => doc.fonts?.ready)
    .catch(() => undefined)
    .then(() => {
      // Tear down only once the print dialog is done. print() does not block in
      // every browser, and unmounting straight after it blanks the page while
      // the dialog is still rendering its preview.
      printWindow.addEventListener('afterprint', () => {
        root.unmount();
        printWindow.close();
      });
      printWindow.focus();
      printWindow.print();
    });
}
