/**
 * This app opened inside Superior Niko, as in a browser (only its address may frame this app: `frame-ancestors`). Tells it
 * which page is open, does what its back, forward and reload buttons ask, and opens anyone else's page (a payment page, a
 * sign-in elsewhere) in a tab of its own, as those can't be shown in a frame. In a tab of its own this does nothing.
 */
(() => {
  const NIKO = 'https://app.midnightpoetry.studio';
  if (window.parent === window) return;
  const tell = (what) => window.parent.postMessage(what, NIKO);
  const nav = window.navigation;
  // Only the path: what comes after it can hold a code or a secret.
  const at = () =>
    tell({ niko: 'at', path: location.pathname, back: !!nav?.canGoBack, forward: !!nav?.canGoForward });
  at();
  addEventListener('popstate', at);
  addEventListener('message', (e) => {
    if (e.origin !== NIKO || e.source !== window.parent) return;
    // This app's own pages only, never the page that shows it.
    if (e.data?.niko === 'back' && nav?.canGoBack) nav.back();
    else if (e.data?.niko === 'forward' && nav?.canGoForward) nav.forward();
    else if (e.data?.niko === 'reload') location.reload();
  });
  nav?.addEventListener('currententrychange', at);
  nav?.addEventListener('navigate', (e) => {
    const to = new URL(e.destination.url);
    if (
      to.origin === location.origin ||
      !/^https?:$/.test(to.protocol) ||
      !e.cancelable ||
      e.downloadRequest !== null
    )
      return;
    e.preventDefault();
    // Without a tap just now the browser would block the tab: then Superior Niko asks for one.
    if (navigator.userActivation?.isActive) window.open(to.href, '_blank', 'noopener');
    else tell({ niko: 'open', url: to.href });
  });
})();
