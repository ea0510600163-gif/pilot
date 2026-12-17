const MUTE_KEY = 'game:muted'

export function createAudio() {
  let ctx = null
  let master = null
  let muted = localStorage.getItem(MUTE_KEY) === '1'
  const buffers = new Map()

  const unlock = () => {
    if (!ctx) {
      ctx = new AudioContext()
      master = ctx.createGain()
      master.gain.value = muted ? 0 : 0.8
      master.connect(ctx.destination)
    }
    if (ctx.state === 'suspended') void ctx.resume()
  }
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, unlock, { capture: true })

  function tone({ type = 'sine', from, to = from, duration = 0.15, volume = 0.3, delay = 0 }) {
    if (!ctx) return
    const t = ctx.currentTime + delay
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(from, t)
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + duration)
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration)
    osc.connect(gain).connect(master)
    osc.start(t)
    osc.stop(t + duration + 0.02)
  }

  function noise({ duration = 0.2, volume = 0.25, filter = 1200, delay = 0 }) {
    if (!ctx) return
    const t = ctx.currentTime + delay
    const len = Math.ceil(ctx.sampleRate * duration)
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const data = buf.getChannelData(0)
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len)
    const src = ctx.createBufferSource()
    const bp = ctx.createBiquadFilter()
    const gain = ctx.createGain()
    src.buffer = buf
    bp.type = 'lowpass'
    bp.frequency.value = filter
    gain.gain.value = volume
    src.connect(bp).connect(gain).connect(master)
    src.start(t)
  }

  const SFX = {
    jump: () => tone({ type: 'triangle', from: 220, to: 520, duration: 0.18, volume: 0.25 }),
    land: () => noise({ duration: 0.12, volume: 0.2, filter: 600 }),
    step: () => noise({ duration: 0.05, volume: 0.06, filter: 900 }),
    pickup: () => {
      tone({ type: 'sine', from: 880, to: 1320, duration: 0.12, volume: 0.25 })
      tone({ type: 'sine', from: 1320, to: 1760, duration: 0.16, volume: 0.2, delay: 0.08 })
    },
    swing: () => noise({ duration: 0.14, volume: 0.18, filter: 2400 }),
    hit: () => {
      noise({ duration: 0.16, volume: 0.35, filter: 1500 })
      tone({ type: 'square', from: 160, to: 60, duration: 0.18, volume: 0.15 })
    },
    hurt: () => tone({ type: 'sawtooth', from: 300, to: 110, duration: 0.25, volume: 0.2 }),
    win: () => [523, 659, 784, 1046].forEach((f, i) => tone({ type: 'triangle', from: f, duration: 0.3, volume: 0.22, delay: i * 0.12 })),
    lose: () => [392, 330, 262].forEach((f, i) => tone({ type: 'triangle', from: f, to: f * 0.97, duration: 0.4, volume: 0.22, delay: i * 0.18 })),
    click: () => tone({ type: 'sine', from: 660, duration: 0.05, volume: 0.15 })
  }

  async function load(name, url) {
    unlock()
    const data = await fetch(url).then((r) => {
      if (!r.ok) throw new Error(`audio ${url}: HTTP ${r.status}`)
      return r.arrayBuffer()
    })
    buffers.set(name, await ctx.decodeAudioData(data))
  }

  function play(name, { volume = 1, loop = false, rate = 1 } = {}) {
    if (!ctx) return null
    if (SFX[name] && !buffers.has(name)) {
      SFX[name]()
      return null
    }
    const buffer = buffers.get(name)
    if (!buffer) throw new Error(`audio clip ${name} is not loaded`)
    const src = ctx.createBufferSource()
    const gain = ctx.createGain()
    src.buffer = buffer
    src.loop = loop
    src.playbackRate.value = rate
    gain.gain.value = volume
    src.connect(gain).connect(master)
    src.start()
    return src
  }

  return {
    load,
    play,
    get muted() {
      return muted
    },
    setMuted(value) {
      muted = value
      localStorage.setItem(MUTE_KEY, value ? '1' : '0')
      if (master) master.gain.setTargetAtTime(value ? 0 : 0.8, ctx.currentTime, 0.05)
    }
  }
}
