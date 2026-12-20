"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import {
  loadSoundSettings,
  normalizeSoundSettings,
  saveSoundSettings,
  soundDurationMs,
  soundUnitMs,
  type SoundId,
  type SoundRole,
  type SoundSettings,
} from "@/lib/sound-settings";

// How long the context keeps running after a chime, an unlock or a hold. A once
// chime lasts under a second; the rest leaves room for output latency.
export const AUDIO_IDLE_SUSPEND_MS = 1000;
// A chime whose resume() took longer than this is dropped: the browser held
// the context back (a page with no gesture yet, a locked phone), and a chime
// that plays once the user is back announces nothing.
export const AUDIO_STALE_CHIME_MS = 3000;
// The context is made ahead once the page has been quiet this long: since
// mount and since the last pointer, key or wheel input.
export const AUDIO_PREWARM_QUIET_MS = 2000;

function playTone(ctx: AudioContext, id: SoundId, volume: number) {
  if (id === "muted" || volume <= 0) return;
  const now = ctx.currentTime;
  const note = (freq: number, offset: number, duration: number, peak = 0.18, type: OscillatorType = "sine") => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = type;
    osc.frequency.value = freq;
    const t = now + offset;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(Math.max(0.0002, peak * volume), t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.start(t);
    osc.stop(t + duration);
  };
  switch (id) {
    case "dingdong":
      note(523.25, 0, 0.45);
      note(659.25, 0.18, 0.45);
      break;
    case "chime":
      note(987.77, 0, 0.28, 0.24);
      note(1318.51, 0.16, 0.5, 0.22);
      break;
    case "beep":
      note(880, 0, 0.14, 0.22);
      note(880, 0.22, 0.14, 0.22);
      break;
    case "alarm":
      note(880, 0, 0.16, 0.22);
      note(660, 0.2, 0.16, 0.22);
      note(880, 0.4, 0.16, 0.22);
      break;
    default:
      break;
  }
}

export function useAudio() {
  const [settings, setSettings] = useState<SoundSettings>(() => loadSoundSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const enabled = settings.enabled;
  const enabledRef = useRef(enabled);
  useEffect(() => { enabledRef.current = enabled; }, [enabled]);
  const [playingRole, setPlayingRole] = useState<SoundRole | null>(null);

  // Reuse a single AudioContext so it can be resumed if the browser
  // autoplay policy suspends it (contexts created outside user gestures
  // start in "suspended" state and produce no sound). It is suspended while
  // idle, never closed: a running context holds an audio output stream open
  // even when silent (an Android AudioMix wake lock, #1157), and WebKit lets
  // a context resume without a gesture only once it has started in one. Each
  // send's unlock resumes it briefly, so a gesture keeps re-establishing that,
  // and a hold keeps it running while the shown session's run is under way.
  const ctxRef = useRef<AudioContext | null>(null);
  const getCtx = useCallback((): AudioContext | null => {
    if (ctxRef.current && ctxRef.current.state !== "closed") return ctxRef.current;
    try {
      ctxRef.current = new AudioContext();
    } catch {
      return null;
    }
    return ctxRef.current;
  }, []);

  // resume() calls not settled yet; the idle suspend waits for them.
  const resumingRef = useRef(0);
  // Holds taken by holdAudio(); the idle suspend waits for them too.
  const holdsRef = useRef(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const scheduleIdleSuspend = useCallback((ctx: AudioContext) => {
    clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => {
      if (resumingRef.current === 0 && holdsRef.current === 0) ctx.suspend().catch(() => {});
    }, AUDIO_IDLE_SUSPEND_MS);
  }, []);

  // Resume, run `onRunning`, and suspend AUDIO_IDLE_SUSPEND_MS after the last
  // run settled, unless a newer resume or a hold is still outstanding then.
  const runBriefly = useCallback((ctx: AudioContext, onRunning: () => void) => {
    resumingRef.current++;
    const settled = () => {
      resumingRef.current--;
      scheduleIdleSuspend(ctx);
    };
    ctx.resume().then(onRunning).catch(() => {}).then(settled);
  }, [scheduleIdleSuspend]);

  // A browser session's first AudioContext blocks the main thread while Chrome
  // starts its audio service: 160 ms on an M2 Max, any options; later ones,
  // in any page, 1 ms. Made in the send's keydown (the unlock below) it froze
  // that send, so the context is made ahead and left suspended: a context made
  // outside a gesture starts from a later one's resume() in every engine,
  // WebKit too. Ahead means once the page has settled, in an idle callback:
  // made at the first idle moment, the block landed in the first load while
  // the session's read was in flight (the transcript showed 140 ms later), and
  // it must not land in a keystroke either. Input keeps pushing it back; a page
  // in constant use makes the context in the send's gesture, as before. One that
  // starts running at once (Chrome after earlier engagement) is suspended at
  // once, so it holds no output stream open (#1157).
  useEffect(() => {
    if (!enabled) return;
    let lastActivity = Date.now();
    const onActivity = () => { lastActivity = Date.now(); };
    const inputs = ["pointerdown", "keydown", "wheel"] as const;
    for (const type of inputs) window.addEventListener?.(type, onActivity, { capture: true, passive: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let idle: number | undefined;
    const prewarm = () => {
      idle = undefined;
      if (!enabledRef.current || ctxRef.current) return;
      const ctx = getCtx();
      if (ctx?.state === "running" && resumingRef.current === 0 && holdsRef.current === 0) ctx.suspend().catch(() => {});
    };
    const attempt = () => {
      const quietFor = Date.now() - lastActivity;
      const loaded = typeof document === "undefined" || document.readyState === "complete";
      if (quietFor < AUDIO_PREWARM_QUIET_MS || !loaded) {
        timer = setTimeout(attempt, Math.max(100, AUDIO_PREWARM_QUIET_MS - quietFor));
        return;
      }
      if (typeof requestIdleCallback === "function") idle = requestIdleCallback(prewarm, { timeout: 1000 });
      else prewarm();
    };
    timer = setTimeout(attempt, AUDIO_PREWARM_QUIET_MS);
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) cancelIdleCallback(idle);
      for (const type of inputs) window.removeEventListener?.(type, onActivity, { capture: true });
    };
  }, [enabled, getCtx]);

  const unlockAudio = useCallback((force = false) => {
    if (!force && !enabledRef.current) return;
    const ctx = getCtx();
    if (!ctx || ctx.state === "running") return;
    runBriefly(ctx, () => {});
  }, [getCtx, runBriefly]);

  // Playback bookkeeping: one alert at a time; a newer alert replaces the old.
  const playTokenRef = useRef(0);
  const loopTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const labelTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const loopHoldRef = useRef(false);

  const interactionStopRef = useRef<(() => void) | null>(null);

  const clearPlaybackTimers = useCallback(() => {
    clearTimeout(loopTimerRef.current);
    loopTimerRef.current = undefined;
    clearTimeout(labelTimerRef.current);
    labelTimerRef.current = undefined;
    if (loopHoldRef.current) {
      loopHoldRef.current = false;
      holdsRef.current = Math.max(0, holdsRef.current - 1);
    }
    if (interactionStopRef.current) {
      interactionStopRef.current();
      interactionStopRef.current = null;
    }
  }, []);

  const finishPlayback = useCallback((token?: number, suspendAfter = true) => {
    if (token !== undefined && token !== playTokenRef.current) return;
    clearPlaybackTimers();
    setPlayingRole(null);
    const ctx = ctxRef.current;
    if (suspendAfter && ctx) scheduleIdleSuspend(ctx);
  }, [clearPlaybackTimers, scheduleIdleSuspend]);

  const stopSound = useCallback(() => {
    playTokenRef.current += 1;
    finishPlayback();
  }, [finishPlayback]);

  const updateSettings = useCallback((patch: Partial<SoundSettings>) => {
    const next = normalizeSoundSettings({ ...settingsRef.current, ...patch });
    const wasEnabled = settingsRef.current.enabled;
    settingsRef.current = next;
    enabledRef.current = next.enabled;
    saveSoundSettings(next);
    setSettings(next);
    // Turning the alert off silences whatever is still sounding at once.
    if (wasEnabled && !next.enabled) stopSound();
    return next;
  }, [stopSound]);

  const toggle = useCallback(() => {
    const next = !settingsRef.current.enabled;
    if (next) unlockAudio(true);
    updateSettings({ enabled: next });
    if (!next) ctxRef.current?.suspend().catch(() => {});
  }, [unlockAudio, updateSettings]);

  // Keep the context running until the returned release is called: while a
  // run is under way, so its chime still plays on a locked phone, where
  // Firefox for Android leaves the resume() of a suspended context pending.
  const holdAudio = useCallback(() => {
    holdsRef.current++;
    clearTimeout(idleTimerRef.current);
    if (enabledRef.current) {
      const ctx = getCtx();
      if (ctx && ctx.state !== "running") runBriefly(ctx, () => {});
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holdsRef.current--;
      if (ctxRef.current) scheduleIdleSuspend(ctxRef.current);
    };
  }, [getCtx, runBriefly, scheduleIdleSuspend]);

  const playRole = useCallback((role: SoundRole, preview = false) => {
    if (!preview && !settingsRef.current.enabled) return;
    const ctx = getCtx();
    if (!ctx) return;
    clearPlaybackTimers();
    playTokenRef.current += 1;
    const token = playTokenRef.current;
    const requestedAt = Date.now();
    const current = settingsRef.current;
    const id = role === "done" ? current.doneId : current.failId;
    if (id === "muted" || soundUnitMs(id) === 0) {
      setPlayingRole(null);
      return;
    }
    const durationMs = preview ? 0 : soundDurationMs(current);
    const unitMs = soundUnitMs(id);
    // Any click/keystroke anywhere in the app stops a ringing alert (one-shot
    // previews included); the listener is removed as soon as playback ends.
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      const stopOnInteraction = () => stopSound();
      document.addEventListener("pointerdown", stopOnInteraction, true);
      document.addEventListener("keydown", stopOnInteraction, true);
      interactionStopRef.current = () => {
        document.removeEventListener("pointerdown", stopOnInteraction, true);
        document.removeEventListener("keydown", stopOnInteraction, true);
      };
    }
    runBriefly(ctx, () => {
      if (token !== playTokenRef.current) return;
      if (!preview && !settingsRef.current.enabled) return;
      if (Date.now() - requestedAt > AUDIO_STALE_CHIME_MS) return;
      try {
        playTone(ctx, id, settingsRef.current.volume);
      } catch {
        // AudioContext not available
      }
      setPlayingRole(role);
      if (durationMs > 0) {
        // A repeating alert holds the context open until its duration ends or
        // the reader stops it.
        if (!loopHoldRef.current) {
          loopHoldRef.current = true;
          holdsRef.current++;
          clearTimeout(idleTimerRef.current);
        }
        const startedAt = Date.now();
        const step = () => {
          if (token !== playTokenRef.current || !settingsRef.current.enabled) {
            finishPlayback(token);
            return;
          }
          const elapsed = Date.now() - startedAt;
          if (Number.isFinite(durationMs) && elapsed + unitMs >= durationMs) {
            loopTimerRef.current = setTimeout(() => finishPlayback(token), Math.max(40, durationMs - elapsed));
            return;
          }
          try {
            playTone(ctx, id, settingsRef.current.volume);
          } catch {
            // AudioContext not available
          }
          loopTimerRef.current = setTimeout(step, Math.max(60, unitMs));
        };
        // The first unit was just played above; schedule the rest.
        if (Number.isFinite(durationMs) && unitMs >= durationMs) {
          loopTimerRef.current = setTimeout(() => finishPlayback(token), durationMs);
        } else {
          loopTimerRef.current = setTimeout(step, Math.max(60, unitMs));
        }
      } else {
        labelTimerRef.current = setTimeout(() => {
          if (token === playTokenRef.current) setPlayingRole(null);
        }, Math.max(120, unitMs));
      }
    });
  }, [clearPlaybackTimers, finishPlayback, getCtx, runBriefly, stopSound]);

  const playDone = useCallback(() => playRole("done"), [playRole]);
  const playFail = useCallback(() => playRole("fail"), [playRole]);
  const previewSound = useCallback((role: SoundRole) => playRole(role, true), [playRole]);

  useEffect(() => () => {
    playTokenRef.current += 1;
    clearPlaybackTimers();
  }, [clearPlaybackTimers]);

  return {
    soundEnabled: enabled,
    soundSettings: settings,
    updateSoundSettings: updateSettings,
    playingRole,
    onSoundToggle: toggle,
    playDoneSound: playDone,
    playFailSound: playFail,
    previewSound,
    stopSound,
    unlockAudio,
    holdAudio,
    soundEnabledRef: enabledRef,
  };
}
