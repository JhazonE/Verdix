/** Writes the BIR narrative documents to docs/bir-accreditation, as Word and PDF. */
import path from 'node:path';
import { buildManual } from './build-docx';
import { buildManualPdf } from './build-pdf';
import { BACKUP_AND_RECOVERY, SYSTEM_DESCRIPTION } from './bir-content';

const OUT = path.join(__dirname, '..', '..', 'docs', 'bir-accreditation');

async function main() {
  for (const [name, book] of [
    ['VendixPOS-System-Description', SYSTEM_DESCRIPTION],
    ['VendixPOS-Backup-and-Disaster-Recovery-Plan', BACKUP_AND_RECOVERY],
  ] as const) {
    await buildManual(path.join(OUT, `${name}.docx`), book);
    await buildManualPdf(path.join(OUT, `${name}.pdf`), book);
    console.log(`bir: wrote ${name}.docx and .pdf`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
