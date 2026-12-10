const koffi = require('koffi');
const { execSync } = require('child_process');

let _winspool = null;
let printerHandle = null;

// Windows API Types
const HANDLE = koffi.pointer('void');
const LPTSTR = 'str';
const DWORD = 'uint32';
const LPDWORD = koffi.pointer('uint32');
const LPBYTE = koffi.pointer('uint8');

// DOC_INFO_1 Structure definition
const DOC_INFO_1 = koffi.struct('DOC_INFO_1', {
  pDocName: 'str',
  pOutputFile: 'str',
  pDatatype: 'str'
});

let _OpenPrinter;
let _ClosePrinter;
let _StartDocPrinter;
let _EndDocPrinter;
let _StartPagePrinter;
let _EndPagePrinter;
let _WritePrinter;
let _GetJob;
let _SetJob;

let PRINTER_INFO_4, PRINTER_INFO_1;

function initSdk() {
  if (_winspool) return true;

  try {
    _winspool = koffi.load('winspool.drv');

    _OpenPrinter = _winspool.func('OpenPrinterA', 'int', [LPTSTR, koffi.out(koffi.pointer('void*')), 'void*']);
    _ClosePrinter = _winspool.func('ClosePrinter', 'int', [HANDLE]);
    _StartDocPrinter = _winspool.func('StartDocPrinterA', DWORD, [HANDLE, DWORD, koffi.pointer('DOC_INFO_1')]);
    _EndDocPrinter = _winspool.func('EndDocPrinter', 'int', [HANDLE]);
    _StartPagePrinter = _winspool.func('StartPagePrinter', 'int', [HANDLE]);
    _EndPagePrinter = _winspool.func('EndPagePrinter', 'int', [HANDLE]);
    _WritePrinter = _winspool.func('WritePrinter', 'int', [HANDLE, LPBYTE, DWORD, koffi.out(koffi.pointer('uint32'))]);
    _GetJob = _winspool.func('GetJobA', 'int', [HANDLE, DWORD, DWORD, LPBYTE, DWORD, koffi.out(koffi.pointer('uint32'))]);
    _SetJob = _winspool.func('SetJobA', 'int', [HANDLE, DWORD, DWORD, 'void*', DWORD]);
    _EnumPrinters = _winspool.func('EnumPrintersA', 'int', [DWORD, LPTSTR, DWORD, LPBYTE, DWORD, LPDWORD, LPDWORD]);

    // Define structs only once
    try {
      PRINTER_INFO_4 = koffi.resolve('PRINTER_INFO_4');
    } catch (e) {
      PRINTER_INFO_4 = koffi.struct('PRINTER_INFO_4', {
        pPrinterName: 'str',
        pServerName: 'str',
        Attributes: 'uint32'
      });
    }

    try {
      PRINTER_INFO_1 = koffi.resolve('PRINTER_INFO_1');
    } catch (e) {
      PRINTER_INFO_1 = koffi.struct('PRINTER_INFO_1', {
        Flags: 'uint32',
        pDescription: 'str',
        pName: 'str',
        pComment: 'str'
      });
    }

    return true;
  } catch (err) {
    console.error("[winspool] Failed to load winspool.drv DLL:", err);
    return false;
  }
}

async function listPrinters() {
  if (!initSdk()) return [];

  // Try different enumeration strategies
  // Level 4 is usually best for local printers on modern Windows
  // Level 1 is a safe fallback
  const strategies = [
    { flags: 0x00000002 | 0x00000004, level: 4, struct: PRINTER_INFO_4 }, // LOCAL | CONNECTIONS
    { flags: 0x00000002, level: 1, struct: PRINTER_INFO_1 }
  ];

  for (const strategy of strategies) {
    try {
      let pcbNeeded = [0];
      let pcReturned = [0];

      console.log(`[winspool] Attempting Scan (Level ${strategy.level}, Flags ${strategy.flags})...`);

      // Initial call for buffer size
      _EnumPrinters(strategy.flags, null, strategy.level, null, 0, pcbNeeded, pcReturned);

      if (pcbNeeded[0] === 0) continue;

      const buffer = Buffer.alloc(pcbNeeded[0]);
      const res = _EnumPrinters(strategy.flags, null, strategy.level, buffer, pcbNeeded[0], pcbNeeded, pcReturned);

      if (res === 0) continue;

      const count = pcReturned[0];
      if (count === 0) continue;

      const printers = [];
      const structSize = koffi.sizeof(strategy.struct);

      for (let i = 0; i < count; i++) {
        const offset = i * structSize;
        
        let namePtr;
        if (strategy.level === 4) {
          // pPrinterName is at offset 0 in PRINTER_INFO_4
          namePtr = process.arch === 'x64' ? buffer.readBigInt64LE(offset) : buffer.readUInt32LE(offset);
        } else {
          // pName is at offset 2*POINTER_SIZE in PRINTER_INFO_1
          const ptrSize = process.arch === 'x64' ? 8 : 4;
          const nameOffset = offset + (ptrSize * 2);
          namePtr = process.arch === 'x64' ? buffer.readBigInt64LE(nameOffset) : buffer.readUInt32LE(nameOffset);
        }

        if (namePtr) {
          const name = koffi.decode(namePtr, 'str');
          if (name && !printers.includes(name)) {
            console.log(`[winspool] Found [L${strategy.level}]: ${name}`);
            printers.push(name);
          }
        }
      }

      if (printers.length > 0) return printers;

    } catch (err) {
      console.warn(`[winspool] WinAPI Strategy Level ${strategy.level} failed:`, err.message);
    }
  }

  // Strategy 2: PowerShell Fallback (Most Reliable)
  const printers = [];
  try {
    console.log("[winspool] Using PowerShell fallback for printer discovery...");
    const cmd = 'powershell -Command "Get-Printer | Select-Object -ExpandProperty Name"';
    const output = execSync(cmd, { encoding: 'utf8' });
    const psPrinters = output.split(/\r?\n/).map(p => p.trim()).filter(p => p.length > 0);
    
    psPrinters.forEach(p => {
      if (!printers.includes(p)) printers.push(p);
    });
  } catch (err) {
    console.error("[winspool] PowerShell fallback failed:", err.message);
  }

  // Strategy 3: WMIC Fallback (Legacy)
  if (printers.length === 0) {
    try {
      console.log("[winspool] Using WMIC fallback for printer discovery...");
      const output = execSync('wmic printer get name', { encoding: 'utf8' });
      const wmicPrinters = output.split(/\r?\n/)
        .map(p => p.trim())
        .filter((p, i) => i > 0 && p.length > 0 && p !== 'Name');
      
      wmicPrinters.forEach(p => {
        if (!printers.includes(p)) printers.push(p);
      });
    } catch (err) {
      console.error("[winspool] WMIC fallback failed:", err.message);
    }
  }

  if (printers.length === 0) {
    console.warn("[winspool] All printer enumeration strategies returned empty list.");
  }
  
  return printers;
}

async function connectPrinter(printerName = "XP-58-P") {
  console.log("[winspool] CONNECT TENDERED TO:", printerName);
  if (!initSdk()) return false;

  try {
    if (printerHandle) {
      _ClosePrinter(printerHandle);
      printerHandle = null;
    }

    // koffi.out array to receive the HANDLE pointer
    let handlePtr = [null];
    
    // Using OpenPrinterA - we pass null for printer defaults mapping
    const res = _OpenPrinter(printerName, handlePtr, null);
    
    if (res === 0 || !handlePtr[0]) {
        console.error(`[winspool] OpenPrinter Failed for ${printerName}. Check if name is exact.`);
        return false;
    }

    printerHandle = handlePtr[0];
    console.log("[winspool] Printer connected successfully to:", printerName);
    return true;
  } catch (err) {
    console.error("[winspool] Exception during connectPrinter:", err);
    return false;
  }
}

function disconnectPrinter() {
  console.log("[winspool] disconnectPrinter called");
  return new Promise((resolve) => {
    if (!printerHandle) return resolve();
    try {
      _ClosePrinter(printerHandle);
      printerHandle = null;
    } catch(err) {
      console.error("[winspool] Exception during disconnect Printer:", err);
    }
    resolve();
  });
}

function printData(bufferData) {
  if (!printerHandle) {
    console.error("[winspool] Cannot print: No printer connected");
    return false;
  }

  try {
    // Decode incoming base64 string from IPC bridge
    const buffer = Buffer.from(bufferData, 'base64');
    const length = buffer.length;

    console.log(`[winspool] Starting Document spool API for ${length} bytes...`);

    // Define RAW document to bypass Windows GDI graphics processing
    const docInfo = {
      pDocName: "verdix POS Receipt",
      pOutputFile: null,
      pDatatype: "RAW"
    };

    const docId = _StartDocPrinter(printerHandle, 1, docInfo);
    if (docId === 0) {
       console.error("[winspool] StartDocPrinter failed.");
       return false;
    }

    _StartPagePrinter(printerHandle);

    let bytesWrittenArr = [0];
    const writeRes = _WritePrinter(printerHandle, buffer, length, bytesWrittenArr);
    
    _EndPagePrinter(printerHandle);
    _EndDocPrinter(printerHandle);

    if (writeRes === 0 || bytesWrittenArr[0] !== length) {
        console.error(`[winspool] WritePrinter Failed. Wrote ${bytesWrittenArr[0]} of ${length} bytes.`);
        return false;
    }

    console.log("[winspool] Successfully flushed raw data to Windows Spooler queue.");
    return true;
  } catch(err) {
    console.error("[winspool] Exception during printData:", err);
    return false;
  }
}

/**
 * Spools RAW bytes to a printer named for this one job (the dot-matrix Large
 * Invoice printer), without touching the receipt printer's open handle.
 * Resolves to { success, error? } so the page can say why a print failed.
 */
function printRawTo(printerName, bufferData, docName) {
  if (!printerName) return { success: false, error: 'No printer name given.' };
  if (!initSdk()) return { success: false, error: 'The Windows print spooler could not be loaded.' };

  const handlePtr = [null];
  let handle = null;
  try {
    const res = _OpenPrinter(printerName, handlePtr, null);
    if (res === 0 || !handlePtr[0]) {
      return { success: false, error: `Printer "${printerName}" was not found on this computer.` };
    }
    handle = handlePtr[0];

    const buffer = Buffer.from(bufferData, 'base64');
    const docId = _StartDocPrinter(handle, 1, {
      pDocName: docName || 'Verdix POS Invoice',
      pOutputFile: null,
      pDatatype: 'RAW',
    });
    if (docId === 0) return { success: false, error: 'The spooler refused the print job.' };

    _StartPagePrinter(handle);
    const written = [0];
    const ok = _WritePrinter(handle, buffer, buffer.length, written);
    _EndPagePrinter(handle);
    _EndDocPrinter(handle);

    if (ok === 0 || written[0] !== buffer.length) {
      return { success: false, error: `Only ${written[0]} of ${buffer.length} bytes reached the printer.` };
    }
    // The spooler's job id: the page follows it with printJobStatus until
    // the job leaves the queue, which is when the printer has it.
    return { success: true, jobId: docId };
  } catch (err) {
    console.error('[winspool] Exception during printRawTo:', err);
    return { success: false, error: String((err && err.message) || err) };
  } finally {
    if (handle) {
      try { _ClosePrinter(handle); } catch (_) { /* already closed */ }
    }
  }
}

// JOB_INFO_1.Status bits (winspool.h).
const JOB_STATUS = {
  PAUSED: 0x1,
  ERROR: 0x2,
  DELETING: 0x4,
  SPOOLING: 0x8,
  PRINTING: 0x10,
  OFFLINE: 0x20,
  PAPEROUT: 0x40,
  PRINTED: 0x80,
  DELETED: 0x100,
  BLOCKED_DEVQ: 0x200,
  USER_INTERVENTION: 0x400,
  COMPLETE: 0x1000,
};

function withPrinter(printerName, fn) {
  if (!initSdk()) return null;
  const handlePtr = [null];
  if (_OpenPrinter(printerName, handlePtr, null) === 0 || !handlePtr[0]) return null;
  try {
    return fn(handlePtr[0]);
  } finally {
    try { _ClosePrinter(handlePtr[0]); } catch (_) { /* already closed */ }
  }
}

/**
 * Where a spooled job stands. A job that has left the queue has been handed
 * to the printer in full, so it reads as done.
 *   { state: 'done' | 'printing' | 'queued' | 'error' | 'cancelled', message? }
 */
function printJobStatus(printerName, jobId) {
  try {
    const result = withPrinter(printerName, (handle) => {
      const needed = [0];
      _GetJob(handle, jobId, 1, null, 0, needed);
      if (!needed[0]) return { state: 'done' };

      const buffer = Buffer.alloc(needed[0]);
      if (_GetJob(handle, jobId, 1, buffer, needed[0], needed) === 0) return { state: 'done' };

      // JOB_INFO_1: JobId (padded to a pointer), six string pointers, then Status.
      const ptr = process.arch === 'x64' ? 8 : 4;
      const status = buffer.readUInt32LE(7 * ptr);
      const textPtr = ptr === 8 ? buffer.readBigUInt64LE(6 * ptr) : buffer.readUInt32LE(6 * ptr);
      const text = textPtr ? koffi.decode(textPtr, 'str') : '';

      if (status & (JOB_STATUS.PRINTED | JOB_STATUS.COMPLETE)) return { state: 'done' };
      if (status & (JOB_STATUS.DELETED | JOB_STATUS.DELETING)) return { state: 'cancelled', message: 'The print job was cancelled.' };
      if (status & JOB_STATUS.PAPEROUT) return { state: 'error', message: 'The printer is out of paper. Load paper and it will print.' };
      if (status & JOB_STATUS.OFFLINE) return { state: 'error', message: 'The printer is offline. Turn it on or check its cable.' };
      if (status & JOB_STATUS.PAUSED) return { state: 'error', message: 'The print job is paused in the Windows print queue.' };
      if (status & (JOB_STATUS.ERROR | JOB_STATUS.USER_INTERVENTION | JOB_STATUS.BLOCKED_DEVQ)) {
        return { state: 'error', message: text ? `Printer error: ${text}` : 'The printer reported an error. Check the printer.' };
      }
      if (status & (JOB_STATUS.PRINTING | JOB_STATUS.SPOOLING)) return { state: 'printing' };
      return { state: 'queued', message: text || undefined };
    });
    return result || { state: 'error', message: `Printer "${printerName}" was not found on this computer.` };
  } catch (err) {
    console.error('[winspool] Exception during printJobStatus:', err);
    return { state: 'error', message: String((err && err.message) || err) };
  }
}

/** Removes a job from the queue, so a retry cannot print the invoice twice. */
function cancelPrintJob(printerName, jobId) {
  try {
    const ok = withPrinter(printerName, (handle) => _SetJob(handle, jobId, 0, null, 5 /* JOB_CONTROL_DELETE */) !== 0);
    return { success: !!ok };
  } catch (err) {
    console.error('[winspool] Exception during cancelPrintJob:', err);
    return { success: false };
  }
}

module.exports = {
  listPrinters,
  connectPrinter,
  disconnectPrinter,
  printData,
  printRawTo,
  printJobStatus,
  cancelPrintJob
};
