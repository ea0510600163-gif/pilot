import { useCallback, useEffect, useRef, useState } from 'react'
import type { Lang } from '@shared/types'
import { L } from './lang'
import { transcribeDailyMs } from '../../../supabase/functions/_shared/transcribe'

type DictationError = 'unsupported' | 'denied' | 'unavailable' | 'failed'

export interface Dictation {
  supported: boolean
  recording: boolean
  seconds: number
  interim: string
  start: () => void
  stop: () => void
  cancel: () => void
  peekFinalText: () => string
}

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
const SEGMENT_MS = 5000
const CLAIM_WINDOW_MS = 2000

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
  const [interim, setInterim] = useState('')
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const activeRef = useRef(false)
  const startingRef = useRef(false)
  const discardRef = useRef(false)
  const stoppingRef = useRef(false)
  const startedAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const segmentTimerRef = useRef<number | null>(null)
  const genRef = useRef(0)
  const finalsRef = useRef<string[]>([])
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const mimeRef = useRef('')
  const claimedAtRef = useRef(0)
  const stoppingAtRef = useRef(0)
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

  const clearSegmentTimer = useCallback(() => {
    if (segmentTimerRef.current !== null) {
      window.clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }
  }, [])

  const joinedFinals = useCallback((): string => finalsRef.current.filter(Boolean).join(' '), [])

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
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
      clearSegmentTimer()
      stopTracks()
      setRecording(false)
      setSeconds(0)
      setInterim('')
      const text = joinedFinals()
      finalsRef.current = []
      if (text) onTextRef.current(text)
      onErrorRef.current(dictationMessage(langRef.current, 'failed', error))
    },
    [clearSegmentTimer, clearTimer, joinedFinals, stopTracks]
  )

  const enqueueTranscribe = useCallback(
    (blob: Blob, type: string, gen: number) => {
      queueRef.current = queueRef.current.then(async () => {
        if (discardRef.current || gen !== genRef.current) return
        try {
          const text = await window.nt.dictation.transcribe(await blobToBase64(blob), type, langRef.current === 'ar' ? 'ar' : 'en')
          if (discardRef.current || gen !== genRef.current) return
          const trimmed = text.trim()
          if (trimmed) {
            finalsRef.current.push(trimmed)
            if (activeRef.current) setInterim(joinedFinals())
          }
        } catch (error) {
          if (discardRef.current || gen !== genRef.current) return
          failRecording(error)
        }
      })
    },
    [failRecording, joinedFinals]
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
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data?.size) chunks.push(e.data)
      }
      rec.onstop = () => {
        const type = rec.mimeType || mime || 'audio/webm'
        const blob = new Blob(chunks, { type })
        if (blob.size && !discardRef.current && gen === genRef.current) enqueueTranscribe(blob, type, gen)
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

  const finishRecording = useCallback(
    async (gen: number) => {
      await finalizeSegment()
      stopTracks()
      clearTimer()
      clearSegmentTimer()
      if (gen === genRef.current && !discardRef.current) {
        setRecording(false)
        setSeconds(0)
        setInterim('')
      }
      await queueRef.current
      stoppingRef.current = false
      if (gen !== genRef.current || discardRef.current) return
      activeRef.current = false
      const claimed = claimedAtRef.current > 0 && stoppingAtRef.current >= claimedAtRef.current && stoppingAtRef.current - claimedAtRef.current <= CLAIM_WINDOW_MS
      const text = joinedFinals()
      finalsRef.current = []
      claimedAtRef.current = 0
      stoppingAtRef.current = 0
      if (!claimed && text) onTextRef.current(text)
    },
    [clearSegmentTimer, clearTimer, finalizeSegment, joinedFinals, stopTracks]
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
    claimedAtRef.current = 0
    stoppingAtRef.current = 0
    errorNotifiedRef.current = false
    finalsRef.current = []
    queueRef.current = Promise.resolve()
    setInterim('')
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
      if (!startSegmentRecorder(gen)) {
        failRecording()
        return
      }
      clearSegmentTimer()
      segmentTimerRef.current = window.setInterval(() => {
        void (async () => {
          if (!activeRef.current || stoppingRef.current || discardRef.current || gen !== genRef.current) return
          await finalizeSegment()
          if (!activeRef.current || stoppingRef.current || discardRef.current || gen !== genRef.current) return
          if (!startSegmentRecorder(gen)) failRecording()
        })()
      }, SEGMENT_MS)
    })()
  }, [clearSegmentTimer, clearTimer, failRecording, finalizeSegment, startSegmentRecorder])

  const stop = useCallback(() => {
    if (!activeRef.current || stoppingRef.current) return
    stoppingRef.current = true
    stoppingAtRef.current = Date.now()
    clearSegmentTimer()
    void finishRecording(genRef.current)
  }, [clearSegmentTimer, finishRecording])

  const cancel = useCallback(() => {
    discardRef.current = true
    genRef.current++
    finalsRef.current = []
    claimedAtRef.current = 0
    stoppingAtRef.current = 0
    clearSegmentTimer()
    clearTimer()
    void finalizeSegment()
    activeRef.current = false
    stoppingRef.current = false
    stopTracks()
    recorderRef.current = null
    setRecording(false)
    setSeconds(0)
    setInterim('')
  }, [clearSegmentTimer, clearTimer, finalizeSegment, stopTracks])

  useEffect(() => {
    return () => {
      discardRef.current = true
      genRef.current++
      activeRef.current = false
      stoppingRef.current = false
      clearTimer()
      clearSegmentTimer()
      void finalizeSegment()
      stopTracks()
      recorderRef.current = null
    }
  }, [clearSegmentTimer, clearTimer, finalizeSegment, stopTracks])

  const peekFinalText = useCallback(() => {
    if (!activeRef.current && !stoppingRef.current) return ''
    claimedAtRef.current = Date.now()
    setInterim('')
    return joinedFinals()
  }, [joinedFinals])

  return { supported, recording, seconds, interim, start, stop, cancel, peekFinalText }
}

export function formatDictationTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
