type AudioContextConstructor = new () => AudioContext

type GlobalWithAudio = typeof globalThis & {
  AudioContext?: AudioContextConstructor
  webkitAudioContext?: AudioContextConstructor
}

let enabled = false
let context: AudioContext | null = null
let noiseBuffer: AudioBuffer | null = null

function getAudioContextConstructor(): AudioContextConstructor | null {
  const scope = globalThis as GlobalWithAudio
  return scope.AudioContext ?? scope.webkitAudioContext ?? null
}

function getContext(): AudioContext | null {
  if (context) return context
  const Ctor = getAudioContextConstructor()
  if (!Ctor) return null
  try {
    context = new Ctor()
    noiseBuffer = null
    return context
  } catch {
    return null
  }
}

function getReadyContext(): AudioContext | null {
  if (!enabled) return null
  const ctx = getContext()
  if (!ctx || ctx.state !== 'running') return null
  return ctx
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  if (noiseBuffer) return noiseBuffer
  if (typeof ctx.createBuffer !== 'function') return null
  try {
    const sampleRate = ctx.sampleRate || 44100
    const length = Math.max(1, Math.floor(sampleRate * 0.05))
    const buffer = ctx.createBuffer(1, length, sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < length; i++) {
      // Deterministic-feeling fast white noise burst shaped further by gain/filter envelopes.
      data[i] = Math.random() * 2 - 1
    }
    noiseBuffer = buffer
    return buffer
  } catch {
    return null
  }
}

function pitchScaleForWidth(width = 1): number {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1
  const clamped = Math.min(Math.max(safeWidth, 1), 6.25)
  // Wider keys (Backspace/Enter/Space) resonate deeper like stabilized gasket-mount keys.
  return 1 / Math.pow(clamped, 0.22)
}

function playToneAndClick(
  ctx: AudioContext,
  opts: {
    startFreq: number
    endFreq: number
    tonePeak: number
    toneDuration: number
    toneType: OscillatorType
    noiseFreq: number
    noiseQ: number
    noiseFilterType: BiquadFilterType
    noisePeak: number
    noiseDuration: number
  },
): void {
  const now = ctx.currentTime

  // Low-mid resonant switch body transient.
  const osc = ctx.createOscillator()
  const toneGain = ctx.createGain()
  osc.type = opts.toneType
  osc.frequency.setValueAtTime(opts.startFreq, now)
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.endFreq), now + opts.toneDuration)
  toneGain.gain.setValueAtTime(0.0001, now)
  toneGain.gain.linearRampToValueAtTime(opts.tonePeak, now + 0.0025)
  toneGain.gain.exponentialRampToValueAtTime(0.0001, now + opts.toneDuration)
  osc.connect(toneGain)
  toneGain.connect(ctx.destination)
  osc.start(now)
  osc.stop(now + opts.toneDuration + 0.005)

  // Filtered noise burst for housing bottom-out / top-out / detent texture.
  const buffer = getNoiseBuffer(ctx)
  if (buffer && typeof ctx.createBufferSource === 'function' && typeof ctx.createBiquadFilter === 'function') {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    const filter = ctx.createBiquadFilter()
    filter.type = opts.noiseFilterType
    filter.frequency.setValueAtTime(opts.noiseFreq, now)
    filter.Q.setValueAtTime(opts.noiseQ, now)
    const noiseGain = ctx.createGain()
    noiseGain.gain.setValueAtTime(0.0001, now)
    noiseGain.gain.linearRampToValueAtTime(opts.noisePeak, now + 0.0015)
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + opts.noiseDuration)
    source.connect(filter)
    filter.connect(noiseGain)
    noiseGain.connect(ctx.destination)
    source.start(now)
    source.stop(now + opts.noiseDuration + 0.004)
  }
}

export function isSoundEnabled(): boolean {
  return enabled
}

export function setSoundEnabled(on: boolean): void {
  enabled = Boolean(on)
  if (!enabled) return
  try {
    const ctx = getContext()
    if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void Promise.resolve(ctx.resume()).catch(() => {})
    }
  } catch {
    // Never throw when audio hardware or browser autoplay policy blocks resume.
  }
}

export function playKeyDown(width = 1): void {
  try {
    const ctx = getReadyContext()
    if (!ctx) return
    const scale = pitchScaleForWidth(width)
    playToneAndClick(ctx, {
      startFreq: 215 * scale,
      endFreq: 92 * scale,
      tonePeak: 0.14,
      toneDuration: 0.055,
      toneType: 'triangle',
      noiseFreq: 1150 * scale,
      noiseQ: 1.6,
      noiseFilterType: 'bandpass',
      noisePeak: 0.075,
      noiseDuration: 0.024,
    })
  } catch {
    // Gracefully ignore audio errors.
  }
}

export function playKeyUp(width = 1): void {
  try {
    const ctx = getReadyContext()
    if (!ctx) return
    const scale = pitchScaleForWidth(width)
    playToneAndClick(ctx, {
      startFreq: 390 * scale,
      endFreq: 210 * scale,
      tonePeak: 0.06,
      toneDuration: 0.032,
      toneType: 'sine',
      noiseFreq: 2400 * scale,
      noiseQ: 1.2,
      noiseFilterType: 'highpass',
      noisePeak: 0.038,
      noiseDuration: 0.016,
    })
  } catch {
    // Gracefully ignore audio errors.
  }
}

export function playKnobTick(): void {
  try {
    const ctx = getReadyContext()
    if (!ctx) return
    playToneAndClick(ctx, {
      startFreq: 185,
      endFreq: 78,
      tonePeak: 0.105,
      toneDuration: 0.052,
      toneType: 'triangle',
      noiseFreq: 760,
      noiseQ: 1.35,
      noiseFilterType: 'bandpass',
      noisePeak: 0.064,
      noiseDuration: 0.022,
    })
  } catch {
    // Gracefully ignore audio errors.
  }
}

export function disposeAudio(): void {
  const ctx = context
  context = null
  noiseBuffer = null
  if (!ctx || typeof ctx.close !== 'function') return
  try {
    void Promise.resolve(ctx.close()).catch(() => {})
  } catch {
    // Gracefully ignore close errors.
  }
}
