/**
 * The two narrative documents of a BIR accreditation application
 * (RMO 24-2023 Annex B items 9 and 14), as content data for the manual
 * builders. Every statement about the software was checked against the code;
 * blanks marked "________" are for the applicant to fill in.
 *
 * Build with `npm run bir:docs`.
 */
import { version } from '../../package.json';
import type { ManualDocument } from './content';

export const SYSTEM_DESCRIPTION: ManualDocument = {
  title: 'Vendix POS — System Description',
  subtitle: 'Narrative system description and design/structure (RMO 24-2023, Annex B, item 9)',
  chapterWord: 'Part',
  chapters: [
    {
      number: 1,
      title: 'Identification',
      intro: 'This document describes the Sales Machine Software applied for accreditation: what it does, how it is built, and how it produces and protects the records required for tax purposes.',
      sections: [
        {
          heading: 'Software and applicant',
          blocks: [
            {
              kind: 'table',
              headers: ['Item', 'Detail'],
              rows: [
                ['Software name', 'Vendix POS'],
                ['Version number', version],
                ['Type of application', 'Point-of-Sale (POS) software for retail stores'],
                ['Applicant / developer', '________'],
                ['TIN (with branch code)', '________'],
                ['RDO', '________'],
                ['Contact person and number', '________'],
              ],
            },
            { kind: 'para', text: 'The software name and version number are displayed on the splash screen, the back-office log-in screen, the cashier log-in screen, the back-office home screen and the POS selling screen.' },
          ],
        },
        {
          heading: 'Purpose and scope',
          blocks: [
            { kind: 'para', text: 'Vendix POS records retail sales at one or more cashier terminals, issues sales invoices and the documents that adjust them, produces X-Readings and Z-Readings, and keeps the supporting records: products and stock, customers and their accounts, reports, users and an audit trail.' },
          ],
        },
      ],
    },
    {
      number: 2,
      title: 'Design and Structure',
      intro: 'Vendix POS is a desktop application for Microsoft Windows. It consists of a screen application, a local application server and a database.',
      sections: [
        {
          heading: 'Components',
          blocks: [
            {
              kind: 'table',
              headers: ['Component', 'Technology', 'Function'],
              rows: [
                ['Desktop shell', 'Electron', 'Shows the splash screen and application window; connects to receipt printers and the cash drawer.'],
                ['Application server', 'Node.js with Next.js, port 47821', 'Serves the screens and performs every business operation.'],
                ['Database', 'MySQL 8.0 (Windows service "VerdixMySQL", port 3306)', 'Stores all master data, transactions, readings and logs.'],
                ['Receipt printing', 'ESC/POS through the Windows print spooler, 58 mm or 80 mm paper', 'Prints invoices, slips and readings.'],
                ['Licensing', 'Signed licence bound to the computer', 'Each installation must be activated before use.'],
              ],
            },
            { kind: 'para', text: 'Flow of a transaction: the cashier screen sends the sale to the application server; the server assigns the invoice number, updates stock and customer balances and files the sale in one database transaction; the stored sale is then printed. If any step fails, nothing is filed and no invoice number is consumed.' },
          ],
        },
        {
          heading: 'Deployment',
          blocks: [
            { kind: 'para', text: 'Single computer: the desktop shell, application server and database run on the same computer. Several terminals: one computer holds the database and the other terminals connect to it over the store network, so that all terminals share one set of records and one invoice number series.' },
            { kind: 'para', text: 'A locally installed store does not need the public internet to sell. The "Online / Offline" indicator on the log-in screens, home screen and POS screen shows whether the screen can reach the application server and the server can reach its database.' },
          ],
        },
        {
          heading: 'Modules',
          blocks: [
            {
              kind: 'table',
              headers: ['Module', 'Contents'],
              rows: [
                ['Point of Sale', 'Cashier log-in, shifts, selling, discounts, payment, suspended sales, recent sales, post void, merchandise credit and exchange, cash transfer, X-Reading, Z-Reading, training mode'],
                ['Sales (back office)', 'Sales transactions and details, sales by product and by date, sales orders and invoices, merchandise credits, voids, X-, Z- and overall readings, analysis'],
                ['Products and inventory', 'Products with selling units and price levels, stock levels, adjustments, stock counts, repackaging, stock movement history'],
                ['Customers', 'Customer list, payments, balances, loyalty points and membership'],
                ['Approvals', 'Multi-level approval of stock counts, transfers and adjustments'],
                ['Reports', 'Sales, tax, inventory and BIR summary reports, with export'],
                ['Administration', 'Store and POS setup, terminals, tax rates, users and user types, activity logs, back-up and restore, data management'],
              ],
            },
          ],
        },
        {
          heading: 'Data structure',
          blocks: [
            {
              kind: 'table',
              headers: ['Record group', 'Principal tables'],
              rows: [
                ['Sales', 'sales_transactions, sale_items, pos_transactions, sales_invoices, sales_invoice_items'],
                ['Terminals, shifts and readings', 'pos_terminals, shifts, x_readings, z_readings, cash_transfers'],
                ['Number series', 'transaction_references (sales invoice and merchandise credit counters)'],
                ['Products and stock', 'products, product_selling_units, inventory_batches, stock_movements, stock_adjustments'],
                ['Customers', 'customers, customer_payments, customer_loyalty'],
                ['Users and control', 'users, user_types, user_permissions, user_activity_logs, pos_settings'],
              ],
            },
          ],
        },
      ],
    },
    {
      number: 3,
      title: 'Transactions and Documents',
      intro: 'This part describes the documents the software issues and the rules that apply to them.',
      sections: [
        {
          heading: 'Numbering',
          blocks: [
            { kind: 'para', text: 'Sales invoice (SI) numbers are six-digit sequential numbers taken from one counter in the database inside the transaction that files the sale. Merchandise credits take their own MC series. Each terminal keeps its own Z-Reading counter and Reset Counter.' },
            { kind: 'para', text: 'Transactions made in Training Mode are flagged as training, receive no sales invoice number and are excluded from official totals.' },
          ],
        },
        {
          heading: 'Sales invoice contents',
          blocks: [
            { kind: 'para', text: 'The printed invoice shows the seller\'s registered name, address and TIN (VAT or non-VAT registered as set up), the issuing terminal\'s MIN, serial number, accreditation number and Permit to Use number, the SI number, date and time, the customer name (or "Walk-in Customer"), cashier, items, quantities, prices, discounts, the VAT breakdown (VATable, VAT-exempt, zero-rated and VAT amount), the payment, the buyer rows (Sold To, Address, TIN, Business Style, filled in when known and left blank for writing otherwise), and the software supplier\'s accreditation details. The optional large-format invoice shows the customer as "Bill To" and does not carry the buyer rows.' },
            { kind: 'para', text: 'A reprint is marked REPRINT with the time of reprinting.' },
          ],
        },
        {
          heading: 'Other charges',
          blocks: [
            { kind: 'para', text: 'The POS selling screen does not add packaging, delivery, service or other charges: the amount of a sale is the total of its item lines, less discounts. A back-office sales invoice may bill a delivery cost; it is saved as a separate "Shipping Fee" line of the invoice and is not VAT-able.' },
          ],
        },
        {
          heading: 'Statutory discounts',
          blocks: [
            { kind: 'para', text: 'For Senior Citizen, Persons with Disability and Solo Parent discounts on a VAT-able item, the VAT is first removed from the selling price and the discount rate is applied to the VAT-exclusive amount. Example at 20%: a 112.00 item becomes 100.00 without VAT, less 20.00 discount, for 80.00 payable. The VAT removed and the discount are recorded and reported separately.' },
            { kind: 'para', text: 'National Athletes and Coaches discount: the discount is applied and reported; its VAT treatment is ________ (to be confirmed by the applicant).' },
          ],
        },
        {
          heading: 'Adjustment documents',
          blocks: [
            {
              kind: 'table',
              headers: ['Adjustment', 'Document', 'What it records'],
              rows: [
                ['Post void', 'Void slip', 'Refers to the SI number being voided. The original sale is kept and marked voided; it is not deleted.'],
                ['Return', 'Merchandise credit slip', 'MC number, items returned, and the SI number being adjusted.'],
                ['Exchange', 'Exchange slip', 'MC number, the new SI number if one is issued, and the original SI number as reference.'],
              ],
            },
            { kind: 'para', text: 'Each slip carries the seller\'s details and the issuing terminal\'s MIN, serial number, accreditation number and Permit to Use number.' },
          ],
        },
        {
          heading: 'X-Reading and Z-Reading',
          blocks: [
            { kind: 'para', text: 'The X-Reading reports a cashier\'s shift without closing the day. The Z-Reading closes a terminal\'s business day and reports gross and net sales, VAT breakdown, discounts, returns and voids with their document number ranges, payments and cash count, the Z counter, the Reset Counter, and the previous, present and accumulated sales totals.' },
            { kind: 'para', text: 'The Reset Counter increases when a terminal\'s accumulated total is reset by a data reset.' },
          ],
        },
        {
          heading: 'Electronic journal',
          blocks: [
            { kind: 'para', text: 'The e-journal is a set of plain text (.txt) files for each date: sales invoices, voided transactions, merchandise credits, X-Readings and Z-Readings. Each document in the files is produced by the same routine that prints it, so the text is a copy of the printout.' },
            { kind: 'para', text: 'The files for a day are rewritten automatically after a void, return, exchange, X-Reading or Z-Reading, and can be written at any time from Settings → POS Setup → BIR → "Save E-Journal". They are written to the "E-Journal Folder" chosen on the same screen with Browse (for example an external drive or a network folder), in one folder per date; when none is chosen, an installed computer keeps them in C:\\ProgramData\\Verdix\\EJournals.' },
          ],
        },
      ],
    },
    {
      number: 4,
      title: 'Security and Control',
      intro: 'Controls over who can use the system and what is recorded about their actions.',
      sections: [
        {
          heading: 'Users and permissions',
          blocks: [
            { kind: 'para', text: 'Every user signs in with a username and password; passwords are stored as one-way (bcrypt) hashes. User types and permissions determine which screens a user is shown, and cashier accounts open directly in the POS. Sensitive POS actions can be set to require an authorising user\'s credentials. Repeated failed log-ins are throttled.' },
          ],
        },
        {
          heading: 'Audit trail',
          blocks: [
            { kind: 'para', text: 'The activity log records the date and time, user, activity, description and, for changes, the old and new values. It covers log-ins and failed log-ins, shifts, sales, voids, returns, exchanges, cash transfers, X- and Z-Readings, edits to products and prices, POS settings and terminals, and data resets. It is viewed under User Management → Activity Logs and is kept when the system is factory reset.' },
          ],
        },
        {
          heading: 'Back-up and recovery',
          blocks: [
            { kind: 'para', text: 'The database can be backed up manually or on a daily or weekly schedule, to a folder chosen by the administrator (for example an external drive or a network folder), and restored from the same screen. A back-up is a consistent copy taken while selling continues, and a back-up that did not finish is discarded rather than listed. The e-journal files are likewise written to a folder chosen by the administrator. The procedures are in the separate document "Back-up Procedure and Disaster Recovery Plan".' },
          ],
        },
      ],
    },
  ],
};

export const BACKUP_AND_RECOVERY: ManualDocument = {
  title: 'Vendix POS — Back-up Procedure and Disaster Recovery Plan',
  subtitle: 'Narrative back-up procedure and DRP (RMO 24-2023, Annex B, item 14)',
  chapterWord: 'Part',
  chapters: [
    {
      number: 1,
      title: 'Scope and Responsibilities',
      intro: `This plan states what must be backed up, how and when, and how a store resumes selling after a failure without losing or duplicating tax records. Software: Vendix POS version ${version}. Store: ________.`,
      sections: [
        {
          heading: 'Responsible persons',
          blocks: [
            {
              kind: 'table',
              headers: ['Role', 'Responsibility', 'Name and contact'],
              rows: [
                ['Store owner or administrator', 'Daily back-up, off-computer copies, deciding on a restore', '________'],
                ['Cashier or shift lead', 'Reporting failures; keeping printed documents', '________'],
                ['Technician / software supplier', 'Restore, replacement computer, licence, number series', '________'],
                ['Accountant', 'Reporting of any lost or manually recorded sales to the BIR', '________'],
              ],
            },
          ],
        },
        {
          heading: 'What holds the records',
          blocks: [
            {
              kind: 'table',
              headers: ['Item', 'Location on the computer holding the database', 'In the database back-up?'],
              rows: [
                ['Database (sales, invoices, readings, stock, users, activity log, settings)', 'C:\\ProgramData\\Verdix\\mysql-data', 'Yes'],
                ['Database back-up files', 'The folder set as "Backup Folder" (default C:\\ProgramData\\Verdix\\backups)', 'This is the back-up'],
                ['Back-up schedule (schedule.json)', 'C:\\ProgramData\\Verdix\\backups, whichever Backup Folder is chosen', 'No — set again after a restore on a new computer'],
                ['E-journal text files', 'The folder set as "E-Journal Folder" (default C:\\ProgramData\\Verdix\\EJournals), on each computer that writes them', 'No — copy the folder, or write it again from the database'],
                ['E-journal folder setting (ejournal-folder.json)', 'C:\\ProgramData\\Verdix\\EJournals, whichever E-Journal Folder is chosen', 'No — set again after a restore on a new computer'],
                ['Licence file', 'C:\\ProgramData\\Verdix\\license.dat', 'No — reissued for a new computer'],
                ['Connection settings', 'C:\\Program Files\\Vendix\\.env', 'No — copy the file'],
              ],
            },
            { kind: 'note', variant: 'warning', text: 'Uninstalling Vendix POS removes the database folder. Never uninstall to repair a problem, and before any uninstall copy a fresh back-up to another device.' },
          ],
        },
      ],
    },
    {
      number: 2,
      title: 'Back-up Procedure',
      intro: 'Back-ups are made from the computer that holds the database.',
      sections: [
        {
          heading: 'Automatic back-up',
          blocks: [
            {
              kind: 'steps',
              items: [
                'Sign in to the back office and open Settings → Data Management → "Backup & Restore".',
                'Switch on "Enable Scheduled Backups", choose Daily (or Weekly), and set a time at which the computer is always on.',
                'Under "Backup Folder", click Browse and choose where back-ups are saved — preferably an external drive or a network folder, so that every back-up is already off the computer. Leave it blank to use C:\\ProgramData\\Verdix\\backups.',
                'Click "Save Schedule". The folder is created if it does not exist, and the schedule is refused with a message if the folder cannot be written to.',
                'The next day, check that a new file appears under "Recent Backups" and that its size is not zero.',
              ],
            },
            { kind: 'para', text: 'Back-ups may be made while the store is selling: each is a consistent copy of the database at one moment. A back-up that does not finish is discarded, so every file under "Recent Backups" is complete.' },
            { kind: 'note', variant: 'warning', text: 'A scheduled back-up runs only while the computer and the Vendix server are running, and only if the Backup Folder is reachable at that time (the external drive plugged in, the network folder online). A missed time is not made up later. A failed scheduled back-up does not warn on screen, so the list must be checked.' },
          ],
        },
        {
          heading: 'E-journal folder',
          blocks: [
            {
              kind: 'steps',
              items: [
                'On each computer that runs Vendix POS, open Settings → POS Setup → BIR.',
                'Under "E-Journal Folder", click Browse and choose where the e-journal files are saved — preferably an external drive or a network folder, so that each day\'s files are already off the computer. A new folder can be created in the same window.',
                'Click "Select This Folder". The choice is saved at once, the folder is created if it does not exist, and it is refused with a message if it cannot be written to. "Default" returns to C:\\ProgramData\\Verdix\\EJournals.',
                'Click "Save E-Journal" for today\'s date and check that a folder for the date, holding the five e-journal files, appears in the chosen folder.',
              ],
            },
            { kind: 'para', text: 'The automatic e-journal saves after voids, returns, exchanges, X-Readings and Z-Readings, and "Save E-Journal", all write to this folder. Each save rewrites the files for the whole day from the database, so a day\'s e-journal can be written again at any time while the database holds that day.' },
            { kind: 'note', variant: 'warning', text: 'If the E-Journal Folder cannot be reached when a save runs (the external drive unplugged, the network folder offline), that save is skipped without a warning on screen. After reconnecting it, choose the date and click "Save E-Journal" to write the missed day.' },
          ],
        },
        {
          heading: 'End-of-day back-up',
          blocks: [
            {
              kind: 'steps',
              items: [
                'After the Z-Reading, open Settings → Data Management → "Backup & Restore".',
                'Click "Create Backup Now" and wait for the new file to appear under "Recent Backups".',
                'If the Backup Folder is on this computer, download the file, or copy it from the Backup Folder, to an external drive or other storage that is not this computer.',
                'Open Settings → POS Setup → BIR, choose today\'s date and click "Save E-Journal". If the E-Journal Folder is on this computer, copy the day\'s folder from it to the same storage.',
              ],
            },
          ],
        },
        {
          heading: 'Copies, retention and testing',
          blocks: [
            {
              kind: 'table',
              headers: ['Activity', 'How often', 'Done by'],
              rows: [
                ['Copy of the latest back-up and e-journal to external storage', 'Daily', 'Administrator'],
                ['A copy kept away from the store premises', 'Weekly', 'Administrator'],
                ['Test restore on a spare computer and compare the last SI number and Z-Reading', 'Every ________ months', 'Technician'],
                ['Retention of back-ups, e-journals and printed documents', 'For the period required by BIR record-keeping rules: ________ years', 'Administrator'],
              ],
            },
            { kind: 'para', text: 'The software does not delete old back-up files and does not copy them to another device by itself. Back-up files contain the store\'s business and customer data and must be kept in a secured place.' },
          ],
        },
      ],
    },
    {
      number: 3,
      title: 'Disaster Recovery Plan',
      intro: 'The response to each kind of failure, followed by the restore and replacement procedures.',
      sections: [
        {
          heading: 'Failure scenarios',
          blocks: [
            {
              kind: 'table',
              headers: ['Failure', 'Sign', 'Response'],
              rows: [
                ['Power interruption', 'Computer shuts down', 'Restart. Before ringing anything again, open Recent Sales and check whether the last sale was filed; reprint it if it was.'],
                ['Application or database not responding', '"Offline" indicator', 'Restart the computer holding the database. If it stays Offline, call the technician. Do not uninstall.'],
                ['Network failure between terminals', 'Only the other terminals show "Offline"', 'Check cables, switch and router. Sell at the computer holding the database until the network returns.'],
                ['Receipt printer failure', 'Nothing prints', 'The sale is already filed. Fix or replace the printer and reprint from Recent Sales.'],
                ['Damaged or wrongly deleted data', 'Missing or wrong records', 'Stop selling. Make a back-up of the current state, then restore (below).'],
                ['Computer failure, theft, fire, flood or malware', 'Computer unusable or untrusted', 'Replace the computer (below) and restore the latest external copy.'],
              ],
            },
            { kind: 'para', text: 'While the system cannot be used, sales are recorded on ________ (for example BIR-registered manual invoices), as advised by the accountant.' },
          ],
        },
        {
          heading: 'Restoring a back-up',
          blocks: [
            { kind: 'note', variant: 'warning', text: 'A restore replaces the current records with those in the file. Everything recorded after the file was made is lost from the database, including the invoice and other number counters. Do not sell after a restore until the number series has been checked (next section).' },
            {
              kind: 'steps',
              items: [
                'Write down the last SI and MC numbers actually printed and the last Z counter of each terminal, from the printed documents or e-journal files.',
                'Make a back-up of the current state if the database still answers.',
                'If the file to restore is not listed under "Recent Backups", copy it into the Backup Folder (or C:\\ProgramData\\Verdix\\backups). The list shows the files in the Backup Folder, in C:\\ProgramData\\Verdix\\backups and in the folder used by earlier versions.',
                'Open Settings → Data Management → "Backup & Restore" and click the restore icon beside the file.',
                'Type RESTORE and click "Confirm Restore". Wait for the success message.',
                'If the file was made by an older version of the software, run run_update.bat in C:\\Program Files\\Vendix as administrator.',
                'Restart the computer.',
              ],
            },
          ],
        },
        {
          heading: 'Protecting the number series after a restore',
          blocks: [
            { kind: 'para', text: 'Invoice numbers must never be issued twice. If anything was printed after the restored file was made, the technician advances the counters to the last numbers actually printed before selling resumes. There is no screen for these counters; the technician runs the following on the database computer, replacing each number:' },
            {
              kind: 'table',
              headers: ['Counter', 'Command (database "verdix")'],
              rows: [
                ['Sales invoice', 'UPDATE transaction_references SET si_number = \'001234\' WHERE id = 1;'],
                ['Merchandise credit', 'UPDATE transaction_references SET mc_number = \'000045\' WHERE id = 1;'],
                ['Z counter of a terminal', 'UPDATE pos_terminals SET z_counter = 57 WHERE name = \'Counter 1\';'],
              ],
            },
            { kind: 'para', text: 'The sales lost from the database are not keyed in again, because that would issue them new invoice numbers. Keep their printed copies and e-journal files as the record, note the restore in the incident log below, and have the accountant determine how they are reported, including their effect on the accumulated sales total.' },
          ],
        },
        {
          heading: 'Replacing the computer',
          blocks: [
            {
              kind: 'steps',
              items: [
                'Install Vendix POS of the same or a newer version on the replacement computer.',
                'Activate it. The licence is bound to the computer, so ask the supplier for a licence for the new machine.',
                'Copy the latest back-up file into C:\\ProgramData\\Verdix\\backups and follow "Restoring a back-up". Afterwards set the Backup Folder and schedule again under Settings → Data Management → "Backup & Restore".',
                'Set the E-Journal Folder again under Settings → POS Setup → BIR, and copy the saved e-journal folders into it. Days still held by the restored database can instead be written again with "Save E-Journal".',
                'Check the terminal\'s MIN, serial number and permit details under Settings → POS Terminals. Ask the accountant what BIR registration or permit update a replaced machine requires before selling.',
                'On other terminals, set the connection to the new database computer.',
                'Print a test document, check that the next SI number follows the last one printed, and resume selling.',
              ],
            },
          ],
        },
        {
          heading: 'Incident log',
          blocks: [
            {
              kind: 'table',
              headers: ['Date and time', 'What happened', 'Back-up restored', 'Last SI before / after', 'Done by'],
              rows: [
                ['', '', '', '', ''],
                ['', '', '', '', ''],
                ['', '', '', '', ''],
              ],
            },
          ],
        },
      ],
    },
  ],
};
