import { useEffect, useRef, useState } from "react";
import type { TrackMix } from "@/lib/api";
import { mediaUrl } from "@/lib/store";

type Graph = { master: GainNode; gains: GainNode[] };

export type TrackMixOptions = {
  clipId: string;
  tracks: number;
  bust?: number | string;
  mix: TrackMix[];
  mixAudio: boolean;
  volume: number;
  muted: boolean;
  onFallback?: () => void;
};

// <video> only plays the first audio track, so every track plays from its own element through a gain,
// summed like the export's mix. the video stays the clock, the tracks follow it
export function useTrackMix(video: HTMLVideoElement | null, { clipId, tracks, bust, mix, mixAudio, volume, muted, onFallback }: TrackMixOptions) {
  const [ready, setReady] = useState(false);
  const graph = useRef<Graph | null>(null);
  const latest = useRef({ mix, mixAudio, volume, muted, onFallback });
  latest.current = { mix, mixAudio, volume, muted, onFallback };

  const applyGains = (g: Graph) => {
    const { mix: mList, mixAudio: sumAll, volume: vol, muted: isMuted } = latest.current;
    g.master.gain.value = isMuted ? 0 : vol;
    let firstUnmuted = -1;
    if (!sumAll) {
      for (let i = 0; i < g.gains.length; i++) {
        const m = mList.find((x) => x.index === i);
        if (!m?.muted) {
          firstUnmuted = i;
          break;
        }
      }
    }
    g.gains.forEach((n, i) => {
      const m = mList.find((x) => x.index === i);
      const audible = sumAll ? !m?.muted : i === firstUnmuted;
      n.gain.value = !audible ? 0 : m ? m.volume : 1;
    });
  };

  useEffect(() => {
    setReady(false);
    if (!video || !clipId || tracks < 1) return;
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.connect(ctx.destination);
    const els: HTMLAudioElement[] = [];
    const gains: GainNode[] = [];
    let loaded = 0;
    let live = false;
    let dead = false;
    let drift: number | null = null;

    const stopDrift = () => {
      if (drift !== null) {
        window.clearInterval(drift);
        drift = null;
      }
    };
    const dispose = () => {
      if (dead) return;
      dead = true;
      live = false;
      stopDrift();
      graph.current = null;
      for (const a of els) {
        a.removeEventListener("canplay", onCanPlay);
        a.removeEventListener("error", fail);
        a.pause();
        a.removeAttribute("src");
        a.load();
      }
      void ctx.close();
    };
    const fail = () => {
      if (dead) return;
      dispose();
      setReady(false);
      latest.current.onFallback?.();
    };
    const sync = (seek: boolean) => {
      if (!live) return;
      const stop = video.paused || video.seeking || video.readyState < 3;
      if (stop) stopDrift();
      else if (drift === null) drift = window.setInterval(() => sync(false), 250);
      for (const a of els) {
        a.playbackRate = video.playbackRate;
        const pastEnd = isFinite(a.duration) && a.duration > 0 && video.currentTime >= a.duration;
        if (stop || pastEnd) {
          if (!a.paused) a.pause();
        } else {
          const off = a.currentTime - video.currentTime;
          // seeking an audio element clicks, so small drift is pulled back by speed instead
          if (seek || a.ended || Math.abs(off) > 0.3) a.currentTime = video.currentTime;
          else if (Math.abs(off) > 0.03) a.playbackRate = video.playbackRate * (off > 0 ? 0.97 : 1.03);
          if (a.paused) {
            ctx.resume().catch(fail);
            a.play().catch((err) => {
              if (err?.name !== "AbortError") fail();
            });
          }
        }
      }
    };
    const onCanPlay = () => {
      if (dead || ++loaded < tracks) return;
      live = true;
      const g = { master, gains };
      applyGains(g);
      graph.current = g;
      setReady(true);
      sync(true);
    };

    for (let i = 0; i < tracks; i++) {
      const a = new Audio();
      a.crossOrigin = "anonymous";
      a.preload = "auto";
      const g = ctx.createGain();
      ctx.createMediaElementSource(a).connect(g);
      g.connect(master);
      a.addEventListener("canplay", onCanPlay, { once: true });
      a.addEventListener("error", fail);
      a.src = mediaUrl("track", `${clipId}.${i}`, bust);
      els.push(a);
      gains.push(g);
    }

    const onSeek = () => sync(true);
    const onState = () => sync(false);
    const seekEvents = ["seeking", "seeked", "play"];
    const stateEvents = ["playing", "pause", "ended", "waiting", "ratechange"];
    seekEvents.forEach((e) => video.addEventListener(e, onSeek));
    stateEvents.forEach((e) => video.addEventListener(e, onState));

    return () => {
      seekEvents.forEach((e) => video.removeEventListener(e, onSeek));
      stateEvents.forEach((e) => video.removeEventListener(e, onState));
      dispose();
    };
  }, [video, clipId, tracks, bust]);

  useEffect(() => {
    const g = graph.current;
    if (g) applyGains(g);
  }, [ready, mix, mixAudio, volume, muted]);

  return ready;
}
