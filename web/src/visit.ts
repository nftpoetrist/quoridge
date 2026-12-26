// The bridge and the docs are two pages. The browser keeps the one that was left in its memory, exactly as it was, but only
// for its back and forward buttons: a link loads the page anew. So a link to the page right before or after this one in the
// history goes there instead. It opens several times faster, nothing starts again, and what was typed is still there.
// Where the browser cannot do that, or has dropped the page, it is loaded as before.
const visits = window.navigation as Navigation | undefined; // older browsers do not have it

/**
 * The place in the history a link can go to. The links of the navbar lead to a page as it was left, with Swap still open or the
 * docs where they were being read. Any other link names a part of a page, and only counts when that is the address there.
 */
function placeOf(link: HTMLAnchorElement): NavigationHistoryEntry | undefined {
  const here = visits?.currentEntry?.index;
  if (here === undefined || link.pathname === location.pathname) return;
  return [here - 1, here + 1].map((i) => visits!.entries()[i]).find((entry) => {
    if (!entry?.url) return false;
    const url = new URL(entry.url);
    return url.origin === link.origin && url.pathname === link.pathname && url.search === link.search && (url.hash === link.hash || !!link.closest('.navbar'));
  });
}

addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[href]');
  if (!link || link.target || link.hasAttribute('download')) return;
  const place = placeOf(link);
  if (!place) return;
  event.preventDefault();
  if (link.pathname === '/') sessionStorage.setItem('to-top', '1');
  const visit = visits!.traverseTo(place.key);
  // Both are refused when another press follows before the page has changed.
  for (const done of [visit.committed, visit.finished]) done?.catch(() => {});
});

// The bridge as it was left, but at its beginning: whoever was reading About asked for the bridge.
addEventListener('pageshow', ({ persisted }) => {
  if (location.pathname !== '/') return;
  if (sessionStorage.getItem('to-top')) { sessionStorage.removeItem('to-top'); scrollTo({ top: 0, behavior: 'instant' }); }
  if (persisted) sessionStorage.removeItem('from-docs'); // read by arrival.ts only when the page is loaded
});
