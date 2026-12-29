const APPROVER_TYPES = ['ADMIN', 'SUPER_ADMIN', 'MANAGER'];
const APPROVER_PERMISSIONS = ['manage_settings', 'manage_users', 'edit_price', 'super_admin'];

/**
 * Who may authorize a protected POS action with their own account, whether
 * they type a password or tap an RFID card.
 */
export function canApprove(userType: string | null | undefined, permissions: string[]): boolean {
  return (
    APPROVER_TYPES.includes((userType || '').toUpperCase()) ||
    permissions.some((p) => APPROVER_PERMISSIONS.includes(p))
  );
}
