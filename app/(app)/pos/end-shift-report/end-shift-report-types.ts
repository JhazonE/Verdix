export interface EndShiftReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenOverallReading: () => void;
  onOpenXReading: () => void;
  onOpenZReadingWarning: () => void;
  /** Readings are saved without a preview, so X and Overall open nothing. */
  saveOnly?: boolean;
}
