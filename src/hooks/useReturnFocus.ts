import { useCallback, useRef } from 'react';

/**
 * For a dialog that is mounted when it opens. Radix gives focus back to a
 * DialogTrigger, and without one it is left on the page body, so a keyboard
 * user starts again from the top. Pass the result as `onCloseAutoFocus`.
 */
export function useReturnFocus() {
  const opener = useRef(document.activeElement);
  return useCallback((event: Event) => {
    if (!(opener.current instanceof HTMLElement) || !opener.current.isConnected) return;
    event.preventDefault();
    opener.current.focus();
  }, []);
}
