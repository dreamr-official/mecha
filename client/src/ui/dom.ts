type Attrs = Record<string, string | number | boolean | undefined | ((e: never) => void)>;
type Child = Node | string | null | undefined | false;

/** Tiny hyperscript: `h('button.primary', { onclick }, 'Launch')`. */
export function h<K extends keyof HTMLElementTagNameMap>(spec: K | `${K}.${string}`, attrs?: Attrs | Child, ...children: Child[]): HTMLElementTagNameMap[K] {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag) as HTMLElementTagNameMap[K];
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node)) children.unshift(attrs as Child);
  else if (attrs) {
    for (const [k, v] of Object.entries(attrs as Attrs)) {
      if (v === undefined || v === false) continue;
      if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v as EventListener);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function svg(markup: string): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild as SVGSVGElement;
}

/** Sets or clears a valueless data attribute used as a CSS state flag. */
export function flag(el: Element, name: string, on: boolean) {
  if (on) el.setAttribute(`data-${name}`, '');
  else el.removeAttribute(`data-${name}`);
}

/** The MACH wordmark: single-weight strokes, the A left open. */
export function wordmark(strokeWidth = 9): SVGSVGElement {
  const paths = [
    'M5 105V5L53 80L101 5V105',
    'M163 105L211 5L259 105',
    'M409.8 22.9A48 50 0 1 0 409.8 87.1',
    'M479 5V105',
    'M479 55H575',
    'M575 5V105',
  ];
  return svg(
    `<svg class="wordmark" viewBox="0 0 580 110" role="img" aria-label="MACH">${paths
      .map((d, i) => `<path d="${d}" pathLength="1" stroke-width="${strokeWidth}" style="--len:1;--i:${i}"/>`)
      .join('')}</svg>`,
  );
}

export const ARROW = '<svg class="arrow" viewBox="0 0 22 10" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M0 5H20M15.5 0.8L20 5L15.5 9.2"/></svg>';
export const CHEVRON_L = '<svg viewBox="0 0 8 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M7 1L2 6L7 11"/></svg>';
export const CHEVRON_R = '<svg viewBox="0 0 8 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1 1L6 6L1 11"/></svg>';
