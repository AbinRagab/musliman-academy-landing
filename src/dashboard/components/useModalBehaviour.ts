import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

// Open dialogs, newest last: Escape goes to the topmost one even when focus has
// fallen back to the page (for example after the focused button unmounted).
const escapeStack: Array<() => void> = [];
function onDocumentKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !escapeStack.length) return;
  event.stopPropagation();
  escapeStack[escapeStack.length - 1]();
}

const FOCUSABLE = 'button:not([disabled]):not([tabindex="-1"]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Shared dialog behaviour: Escape closes, focus moves into the dialog and back
// to where it came from, and an accidental dismissal (backdrop tap or Escape)
// of a dialog the user has typed into asks first instead of losing the input.
// Deliberate buttons (the X, Cancel) still close straight away.
export function useModalBehaviour(panelRef: RefObject<HTMLElement | null>, onClose: () => void) {
  const [confirmingDismiss, setConfirmingDismiss] = useState(false);
  const dirty = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const requestDismiss = useCallback(() => {
    if (dirty.current) setConfirmingDismiss(true);
    else closeRef.current();
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus the dialog itself: screen readers start at its title, Tab reaches the
    // first field, and a phone keyboard does not pop up before the user taps a field.
    panel.focus({ preventScroll: true });
    const markDirty = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input, select, textarea') && !target.closest('.teacher-search, [role="search"]')) dirty.current = true;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    escapeStack.push(requestDismiss);
    if (escapeStack.length === 1) document.addEventListener('keydown', onDocumentKeyDown);
    panel.addEventListener('input', markDirty);
    panel.addEventListener('change', markDirty);
    panel.addEventListener('keydown', onKeyDown);
    return () => {
      panel.removeEventListener('input', markDirty);
      panel.removeEventListener('change', markDirty);
      panel.removeEventListener('keydown', onKeyDown);
      const index = escapeStack.lastIndexOf(requestDismiss);
      if (index >= 0) escapeStack.splice(index, 1);
      if (!escapeStack.length) document.removeEventListener('keydown', onDocumentKeyDown);
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [panelRef, requestDismiss]);

  return { requestDismiss, confirmingDismiss, keepEditing: () => setConfirmingDismiss(false) };
}
