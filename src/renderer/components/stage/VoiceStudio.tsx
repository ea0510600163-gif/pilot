import { useEffect, useRef, useState } from 'react'
import { AudioLines, Play, Pause, Plus } from 'lucide-react'
import { L, useLang } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { voices, type VoiceClip, type VoicePrice } from '../../../../supabase/functions/_shared/voices'

let playing: HTMLAudioElement | undefined

const RETRY_CODES = ['settlement_pending', 'recoverable_download', 'reconciliation_required', 'usage_pending', 'release_pending', 'settlement_unavailable']
const SERVICE_CODES = ['voice_unconfigured', 'provider_limit', 'rate_changed', 'voice_unavailable', 'plan_missing', 'paid_plan_required', 'calibration_required']

function voiceError(raw: string, t: (ar: string, en: string) => string): { text: string; retake: boolean } {
  const code = raw.match(/([a-z_0-9]+)\s*$/)?.[1] ?? ''
  const has = (list: string[]) => list.includes(code)
  if (code === 'private_trial')
    return { retake: false, text: t('التسجيل حاليًا في تجربة خاصة. تقدر تسمع العينات أو تستورد تسجيلك.', 'Recording is in private trial. Preview samples or import a recording.') }
  if (code === 'insufficient_credits')
    return { retake: false, text: t('رصيدك ما يكفي لهذا التسجيل. اشحن رصيدك أو قصّر النص.', 'Not enough credits for this recording. Top up or shorten the script.') }
  if (code === 'quote_changed')
    return { retake: false, text: t('تغيّر السعر قبل التسجيل. راجع التقدير الجديد ثم سجّل.', 'The price changed before recording. Review the new estimate, then record.') }
  if (code === 'rate_limited' || code === 'daily_limit')
    return { retake: false, text: t('وصلت حد الطلبات مؤقتًا. حاول بعد قليل.', 'Request limit reached for now. Try again shortly.') }
  if (code === 'test_budget_exhausted')
    return { retake: false, text: t('انتهت حصة تجربة الأصوات الحالية.', 'The current voice trial allowance is used up.') }
  if (code === 'voice_failed' || code === 'voice_unknown' || code.startsWith('provider_') || code === 'invalid_audio')
    return { retake: true, text: t('تعذّر تسجيل هذا الأداء ولم يُخصم منك شيء. اطلب أداءً جديدًا.', 'This take could not be recorded and nothing was charged. Request a new take.') }
  if (has(RETRY_CODES))
    return { retake: false, text: t('التسجيل لم يكتمل بعد. اضغط تسجيل مرة ثانية بنفس النص لاسترجاعه دون خصم مكرر.', 'The recording is still settling. Record again with the same script to retrieve it without a second charge.') }
  if (has(SERVICE_CODES))
    return { retake: false, text: t('خدمة التسجيل غير متاحة الآن ولم يُخصم منك شيء. حاول لاحقًا.', 'Recording is unavailable right now and nothing was charged. Try again later.') }
  return { retake: false, text: t('تعذّر إتمام العملية', 'Request failed') + ' · ' + raw.replace(/^Error: /, '').replace(/Error invoking remote method '[^']+': (Error: )?/, '') }
}

export function rememberVoice(key: string, id: string) {
  localStorage.setItem('nt.voice.' + key, id)
  window.dispatchEvent(new CustomEvent('nt-voice-choice', { detail: key }))
}

export function VoiceSample({ id, src }: { id: string; src?: string }) {
  const { lang } = useLang()
  const samples = import.meta.glob('../../assets/voice-samples/*.mp3', {
    eager: true,
    query: '?url',
    import: 'default'
  }) as Record<string, string>
  const ref = useRef<HTMLAudioElement>(null)
  const [active, setActive] = useState(false)
  const [progress, setProgress] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const a = ref.current
    setProgress(0)
    setActive(false)
    setFailed(false)
    return () => {
      if (a) {
        a.pause()
        if (playing === a) playing = undefined
      }
    }
  }, [id, src])
  const toggle = async () => {
    const a = ref.current
    if (!a) return
    if (!a.paused) {
      a.pause()
      return
    }
    playing?.pause()
    playing = a
    setFailed(false)
    try {
      const url = src ?? samples['../../assets/voice-samples/' + id + '.mp3']
      if (!url) throw new Error('unavailable')
      if (playing !== a || !a.isConnected) return
      if (a.getAttribute('src') !== url) a.src = url
      await a.play()
    } catch {
      setFailed(true)
    }
  }
  return (
    <div className="voice-player">
      <audio
        ref={ref}
        onPlay={() => setActive(true)}
        onPause={() => setActive(false)}
        onEnded={() => setProgress(0)}
        onTimeUpdate={(e) => {
          const a = e.currentTarget
          if (a.duration) setProgress(a.currentTime / a.duration)
        }}
      />
      <button
        type="button"
        className="icon-btn"
        title={active ? L(lang, 'إيقاف', 'Pause') : L(lang, 'استماع', 'Listen')}
        onClick={toggle}
      >
        {active ? <Pause size={15} /> : <Play size={15} />}
      </button>
      {failed ? <span role="alert">{L(lang, 'تعذّر التشغيل', 'Audio unavailable')}</span> : <progress value={progress} max={1} />}
    </div>
  )
}

export default function VoiceStudio({ sid, add }: { sid: string; add: (clip: VoiceClip) => void }) {
  const { lang } = useLang()
  const t = (ar: string, en: string) => L(lang, ar, en)
  const rev = useStore((s) => s.treeRev)
  const project = useStore((s) => s.project?.id)
  const [open, setOpen] = useState(false)
  const [voice, setVoice] = useState(() => localStorage.getItem('nt.voice.' + (project ?? sid)) ?? 'noura')
  const [language, setLanguage] = useState(voices.find((v) => v.id === voice)?.language ?? 'ar')
  useEffect(() => {
    const sync = (event?: Event) => {
      if (event && (event as CustomEvent).detail !== (project ?? sid)) return
      const current = localStorage.getItem('nt.voice.' + (project ?? sid)) ?? localStorage.getItem('nt.voice.' + sid)
      const saved = voices.find((v) => v.id === current) ?? voices[0]
      setVoice(saved.id)
      setLanguage(saved.language)
      if (project && current) localStorage.setItem('nt.voice.' + project, saved.id)
    }
    sync()
    window.addEventListener('nt-voice-choice', sync)
    return () => window.removeEventListener('nt-voice-choice', sync)
  }, [sid, project])
  const [text, setText] = useState('')
  const [speed, setSpeed] = useState(1)
  const [take, setTake] = useState('original')
  const [clips, setClips] = useState<VoiceClip[]>([])
  const [price, setPrice] = useState<VoicePrice>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [urls, setUrls] = useState<Record<string, string>>({})
  const input = { voice, text, speed, take }
  const failure = error ? voiceError(error, t) : undefined
  const voiceName = (id: string) => {
    const v = voices.find((x) => x.id === id)
    return v ? t(v.ar, v.en) : id
  }
  const valid = !!text.trim() && Array.from(text).length <= 2500
  useEffect(() => {
    if (!open) return
    let active = true
    void window.nt.voice
      .library(sid)
      .then(async (list) => {
        const pairs = await Promise.all(list.map(async (clip) => [clip.id, await window.nt.montage.assetUrl(sid, clip.src)]))
        if (active) {
          setClips(list)
          setUrls(Object.fromEntries(pairs))
        }
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
    return () => {
      active = false
    }
  }, [rev, open, sid, project])
  useEffect(() => {
    setPrice(undefined)
    setError('')
    setMessage('')
    if (!open || !valid) return
    let active = true
    const timer = window.setTimeout(() => {
      void window.nt.voice
        .quote(input)
        .then((q) => {
          if (active) setPrice(q)
        })
        .catch((e) => {
          if (active) setError(String(e))
        })
    }, 450)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [voice, text, speed, take, open])
  const generate = async () => {
    if (!price || pending) return
    setPending(true)
    setError('')
    try {
      const clip = await window.nt.voice.generate(sid, input, price.quote)
      setMessage(
        clip.cached
          ? t('استرجعنا التسجيل دون خصم', 'Restored at no charge')
          : clip.mode === 'production'
            ? t('خُصم من الرصيد ', 'Credits debited ') + clip.charged
            : t('تجربة دون خصم · وحدات المزوّد ', 'Trial without debit · Provider units ') +
              clip.units +
              t(' · كريدت محاكى ', ' · Simulated credits ') +
              clip.credits
      )
      setPrice({ ...price, cached: true, credits: 0 })
      if (useStore.getState().sessionId === sid) add(clip)
    } catch (e) {
      const raw = String(e)
      setError(raw)
      if (raw.endsWith('quote_changed')) {
        setPrice(undefined)
        await window.nt.voice.quote(input).then(setPrice, (q: unknown) => setError(String(q)))
      }
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <button
        type="button"
        data-tour="voice-studio"
        className="btn btn-ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <AudioLines size={16} /> Pilot Voice
      </button>
      {open && (
        <fieldset className="voice-studio" disabled={pending}>
          <div className="montage-head">
            <strong>{t('اختر صوت التعليق', 'Choose a narrator')}</strong>
            <select
              className="montage-input"
              value={language}
              aria-label={t('اللغة', 'Language')}
              onChange={(e) => {
                rememberVoice(project ?? sid, voices.find((v) => v.language === e.target.value)!.id)
              }}
            >
              <option value="ar">{t('العربية', 'Arabic')}</option>
              <option value="en">{t('الإنجليزية', 'English')}</option>
            </select>
            <span>
              {t(
                'عينات v4 مجانية · التسجيل بـ v4 Turbo وقد يختلف الأداء',
                'Free v4 samples · v4 Turbo recordings may sound different'
              )}
            </span>
          </div>
          <div className="voice-grid">
            {voices
              .filter((v) => v.language === language)
              .map((v) => (
                <div className="voice-option" key={v.id} data-picked={voice === v.id}>
                  <button
                    type="button"
                    aria-pressed={voice === v.id}
                    onClick={() => {
                      rememberVoice(project ?? sid, v.id)
                    }}
                  >
                    <strong>{t(v.ar, v.en)}</strong>
                    <small>{t(v.styleAr, v.styleEn)}</small>
                  </button>
                  <VoiceSample id={v.id} />
                </div>
              ))}
          </div>
          <textarea
            className="montage-input"
            rows={3}
            dir="auto"
            placeholder={t('اكتب جملة أو مقطعًا للتسجيل…', 'Enter a narration segment…')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="montage-head">
            <span>{Array.from(text).length} / 2500</span>
            <label className="montage-field">
              {t('السرعة', 'Speed')} {speed}×
              <input type="range" min={0.7} max={1.2} step={0.05} value={speed} onChange={(e) => setSpeed(+e.target.value)} />
            </label>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setText('')
                setSpeed(1)
                setTake('original')
              }}
            >
              {t('استعادة الافتراضي', 'Reset')}
            </button>
            {(price?.cached || failure?.retake) && (
              <button type="button" className="btn btn-ghost" onClick={() => setTake(crypto.randomUUID())}>
                {t('طلب أداء جديد', 'Quote a new take')}
              </button>
            )}
            {price && (
              <span>
                {price.mode === 'production'
                  ? t('التكلفة المقدرة', 'Estimated')
                  : t('تقدير بلا خصم من محفظتك', 'Estimate without wallet debit')}{' '}
                · {price.credits} {t('كريدت', 'credits')}
              </span>
            )}
            <button type="button" className="btn btn-brass" disabled={!valid || !price || pending} onClick={generate}>
              {pending
                ? t('جارٍ التسجيل…', 'Recording…')
                : price?.cached
                  ? t('إضافة المحفوظ', 'Add saved take')
                  : t('تسجيل وإضافة', 'Record and add')}
            </button>
          </div>
          {message && <span role="status">{message}</span>}
          {failure && <span role="alert">{failure.text}</span>}
          {clips.length > 0 && <strong>{t('تسجيلات المشروع', 'Saved recordings')}</strong>}
          {clips.map((clip) => (
            <div className="montage-head" key={clip.id}>
              {urls[clip.id] && <VoiceSample id={clip.voice} src={urls[clip.id]} />}
              <span>
                {voiceName(clip.voice)} · {clip.duration.toFixed(2)}
                {t('ث', 's')} · {clip.id.slice(0, 6)} · {clip.units} {t('وحدة', 'units')}
              </span>
              <button type="button" className="btn btn-ghost" onClick={() => add(clip)}>
                <Plus size={14} />
                {t('إضافة عند المؤشر', 'Add at playhead')}
              </button>
            </div>
          ))}
        </fieldset>
      )}
    </>
  )
}
