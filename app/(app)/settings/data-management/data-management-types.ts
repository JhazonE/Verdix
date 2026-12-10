export type BackupFile = {
  name: string;
  size: number;
  created: string;
};

export type BackupSchedule = {
  enabled: boolean;
  frequency: 'daily' | 'weekly';
  time: string;
  dayOfWeek?: number;
  /** The chosen backup folder; blank means the default. */
  directory?: string;
  /** Read-only, from the server: the folder used when none is chosen. */
  defaultDirectory?: string;
  /** Read-only, from the server: where the next backup will be written. */
  effectiveDirectory?: string;
};

export type ResetAction = 'clear_sales' | 'clear_purchase_orders' | 'reset_stock' | 'reset_references' | 'clear_inventory' | 'clear_master_data' | 'factory_reset';
