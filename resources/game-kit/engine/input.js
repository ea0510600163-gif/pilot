const KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  attack: ['KeyJ', 'KeyF'],
  interact: ['KeyE'],
  pause: ['Escape', 'KeyP']
}

const PAD = { jump: 0, attack: 2, interact: 1, sprint: 5, pause: 9 }

export function createInput(engine, { canvas, touchRoot }) {
  const held = new Set()
  const state = { move: { x: 0, y: 0 }, look: { x: 0, y: 0 }, down: {}, pressed: {}, device: 'keyboard' }
  const edges = new Set()
  const fromTouch = new Set()
  const stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 }
  let lookX = 0
  let lookY = 0
  let dragging = null

  const press = (action) => {
    if (!state.down[action]) edges.add(action)
  }

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
    if (e.code === 'Space' && e.target instanceof HTMLButtonElement) return
    for (const [action, codes] of Object.entries(KEYS)) {
      if (codes.includes(e.code)) {
        if (!e.repeat) press(action)
        e.preventDefault()
      }
    }
    held.add(e.code)
    state.device = 'keyboard'
  })
  window.addEventListener('keyup', (e) => held.delete(e.code))
  window.addEventListener('blur', () => held.clear())

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return
    if (e.button === 0) {
      press('attack')
      held.add('Mouse0')
    }
    dragging = e.pointerId
    canvas.setPointerCapture(e.pointerId)
  })
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || (dragging !== e.pointerId && document.pointerLockElement !== canvas)) return
    lookX += e.movementX
    lookY += e.movementY
  })
  const release = (e) => {
    if (e.pointerType !== 'touch') held.delete('Mouse0')
    if (dragging === e.pointerId) dragging = null
  }
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', release)
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())

  if (touchRoot) {
    const zone = touchRoot.querySelector('[data-stick]')
    const knob = touchRoot.querySelector('[data-knob]')
    const lookZone = touchRoot.querySelector('[data-look]')
    const touchLook = { id: null, x: 0, y: 0 }
    zone?.addEventListener('pointerdown', (e) => {
      stick.id = e.pointerId
      stick.ox = e.clientX
      stick.oy = e.clientY
      zone.setPointerCapture(e.pointerId)
      state.device = 'touch'
    })
    zone?.addEventListener('pointermove', (e) => {
      if (e.pointerId !== stick.id) return
      const r = 56
      const dx = e.clientX - stick.ox
      const dy = e.clientY - stick.oy
      const len = Math.min(r, Math.hypot(dx, dy))
      const a = Math.atan2(dy, dx)
      stick.x = (Math.cos(a) * len) / r
      stick.y = (Math.sin(a) * len) / r
      if (knob) knob.style.transform = `translate(${stick.x * r}px, ${stick.y * r}px)`
    })
    const endStick = (e) => {
      if (e.pointerId !== stick.id) return
      stick.id = null
      stick.x = stick.y = 0
      if (knob) knob.style.transform = ''
    }
    zone?.addEventListener('pointerup', endStick)
    zone?.addEventListener('pointercancel', endStick)
    lookZone?.addEventListener('pointerdown', (e) => {
      touchLook.id = e.pointerId
      touchLook.x = e.clientX
      touchLook.y = e.clientY
      lookZone.setPointerCapture(e.pointerId)
    })
    lookZone?.addEventListener('pointermove', (e) => {
      if (e.pointerId !== touchLook.id) return
      lookX += (e.clientX - touchLook.x) * 1.6
      lookY += (e.clientY - touchLook.y) * 1.6
      touchLook.x = e.clientX
      touchLook.y = e.clientY
    })
    const endLook = (e) => {
      if (e.pointerId === touchLook.id) touchLook.id = null
    }
    lookZone?.addEventListener('pointerup', endLook)
    lookZone?.addEventListener('pointercancel', endLook)
    for (const btn of touchRoot.querySelectorAll('[data-action]')) {
      const action = btn.dataset.action
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault()
        press(action)
        fromTouch.add(action)
        state.device = 'touch'
      })
      const up = () => fromTouch.delete(action)
      btn.addEventListener('pointerup', up)
      btn.addEventListener('pointercancel', up)
      btn.addEventListener('pointerleave', up)
    }
  }

  const prevPad = new Set()
  function pollPad() {
    const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p && p.connected)
    if (!pad) return { x: 0, y: 0, lx: 0, ly: 0, buttons: new Set() }
    const dz = (v) => (Math.abs(v) < 0.15 ? 0 : v)
    const buttons = new Set()
    for (const [action, i] of Object.entries(PAD)) if (pad.buttons[i]?.pressed) buttons.add(action)
    if (buttons.size || dz(pad.axes[0]) || dz(pad.axes[1])) state.device = 'gamepad'
    return { x: dz(pad.axes[0]), y: dz(pad.axes[1]), lx: dz(pad.axes[2] ?? 0), ly: dz(pad.axes[3] ?? 0), buttons }
  }

  const keyDown = (action) => KEYS[action].some((c) => held.has(c)) || (action === 'attack' && held.has('Mouse0'))

  engine.add({
    always: true,
    update(dt) {
      const pad = pollPad()
      for (const action of Object.keys(PAD)) if (pad.buttons.has(action) && !prevPad.has(action)) press(action)
      prevPad.clear()
      for (const b of pad.buttons) prevPad.add(b)
      let x = (keyDown('right') ? 1 : 0) - (keyDown('left') ? 1 : 0) + pad.x + stick.x
      let y = (keyDown('forward') ? 1 : 0) - (keyDown('back') ? 1 : 0) - pad.y - stick.y
      const len = Math.hypot(x, y)
      if (len > 1) {
        x /= len
        y /= len
      }
      state.move.x = x
      state.move.y = y
      state.look.x = lookX * 0.0035 + pad.lx * 2.6 * dt
      state.look.y = lookY * 0.0035 + pad.ly * 2.0 * dt
      lookX = lookY = 0
      for (const action of Object.keys(KEYS)) state.down[action] = keyDown(action) || pad.buttons.has(action) || fromTouch.has(action)
      state.pressed = {}
      for (const a of edges) state.pressed[a] = true
      edges.clear()
    }
  })
  engine.input = state
  return state
}
