import React from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type ModalEntry = { id: number; root: HTMLElement; panel: HTMLElement };

let nextId = 0;
const stack: ModalEntry[] = [];
const modified = new Map<HTMLElement, { inert: string | null; ariaHidden: string | null }>();

/** Keep everything except the topmost modal hidden and inert for assistive tech and focus. */
function syncBackground() {
  if (typeof document === 'undefined') return;
  const top = stack[stack.length - 1];
  const desired = new Set<HTMLElement>();
  if (top) {
    for (const child of Array.from(document.body.children)) {
      if (!(child instanceof HTMLElement)) continue;
      const tag = child.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') continue;
      if (child === top.root) continue;
      desired.add(child);
    }
  }
  for (const [el, original] of Array.from(modified)) {
    if (desired.has(el)) continue;
    if (original.inert === null) el.removeAttribute('inert');
    else el.setAttribute('inert', original.inert);
    if (original.ariaHidden === null) el.removeAttribute('aria-hidden');
    else el.setAttribute('aria-hidden', original.ariaHidden);
    modified.delete(el);
  }
  for (const el of desired) {
    if (modified.has(el)) continue;
    modified.set(el, {
      inert: el.getAttribute('inert'),
      ariaHidden: el.getAttribute('aria-hidden'),
    });
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
  }
}

/**
 * Modal focus management: move focus into the panel, trap Tab, handle Escape,
 * hide the background from assistive tech, and restore focus on close.
 */
export function useModalFocus(
  active: boolean,
  rootRef: React.RefObject<HTMLElement | null>,
  panelRef?: React.RefObject<HTMLElement | null>,
  options?: { initialFocus?: 'first' | 'dialog'; onEscape?: () => void },
) {
  const onEscapeRef = React.useRef(options?.onEscape);
  onEscapeRef.current = options?.onEscape;
  const initialFocus = options?.initialFocus ?? 'first';

  React.useEffect(() => {
    if (!active) return;
    const root = rootRef.current;
    const panel = panelRef?.current ?? root;
    if (!root || !panel) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const entry: ModalEntry = { id: ++nextId, root, panel };
    stack.push(entry);
    syncBackground();

    const focusables = () =>
      Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.hasAttribute('disabled'),
      );
    const focusPanel = () => {
      if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');
      panel.focus();
    };

    if (initialFocus === 'dialog') {
      focusPanel();
    } else {
      const first = focusables()[0];
      if (first) first.focus();
      else focusPanel();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (stack[stack.length - 1]?.id !== entry.id) return;
      if (e.key === 'Escape') {
        const handler = onEscapeRef.current;
        if (!handler) return;
        e.preventDefault();
        handler();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) {
        e.preventDefault();
        focusPanel();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        if (activeEl === first || activeEl === panel || !panel.contains(activeEl)) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last || activeEl === panel || !panel.contains(activeEl)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      syncBackground();
      const top = stack[stack.length - 1];
      if (previouslyFocused?.isConnected && (!top || top.root.contains(previouslyFocused))) {
        previouslyFocused.focus();
      } else if (top) {
        if (!top.panel.hasAttribute('tabindex')) top.panel.setAttribute('tabindex', '-1');
        top.panel.focus();
      }
    };
  }, [active, initialFocus, panelRef, rootRef]);
}
