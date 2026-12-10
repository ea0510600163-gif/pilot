import { useCallback, useEffect, useRef, useState } from 'react'
import type { Lang } from '@shared/types'

export type DictationError = 'unsupported' | 'denied' | 'failed'

interface SpeechResultLike {
  isFinal: boolean
  alt: Array<{ transcript: string }>
}

interface SpeechEventLike {
  resultIndex: number
  results: ArrayLike<SpeechResultLike>
}

interface SpeechErrorLike {
  error: string
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: SpeechEventLike) => void) | null
  onerror: ((event: SpeechErrorLike) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function appendSpoken(base: string, chunk: string): string {
  if (!chunk) return base
  if (!base) return chunk
  if (base.endsWith(' ') || base.endsWith('\n') || chunk.startsWith(' ') || chunk.startsWith('\n')) return `${base}${chunk}`
  return `${base} ${chunk}`
}

const RAPID_END_MS = 500
const RAPID_END_LIMIT = 4
const STOP_FLUSH_TIMEOUT_MS = 1500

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

export function useDictation(options: {
  lang: Lang
  onText: (text: string) => void
  onError: (code: DictationError) => void
}): Dictation {
  const [supported] = useState(() => recognitionCtor() !== null)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [interim, setInterim] = useState('')
  const recRef = useRef<SpeechRecognitionLike | null>(null)
  const activeRef = useRef(false)
  const discardRef = useRef(false)
  const stoppingRef = useRef(false)
  const finalRef = useRef('')
  const interimRef = useRef('')
  const startedAtRef = useRef(0)
  const runStartedAtRef = useRef(0)
  const rapidEndsRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const stopTimerRef = useRef<number | null>(null)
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

  const clearStopTimer = useCallback(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current)
      stopTimerRef.current = null
    }
  }, [])

  const finalize = useCallback(
    (keep: boolean, abortRec: boolean) => {
      if (!activeRef.current) return
      activeRef.current = false
      stoppingRef.current = false
      setRecording(false)
      clearTimer()
      clearStopTimer()
      const rec = recRef.current
      recRef.current = null
      const finalText = keep && !discardRef.current ? appendSpoken(finalRef.current, interimRef.current).trim() : ''
      discardRef.current = false
      finalRef.current = ''
      interimRef.current = ''
      rapidEndsRef.current = 0
      setInterim('')
      setSeconds(0)
      if (abortRec) {
        try {
          rec?.abort()
        } catch {}
      }
      if (finalText) onTextRef.current(finalText)
    },
    [clearStopTimer, clearTimer]
  )

  const start = useCallback(() => {
    const Ctor = recognitionCtor()
    if (!Ctor) {
      onErrorRef.current('unsupported')
      return
    }
    if (activeRef.current) return
    let rec: SpeechRecognitionLike
    try {
      rec = new Ctor()
    } catch {
      onErrorRef.current('failed')
      return
    }
    discardRef.current = false
    stoppingRef.current = false
    rapidEndsRef.current = 0
    finalRef.current = ''
    interimRef.current = ''
    setInterim('')
    setSeconds(0)
    startedAtRef.current = Date.now()
    runStartedAtRef.current = startedAtRef.current
    rec.continuous = true
    rec.interimResults = true
    rec.lang = langRef.current === 'ar' ? 'ar-SA' : 'en-US'
    rec.onresult = (event) => {
      if (recRef.current !== rec || discardRef.current) return
      let interimText = ''
      let sawResult = false
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        const transcript = result?.alt?.[0]?.transcript ?? ''
        if (!transcript) continue
        sawResult = true
        if (result.isFinal) finalRef.current = appendSpoken(finalRef.current, transcript)
        else interimText = appendSpoken(interimText, transcript)
      }
      if (sawResult) rapidEndsRef.current = 0
      interimRef.current = interimText
      setInterim(interimText)
    }
    rec.onerror = (event) => {
      if (recRef.current !== rec || !activeRef.current) return
      if (discardRef.current || stoppingRef.current) return
      if (event.error === 'no-speech') return
      const code: DictationError =
        event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'denied' : 'failed'
      finalize(true, true)
      onErrorRef.current(code)
    }
    rec.onend = () => {
      if (recRef.current !== rec || !activeRef.current) return
      if (discardRef.current) {
        finalize(false, false)
        return
      }
      if (stoppingRef.current) {
        finalize(true, false)
        return
      }
      rapidEndsRef.current = Date.now() - runStartedAtRef.current < RAPID_END_MS ? rapidEndsRef.current + 1 : 0
      if (rapidEndsRef.current >= RAPID_END_LIMIT) {
        finalize(true, false)
        onErrorRef.current('failed')
        return
      }
      runStartedAtRef.current = Date.now()
      try {
        rec.start()
      } catch {
        finalize(true, false)
        onErrorRef.current('failed')
      }
    }
    recRef.current = rec
    activeRef.current = true
    setRecording(true)
    clearTimer()
    timerRef.current = window.setInterval(() => {
      setSeconds(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)))
    }, 250)
    try {
      rec.start()
    } catch {
      finalize(false, false)
      onErrorRef.current('failed')
    }
  }, [clearTimer, finalize])

  const stop = useCallback(() => {
    if (!activeRef.current || stoppingRef.current) return
    stoppingRef.current = true
    try {
      recRef.current?.stop()
    } catch {
      finalize(true, true)
      return
    }
    clearStopTimer()
    stopTimerRef.current = window.setTimeout(() => {
      stopTimerRef.current = null
      if (activeRef.current && stoppingRef.current) finalize(true, true)
    }, STOP_FLUSH_TIMEOUT_MS)
  }, [clearStopTimer, finalize])

  const cancel = useCallback(() => {
    if (!activeRef.current) {
      discardRef.current = false
      return
    }
    discardRef.current = true
    finalize(false, true)
  }, [finalize])

  useEffect(() => {
    return () => {
      activeRef.current = false
      stoppingRef.current = false
      discardRef.current = true
      clearTimer()
      clearStopTimer()
      try {
        recRef.current?.abort()
      } catch {}
      recRef.current = null
    }
  }, [clearStopTimer, clearTimer])

  const peekFinalText = useCallback(
    () => (activeRef.current && !discardRef.current ? appendSpoken(finalRef.current, interimRef.current).trim() : ''),
    []
  )

  return { supported, recording, seconds, interim, start, stop, cancel, peekFinalText }
}

export function formatDictationTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
