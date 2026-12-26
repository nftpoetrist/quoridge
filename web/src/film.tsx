// Plays a scene of the About section on a canvas: only while it is on the screen, and not at all
// for people who asked for less motion, until they press play.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pen } from './pen.ts';
import type { Scene } from './scenes.ts';

const HEIGHT = 300; // in the scenes' own units
const LESS = matchMedia('(prefers-reduced-motion: reduce)');
const FRAME_MS = 1000 / 60 - 2; // a 120 Hz screen gets every second frame

/** Pixels of the screen for one of the page. More than two cannot be seen here. */
const sharpness = () => Math.min(devicePixelRatio || 1, 2);

/** The card: the picture, and below it the facts, which can follow `now`. */
export function Film({ scene, title, about, children }: { scene: Scene; title: string; about: string; children: (now: string) => ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const time = useRef(scene.still);
  const [still] = useState(() => LESS.matches);
  const [playing, setPlaying] = useState(!still);
  const [seen, setSeen] = useState(false);
  const [now, setNow] = useState('');

  useEffect(() => {
    const seer = new IntersectionObserver(([entry]) => setSeen(entry!.isIntersecting), { threshold: 0.3 });
    seer.observe(canvas.current!);
    const change = () => setPlaying(!LESS.matches);
    LESS.addEventListener('change', change);
    return () => { seer.disconnect(); LESS.removeEventListener('change', change); };
  }, []);

  // The first time it comes into view, it starts from the beginning.
  const started = useRef(still);
  useEffect(() => {
    const element = canvas.current!, ctx = element.getContext('2d')!;
    let pen: Pen | null = null, scale = 1, sharp = 0;
    const draw = () => {
      if (sharp !== sharpness()) fit(); // also when the window moves to another screen
      if (!pen) return;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, pen.w, pen.h);
      scene.draw(pen, time.current);
      setNow(scene.now(time.current));
    };
    const fit = () => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      sharp = sharpness();
      element.width = Math.round(width * sharp);
      element.height = Math.round(height * sharp);
      scale = element.height / HEIGHT;
      pen = new Pen(ctx, element.width / scale, HEIGHT, scale / sharp);
    };
    const size = new ResizeObserver(() => { fit(); draw(); });
    size.observe(element); // also draws the first picture
    void document.fonts.ready.then(draw);

    let frame = 0, before = 0, rested = false;
    const next = (at: number) => {
      frame = requestAnimationFrame(next);
      if (at - before < FRAME_MS) return;
      // After a pause of the browser the scene goes on where it was.
      time.current = (time.current + Math.min(at - before, 50) / 1000) % scene.length;
      before = at;
      const rests = !!scene.rests?.(time.current);
      if (!rests || !rested || sharp !== sharpness()) draw();
      rested = rests;
    };
    if (seen && playing) {
      if (!started.current) { started.current = true; time.current = 0; }
      frame = requestAnimationFrame((at) => { before = at; next(at); });
    }
    return () => { cancelAnimationFrame(frame); size.disconnect(); };
  }, [scene, seen, playing]);

  return (
    <figure className="about-card film">
      <div className="film-picture">
        <figcaption>{title}</figcaption>
        <button type="button" onClick={() => setPlaying(!playing)} aria-label={`${playing ? 'Pause' : 'Play'} the animation: ${title}`}>
          <svg key={String(playing)} className="fade" viewBox="0 0 16 16" aria-hidden="true"><path d={playing ? 'M5.5 4v8M10.5 4v8' : 'M5.5 3.8v8.4l6.6-4.2z'} /></svg>
        </button>
        <canvas ref={canvas} role="img" aria-label={about} />
      </div>
      <div className="film-facts">{children(now)}</div>
    </figure>
  );
}
