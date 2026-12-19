import { refreshInstaller } from './config.js?v=122'
import { languageUrl, siteLanguage } from './site-language.js?v=122'
import { fetchPlans, planDescriptions } from './catalog.js?v=122'
import './effects.js?v=122'

const query = new URLSearchParams(location.search)
const landing = new URLSearchParams(location.hash.slice(1))
if (query.has('code') || query.has('token_hash') || query.has('error') || query.has('error_code') || landing.has('access_token')) {
  const signIn = new URL('./sign-in.html', location.href)
  signIn.search = location.search
  signIn.hash = location.hash
  location.replace(signIn.href)
}

if (location.hash === '#plans') {
  const plans = new URL('./plans.html', location.href)
  plans.search = location.search
  plans.hash = location.hash
  location.replace(plans.href)
}

const copy = {
  title: ['Pilot — وكيل ذكاء اصطناعي لسطح مكتب Windows', 'Pilot — AI agent for the Windows desktop'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  features: ['الإمكانات', 'Features'],
  plans: ['الباقات', 'Plans'],
  downloadPage: ['التحميل', 'Download'],
  faqNav: ['الأسئلة الشائعة', 'FAQ'],
  signIn: ['تسجيل الدخول', 'Sign in'],
  announce: ['الاشتراك السنوي متاح الآن — وفّر حتى ٣٠٪', 'Yearly plans are here — save up to 30%'],
  headline: ['اكتب فكرتك، ودع Pilot يبنيها.', 'Describe it. Pilot builds it.'],
  intro: ['وكيل ذكاء اصطناعي على Windows يعدّل الملفات وينفّذ الأوامر ويعرض لك النتيجة مباشرة — في نافذة واحدة.', 'An AI agent for Windows that edits files, runs commands and shows you a live preview — all in one window.'],
  download: ['حمّل Pilot', 'Download Pilot'],
  downloadSub: ['مجاني على Windows 10/11 (x64)', 'Free for Windows 10/11 (x64)'],
  allDownloads: ['كل التنزيلات', 'View all downloads'],
  newTask: ['مهمة جديدة', 'New task'],
  projectsNav: ['المشاريع', 'Projects'],
  skillsNav: ['المهارات', 'Skills'],
  tasksLabel: ['المهام', 'Tasks'],
  task1: ['إصلاح خطأ البناء', 'Fix the build error'],
  task2: ['صفحة مقهى', 'Café landing page'],
  task3: ['إضافة قسم الأسعار', 'Add a pricing section'],
  task4: ['تنظيف الأنماط القديمة', 'Clean up old styles'],
  demoTask: ['أصلح خطأ البناء، راجع التغييرات، ثم افتح المعاينة.', 'Fix the build error, review the changes, then open the preview.'],
  composer: ['اطلب تعديلاً إضافياً', 'Ask for follow-up changes'],
  plansTitle: ['باقة لكل وتيرة عمل', 'Plans for every pace'],
  plansBody: ['ادفع شهرياً أو وفّر حتى ٣٠٪ بالدفع السنوي. يُضاف رصيدك كل شهر.', 'Pay monthly, or save up to 30% with yearly billing. Credits arrive each month.'],
  viewPlans: ['عرض الباقات ↗', 'View plans ↗'],
  pricesNote: ['الأسعار بالدولار الأمريكي، والضرائب إن وجدت تظهر عند الدفع.', 'Prices in USD. Taxes, if any, are shown at checkout.'],
  everyday: ['للعمل اليومي', 'Daily use'],
  review: ['راجع الباقة', 'Review plan'],
  most: ['أعلى استخدام', 'Max usage'],
  perMonth: ['/ شهرياً', '/ month'],
  creditsMonth: ['كريدت شهرياً', 'credits / month'],
  perk1: ['نموذج Pilot المدمج', 'Built-in Pilot model'],
  perk2: ['أضف مفاتيح مزوّديك الخاصة', 'Bring your own API keys'],
  perk3: ['ألغِ التجديد متى شئت', 'Cancel renewal anytime'],
  capEyebrow: ['الإمكانات', 'Capabilities'],
  featureTitle: ['مصمم لعمل حقيقي', 'Built for real work'],
  featureBody: ['من إصلاح سريع إلى تطبيق كامل، Pilot يخطط وينفّذ ويتحقق على جهازك.', 'From a quick fix to a full app, Pilot plans, builds and checks its work on your PC.'],
  coding: ['مشروعك كاملاً', 'Your whole project'],
  codingBody: ['يقرأ ملفاتك ويعدّلها بعد مراجعتك، ويشغّل البناء والاختبارات.', 'Reads your files, applies edits you can review, and runs builds and tests.'],
  control: ['معاينة حية وتحكم بالجهاز', 'Live preview & desktop control'],
  controlBody: ['شاهد النتيجة لحظة بلحظة، ودع Pilot يتحكم بالتطبيقات بموافقتك.', 'See results as they happen, and let Pilot drive apps with your approval.'],
  providers: ['Pilot أو نماذجك', 'Pilot or your own models'],
  providersBody: ['استخدم Pilot بالرصيد، أو أضف مفتاحك الخاص مع أي اشتراك مدفوع نشط.', 'Use Pilot with credits. Any active paid plan also lets you connect your own API key.'],
  downloadsTitle: ['كل التنزيلات', 'All downloads'],
  downloadsBody: ['مثبّتات Pilot على Windows.', 'Pilot installers for Windows.'],
  winRow: ['Windows 10/11 (64-bit)', 'Windows 10/11 (64-bit)'],
  faqTitle: ['الأسئلة الشائعة', 'FAQ'],
  faq1: ['ما هو Pilot؟', 'What is Pilot?'],
  faq1Body: ['وكيل ذكاء اصطناعي على Windows ينجز العمل على جهازك: يعدّل ملفات مشروعك، يشغّل الأوامر والاختبارات، ويعرض النتيجة في معاينة حية.', 'An AI agent for Windows that does the work on your PC: it edits your project files, runs commands and tests, and shows the result in a live preview.'],
  faq2: ['هل يعمل Pilot بالعربية؟', 'Does Pilot work in Arabic?'],
  faq2Body: ['نعم. الواجهة كاملة بالعربية والإنجليزية، وتقدر تحادثه بأي منهما.', 'Yes. The interface is fully English and Arabic, and you can chat in either.'],
  faq3: ['كيف أبدأ أول مشروع؟', 'How do I start my first project?'],
  faq3Body: ['افتح مجلداً فارغاً واطلب: «ابنِ صفحة مقهى فيها قائمة وزر تواصل، ثم اعرض المعاينة».', 'Open an empty folder and ask: “Build a café page with a menu and a contact button, then show me the preview.”'],
  faq4: ['هل أحتاج مفاتيح نماذج خاصة؟', 'Do I need my own model keys?'],
  faq4Body: ['لا. للحسابات المؤهلة 28 كريدت للتجربة ضمن الحد اليومي. إضافة مفتاحك الخاص متاحة مع أي اشتراك مدفوع يبدأ من 2.99 دولار شهريًا.', 'No. Eligible accounts can try Pilot with 28 welcome credits, subject to a daily limit. Connecting your own API key requires a paid plan, starting at $2.99 per month.'],
  faq5: ['هل يبني موقعاً أو تطبيقاً كاملاً؟', 'Can it build a complete site or app?'],
  faq5Body: ['نعم. صِف ما تريد، ويكتب Pilot الملفات ويشغّل البناء والاختبارات ثم يعرض معاينة تعدّل عليها.', 'Yes. Describe it, and Pilot writes the files, runs the build and tests, then shows a live preview you can refine.'],
  faq6: ['كيف أتحكم فيما يفعله Pilot؟', 'How do I control what Pilot can do?'],
  faq6Body: ['اختر أحد خمسة أوضاع صلاحيات، من القراءة فقط إلى الوصول الكامل. في الأوضاع المتوازنة يسألك قبل التعديلات والإجراءات الحساسة.', 'Pick one of five permission modes, from read-only to full access. In the balanced modes it asks before edits and sensitive actions.'],
  rights: ['© 2026 Pilot. جميع الحقوق محفوظة.', '© 2026 Pilot. All rights reserved.'],
  privacy: ['الخصوصية', 'Privacy'],
  terms: ['الشروط', 'Terms']
}

const tiers = document.getElementById('tiers')
let plans = []
const text = (key) => copy[key][document.documentElement.lang === 'ar' ? 0 : 1]
const price = (cents) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
const number = (value) => new Intl.NumberFormat(document.documentElement.lang === 'ar' ? 'ar-SA' : 'en-US').format(value)

function node(tag, className, content) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (content) element.textContent = content
  return element
}

function renderTiers() {
  if (!tiers || !plans.length) return
  tiers.replaceChildren(...plans.map((plan) => {
    const card = node('article', 'tier')
    card.dataset.featured = String(plan.id === 'plus')
    card.dataset.top = String(plan.id === 'pro')
    const kicker = node('p', 'tier-kicker')
    kicker.append(node('span', '', 'Pilot'))
    if (plan.id === 'plus') kicker.append(node('em', '', text('everyday')))
    if (plan.id === 'pro') kicker.append(node('em', '', text('most')))
    const cost = node('p', 'tier-price')
    const value = node('b', '', price(plan.price_usd_cents))
    value.dir = 'ltr'
    cost.append(value, node('span', '', text('perMonth')))
    const perks = node('ul')
    perks.append(node('li', '', number(plan.credits) + ' ' + text('creditsMonth')), ...['perk1', 'perk2', 'perk3'].map((key) => node('li', '', text(key))))
    const description = planDescriptions[plan.id]?.[document.documentElement.lang === 'ar' ? 0 : 1] ?? ''
    card.append(kicker, node('h3', '', plan.name), node('p', 'tier-desc', description), cost, perks)
    const review = node('a', 'button ' + (plan.id === 'plus' ? 'primary' : 'secondary'), text('review'))
    const link = languageUrl(new URL('./plans.html', location.href), document.documentElement.lang)
    link.hash = new URLSearchParams({ plan: plan.id }).toString()
    review.href = link.href
    review.setAttribute('aria-label', text('review') + ' ' + plan.name)
    card.append(review)
    return card
  }))
  tiers.setAttribute('aria-busy', 'false')
}

siteLanguage(copy, renderTiers)
fetchPlans().then((list) => { plans = list; renderTiers() }).catch(() => {
  document.getElementById('pricing')?.setAttribute('hidden', '')
})

refreshInstaller().catch(error => console.warn('Pilot version check failed', error))
