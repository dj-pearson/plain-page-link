/**
 * For a dialog's onInteractOutside: tapping a toast, such as its Undo, is not
 * tapping outside the dialog, which would close it.
 */
export function keepOpenForToast(event: Event): void {
  if (event.target instanceof Element && event.target.closest('[data-sonner-toaster]')) {
    event.preventDefault();
  }
}
