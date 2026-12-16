#!/usr/bin/env python3
"""Synthesizes an energetic 128 BPM Future House / Melodic Tech promo track synced to video cuts."""
from __future__ import annotations

import json
import math
import sys
import wave
from pathlib import Path

import numpy as np

SR = 48000


def fft_filter(sig: np.ndarray, low_hz: float | None = None, high_hz: float | None = None) -> np.ndarray:
    """Vectorized zero-phase FFT bandpass/lowpass/highpass filter."""
    n = sig.shape[-1]
    freqs = np.fft.rfftfreq(n, 1.0 / SR)
    mask = np.ones_like(freqs)
    if low_hz is not None and low_hz > 0:
        # Smooth 2nd-order-like roll-in
        mask *= 1.0 / np.sqrt(1.0 + (low_hz / np.maximum(freqs, 1e-3)) ** 4)
        mask[0] = 0.0
    if high_hz is not None and high_hz > 0:
        mask *= 1.0 / np.sqrt(1.0 + (freqs / high_hz) ** 4)
    spec = np.fft.rfft(sig, axis=-1)
    return np.fft.irfft(spec * mask, n=n, axis=-1)


def saw_wave(phase: np.ndarray) -> np.ndarray:
    return 2.0 * (phase - np.floor(phase + 0.5))


def main() -> None:
    if len(sys.argv) < 3:
        raise SystemExit("Usage: music.py <music_meta.json> <output.wav>")

    meta = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out_wav = Path(sys.argv[2])
    out_wav.parent.mkdir(parents=True, exist_ok=True)

    bpm = float(meta.get("bpm", 128.0))
    total_sec = float(meta.get("total_sec", 30.0))
    cuts = [float(x) for x in meta.get("cuts", [])]
    clicks = [float(x) for x in meta.get("clicks", [])]

    n_samples = int(round(total_sec * SR))
    t = np.arange(n_samples, dtype=np.float64) / SR
    beat_s = 60.0 / bpm
    bar_s = 4.0 * beat_s

    rng = np.random.default_rng(42)

    # 1. Sidechain envelope (smooth duck on every quarter-note beat)
    beat_pos = (t / beat_s) % 1.0
    duck_recovery = np.clip(beat_pos / 0.65, 0.0, 1.0)
    sidechain = 0.22 + 0.78 * (duck_recovery ** 0.75)

    # 2. 4-on-the-floor Kick (skip last 2 beats before end-card drop, hit big on drop)
    drop_t = cuts[-1] if cuts else (total_sec - 3.75)
    kick = np.zeros(n_samples, dtype=np.float64)
    n_beats = int(math.ceil(total_sec / beat_s))
    for b in range(n_beats):
        bt = b * beat_s
        # Build tension right before the final end-card drop, and stop kick after beat 60
        if drop_t - 2.1 * beat_s <= bt < drop_t - 0.05 * beat_s:
            continue
        if bt >= drop_t + 0.1 * beat_s:
            continue
        s0 = int(round(bt * SR))
        klen = min(int(0.24 * SR), n_samples - s0)
        if klen <= 0:
            continue
        kt = np.arange(klen, dtype=np.float64) / SR
        freq = 46.0 + 119.0 * np.exp(-kt / 0.032)
        phase = 2.0 * np.pi * np.cumsum(freq) / SR
        body = np.sin(phase) * np.exp(-kt / 0.14)
        click_tap = np.sin(2.0 * np.pi * 2400.0 * kt) * np.exp(-kt / 0.004) * 0.35
        env_in = np.minimum(kt / 0.0015, 1.0)
        k_sig = np.tanh((body + click_tap) * 1.45) * env_in
        if abs(bt - drop_t) < 0.08:
            k_sig *= 1.15
        kick[s0 : s0 + klen] += k_sig * 0.78

    # 3. Clap & Snare on beats 2 and 4 (+ snare fill before end card)
    drums_st = np.zeros((2, n_samples), dtype=np.float64)
    clap_raw = rng.standard_normal(int(0.22 * SR))
    clap_bp = fft_filter(clap_raw, 950.0, 4800.0)
    for b in range(n_beats):
        bt = b * beat_s
        if bt >= drop_t - 0.05:
            continue
        if b % 2 == 1:
            s0 = int(round(bt * SR))
            clen = min(int(0.18 * SR), n_samples - s0)
            if clen > 0:
                ct = np.arange(clen, dtype=np.float64) / SR
                # Multi-tap clap transient + tail
                c_env = (
                    0.5 * np.exp(-np.abs(ct - 0.000) / 0.006)
                    + 0.45 * np.exp(-np.abs(ct - 0.011) / 0.006)
                    + 0.85 * np.exp(-ct / 0.095)
                )
                body = np.sin(2.0 * np.pi * np.cumsum(125.0 + 85.0 * np.exp(-ct / 0.02)) / SR) * np.exp(-ct / 0.055)
                delay_s = int(0.006 * SR)
                c_l = clap_bp[:clen] * c_env * 0.42 + body * 0.28
                c_r = np.roll(clap_bp[:clen], delay_s) * c_env * 0.42 + body * 0.28
                drums_st[0, s0 : s0 + clen] += c_l
                drums_st[1, s0 : s0 + clen] += c_r

    # Tension snare fill in the half-bar before drop_t
    for i in range(4):
        ft = drop_t - (4 - i) * (beat_s * 0.25)
        if ft > 0:
            s0 = int(round(ft * SR))
            flen = min(int(0.10 * SR), n_samples - s0)
            if flen > 0:
                ft_arr = np.arange(flen, dtype=np.float64) / SR
                gain = 0.22 + 0.14 * i
                s_hit = clap_bp[:flen] * np.exp(-ft_arr / 0.045) * gain
                drums_st[0, s0 : s0 + flen] += s_hit
                drums_st[1, s0 : s0 + flen] += np.roll(s_hit, int(0.004 * SR))

    # 4. Crisp 16th Hi-Hats + Off-beat Open Hat
    hat_noise = fft_filter(rng.standard_normal(int(0.20 * SR)), 6500.0, 16500.0)
    sixteenth_s = beat_s / 4.0
    n_16ths = int(math.ceil(total_sec / sixteenth_s))
    hat_vel = [0.45, 0.22, 0.72, 0.30]
    for s_idx in range(n_16ths):
        st = s_idx * sixteenth_s
        if st >= drop_t - 0.05:
            continue
        s0 = int(round(st * SR))
        is_offbeat = (s_idx % 4) == 2
        hlen = min(int((0.15 if is_offbeat else 0.045) * SR), n_samples - s0)
        if hlen <= 0:
            continue
        ht = np.arange(hlen, dtype=np.float64) / SR
        decay = 0.075 if is_offbeat else 0.018
        vel = hat_vel[s_idx % 4] * (0.28 if is_offbeat else 0.16)
        h_sig = hat_noise[:hlen] * np.exp(-ht / decay) * vel
        pan_l = 0.65 if (s_idx % 2 == 0) else 0.48
        pan_r = 1.0 - pan_l + 0.15
        drums_st[0, s0 : s0 + hlen] += h_sig * pan_l
        drums_st[1, s0 : s0 + hlen] += h_sig * pan_r

    # 5. Warm Detuned Supersaw Chords (Fm9 -> DbMaj7 -> AbMaj7 -> Eb6/9)
    chords_hz = [
        [174.61, 207.65, 261.63, 311.13, 392.00],  # Fm9
        [138.59, 174.61, 207.65, 261.63, 349.23],  # DbMaj7
        [207.65, 261.63, 311.13, 392.00, 415.30],  # AbMaj7
        [155.56, 196.00, 233.08, 261.63, 349.23],  # Eb6/9
    ]
    detune_cents = [-14.0, -7.0, 0.0, 7.0, 14.0]
    pan_voices = [
        (0.85, 0.35),
        (0.70, 0.55),
        (0.60, 0.60),
        (0.55, 0.70),
        (0.35, 0.85),
    ]
    chords_st = np.zeros((2, n_samples), dtype=np.float64)
    n_bars = int(math.ceil(total_sec / bar_s))
    for bar in range(n_bars):
        b0 = int(round(bar * bar_s * SR))
        b1 = min(int(round((bar + 1) * bar_s * SR)), n_samples)
        if b1 <= b0:
            continue
        bt = np.arange(b1 - b0, dtype=np.float64) / SR
        notes = chords_hz[bar % len(chords_hz)]
        bar_l = np.zeros(b1 - b0, dtype=np.float64)
        bar_r = np.zeros(b1 - b0, dtype=np.float64)
        for f0 in notes:
            for dc, (pl, pr) in zip(detune_cents, pan_voices):
                f = f0 * (2.0 ** (dc / 1200.0))
                rand_ph = rng.uniform(0.0, 1.0)
                w = saw_wave(f * bt + rand_ph)
                bar_l += w * pl
                bar_r += w * pr
        # Normalize & smooth bar edges
        norm = 0.045
        fade = np.minimum(bt / 0.015, 1.0) * np.minimum((bt[-1] - bt + 1.0 / SR) / 0.015, 1.0)
        cutoff = 1850.0 if bar < 8 else (3100.0 if bar < 14 else 1650.0)
        chords_st[0, b0:b1] = fft_filter(bar_l * norm * fade, 130.0, cutoff)
        chords_st[1, b0:b1] = fft_filter(bar_r * norm * fade, 130.0, cutoff)

    chords_st *= sidechain[None, :]

    # 6. Bouncy Syncopated Bassline (Fm -> Db -> Ab -> Eb)
    bass_roots = [43.65, 69.30, 51.91, 77.78]
    # 16th-note groove pattern within each bar (start_16th, dur_16ths)
    bass_pat = [
        (0, 1.5), (2, 1.5), (4, 1.5), (6, 1.5),
        (8, 1.5), (10, 1.5), (12, 1.5), (14, 1.0), (15, 0.8),
    ]
    bass_mono = np.zeros(n_samples, dtype=np.float64)
    for bar in range(n_bars):
        if bar * bar_s >= drop_t + 0.1 * beat_s:
            # Let only a warm sustained root hit on the end card bar
            s0 = int(round(drop_t * SR))
            blen = min(int(2.4 * SR), n_samples - s0)
            if blen > 0:
                bt = np.arange(blen, dtype=np.float64) / SR
                f = bass_roots[bar % len(bass_roots)]
                env = np.minimum(bt / 0.01, 1.0) * np.exp(-bt / 1.4)
                bass_mono[s0 : s0 + blen] += (np.sin(2.0 * np.pi * f * bt) * 0.5 + saw_wave(f * bt) * 0.22) * env
            continue
        f = bass_roots[bar % len(bass_roots)]
        for st_16, dur_16 in bass_pat:
            nt = bar * bar_s + st_16 * sixteenth_s
            if nt >= drop_t - 0.1 * beat_s:
                continue
            s0 = int(round(nt * SR))
            nlen = min(int(dur_16 * sixteenth_s * SR), n_samples - s0)
            if nlen <= 0:
                continue
            bt = np.arange(nlen, dtype=np.float64) / SR
            env = np.minimum(bt / 0.005, 1.0) * np.exp(-bt / 0.13) * np.minimum((bt[-1] - bt + 1.0 / SR) / 0.01, 1.0)
            sub = np.sin(2.0 * np.pi * f * bt) * 0.55
            harm = saw_wave(f * bt) * 0.35 + saw_wave(2.0 * f * bt) * 0.15
            bass_mono[s0 : s0 + nlen] += (sub + harm) * env

    bass_mono = fft_filter(bass_mono, 32.0, 520.0) * sidechain * 0.72

    # 7. Catchy Pluck Lead / Arp in F minor + Stereo Dotted-8th Delay
    # Notes in Hz: F4=349.23, Ab4=415.30, Bb4=466.16, C5=523.25, Eb5=622.25, F5=698.46
    F4, Ab4, Bb4, C5, Eb5, F5 = 349.23, 415.30, 466.16, 523.25, 622.25, 698.46
    arp_motif = [
        (0, F4), (2, Ab4), (3, C5), (6, Eb5), (8, C5), (10, Bb4), (12, Ab4), (14, C5),
        (16, F5), (18, Eb5), (19, C5), (22, Ab4), (24, Bb4), (26, C5), (28, Eb5), (30, F5),
    ]
    lead_dry = np.zeros(n_samples, dtype=np.float64)
    n_pairs = int(math.ceil(total_sec / (2 * bar_s)))
    for pair in range(n_pairs):
        for st_16, freq in arp_motif:
            nt = pair * 2 * bar_s + st_16 * sixteenth_s
            if nt >= drop_t + 0.05:
                continue
            s0 = int(round(nt * SR))
            plen = min(int(0.24 * SR), n_samples - s0)
            if plen <= 0:
                continue
            pt = np.arange(plen, dtype=np.float64) / SR
            fm_idx = 2.4 * np.exp(-pt / 0.025)
            mod = np.sin(2.0 * np.pi * freq * 2.0 * pt)
            tone = np.sin(2.0 * np.pi * freq * pt + fm_idx * mod) + 0.35 * saw_wave(freq * pt) * np.exp(-pt / 0.04)
            env = np.minimum(pt / 0.003, 1.0) * np.exp(-pt / 0.11)
            lead_dry[s0 : s0 + plen] += tone * env * 0.22

    lead_dry = fft_filter(lead_dry, 240.0, 5200.0)
    d1 = int(round(0.75 * beat_s * SR))
    d2 = int(round(1.50 * beat_s * SR))
    lead_l = lead_dry.copy()
    lead_r = lead_dry.copy()
    if d1 < n_samples:
        lead_l[d1:] += lead_dry[:-d1] * 0.42
    if d2 < n_samples:
        lead_r[d2:] += lead_dry[:-d2] * 0.34
    lead_st = np.vstack([lead_l, lead_r]) * sidechain[None, :]

    # 8. Cut-Synced Risers, Impacts & Subtle UI Click Ticks
    fx_st = np.zeros((2, n_samples), dtype=np.float64)
    riser_noise = fft_filter(rng.standard_normal(int(0.50 * SR)), 500.0, 9500.0)
    for idx, ct_sec in enumerate(cuts):
        # Upward whoosh 0.42s into cut
        rlen = int(0.42 * SR)
        r0 = int(round((ct_sec - 0.42) * SR))
        if r0 >= 0 and r0 + rlen <= n_samples:
            rt = np.arange(rlen, dtype=np.float64) / SR
            r_env = (rt / 0.42) ** 2.2
            sweep = np.sin(2.0 * np.pi * np.cumsum(300.0 + 2600.0 * (rt / 0.42) ** 2) / SR) * 0.12
            r_sig = (riser_noise[:rlen] * 0.25 + sweep) * r_env
            fx_st[0, r0 : r0 + rlen] += r_sig
            fx_st[1, r0 : r0 + rlen] += np.roll(r_sig, int(0.005 * SR))

        # Punchy sub-impact + airy transient at exact cut
        s0 = int(round(ct_sec * SR))
        ilen = min(int(0.32 * SR), n_samples - s0)
        if ilen > 0:
            it = np.arange(ilen, dtype=np.float64) / SR
            sub_boom = np.sin(2.0 * np.pi * np.cumsum(34.0 + 68.0 * np.exp(-it / 0.045)) / SR) * np.exp(-it / 0.14) * 0.45
            air_hit = riser_noise[:ilen] * np.exp(-it / 0.055) * 0.22
            gain = 1.25 if idx == len(cuts) - 1 else 0.90
            fx_st[0, s0 : s0 + ilen] += (sub_boom + air_hit) * gain
            fx_st[1, s0 : s0 + ilen] += (sub_boom + np.roll(air_hit, int(0.004 * SR))) * gain

    # Subtle UI click ticks
    last_tick = -1.0
    tick_count = 0
    for ck in clicks:
        if tick_count >= 25 or ck < 0.1 or ck >= total_sec - 0.2:
            continue
        if ck - last_tick < 0.14:
            continue
        last_tick = ck
        tick_count += 1
        s0 = int(round(ck * SR))
        tlen = min(int(0.014 * SR), n_samples - s0)
        if tlen > 0:
            tt = np.arange(tlen, dtype=np.float64) / SR
            pip = np.sin(2.0 * np.pi * 1850.0 * tt) * np.exp(-tt / 0.0035) * 0.07
            fx_st[0, s0 : s0 + tlen] += pip
            fx_st[1, s0 : s0 + tlen] += pip

    # 9. Sum Master Mix + Smooth Outro Fade + Glue Saturation + Normalize
    mix = np.zeros((2, n_samples), dtype=np.float64)
    mix += kick[None, :]
    mix += drums_st
    mix += chords_st
    mix += bass_mono[None, :]
    mix += lead_st
    mix += fx_st

    fade_len = int(1.2 * SR)
    if fade_len < n_samples:
        fade_curve = np.linspace(1.0, 0.0, fade_len) ** 1.6
        mix[:, -fade_len:] *= fade_curve[None, :]

    mix = np.tanh(mix * 1.15)
    peak = float(np.max(np.abs(mix)))
    if peak > 1e-6:
        mix *= 0.92 / peak

    pcm = np.clip(np.round(mix.T * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())

    print(f"music.py: wrote {out_wav} ({total_sec:.2f}s, {len(cuts)} cuts, {tick_count} ticks)")


if __name__ == "__main__":
    main()
