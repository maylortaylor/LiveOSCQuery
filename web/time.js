// SPDX-FileCopyrightText: 2026 Julien Bayle
// SPDX-License-Identifier: MIT

/**
 * Beats, as Live's object model gives them (current_song_time, a cue
 * point's time, a clip's start_time/end_time), converted to seconds and to
 * measures: nothing in app/ does this conversion today, and nothing in web/
 * did before arrangement.js.
 */

/** A beat is always a quarter note in Live's API, whatever the time signature's denominator says. */
export const beatsToSeconds = (beats, tempo) => beats * 60 / tempo;

export const beatsPerMeasure = (signatureNumerator, signatureDenominator) => signatureNumerator * 4 / signatureDenominator;

export const beatsToMeasures = (beats, signatureNumerator, signatureDenominator) =>
  beats / beatsPerMeasure(signatureNumerator, signatureDenominator);

/** "1:05.3": minutes, if any, then seconds to one decimal. */
export function formatSeconds(seconds) {
  const sign = seconds < 0 ? "-" : "", s = Math.abs(seconds), minutes = Math.floor(s / 60);
  const rest = (s - minutes * 60).toFixed(1).padStart(4, "0");
  return minutes ? `${sign}${minutes}:${rest}` : `${sign}${s.toFixed(1)}s`;
}

/** "12 measures" / "1 measure", rounded to one decimal when it is not whole. */
export function formatMeasures(measures) {
  const rounded = Math.round(measures * 10) / 10, text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} measure${rounded === 1 ? "" : "s"}`;
}
