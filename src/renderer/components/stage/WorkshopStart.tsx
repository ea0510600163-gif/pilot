import { ArrowUpLeft, ArrowUpRight, Clapperboard, Gamepad2, Globe, PenLine, Smartphone, type LucideIcon } from 'lucide-react'
import type { WorkbenchMode } from '@/lib/store'
import { useStore } from '@/lib/store'
import { buildComposerMessage } from '@/lib/composerSubmit'
import { skillLabel } from '@/lib/skillDisplay'
import { L, useLang } from '@/lib/i18n'

interface Idea {
  titleAr: string
  titleEn: string
  promptAr: string
  promptEn: string
}

interface Workshop {
  skill: string
  icon: LucideIcon
  titleAr: string
  titleEn: string
  leadAr: string
  leadEn: string
  ideas: Idea[]
}

const WORKSHOPS: Record<WorkbenchMode, Workshop> = {
  site: {
    skill: 'interactive-website',
    icon: Globe,
    titleAr: 'ابنِ موقعك في دقائق',
    titleEn: 'Build your website in minutes',
    leadAr: 'صِف موقعك بجملة أو اختر فكرة جاهزة. يكتب الوكيل الصفحة ويفتحها في المعاينة لتراها على الجوال والديسكتوب.',
    leadEn: 'Describe your site in one sentence or pick a ready idea. The agent writes the page and opens it in the preview on phone and desktop.',
    ideas: [
      { titleAr: 'صفحة هبوط لمقهى', titleEn: 'Café landing page', promptAr: 'ابنِ صفحة هبوط عربية احترافية لمقهى مختص: قسم رئيسي جذاب، قائمة مشروبات بالأسعار، قسم «لماذا نحن»، نموذج حجز طاولة، وأوقات العمل والموقع.', promptEn: 'Build a professional landing page for a specialty café: an engaging hero, a drinks menu with prices, a why-us section, a table booking form, and opening hours with location.' },
      { titleAr: 'متجر لمنتج واحد', titleEn: 'Single-product store', promptAr: 'ابنِ صفحة بيع عربية لمنتج واحد (سماعة لاسلكية): صور ومزايا ومقارنة وأسئلة شائعة وزر شراء بارز وتقييمات عملاء.', promptEn: 'Build a sales page for one product (wireless headphones): images, features, a comparison, FAQs, a prominent buy button and customer reviews.' },
      { titleAr: 'معرض أعمال شخصي', titleEn: 'Personal portfolio', promptAr: 'ابنِ موقع معرض أعمال شخصي لمصمم: نبذة، شبكة أعمال تفتح بالتفاصيل، مهارات، ونموذج تواصل، بوضع داكن أنيق.', promptEn: 'Build a personal portfolio site for a designer: a short bio, a project grid that opens details, skills, and a contact form, in an elegant dark mode.' }
    ]
  },
  app: {
    skill: 'app-builder',
    icon: Smartphone,
    titleAr: 'حوّل فكرتك إلى تطبيق',
    titleEn: 'Turn your idea into an app',
    leadAr: 'ابدأ بتطبيق يعمل على الجوال من المتصفح ويُثبَّت كتطبيق، ثم انقله إلى أندرويد أو ويندوز عندما يكتمل.',
    leadEn: 'Start with an installable app that runs on the phone browser, then take it to Android or Windows once it is complete.',
    ideas: [
      { titleAr: 'تطبيق مهام يومية', titleEn: 'Daily tasks app', promptAr: 'ابنِ تطبيق مهام يومية قابلاً للتثبيت على الجوال (PWA) بالعربية: إضافة وتعديل وإنجاز، تصنيفات بالألوان، تذكير بالموعد، وحفظ محلي يعمل بلا إنترنت.', promptEn: 'Build an installable daily tasks app (PWA): add, edit and complete tasks, color categories, due reminders, and local storage that works offline.' },
      { titleAr: 'قائمة مطعم مع طلب', titleEn: 'Restaurant menu & order', promptAr: 'ابنِ تطبيق قائمة مطعم للجوال (PWA): أقسام وأصناف بالصور والأسعار، سلة طلب، وملخص الطلب يُرسل عبر واتساب.', promptEn: 'Build a mobile restaurant menu app (PWA): categories, items with photos and prices, an order cart, and an order summary sent via WhatsApp.' },
      { titleAr: 'متتبع مصاريف', titleEn: 'Expense tracker', promptAr: 'ابنِ تطبيق تتبع مصاريف شخصي (PWA): إدخال سريع، تصنيفات، رسم بياني شهري، وتصدير CSV، مع حفظ محلي.', promptEn: 'Build a personal expense tracker (PWA): quick entry, categories, a monthly chart, and CSV export, with local storage.' }
    ]
  },
  game: {
    skill: 'game-3d-pro',
    icon: Gamepad2,
    titleAr: 'اصنع لعبتك الأولى',
    titleEn: 'Make your first game',
    leadAr: 'اختر نوع اللعبة وسيبنيها الوكيل بمجسمات جاهزة، ثم تلعبها مباشرة في المعاينة وتطلب التعديلات.',
    leadEn: 'Pick a game type and the agent builds it with ready 3D models; play it right away in the preview and ask for changes.',
    ideas: [
      { titleAr: 'سباق سيارات', titleEn: 'Car racing', promptAr: 'ابنِ لعبة سباق سيارات ثلاثية الأبعاد بسيطة تعمل في المتصفح: سيارة يتحكم بها اللاعب بالأسهم، مضمار بحواجز، مؤقت للفة، وشاشة نهاية بالنتيجة.', promptEn: 'Build a simple 3D car racing game for the browser: an arrow-key controlled car, a track with barriers, a lap timer, and an end screen with the score.' },
      { titleAr: 'جمع العملات', titleEn: 'Coin collector', promptAr: 'ابنِ لعبة ثلاثية الأبعاد لطفل: شخصية تقفز وتجمع العملات في عالم ملوّن، عدّاد نقاط، وثلاث مراحل تزداد صعوبة.', promptEn: 'Build a 3D kids game: a character that jumps and collects coins in a colorful world, a score counter, and three levels of rising difficulty.' },
      { titleAr: 'ألغاز مكعبات', titleEn: 'Block puzzle', promptAr: 'ابنِ لعبة ألغاز مكعبات ثلاثية الأبعاد: يحرك اللاعب المكعبات لتصل إلى الهدف بأقل عدد حركات، مع خمس مراحل وزر إعادة.', promptEn: 'Build a 3D block puzzle: the player pushes blocks to reach the goal in the fewest moves, with five levels and a restart button.' }
    ]
  },
  montage: {
    skill: 'video-montage-pro',
    icon: Clapperboard,
    titleAr: 'اصنع فيديو جاهزاً للنشر',
    titleEn: 'Make a video ready to post',
    leadAr: 'صِف الفيديو أو اختر فكرة. يبني الوكيل المشاهد والنصوص والموسيقى هنا لتشاهدها، ثم تصدّره MP4 بزر واحد.',
    leadEn: 'Describe the video or pick an idea. The agent builds scenes, text and music here for you to watch, then you export MP4 with one button.',
    ideas: [
      { titleAr: 'إعلان 15 ثانية', titleEn: '15-second ad', promptAr: 'اصنع إعلاناً عمودياً 15 ثانية بمقاس تيك توك لمنتج قهوة: افتتاحية جاذبة، نص عربي متحرك بالمزايا، موسيقى هادئة مولّدة، وخاتمة بشعار ودعوة للشراء.', promptEn: 'Make a 15-second vertical TikTok ad for a coffee product: a catchy opening, animated text with the benefits, calm generated music, and an outro with a logo and call to action.' },
      { titleAr: 'تهنئة بالعيد', titleEn: 'Eid greeting', promptAr: 'اصنع فيديو تهنئة بالعيد مربعاً 10 ثوانٍ: خلفية احتفالية بفوانيس ونجوم مرسومة، نص «عيدكم مبارك» يظهر بحركة ناعمة، وموسيقى مبهجة.', promptEn: 'Make a 10-second square Eid greeting video: a festive background with drawn lanterns and stars, the greeting text appearing with smooth motion, and cheerful music.' },
      { titleAr: 'مقدمة قناة يوتيوب', titleEn: 'YouTube channel intro', promptAr: 'اصنع مقدمة قناة يوتيوب أفقية 8 ثوانٍ: شعار يتكوّن بحركة سينمائية، اسم القناة بخط عربي واضح، ومؤثر صوتي قوي في النهاية.', promptEn: 'Make an 8-second landscape YouTube channel intro: a logo forming with cinematic motion, the channel name in clear type, and a strong sound hit at the end.' }
    ]
  }
}

export default function WorkshopStart({ kind }: { kind: WorkbenchMode }) {
  const { lang } = useLang()
  const skills = useStore((s) => s.skills)
  const running = useStore((s) => s.running)
  const blocked = useStore((s) => !s.sessionId || !s.providers.length || !s.settings?.defaultModel)
  const send = useStore((s) => s.send)
  const setActiveSkill = useStore((s) => s.setActiveSkill)
  const w = WORKSHOPS[kind]
  const skill = skills.find((s) => s.id === w.skill) ?? null
  const Icon = w.icon
  const Arrow = lang === 'ar' ? ArrowUpLeft : ArrowUpRight

  const start = (idea: Idea) => {
    const text = L(lang, idea.promptAr, idea.promptEn)
    void send(buildComposerMessage({ text, skill: skill ? { id: skill.id, label: skillLabel(skill, lang), content: skill.content } : null, folder: null, files: [], lang }))
  }

  const own = () => {
    if (skill) setActiveSkill(skill)
    document.querySelector<HTMLTextAreaElement>('.chat-workspace textarea')?.focus()
  }

  return (
    <section className="ws-start rise" aria-labelledby={`ws-start-${kind}`}>
      <header className="ws-start-head">
        <span className="ws-start-icon" aria-hidden><Icon size={18} /></span>
        <div className="min-w-0">
          <h2 id={`ws-start-${kind}`} className="t-lg font-bold text-ink">{L(lang, w.titleAr, w.titleEn)}</h2>
          <p className="t-sm text-mute">{L(lang, w.leadAr, w.leadEn)}</p>
        </div>
      </header>
      <div className="ws-start-ideas">
        {w.ideas.map((idea) => (
          <button key={idea.titleEn} type="button" className="ws-idea" disabled={running || blocked} onClick={() => start(idea)}>
            <span className="ws-idea-title">{L(lang, idea.titleAr, idea.titleEn)}<Arrow size={14} aria-hidden /></span>
            <span className="ws-idea-text">{L(lang, idea.promptAr, idea.promptEn)}</span>
          </button>
        ))}
        <button type="button" className="ws-idea ws-idea--own" onClick={own}>
          <span className="ws-idea-title"><PenLine size={14} aria-hidden />{L(lang, 'فكرتي الخاصة', 'My own idea')}</span>
          <span className="ws-idea-text">{L(lang, 'اكتب ما تريده بكلماتك في صندوق المحادثة — بالتفصيل أو بجملة واحدة.', 'Write what you want in your own words in the chat box — in detail or in one sentence.')}</span>
        </button>
      </div>
    </section>
  )
}
