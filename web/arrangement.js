// SPDX-FileCopyrightText: 2026 Julien Bayle
// SPDX-License-Identifier: MIT

/**
 * The arrangement's sections, one row per section in a scrollable list: from
 * Song.cue_points (locators), or from the clips of a track named "song parts"
 * (any case, anywhere in the name) laid end to end across the arrangement --
 * whichever a project actually uses. Read-only: nothing here writes back
 * into Live. Each row is tinted the clip's own colour (locators have none, so
 * that source stays neutral), shows its length in seconds and in measures,
 * and the section playing is lit, flashes while the transport runs, and
 * fills with a bar for how far it has got.
 *
 *     const block = new Arrangement(live);
 */
import { Block, make } from "./block.js";
import { hex, value } from "./live.js";
import { beatsToMeasures, beatsToSeconds, formatMeasures, formatSeconds } from "./time.js";

const TRACK_NAME = /song parts/i;
// structural changes worth a rebuild: the track list (a track renamed into or out of
// matching "song parts"), a track's arrangement clips, or the song's cue points
const WATCH = /^\/(live(\/(tracks(\/\d+(\/arrangement_clips(\/\d+)?)?)?|cue_points(\/\d+)?)?)?)?$/;
const KEY = name => `liveoscquery-arrangement-source:${name}`;
const DEFAULT_COLOR = "#1d1d21";

/** Pads.js's own rule of thumb for when a background needs dark text instead of light. */
const dark = color => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  return r * 0.3 + g * 0.59 + b * 0.11 > 110;
};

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
    return { address: c.address, name: c.name, start: c.time, end, color: null };   // locators carry no colour in Live
  });
}

const STEP = 32;    // as Mixer's own #strips() probes tracks: description() alone, not the whole subtree

/** The first track whose name matches, probed a batch of description()s at a time -- cheap, unlike
 * node("/live/tracks"), which would pull every track's entire subtree (devices, clips, sends...)
 * just to read a name. */
async function songPartsTrack(live) {
  for (let first = 0; ; first += STEP) {
    const addresses = Array.from({ length: STEP }, (_, i) => `/live/tracks/${first + i}`);
    const names = await Promise.all(addresses.map(address => live.description(address).catch(() => undefined)));
    const hit = names.findIndex(name => typeof name === "string" && TRACK_NAME.test(name));
    if (hit >= 0) return addresses[hit];
    if (names.at(-1) === undefined) return null;     // ran out of tracks
  }
}

async function clipSections(live, track) {
  const node = await live.node(`${track}/arrangement_clips`).catch(() => undefined);
  return Object.entries(node?.CONTENTS ?? {})
    .map(([n, clip]) => ({ address: `${track}/arrangement_clips/${n}`, name: value(clip, "name") ?? "",
                          start: Number(value(clip, "start_time")), end: Number(value(clip, "end_time")),
                          color: typeof value(clip, "color") === "number" ? hex(value(clip, "color")) : null }))
    .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
    .sort((a, b) => a.start - b.start);
}

export class Arrangement extends Block {
  #sections = { cue: [], clips: [] };
  #source = null;          // "cue" | "clips", once a build has run
  #songName = null;
  #tabs = {};
  #list;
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
    this.#list = make("div", "list");
    this.body.append(this.#list, this.note);
  }

  changed(paths) { if (paths.some(path => WATCH.test(path))) this.build(); }

  async build() {
    const mine = this.clear(), { live } = this;
    this.go({});                                // no pagination: the list scrolls instead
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
    this.#list.replaceChildren();
  }

  #draw() {
    this.element.classList.remove("none");
    this.note.textContent = "";
    const sections = this.#sections[this.#source] ?? [];
    this.title.textContent = this.#source === "cue" ? "Arrangement — Locators" : "Arrangement — SONG PARTS";
    // names, colours and lengths are read fresh on every structural rebuild (changed()); a clip
    // renamed, recoloured or resized in Live while this view stays open is not tracked live, to
    // avoid re-listening to every section each time #choose() switches tabs without a rebuild
    this.#list.replaceChildren(...sections.map(section => {
      const row = make("div", "section"), fill = make("div", "fill");
      const name = make("span", "name", section.name || "(unnamed)"), length = make("span", "length");
      const color = section.color ?? DEFAULT_COLOR;
      row.style.setProperty("--color", color);
      row.classList.toggle("dark", dark(color));
      row.append(fill, name, length);
      row.dataset.start = section.start;
      row.dataset.end = section.end;
      return row;
    }));
    this.#relabel();
    this.#paintCurrent();
  }

  #relabel() {
    for (const div of this.#list.children) {
      const start = Number(div.dataset.start), end = Number(div.dataset.end), beats = end - start;
      div.querySelector(".length").textContent = `${formatMeasures(beatsToMeasures(beats, this.#numerator, this.#denominator))} · ${formatSeconds(beatsToSeconds(beats, this.#tempo))}`;
    }
  }

  #schedule() {
    if (this.#raf) return;
    this.#raf = requestAnimationFrame(() => { this.#raf = 0; this.#paintCurrent(); });
  }

  #paintCurrent() {
    for (const div of this.#list.children) {
      const start = Number(div.dataset.start), end = Number(div.dataset.end);
      const on = this.#now >= start && (this.#now < end || div === this.#list.lastElementChild);
      div.classList.toggle("current", on);
      div.classList.toggle("past", !on && this.#now >= end);     // played already: muted, so what's left stands out
      const fill = div.querySelector(".fill");
      if (!on) { fill.style.width = "0%"; continue; }
      fill.style.width = `${Math.min(100, Math.max(0, end > start ? ((this.#now - start) / (end - start)) * 100 : 0))}%`;
      div.title = `${div.querySelector(".name").textContent} — ${formatSeconds(beatsToSeconds(this.#now - start, this.#tempo))} in`;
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
    .block.arrangement .list { height: 100%; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
    .block.arrangement .section { position: relative; flex: none; min-height: 40px; display: flex; align-items: center;
      justify-content: space-between; gap: 8px; padding: 0 12px; overflow: hidden; border-radius: 2px;
      background: var(--color, #1d1d21); color: #f0efec; }
    .block.arrangement .section.dark { color: #000; }
    .block.arrangement .section .fill { position: absolute; inset: 0; width: 0%; background: rgba(255, 255, 255, .25); pointer-events: none; }
    .block.arrangement .section.dark .fill { background: rgba(0, 0, 0, .18); }
    .block.arrangement .section .name, .block.arrangement .section .length { position: relative; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .block.arrangement .section .name { font-weight: 600; }
    .block.arrangement .section .length { font-size: 11px; opacity: .75; flex: none; }
    .block.arrangement .section.current { outline: 2px solid #f0efec; outline-offset: -2px; }
    .block.arrangement.playing .section.current { animation: arrangement-breathe calc(var(--beat, .5s) * 4) ease-in-out infinite; }
    @keyframes arrangement-breathe {
      0%, 100% { filter: brightness(1) saturate(1); box-shadow: 0 0 0 0 rgba(240, 239, 236, 0) inset; }
      50% { filter: brightness(1.18) saturate(1.15); box-shadow: 0 0 18px 1px rgba(240, 239, 236, .45) inset; }
    }
    .block.arrangement .section.past { filter: saturate(.3) brightness(.55); }
    @media (prefers-reduced-motion: reduce) { .block.arrangement.playing .section.current { animation: none; } }`);
  document.adoptedStyleSheets.push(sheet);
}
