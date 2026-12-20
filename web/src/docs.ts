// Marks the section being read in the contents, and copies addresses. The page works without it.
const links = [...document.querySelectorAll<HTMLAnchorElement>('.contents a')];
const sections = links.map((link) => document.getElementById(link.hash.slice(1))!);
const contents = document.querySelector<HTMLElement>('.contents')!;

// The bridge page does not play its opening again for somebody who comes from here.
addEventListener('pagehide', () => sessionStorage.setItem('from-docs', '1'));

let current = -1;
function mark() {
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
  const next = atEnd ? sections.length - 1 : Math.max(0, sections.findLastIndex((s) => s.getBoundingClientRect().top < innerHeight * 0.3));
  if (next === current) return;
  links[current]?.removeAttribute('aria-current');
  current = next;
  const link = links[current]!;
  link.setAttribute('aria-current', 'true');
  // On narrow screens the contents are one row that scrolls sideways.
  contents.scrollTo({ left: link.offsetLeft - (contents.clientWidth - link.offsetWidth) / 2 });
}
let frame = 0;
const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; mark(); }); };
addEventListener('scroll', later, { passive: true });
addEventListener('resize', later);
mark();

for (const button of document.querySelectorAll<HTMLButtonElement>('.copy')) {
  const label = button.getAttribute('aria-label')!;
  let timer = 0;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy!);
    } catch { return; } // the address can still be selected by hand
    button.classList.add('copied');
    button.setAttribute('aria-label', 'Copied');
    clearTimeout(timer);
    timer = window.setTimeout(() => { button.classList.remove('copied'); button.setAttribute('aria-label', label); }, 1500);
  });
}
