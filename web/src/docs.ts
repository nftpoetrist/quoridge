// Marks the section being read in the contents and moves the point on their line there, and copies addresses. The page works without it.
import './press.ts';
import './visit.ts';

const links = [...document.querySelectorAll<HTMLAnchorElement>('.contents a')];
const sections = links.map((link) => document.getElementById(link.hash.slice(1))!);
const contents = document.querySelector<HTMLElement>('.contents')!;

// The bridge page does not play its opening again for somebody who comes from here.
addEventListener('pagehide', () => sessionStorage.setItem('from-docs', '1'));

// The line beside the contents and its point, see docs.css. Without this script there is none.
const way = document.createElement('span');
way.className = 'way';
contents.append(way);
/** Where the line runs, and how far along it the current entry is. */
function place() {
  const link = links[current]!, middle = (a: HTMLElement) => a.offsetTop + a.offsetHeight / 2;
  const top = middle(links[0]!), long = middle(links.at(-1)!) - top;
  // In a row, all of them have the same height, so there it is the place in the order.
  const at = long ? (middle(link) - top) / long : current / (links.length - 1);
  const values = { top: `${top}px`, long: `${long}px`, at: `${at}`, x: `${link.offsetLeft}px`, w: `${link.offsetWidth}` };
  for (const [name, value] of Object.entries(values)) way.style.setProperty(`--${name}`, value);
}

let current = -1;
function mark() {
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
  const next = atEnd ? sections.length - 1 : Math.max(0, sections.findLastIndex((s) => s.getBoundingClientRect().top < innerHeight * 0.3));
  if (next === current) return;
  links[current]?.removeAttribute('aria-current');
  current = next;
  const link = links[current]!;
  link.setAttribute('aria-current', 'true');
  place();
  // On narrow screens the contents are one row that scrolls sideways, on low ones a column that may not fit.
  contents.scrollTo({ left: link.offsetLeft - (contents.clientWidth - link.offsetWidth) / 2, top: link.offsetTop - contents.clientHeight / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}
let frame = 0;
const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; mark(); }); };
addEventListener('scroll', later, { passive: true });
addEventListener('resize', () => { place(); later(); });
mark();
void document.fonts.ready.then(place);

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
