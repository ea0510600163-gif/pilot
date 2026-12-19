import { useCallback, useEffect, useRef, useState } from 'react'
import type { Lang } from '@shared/types'
import { L } from './lang'
import { transcribeDailyMs } from '../../../supabase/functions/_shared/transcribe'

type DictationError = 'unsupported' | 'denied' | 'unavailable' | 'failed'

export interface Dictation {
  supported: boolean
  recording: boolean
  finishing: boolean
  seconds: number
  start: () => void
  stop: () => void
  cancel: () => void
}

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
const LEVEL_POLL_MS = 50
const SILENCE_MS = 700
const MAX_SEGMENT_MS = 25_000
const MIN_SPEECH_MS = 250
const IDLE_RESTART_MS = 1000
const SPEECH_FLOOR = 0.015
const NOISE_RATIO = 3.5
const NOISE_CEILING = 0.02

interface Segment {
  startedAt: number
  lastSpeechAt: number
  speechMs: number
}

interface AudioMeter {
  ctx: AudioContext
  analyser: AnalyserNode
  buffer: Float32Array<ArrayBuffer>
  noise: number
  lastTickAt: number
}

function recordingSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'
}

function pickMime(): string {
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
}

function dictationMessage(lang: Lang, code: DictationError, error?: unknown): string {
  const detail = error === undefined ? '' : String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  if (code === 'unavailable' || detail === 'dictation_unavailable')
    return L(lang, 'الإملاء يحتاج حساب Pilot أو مزوّدًا يحوّل الصوت إلى نص مثل OpenAI أو OpenRouter أو Groq. سجّل الدخول إلى Pilot، أو أضف مفتاح المزوّد من الإعدادات ← المزوّدون.', 'Dictation needs a Pilot account or a speech-to-text provider such as OpenAI, OpenRouter or Groq. Sign in to Pilot, or add a key in Settings → Providers.')
  if (detail === 'dictation_credits') return L(lang, 'رصيد Pilot لا يكفي للإملاء — اشحن رصيدك من الحساب ثم حاول مجددًا', 'Not enough Pilot credits for dictation — top up your account and try again')
  const hours = transcribeDailyMs / 3_600_000
  if (detail === 'dictation_daily_limit') return L(lang, `وصلت إلى حد الإملاء اليومي في Pilot (${hours} ساعة) — يتجدد خلال 24 ساعة، ويمكنك الكتابة الآن`, `You reached the daily Pilot dictation limit (${hours} h) — it renews within 24 hours; you can type for now`)
  if (detail === 'dictation_rate_limited') return L(lang, 'طلبات كثيرة في دقيقة واحدة — انتظر لحظة ثم أعد المحاولة', 'Too many requests this minute — wait a moment and try again')
  if (detail === 'dictation_service') return L(lang, 'خدمة الإملاء في Pilot متوقفة مؤقتًا ولم يُخصم من رصيدك شيء — حاول بعد قليل أو اكتب النص', 'Pilot dictation is temporarily unavailable and nothing was charged — try again shortly or type instead')
  if (detail === 'account_required') return L(lang, 'انتهت جلسة حساب Pilot — سجّل الدخول مجددًا ليعمل الإملاء', 'Your Pilot session ended — sign in again to use dictation')
  if (code === 'unsupported') return L(lang, 'الإملاء الصوتي غير متاح في هذا الإصدار من التطبيق', 'Voice dictation is not available in this app build')
  if (code === 'denied') return L(lang, 'رُفض إذن الميكروفون — اسمح بالوصول إلى الميكروفون ثم حاول مجددًا', 'Microphone permission denied — allow microphone access and try again')
  return L(lang, 'تعذّر الإملاء الصوتي', 'Voice dictation failed') + (detail ? ' · ' + detail : L(lang, ' — حاول مجددًا أو اكتب النص', ' — try again or type instead'))
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(r.error ?? new Error('read failed'))
    r.onload = () => {
      const s = String(r.result ?? '')
      resolve(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s)
    }
    r.readAsDataURL(blob)
  })
}

export function useDictation(options: {
  lang: Lang
  onText: (text: string) => void
  onError: (message: string) => void
}): Dictation {
  const [supported] = useState(recordingSupported)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [finishing, setFinishing] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const activeRef = useRef(false)
  const startingRef = useRef(false)
  const discardRef = useRef(false)
  const stoppingRef = useRef(false)
  const startedAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const levelTimerRef = useRef<number | null>(null)
  const meterRef = useRef<AudioMeter | null>(null)
  const segmentRef = useRef<Segment | null>(null)
  const cutRef = useRef<Promise<void> | null>(null)
  const genRef = useRef(0)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const mimeRef = useRef('')
  const errorNotifiedRef = useRef(false)
  const onTextRef = useRef(options.onText)
  const onErrorRef = useRef(options.onError)
  onTextRef.current = options.onText
  onErrorRef.current = options.onError
  const langRef = useRef(options.lang)
  langRef.current = options.lang

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const clearLevelTimer = useCallback(() => {
    if (levelTimerRef.current !== null) {
      window.clearInterval(levelTimerRef.current)
      levelTimerRef.current = null
    }
  }, [])

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    const meter = meterRef.current
    meterRef.current = null
    if (meter && meter.ctx.state !== 'closed') void meter.ctx.close()
  }, [])

  const failRecording = useCallback(
    (error?: unknown) => {
      if (errorNotifiedRef.current) return
      errorNotifiedRef.current = true
      genRef.current++
      const rec = recorderRef.current
      recorderRef.current = null
      if (rec && rec.state !== 'inactive') {
        rec.onstop = null
        rec.stop()
      }
      activeRef.current = false
      stoppingRef.current = false
      clearTimer()
      clearLevelTimer()
      stopTracks()
      setRecording(false)
      setFinishing(false)
      setSeconds(0)
      onErrorRef.current(dictationMessage(langRef.current, 'failed', error))
    },
    [clearLevelTimer, clearTimer, stopTracks]
  )

  const enqueueTranscribe = useCallback(
    (blob: Blob, type: string, gen: number) => {
      queueRef.current = queueRef.current.then(async () => {
        if (discardRef.current || gen !== genRef.current) return
        try {
          const text = await window.nt.dictation.transcribe(await blobToBase64(blob), type, langRef.current === 'ar' ? 'ar' : 'en')
          if (discardRef.current || gen !== genRef.current) return
          const trimmed = text.trim()
          if (trimmed) onTextRef.current(trimmed)
        } catch (error) {
          if (discardRef.current || gen !== genRef.current) return
          failRecording(error)
        }
      })
    },
    [failRecording]
  )

  const finalizeSegment = useCallback((): Promise<void> => {
    const rec = recorderRef.current
    if (!rec) return Promise.resolve()
    recorderRef.current = null
    if (rec.state === 'inactive') return Promise.resolve()
    return new Promise<void>((resolve) => {
      const prev = rec.onstop
      rec.onstop = (e) => {
        prev?.call(rec, e)
        resolve()
      }
      try {
        rec.stop()
      } catch {
        resolve()
      }
    })
  }, [])

  const startSegmentRecorder = useCallback(
    (gen: number): boolean => {
      const stream = streamRef.current
      if (!stream) return false
      const mime = mimeRef.current
      let rec: MediaRecorder
      try {
        rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      } catch {
        return false
      }
      const segment: Segment = { startedAt: Date.now(), lastSpeechAt: 0, speechMs: 0 }
      segmentRef.current = segment
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data?.size) chunks.push(e.data)
      }
      rec.onstop = () => {
        const type = rec.mimeType || mime || 'audio/webm'
        const blob = new Blob(chunks, { type })
        if (blob.size && segment.speechMs >= MIN_SPEECH_MS && !discardRef.current && gen === genRef.current) enqueueTranscribe(blob, type, gen)
      }
      recorderRef.current = rec
      try {
        rec.start()
      } catch {
        recorderRef.current = null
        return false
      }
      return true
    },
    [enqueueTranscribe]
  )

  const levelTick = useCallback(
    (gen: number) => {
      const meter = meterRef.current
      const segment = segmentRef.current
      if (!meter || !segment || cutRef.current || !activeRef.current || stoppingRef.current || discardRef.current || gen !== genRef.current) return
      meter.analyser.getFloatTimeDomainData(meter.buffer)
      let sum = 0
      for (const v of meter.buffer) sum += v * v
      const level = Math.sqrt(sum / meter.buffer.length)
      const now = Date.now()
      const elapsed = now - meter.lastTickAt
      meter.lastTickAt = now
      if (level > Math.max(SPEECH_FLOOR, meter.noise * NOISE_RATIO)) {
        segment.speechMs += elapsed
        segment.lastSpeechAt = now
      } else {
        meter.noise = Math.min(NOISE_CEILING, level < meter.noise ? meter.noise * 0.8 + level * 0.2 : meter.noise + (level - meter.noise) * 0.05)
      }
      const spoke = segment.speechMs >= MIN_SPEECH_MS
      const pausedAfterSpeech = spoke && now - segment.lastSpeechAt >= SILENCE_MS
      const tooLong = now - segment.startedAt >= MAX_SEGMENT_MS
      const idle = !spoke && now - Math.max(segment.startedAt, segment.lastSpeechAt) >= IDLE_RESTART_MS
      if (!pausedAfterSpeech && !tooLong && !idle) return
      cutRef.current = finalizeSegment().then(() => {
        cutRef.current = null
        if (!activeRef.current || stoppingRef.current || discardRef.current || gen !== genRef.current) return
        if (!startSegmentRecorder(gen)) failRecording()
      })
    },
    [failRecording, finalizeSegment, startSegmentRecorder]
  )

  const finishRecording = useCallback(
    async (gen: number) => {
      await cutRef.current
      await finalizeSegment()
      stopTracks()
      clearTimer()
      clearLevelTimer()
      if (gen !== genRef.current || discardRef.current) return
      setRecording(false)
      setSeconds(0)
      setFinishing(true)
      await queueRef.current
      if (gen !== genRef.current || discardRef.current) return
      stoppingRef.current = false
      activeRef.current = false
      setFinishing(false)
    },
    [clearLevelTimer, clearTimer, finalizeSegment, stopTracks]
  )

  const start = useCallback(() => {
    if (!recordingSupported()) {
      onErrorRef.current(dictationMessage(langRef.current, 'unsupported'))
      return
    }
    if (activeRef.current || startingRef.current || stoppingRef.current) return
    const gen = ++genRef.current
    discardRef.current = false
    stoppingRef.current = false
    errorNotifiedRef.current = false
    queueRef.current = Promise.resolve()
    startedAtRef.current = Date.now()
    setSeconds(0)
    startingRef.current = true
    void (async () => {
      let stream: MediaStream
      try {
        if (!(await window.nt.dictation.available())) {
          startingRef.current = false
          if (gen === genRef.current) onErrorRef.current(dictationMessage(langRef.current, 'unavailable'))
          return
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch (e) {
        startingRef.current = false
        if (gen === genRef.current)
          onErrorRef.current(dictationMessage(langRef.current, e instanceof DOMException && e.name === 'NotAllowedError' ? 'denied' : 'failed', e))
        return
      }
      startingRef.current = false
      if (discardRef.current || gen !== genRef.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = stream
      mimeRef.current = pickMime()
      activeRef.current = true
      setRecording(true)
      clearTimer()
      timerRef.current = window.setInterval(() => {
        setSeconds(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)))
      }, 250)
      try {
        const ctx = new AudioContext()
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 1024
        ctx.createMediaStreamSource(stream).connect(analyser)
        void ctx.resume()
        meterRef.current = { ctx, analyser, buffer: new Float32Array(analyser.fftSize), noise: SPEECH_FLOOR / NOISE_RATIO, lastTickAt: Date.now() }
      } catch (e) {
        failRecording(e)
        return
      }
      if (!startSegmentRecorder(gen)) {
        failRecording()
        return
      }
      clearLevelTimer()
      levelTimerRef.current = window.setInterval(() => levelTick(gen), LEVEL_POLL_MS)
    })()
  }, [clearLevelTimer, clearTimer, failRecording, levelTick, startSegmentRecorder])

  const stop = useCallback(() => {
    if (!activeRef.current || stoppingRef.current) return
    stoppingRef.current = true
    clearLevelTimer()
    void finishRecording(genRef.current)
  }, [clearLevelTimer, finishRecording])

  const cancel = useCallback(() => {
    discardRef.current = true
    genRef.current++
    clearLevelTimer()
    clearTimer()
    void finalizeSegment()
    activeRef.current = false
    stoppingRef.current = false
    stopTracks()
    recorderRef.current = null
    setRecording(false)
    setFinishing(false)
    setSeconds(0)
  }, [clearLevelTimer, clearTimer, finalizeSegment, stopTracks])

  useEffect(() => {
    return () => {
      discardRef.current = true
      genRef.current++
      activeRef.current = false
      stoppingRef.current = false
      clearTimer()
      clearLevelTimer()
      void finalizeSegment()
      stopTracks()
      recorderRef.current = null
    }
  }, [clearLevelTimer, clearTimer, finalizeSegment, stopTracks])

  return { supported, recording, finishing, seconds, start, stop, cancel }
}

export function formatDictationTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
