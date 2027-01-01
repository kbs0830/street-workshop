export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** For live regions: writing the same text again would make screen readers repeat it. */
export function setText(id: string, text: string): void {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

type Props = { class?: string; text?: string; data?: Record<string, string>; attributes?: Record<string, string> };
/** Builds an element. Text always goes in as text, never as markup. */
export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  Object.assign(el.dataset, props.data);
  for (const [name, value] of Object.entries(props.attributes ?? {})) el.setAttribute(name, value);
  if (props.text !== undefined) el.textContent = props.text;
  el.append(...children);
  return el;
}

export function button(text: string, onclick: () => void, props: Props = {}): HTMLButtonElement {
  const el = make('button', { ...props, text });
  el.type = 'button';
  el.onclick = onclick;
  return el;
}

/**
 * Replaces the children, keeping keyboard focus on the one with the same `data-key`. If it is
 * gone, the focus goes to the parent when that can take it.
 */
export function refill(parent: HTMLElement, ...children: (Node | string)[]): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && parent.contains(active) ? active.dataset['key'] : undefined;
  parent.replaceChildren(...children);
  if (key === undefined) return;
  const next = [...parent.querySelectorAll<HTMLElement>('[data-key]')].find((e) => e.dataset['key'] === key);
  (next ?? parent).focus({ preventScroll: true });
}
