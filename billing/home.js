import { siteLanguage } from './site-language.js?v=4'
import './effects.js?v=2'

const query = new URLSearchParams(location.search)
const landing = new URLSearchParams(location.hash.slice(1))
if (query.has('code') || query.has('token_hash') || query.has('error') || query.has('error_code') || landing.has('access_token')) {
  const signIn = new URL('./sign-in.html', location.href)
  signIn.search = location.search
  signIn.hash = location.hash
  location.replace(signIn.href)
}

const fragment = new URLSearchParams(location.hash.slice(1))
if (location.hash === '#plans' || fragment.has('ticket')) {
  const plans = new URL('./plans.html', location.href)
  plans.search = location.search
  plans.hash = location.hash
  location.replace(plans.href)
}

siteLanguage({
  title: ['Pilot — وكيل ذكاء اصطناعي لسطح مكتب Windows', 'Pilot — Desktop AI Agent for Windows'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  features: ['الإمكانات', 'Features'],
  plans: ['الباقات', 'Plans'],
  subscribeNow: ['اشترك الآن — من $2.99 شهريًا', 'Subscribe now — from $2.99/mo'],
  signIn: ['تسجيل الدخول', 'Sign in'],
  platform: ['مساحة عمل ذكاء اصطناعي لسطح مكتب Windows', 'An AI workspace for your Windows desktop'],
  demoTask: ['أصلح خطأ البناء، راجع التغييرات، ثم افتح المعاينة.', 'Fix the build error, review the changes, then open the preview.'],
  headline: ['صِف مشروعك بالعربية وشاهد النتيجة على جهازك', 'From a brief to a working preview on Windows'],
  intro: ['اطلب من Pilot بناء صفحة لمتجرك أو إصلاح خطأ في تطبيقك. راجع تغييرات الملفات ونتائج الاختبارات والمعاينة الحيّة في مكان واحد، واختر ما يحتاج إلى موافقتك.', 'Ask Pilot to build a storefront or fix a bug. Review file changes, test results and a live preview in one workspace. You decide which actions need approval.'],
  downloadPage: ['التحميل', 'Download'],
  download: ['حمّل Pilot مجانًا', 'Download Pilot free'],
  freeLine: ['تنزيل مجاني · Windows 10/11 · 20 كريديت ترحيبي عند أول دخول', 'Free download · Windows 10/11 · 20 welcome credits on first sign-in'],
  featureTitle: ['كل ما تحتاجه… في نافذة واحدة', 'Everything you need — in one window'],
  coding: ['مشروعك كاملًا تحت السيطرة', 'Your full project, under control'],
  codingBody: ['تصفّح الملفات، راجع الفروقات قبل تطبيقها، وشغّل البناء والاختبارات من طرفية مدمجة — بلا تنقّل بين النوافذ.', 'Browse files, review diffs before they apply, and run builds and tests from the built-in terminal — no window-hopping.'],
  control: ['معاينة حيّة وتحكم بسطح المكتب', 'Live preview & desktop control'],
  controlBody: ['شاهد نتيجة عمل المساعد لحظة بلحظة في معاينة مدمجة، واتركه يتحكم بالتطبيقات والنوافذ تحت نظارتك وموافقتك في كل خطوة حساسة.', 'Watch results unfold in the built-in preview, and let the agent drive apps and windows with your oversight — and approval on anything sensitive.'],
  providers: ['مدار… أو نماذجك أنت', 'Madar — or your own models'],
  providersBody: ['ابدأ بنموذج مدار المدمج، أو صل أي مزوّد تفضّله بمفتاحك الخاص؛ رصيد مدار لمحادثات النموذج المدمج فقط، وبقية المزوّدين يحاسبونك عبر حساباتهم.', 'Start with the built-in Madar model, or connect any provider with your own key. Madar credits cover the built-in model only — other providers bill through your own accounts.'],
  f4Title: ['ذاكرة تفهم مشروعك', 'Memory that knows your project'],
  f4Body: ['يحتفظ Pilot بملاحظات مشروعك وخطة عمله بين الجلسات، فيكمل من حيث توقفت — لا من الصفر في كل مرة.', 'Pilot keeps your project notes and plan between sessions, so it picks up exactly where you left off — never from scratch.'],
  f5Title: ['مهارات جاهزة… وقابلة للتوسيع', 'Skills ready to extend'],
  f5Body: ['قوالب مهارات تعلّم المساعد أسلوب عملك المفضل، ويمكنك تعديلها أو كتابة مهاراتك الخاصة وتفعيلها بنقرة.', 'Skill templates teach the agent your preferred way of working — tweak them or write your own and switch them on in one click.'],
  f6Title: ['الخطر… بقرار منك', 'Risk stays your call'],
  f6Body: ['خمسة أوضاع صلاحيات واضحة، من وضع الخطة للقراءة فقط إلى الوصول الكامل الذي يمنح المساعد حرية التنفيذ — وأنت من يختار الدرجة في كل وقت.', 'Five clear permission modes, from read-only plan mode to full access that lets the agent execute freely — you pick the level, any time.'],
  builtIn: ['مدار · النموذج المدمج', 'Madar · the built-in model'],
  welcomeTitle: ['رصيد واحد… لكل جلساتك مع مدار', 'One balance for every Madar session'],
  welcomeBody: ['اشترك في باقة شهرية ويُضاف رصيدها إلى حسابك مع كل دفعة مؤكدة. تابع الرصيد والاستهلاك من داخل Pilot، وأدر التجديد أو أوقفه من رابط الاشتراك في إيصالك متى شئت.', 'Subscribe monthly and credits land in your account with each confirmed payment. Track balance and usage inside Pilot, and manage or cancel renewal from your receipt link anytime.'],
  ctaTitle: ['جاهز تبني أسرع؟', 'Ready to build faster?'],
  ctaBody: ['ثبّت Pilot على Windows وافتح أول مشروع لك اليوم. التنزيل مجاني، والباقات تبدأ من ‏$2.99 شهريًا عندما تحتاج رصيد مدار.', 'Install Pilot on Windows and open your first project today. Download is free — plans start at $2.99/month when you need Madar credits.'],
  faqNav: ['الأسئلة الشائعة', 'FAQ'],
  faqTitle: ['الأسئلة الشائعة حول Pilot', 'Frequently asked questions about Pilot'],
  faq1: ['ما هو Pilot؟', 'What is Pilot?'],
  faq1Body: ['وكيل ذكاء اصطناعي لسطح مكتب Windows ينفّذ المهام على جهازك: يقرأ ملفات مشروعك ويعدّلها، يشغّل الأوامر والاختبارات، ويعرض النتيجة في معاينة حيّة — بدل أن يكتفي بالنصائح.', 'Pilot is a desktop AI agent for Windows that carries out tasks on your own machine: it reads and edits your project files, runs commands and tests, and shows the result in a live preview — instead of only giving advice.'],
  faq2: ['هل يعمل Pilot بالعربية؟', 'Does Pilot work in Arabic?'],
  faq2Body: ['نعم. واجهة Pilot عربية بالكامل مع نسخة إنجليزية، ويمكنك محادثته بالعربية أو الإنجليزية وتكليفه بالمهام بلغتك.', 'Yes. The Pilot interface is fully Arabic with an English version, and you can chat with it and assign tasks in Arabic or English.'],
  faq3: ['كيف أبدأ أول مشروع؟', 'How do I start my first project?'],
  faq3Body: ['افتح مجلدًا فارغًا وجرّب هذا الطلب مع نموذج مدار أو مزوّدك المفضّل «ابنِ صفحة عربية لمقهى، أضف قائمة أسعار وزر تواصل، ثم اعرضها لي». راجع المعاينة واطلب تعديل الألوان أو النصوص.', 'Open an empty folder and try this with Madar or your preferred provider. “Build a café page with a menu, prices and a contact button. Show me the preview.” Then ask Pilot to adjust the colors or copy.'],
  faq4: ['هل أحتاج مفاتيح نماذج خاصة للبدء؟', 'Do I need my own model keys to get started?'],
  faq4Body: ['لا. حمّل Pilot مجاناً وسجّل الدخول لتحصل على 20 كريديت ترحيبي لنموذج مدار المدمج، أو اشترك في باقة شهرية تبدأ من $2.99. ويمكنك لاحقاً توصيل أي مزوّد تفضّله بمفتاحك الخاص.', 'No. Download Pilot for free and sign in to get 20 welcome credits for the built-in Madar model, or subscribe to a monthly plan starting at $2.99. You can connect any provider you prefer with your own key later.'],
  faq5: ['هل يستطيع بناء موقع أو تطبيق كامل؟', 'Can it build a complete website or app?'],
  faq5Body: ['نعم. صِف ما تريد، وسيقرأ Pilot مشروعك، يكتب الملفات ويعدّلها، يشغّل البناء والاختبارات، ثم يعرض النتيجة في معاينة حيّة لتراجعها وتعدّلها معه خطوة بخطوة.', 'Yes. Describe what you want — Pilot reads your project, writes and edits files, runs builds and tests, then shows the result in a live preview you can review and refine with it, step by step.'],
  faq6: ['كيف أتحكم فيما يصل إليه Pilot؟', 'How do I control what Pilot can access?'],
  faq6Body: ['بخمسة أوضاع صلاحيات، من وضع الخطة للقراءة فقط إلى الوصول الكامل. في الأوضاع المتوازنة يسألك قبل التعديلات والحذف والإجراءات الحساسة، وأنت من يختار الدرجة في أي وقت.', 'With five permission modes, from read-only plan mode to full access. In the balanced modes it asks before edits, deletions and sensitive actions — and you choose the level at any time.']
})
