// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'react';

/**
 * A ref for the first field of a Cloudscape modal, which gets the keyboard
 * each time `open` turns true, in place of the close button the modal picks.
 */
export function useOpenFocus<T extends { focus(): void }>(open: boolean) {
  const field = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    if (field.current) {
      field.current.focus();
      return;
    }
    // A modal that opens as it mounts draws its content a few renders later
    // and only then focuses its close button, so the field takes that focus.
    const take = () => {
      document.removeEventListener('focusin', take);
      field.current?.focus();
    };
    document.addEventListener('focusin', take);
    return () => document.removeEventListener('focusin', take);
  }, [open]);
  return field;
}
