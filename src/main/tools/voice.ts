import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { ACCOUNT_SERVICE_URL } from '../../shared/accountService'
import { parseAskAnswers } from '../../shared/ask'
import {
  validateVoice,
  voices,
  type VoiceInput,
  type VoiceClip,
  type VoicePrice
} from '../../../supabase/functions/_shared/voices'
import { McpClient, httpTransport } from '../integrations/mcp'
import { send } from '../bus'
import { fail, ok, schema, type Tool } from './types'

async function request(action: 'quote' | 'generate', input: VoiceInput, quote?: string) {
  const { accountMadarHeaders } = await import('../account')
  const signal = AbortSignal.timeout(140000)
  const client = await McpClient.connect(
    httpTransport(ACCOUNT_SERVICE_URL + '/functions/v1/nt-voice', await accountMadarHeaders()),
    signal
  )
  try {
    const result = await client.callTool('voice_' + action, { ...validateVoice(input), quote }, signal)
    if (result.isError) throw new Error(result.text)
    return JSON.parse(result.text) as Record<string, unknown>
  } finally {
    client.close()
  }
}

export async function quoteVoice(input: VoiceInput): Promise<VoicePrice> {
  const data = await request('quote', input)
  if (typeof data.quote !== 'string' || !Number.isFinite(data.credits)) throw new Error('invalid_quote')
  return data as unknown as VoicePrice
}

export async function generateVoice(cwd: string, input: VoiceInput, quote: string): Promise<VoiceClip> {
  if (!/^[a-f0-9]{64}$/.test(quote)) throw new Error('quote_required')
  const data = await request('generate', input, quote)
  const id = String(data.id)
  const duration = Number(data.duration)
  if (
    !/^[a-f0-9]{64}$/.test(id) ||
    typeof data.audio !== 'string' ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    data.voice !== input.voice
  )
    throw new Error('invalid_recording')
  if (![data.charged, data.units, data.credits].every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0))
    throw new Error('invalid_voice_usage')
  const audio = Buffer.from(data.audio, 'base64')
  if (audio.length < 417) throw new Error('missing_recording')
  const src = 'media/voice-' + id + '.mp3'
  const clip: VoiceClip = {
    id,
    src,
    voice: input.voice,
    duration,
    mode: data.mode as VoiceClip['mode'],
    charged: Number(data.charged),
    units: Number(data.units),
    credits: Number(data.credits),
    cached: data.cached === true
  }
  mkdirSync(join(cwd, 'media'), { recursive: true })
  const folder = join(cwd, '.agent', 'voices')
  mkdirSync(folder, { recursive: true })
  const target = join(cwd, src)
  const tmp = target + '.' + randomUUID()
  writeFileSync(tmp, audio)
  renameSync(tmp, target)
  const metadata = join(folder, id + '.json')
  if (!existsSync(metadata)) writeFileSync(metadata, JSON.stringify(clip))
  send('fs:changed', Date.now())
  const { scheduleAccountWalletRefresh } = await import('../account')
  scheduleAccountWalletRefresh()
  return clip
}

export function voiceLibrary(cwd: string): VoiceClip[] {
  const folder = join(cwd, '.agent', 'voices')
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
    .map((name) => {
      const clip = JSON.parse(readFileSync(join(folder, name), 'utf8')) as VoiceClip
      if (
        clip.id + '.json' !== name ||
        clip.src !== 'media/voice-' + clip.id + '.mp3' ||
        !voices.some((v) => v.id === clip.voice) ||
        !(clip.duration > 0)
      )
        throw new Error('invalid_voice_metadata')
      return clip
    })
    .filter((clip) => existsSync(join(cwd, clip.src)))
}

const filter = {
  language: { type: 'string', enum: ['ar', 'en'] },
  ids: { type: 'array', items: { type: 'string' }, maxItems: 10 }
}
const fields = {
  voice: { type: 'string', enum: voices.map((v) => v.id) },
  text: { type: 'string', minLength: 1, maxLength: 2500, description: 'One narration segment, including punctuation.' },
  speed: { type: 'number', minimum: 0.7, maximum: 1.2 },
  take: {
    type: 'string',
    maxLength: 64,
    description: 'Stable take ID. A different take requests a new performance even for identical text.'
  }
}
const list = (i: { language?: string; ids?: string[] }) =>
  voices.filter((v) => (!i.language || v.language === i.language) && (!i.ids || i.ids.includes(v.id)))
export const voiceTools: Tool[] = [
  {
    name: 'voice_list',
    parallel: true,
    schema: schema(filter),
    description: 'Lists Pilot Voice IDs, languages, accents and styles for recorded sample cards.',
    async run(i) {
      return ok(
        JSON.stringify(list(i).map(({ id, ar, en, language, styleAr, styleEn }) => ({ id, ar, en, language, styleAr, styleEn })))
      )
    }
  },
  {
    name: 'voice_select',
    schema: schema({
      ...filter,
      guided: {
        type: 'boolean',
        description:
          'Includes the optional narration and language question before the samples. Defaults to true without a filter.'
      }
    }),
    description:
      'Displays playable voice samples in chat and waits for a voice choice or written response. Optional language and voice IDs filter the cards.',
    async run(i, ctx) {
      const en = ctx.settings().language === 'en'
      let choices = list(i)
      if (!choices.length) return fail('No matching voice')
      if (i.guided ?? (!i.language && !i.ids)) {
        const routes = [
          ...Array.from(new Set(choices.map((v) => v.language))).map((language) =>
            language === 'ar'
              ? {
                  id: 'ar',
                  label: en ? 'Arabic narration' : 'تعليق عربي',
                  description: en ? 'Compare dialects and delivery' : 'قارن بين اللهجات وأساليب الإلقاء'
                }
              : {
                  id: 'en',
                  label: en ? 'English narration' : 'تعليق إنجليزي',
                  description: en ? 'Compare British and American voices' : 'قارن بين الأداء البريطاني والأمريكي'
                }
          ),
          {
            id: 'upload',
            label: en ? 'Use my recording' : 'عندي تسجيل جاهز',
            description: en ? 'Import a recording and time it to the edit' : 'نضبط توقيت تسجيلك مع المشاهد'
          },
          {
            id: 'none',
            label: en ? 'Keep the original sound' : 'خلّ الصوت الأصلي',
            description: en ? 'No added narration' : 'نكمل المونتاج بدون تعليق جديد'
          }
        ]
        const raw = await ctx.ask({
          title: 'Pilot Voice',
          questions: [
            {
              id: 'narration',
              question: en ? 'Would you like a voiceover for this edit?' : 'ودّك نضيف تعليق صوتي للمقطع؟',
              options: routes.map(({ label, description }) => ({ label, description }))
            }
          ]
        })
        const answer = parseAskAnswers(raw)?.[0]
        const route = routes.find((o) => o.label === (answer?.choices[0] ?? raw))?.id
        if (route !== 'ar' && route !== 'en') return ok(JSON.stringify({ voice: null, route, response: answer?.note ?? raw }))
        choices = choices.filter((v) => v.language === route)
        i = { ...i, note: answer?.note }
      }
      const options = choices.map((v) => ({ label: en ? v.en : v.ar, description: en ? v.styleEn : v.styleAr, voiceId: v.id }))
      const raw = await ctx.ask({
        title: 'Pilot Voice',
        questions: [
          {
            id: 'voice',
            question: en ? 'Play the samples. Which voice fits the scene?' : 'اسمع العينات مجانًا. أي صوت يناسب المشهد؟',
            options
          }
        ]
      })
      const answer = parseAskAnswers(raw)?.[0]
      const chosen = options.find((o) => o.label === (answer?.choices[0] ?? raw))
      return ok(
        JSON.stringify({
          voice: chosen?.voiceId ?? null,
          direction: i.note,
          response: answer?.note ?? (chosen ? chosen.label : raw)
        })
      )
    }
  },
  {
    name: 'voice_quote',
    parallel: true,
    schema: schema(fields, ['text', 'voice']),
    description:
      'Returns a server quote for one segment, mode, estimated Pilot credits, available balance and cache status. No charge. Test and calibration credits are simulations.',
    async run(input) {
      return ok(JSON.stringify(await quoteVoice(input)))
    }
  },
  ...['voice_generate', 'voice_regenerate'].map((name): Tool => ({
    name,
    timeoutMs: 160000,
    description:
      (name === 'voice_generate' ? 'Generates' : 'Re-performs') +
      ' one narration segment in the project using the exact voice_quote inputs and quote string. Returns a saved MP3 src, duration and charge. Same take is recoverable without rebilling. A different take costs credits. The audio layer uses kind audio, src, start and duration in montage_timeline.',
    schema: schema({ ...fields, quote: { type: 'string', minLength: 64, maxLength: 64 } }, [
      'voice',
      'text',
      'quote',
      ...(name === 'voice_regenerate' ? ['take'] : [])
    ]),
    async run(input, ctx) {
      if (!ctx.project()) return fail('No active project')
      const clip = await generateVoice(ctx.cwd(), input, input.quote)
      send('ui:focus', 'workbench:montage')
      return ok(JSON.stringify(clip))
    }
  })),
  {
    name: 'voice_library',
    parallel: true,
    schema: schema({}),
    description: 'Lists the saved recordings of this project and their paths and durations for reuse in the timeline.',
    async run(_, ctx) {
      return ok(JSON.stringify(ctx.project() ? voiceLibrary(ctx.cwd()) : []))
    }
  }
]
