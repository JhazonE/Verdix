export type User = {
  uid: string;
  username: string | null;
  displayName: string | null;
  photoURL: string | null;
  disabled: boolean;
  rfidLast4?: string | null;
  userType?: string;
  creationTime: string;
  permissions: string[];
};
