import React from 'react';
import { isEinkDatasetActive } from '../lib/einkMode';

/** `html[data-eink]` as React state — cover thumb variants follow this marker. */
export function useEinkDatasetActive(): boolean {
  const [active, setActive] = React.useState(isEinkDatasetActive);

  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    const read = () => setActive(isEinkDatasetActive());
    read();
    const obs = new MutationObserver(read);
    obs.observe(root, { attributes: true, attributeFilter: ['data-eink'] });
    return () => obs.disconnect();
  }, []);

  return active;
}
