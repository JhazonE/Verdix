'use client';

import { useState, useEffect, useRef } from 'react';
import { getApiUrl } from '@/lib/api-config';
import { canApprove } from '@/lib/approver-permission';
import type { AuthApprover } from './admin-auth-types';

type Options = {
  isOpen: boolean;
  onSuccess: (approver: AuthApprover) => void;
  onOpenChange: (open: boolean) => void;
  requiredCredentials?: { username?: string | null; password?: string | null } | null;
  /** What is being authorized, for the audit trail of a card tap. */
  purpose?: string;
};

export function useAdminAuth({ isOpen, onSuccess, onOpenChange, requiredCredentials, purpose }: Options) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOpenRef = useRef(isOpen);

  useEffect(() => {
    isOpenRef.current = isOpen;
    if (isOpen) {
      setUsername('');
      setPassword('');
      setIsProcessing(false);
      setError(null);
    }
  }, [isOpen]);

  const handleAuthenticate = async () => {
    setIsProcessing(true);
    setError(null);

    if (requiredCredentials) {
      const validUser = !requiredCredentials.username || requiredCredentials.username === username;
      const validPass = !requiredCredentials.password || requiredCredentials.password === password;
      if (validUser && validPass) {
        // Only a CONFIGURED username identifies the approver; with none set,
        // any username passes, so the typed one is not recorded.
        const approver: AuthApprover = {
          userId: null,
          name: requiredCredentials.username || null,
        };
        setTimeout(() => {
          onSuccess(approver);
          onOpenChange(false);
          setIsProcessing(false);
        }, 500);
      } else {
        setError('Invalid credentials');
        setPassword('');
        setIsProcessing(false);
      }
      return;
    }

    try {
      const response = await fetch(getApiUrl('/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const result = await response.json();

      if (response.ok) {
        if (canApprove(result.userType, result.permissions || [])) {
          onSuccess({
            userId: result.uid ?? null,
            name: result.displayName || username || null,
          });
          onOpenChange(false);
        } else {
          setError('You do not have permission to perform this action.');
          setPassword('');
        }
      } else {
        setError(result.error || 'Invalid credentials');
        setPassword('');
      }
    } catch {
      setError('An error occurred. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  /**
   * An RFID reader types the card number into the focused Username box and
   * presses Enter. A username alone never authorizes anything, so Enter with
   * no password means a card was tapped. A registered approver's card works
   * whether or not fixed credentials are configured for the action.
   */
  const handleCardTap = async () => {
    const rfidCode = username.trim();
    if (!rfidCode || password || isProcessing) return;
    setUsername(''); // do not leave the card number on screen
    setIsProcessing(true);
    setError(null);
    try {
      const response = await fetch(getApiUrl('/auth/rfid'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rfidCode, purpose }),
      });
      const result = await response.json();
      if (!isOpenRef.current) return; // cancelled while the card was checked
      if (response.ok) {
        onSuccess({ userId: result.uid, name: result.displayName });
        onOpenChange(false);
      } else {
        setError(result.error || 'RFID card not recognized');
      }
    } catch {
      setError('An error occurred. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  return { username, setUsername, password, setPassword, isProcessing, error, handleAuthenticate, handleCardTap };
}
