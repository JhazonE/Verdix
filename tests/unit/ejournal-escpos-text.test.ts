import assert from 'node:assert/strict';
import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder';
import { escposToText } from '../../lib/ejournal/escpos-text';

// The e-journal's copy of a document is the printer's own byte stream turned
// back into text, so it cannot drift from the paper.

const enc: any = new ReceiptPrinterEncoder({ language: 'esc-pos', codepageMapping: 'epson', width: 32 });
const bytes = enc.initialize().codepage('cp437')
  .raw([0x1b, 0x70, 0x00, 0x19, 0xfa])          // drawer kick
  .raw([0x1b, 0x61, 0x31]).line('STORE ÑANDU').raw([0x1b, 0x61, 0x30])
  .newline()
  .bold(true).line('SI NO.: 000001').bold(false)
  .raw([0x1b, 0x24, 84, 0]).line('indented')     // absolute position: column 7
  .raw([0x1b, 0x61, 0x32]).line('right').raw([0x1b, 0x61, 0x30])
  .rule({ style: 'single' })
  .align('center').line('mid').align('left')
  .newline().newline().cut().encode();

assert.deepEqual(escposToText(bytes, 32).split('\n'), [
  '          STORE ÑANDU',
  '',
  'SI NO.: 000001',
  '       indented',
  '                           right',
  '─'.repeat(32),
  '              mid',
]);

console.log('✓ ESC/POS bytes decode to the printed text');
