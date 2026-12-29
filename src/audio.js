/**
 * Lightweight Web Audio synthesizer for tactile tabletop card sounds.
 * Zero external files required; gracefully no-ops when muted or unavailable.
 */

class SoundEngine {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  setEnabled(value) {
    this.enabled = Boolean(value);
  }

  _ensureContext() {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _tone({ freq, endFreq = null, duration = 0.09, type = 'triangle', gain = 0.08, delay = 0 }) {
    const ctx = this._ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const vol = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    vol.gain.setValueAtTime(0.0001, now);
    vol.gain.exponentialRampToValueAtTime(gain, now + 0.012);
    vol.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(vol);
    vol.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playSelect() {
    this._tone({ freq: 520, endFreq: 660, duration: 0.055, type: 'sine', gain: 0.05 });
  }

  playDeselect() {
    this._tone({ freq: 440, endFreq: 330, duration: 0.05, type: 'sine', gain: 0.04 });
  }

  playMatch() {
    this._tone({ freq: 392, endFreq: 523.25, duration: 0.1, type: 'triangle', gain: 0.08 });
    this._tone({ freq: 523.25, endFreq: 659.25, duration: 0.12, type: 'triangle', gain: 0.07, delay: 0.065 });
  }

  playUltimatch() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this._tone({
        freq: n,
        duration: 0.22,
        type: 'triangle',
        gain: 0.09,
        delay: idx * 0.065,
      });
    });
  }

  playError() {
    this._tone({ freq: 220, endFreq: 175, duration: 0.12, type: 'sawtooth', gain: 0.045 });
  }

  playWin() {
    const chord = [523.25, 659.25, 783.99, 987.77, 1046.5];
    chord.forEach((n, idx) => {
      this._tone({
        freq: n,
        duration: 0.34,
        type: 'triangle',
        gain: 0.09,
        delay: idx * 0.085,
      });
    });
  }

  playLoss() {
    this._tone({ freq: 349.23, endFreq: 293.66, duration: 0.22, type: 'sine', gain: 0.07 });
    this._tone({ freq: 293.66, endFreq: 220, duration: 0.32, type: 'sine', gain: 0.07, delay: 0.16 });
  }
}

export const sound = new SoundEngine();
