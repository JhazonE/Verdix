export interface ZReadingWarningDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /** Continue files the reading straight away, with no preview to back out of. */
  saveOnly?: boolean;
}
