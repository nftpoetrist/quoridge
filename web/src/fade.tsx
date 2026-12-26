// Words that take the place of others come in softly.
import type { ReactNode } from 'react';

/** `of`: what it says. The movement begins again only when that changes, not with every digit that is typed. */
export const Fade = ({ of, children = of }: { of: string; children?: ReactNode }) => <span key={of} className="fade">{children}</span>;
