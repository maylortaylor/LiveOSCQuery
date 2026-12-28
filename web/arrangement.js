// SPDX-FileCopyrightText: 2026 Julien Bayle
// SPDX-License-Identifier: MIT

/**
 * The arrangement's sections: from Song.cue_points (locators), or from the
 * clips of a track named "song parts" (any case, anywhere in the name) laid
 * end to end across the arrangement -- whichever a project actually uses.
 * Read-only: nothing here writes back into Live. The section playing is lit
 * and flashes while the transport runs, with a line at the playing position
 * and each section's length shown in seconds and in measures.
 *
 *     const block = new Arrangement(live);
 */
import { Block, make } from "./block.js";
import { value } from "./live.js";
import { beatsToMeasures, beatsToSeconds, formatMeasures, formatSeconds } from "./time.js";

const TRACK_NAME = /song parts/i;
// structural changes worth a rebuild: the track list (a track renamed into or out of
// matching "song parts"), a track's arrangement clips, or the song's cue points
const WATCH = /^\/(live(\/(tracks(\/\d+(\/arrangement_clips(\/\d+)?)?)?|cue_points(\/\d+)?)?)?)?$/;
const KEY = name => `liveoscquery-arrangement-source:${name}`;

async function cuePointSections(live) {
  const node = await live.node("/live/cue_points").catch(() => undefined);
  const points = Object.entries(node?.CONTENTS ?? {})
    .map(([n, cue]) => ({ address: `/live/cue_points/${n}`, name: value(cue, "name") ?? "", time: Number(value(cue, "time")) }))
    .filter(c => Number.isFinite(c.time))
    .sort((a, b) => a.time - b.time);
  return points.map((c, i) => {
    const next = points[i + 1];
    // the last locator has no end: give it the previous section's length, or 16 bars, so it draws at all
    const end = next ? next.time : c.time + (points.length > 1 ? c.time - points[i - 1].time : 64);
    return { address: c.address, name: c.name, start: c.time, end };
  });
}

async function songPartsTrack(live) {
  const node = await live.node("/live/tracks").catch(() => undefined);
  for (const [n, track] of Object.entries(node?.CONTENTS ?? {})) {
    const name = value(track, "name");
    if (typeof name === "string" && TRACK_NAME.test(name)) return `/live/tracks/${n}`;
  }
  return null;
}

async function clipSections(live, track) {
  const node = await live.node(`${track}/arrangement_clips`).catch(() => undefined);
  return Object.entries(node?.CONTENTS ?? {})
    .map(([n, clip]) => ({ address: `${track}/arrangement_clips/${n}`, name: value(clip, "name") ?? "",
                          start: Number(value(clip, "start_time")), end: Number(value(clip, "end_time")) }))
    .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
    .sort((a, b) => a.start - b.start);
}

export class Arrangement extends Block {
  #sections = { cue: [], clips: [] };
  #source = null;          // "cue" | "clips", once a build has run
  #songName = null;
  #tabs = {};
  #row; #playhead;
  #tempo = 120; #numerator = 4; #denominator = 4;
  #now = 0; #raf = 0;

  constructor(live) {
    super(live);
    style();
    this.element.classList.add("arrangement");
    this.title.textContent = "Arrangement";
    this.#tabs.cue = make("button", "tab", "Locators");
    this.#tabs.clips = make("button", "tab", "SONG PARTS");
    for (const [source, button] of Object.entries(this.#tabs)) { button.hidden = true; button.onclick = () => this.#choose(source, true); }
    this.title.after(this.#tabs.clips, this.#tabs.cue);
    this.note = make("p", "note");
    this.#row = make("div", "row");
    this.#playhead = make("div", "playhead");
    this.#row.append(this.#playhead);
    this.body.append(this.#row, this.note);
  }

  changed(paths) { if (paths.some(path => WATCH.test(path))) this.build(); }

  async build() {
    const mine = this.clear(), { live } = this;
    this.go({});                                // no pagination: every section is shown at once, sized by its length
    this.#songName ??= await live.get("/live/name").catch(() => "");
    const [cue, track] = await Promise.all([cuePointSections(live), songPartsTrack(live)]);
    const clips = track ? await clipSections(live, track) : [];
    if (mine !== this.builds) return;
    this.#sections = { cue, clips };
    if (!this.#hasAny()) { this.#source = null; return this.#drawEmpty(); }
    const both = cue.length && clips.length;
    let wanted = both ? this.#stored() : cue.length ? "cue" : "clips";
    if (!this.#sections[wanted]?.length) wanted = cue.length ? "cue" : "clips";
    this.#source = wanted;
    for (const [source, button] of Object.entries(this.#tabs)) {
      button.hidden = !both;
      button.ariaPressed = source === this.#source;
    }
    this.listen("/live/tempo", bpm => { this.#tempo = bpm; this.#relabel(); this.element.style.setProperty("--beat", `${60 / bpm}s`); });
    this.listen("/live/signature_numerator", n => { this.#numerator = n; this.#relabel(); });
    this.listen("/live/signature_denominator", n => { this.#denominator = n; this.#relabel(); });
    this.listen("/live/is_playing", on => this.element.classList.toggle("playing", on));
    this.listen("/live/current_song_time", t => { this.#now = t; this.#schedule(); });
    this.onclear(() => cancelAnimationFrame(this.#raf));
    this.#draw();
  }

  #hasAny() { return this.#sections.cue.length > 0 || this.#sections.clips.length > 0; }

  #stored() {
    try { return localStorage.getItem(KEY(this.#songName)) || (this.#sections.cue.length ? "cue" : "clips"); }
    catch { return this.#sections.cue.length ? "cue" : "clips"; }
  }

  #choose(source, manual) {
    if (!this.#sections[source]?.length || source === this.#source) return;
    this.#source = source;
    if (manual && this.#songName) { try { localStorage.setItem(KEY(this.#songName), source); } catch { /* private browsing, etc.: the choice just does not stick */ } }
    for (const [s, button] of Object.entries(this.#tabs)) button.ariaPressed = s === this.#source;
    this.#draw();
  }

  #drawEmpty() {
    this.element.classList.add("none");
    for (const button of Object.values(this.#tabs)) button.hidden = true;
    this.note.textContent = "No locators, and no track with “song parts” in its name. Mark up the arrangement in Live to see it here.";
    this.#row.replaceChildren(this.#playhead);
  }

  #draw() {
    this.element.classList.remove("none");
    const sections = this.#sections[this.#source] ?? [];
    this.#row.replaceChildren(this.#playhead);
    this.title.textContent = this.#source === "cue" ? "Arrangement — Locators" : "Arrangement — SONG PARTS";
    // names and lengths are read fresh on every structural rebuild (changed()); a clip renamed
    // or resized in Live while this view stays open is not tracked live, to avoid re-listening
    // to every section's name each time #choose() switches tabs without a full rebuild
    for (const section of sections) {
      const div = make("div", "section"), name = make("span", "name", section.name || "(unnamed)"), length = make("span", "length");
      div.style.flexGrow = Math.max(section.end - section.start, 1e-6);
      div.append(name, length);
      div.dataset.start = section.start;
      div.dataset.end = section.end;
      this.#row.append(div);
    }
    this.#relabel();
    this.#paintPlayhead();
  }

  #relabel() {
    for (const div of this.#row.children) {
      if (!div.classList.contains("section")) continue;
      const start = Number(div.dataset.start), end = Number(div.dataset.end), beats = end - start;
      div.lastElementChild.textContent = `${formatMeasures(beatsToMeasures(beats, this.#numerator, this.#denominator))} · ${formatSeconds(beatsToSeconds(beats, this.#tempo))}`;
    }
  }

  #schedule() {
    if (this.#raf) return;
    this.#raf = requestAnimationFrame(() => { this.#raf = 0; this.#paintPlayhead(); });
  }

  #paintPlayhead() {
    const sections = this.#sections[this.#source] ?? [];
    if (!sections.length) return;
    const total = sections.at(-1).end - sections[0].start, at = this.#now - sections[0].start;
    this.#playhead.style.left = `${Math.min(100, Math.max(0, total > 0 ? (at / total) * 100 : 0))}%`;
    this.#playhead.hidden = total <= 0;
    let current = null;
    for (const div of this.#row.children) {
      if (!div.classList.contains("section")) continue;
      const start = Number(div.dataset.start), end = Number(div.dataset.end);
      const on = this.#now >= start && (this.#now < end || div === this.#row.lastElementChild);
      div.classList.toggle("current", on);
      if (on) current = { div, start };
    }
    if (current) {
      const elapsed = formatSeconds(beatsToSeconds(this.#now - current.start, this.#tempo));
      current.div.title = `${current.div.firstElementChild.textContent} — ${elapsed} in`;
    }
  }
}

let styled = false;

function style() {
  if (styled) return;
  styled = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .block.arrangement .tab { font-size: 13px; }
    .block.arrangement > .body { display: block; position: relative; padding: 4px; }
    .block.arrangement .row { position: relative; display: flex; align-items: stretch; height: 100%; min-height: 56px; gap: 2px; }
    .block.arrangement .section { position: relative; min-width: 24px; display: flex; flex-direction: column; justify-content: center;
      gap: 2px; padding: 4px 8px; overflow: hidden; background: #1d1d21; border-radius: 2px; }
    .block.arrangement .section .name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .block.arrangement .section .length { font-size: 11px; color: #9b9a97; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .block.arrangement .section.current { background: #3a3a40; }
    .block.arrangement.playing .section.current { animation: arrangement-blink var(--beat, .5s) steps(2, jump-none) infinite; }
    @keyframes arrangement-blink { from { filter: brightness(1.35); } to { filter: brightness(.8); } }
    @media (prefers-reduced-motion: reduce) { .block.arrangement.playing .section.current { animation: none; } }
    .block.arrangement .playhead { position: absolute; top: 0; bottom: 0; width: 2px; background: #ff5a36; pointer-events: none; z-index: 1; }
    .block.arrangement.none .row { display: none; }`);
  document.adoptedStyleSheets.push(sheet);
}
