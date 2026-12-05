/**
 * Tiny rich-text model for generated sentences: plain strings plus a few styled spans.
 * Builders return data, <RichText> renders it, so nothing is ever assembled as HTML.
 */
export type Segment = string | { b: string } | { add: string } | { rm: string };
export type Rich = Segment[];

export const b = (t: string): Segment => ({ b: t });
export const add = (t: string): Segment => ({ add: t });
export const rm = (t: string): Segment => ({ rm: t });

/** Join several rich fragments with a plain-text separator. */
export const joinRich = (parts: Rich[], sep: string): Rich => parts.flatMap((p, i) => (i ? [sep, ...p] : p));

export const segmentText = (s: Segment): string => (typeof s === "string" ? s : "b" in s ? s.b : "add" in s ? s.add : s.rm);
export const plainText = (r: Rich): string => r.map(segmentText).join("");
