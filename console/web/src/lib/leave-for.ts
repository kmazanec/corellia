import { safeHref } from './safe-href';

/** Send the browser to a page the control plane got from another service, if it is an ordinary https page. */
export function leaveFor(url: string, go: (href: string) => void = (href) => window.location.assign(href)): void {
  const href = safeHref(url);
  if (href === null) throw new Error('the page to go to is not a safe address, so this console did not open it: tell whoever runs the factory');
  go(href);
}
