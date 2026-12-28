// SPDX-FileCopyrightText: 2026 Julien Bayle
// SPDX-License-Identifier: MIT

/**
 * What every part placed on a surface shares: a bar with a title and arrows,
 * what it listens to, and being made again when its size changes. Pulled out
 * of blocks.js so that a block in its own file (arrangement.js, as macro.js
 * and xy.js already are) can extend it without an import cycle.
 */
import { follow } from "./live.js";

export const make = (tag, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
export const between = (low, high, value) => Math.max(low, Math.min(high, Math.floor(value)));

export class Block {
  #stops = []; #size = ""; #timer; #change;
  builds = 0;

  constructor(live) {
    style();
    this.live = live;
    this.element = make("div", "block");
    this.bar = make("div", "bar");
    this.title = make("span", "title");
    this.body = make("div", "body");
    this.arrows = Object.fromEntries([["left", "◀"], ["right", "▶"], ["up", "▲"], ["down", "▼"]].map(([name, sign]) => {
      const button = make("button", "", sign);
      button.ariaLabel = name;
      return [name, button];
    }));
    this.bar.append(this.title, ...Object.values(this.arrows));
    this.element.append(this.bar, this.body);
    this.#change = ({ detail }) => this.changed(detail);
    live.addEventListener("change", this.#change);
    this.observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      const size = `${Math.round(width)} ${Math.round(height)}`;
      if (size === this.#size || !width || !height) return;
      const first = !this.#size;
      this.#size = size;
      clearTimeout(this.#timer);
      if (first) this.build(); else this.#timer = setTimeout(() => this.build(), 150);
    });
    this.observer.observe(this.body);
  }

  get room() { return { width: this.body.clientWidth, height: this.body.clientHeight }; }

  listen(address, call) {
    const stop = this.live.listen(address, call);
    this.#stops.push(stop);
    return stop;
  }

  /** listen(), for a choice this page can make too: the selected track, the open clip. */
  follow(address, call) { this.#stops.push(follow(this.live, address, call)); }

  /** Listens to nothing more; gives the number of this build, for what comes back late to know that it is late. */
  clear() {
    for (const stop of this.#stops.splice(0)) stop();
    return ++this.builds;
  }

  onclear(call) { this.#stops.push(call); }

  /** {left, right, up, down}: what each arrow does; the others are not shown. */
  go(now) {
    for (const [name, button] of Object.entries(this.arrows)) {
      button.hidden = !(name in now);
      button.disabled = !now[name];
      button.onclick = now[name] || null;
    }
  }

  remove() {
    clearTimeout(this.#timer);
    this.clear();
    this.observer.disconnect();
    this.live.removeEventListener("change", this.#change);
    this.element.remove();
  }

  changed() {}
  build() {}
}

let styled = false;

function style() {
  if (styled) return;
  styled = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .block { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 4px; overflow: hidden; }
    .block > .bar { flex: none; display: flex; gap: 4px; align-items: center; height: 36px; background: #111113; }
    .block > .bar > .title { flex: 1; min-width: 0; padding: 0 10px; font-weight: 600; white-space: pre; overflow: hidden; text-overflow: ellipsis; }
    .block > .bar > button { flex: none; min-height: 36px; height: 36px; min-width: 44px; padding: 0 10px; border: 0; border-radius: 0; background: #1d1d21; color: inherit; font: inherit; cursor: pointer; touch-action: manipulation; }
    .block > .bar > button:disabled { color: #45454b; cursor: default; }
    .block > .bar > button[aria-pressed=true] { background: #f0efec; color: #000; }
    .block > .body { flex: 1; min-height: 0; min-width: 0; display: grid; gap: 4px; }
    .block .note { grid-area: 1 / 1 / -1 / -1; margin: auto; padding: 12px; max-width: 30em; text-align: center; color: #9b9a97; }`);
  document.adoptedStyleSheets.push(sheet);
}
