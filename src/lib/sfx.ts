/**
 * Interface sounds.
 *
 * Synthesised with the Web Audio API instead of shipping audio files: no
 * assets to load, no decoder start-up, and the tones can stay short and quiet.
 * A click costs two oscillator nodes that stop themselves.
 */
import { useEffect } from "react";

export type InterfaceSound = "click" | "toggleOn" | "toggleOff" | "open";

let context: AudioContext | null = null;
let enabled = true;
let lastPlayedAt = 0;

/** Called once from the config; every player checks the current value. */
export function setInterfaceSoundsEnabled(next: boolean) {
  enabled = next;
}

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!context) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      context = new Ctor();
    } catch {
      return null;
    }
  }
  // Browsers suspend the context until the first real user gesture.
  if (context.state === "suspended") void context.resume();
  return context;
}

interface Tone {
  frequency: number;
  duration: number;
  gain: number;
  /** Pitch the tone glides to; omitted keeps a steady note. */
  glideTo?: number;
  delay?: number;
  type?: OscillatorType;
}

function playTone(ctx: AudioContext, spec: Tone) {
  const start = ctx.currentTime + (spec.delay ?? 0);
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();

  osc.type = spec.type ?? "triangle";
  osc.frequency.setValueAtTime(spec.frequency, start);
  if (spec.glideTo) {
    osc.frequency.exponentialRampToValueAtTime(spec.glideTo, start + spec.duration);
  }

  // Short attack, exponential decay: reads as a soft tick, not a beep.
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.exponentialRampToValueAtTime(spec.gain, start + 0.006);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + spec.duration);

  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + spec.duration + 0.02);
}

const RECIPES: Record<InterfaceSound, Tone[]> = {
  click: [
    { frequency: 880, duration: 0.055, gain: 0.05, glideTo: 620 },
    { frequency: 1320, duration: 0.028, gain: 0.018, delay: 0.004, type: "sine" },
  ],
  toggleOn: [
    { frequency: 620, duration: 0.06, gain: 0.045 },
    { frequency: 930, duration: 0.08, gain: 0.038, delay: 0.05 },
  ],
  toggleOff: [
    { frequency: 700, duration: 0.06, gain: 0.045 },
    { frequency: 470, duration: 0.08, gain: 0.038, delay: 0.05 },
  ],
  open: [{ frequency: 520, duration: 0.11, gain: 0.045, glideTo: 780 }],
};

export function playInterfaceSound(kind: InterfaceSound) {
  if (!enabled) return;
  const ctx = audio();
  if (!ctx) return;

  // A held key or a fast double click must not stack into a buzz.
  const now = performance.now();
  if (now - lastPlayedAt < 30) return;
  lastPlayedAt = now;

  for (const spec of RECIPES[kind]) playTone(ctx, spec);
}

/** Elements that feel like "a control was pressed". */
const CONTROL_SELECTOR = [
  "button",
  "a[href]",
  'summary',
  '[role="button"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
].join(", ");

/**
 * Plays a soft tick for every press in the launcher and keeps the module in
 * sync with the "Klick-Töne" setting. One listener at the document level means
 * new buttons get sounds without touching their components.
 */
export function useInterfaceSounds(on: boolean) {
  useEffect(() => {
    setInterfaceSoundsEnabled(on);
  }, [on]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (event.button !== 0 || !event.isPrimary) return;
      const target = event.target;
      if (!(target instanceof Element)) return;

      const control = target.closest(CONTROL_SELECTOR);
      if (!control) return;
      if (control.matches(":disabled") || control.getAttribute("aria-disabled") === "true") {
        return;
      }

      const toggling =
        control.getAttribute("role") === "switch" ||
        control.matches('input[type="checkbox"], input[type="radio"]');
      if (!toggling) {
        playInterfaceSound("click");
        return;
      }

      // pointerdown fires before the state flips, so this is the old value.
      const checked =
        control.getAttribute("aria-checked") === "true" ||
        (control as HTMLInputElement).checked === true;
      playInterfaceSound(checked ? "toggleOff" : "toggleOn");
    }

    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);
}
