import { refreshInstaller } from './config.js?v=121'
import { siteLanguage } from './site-language.js?v=121'
import './effects.js?v=121'

siteLanguage({
  title: ['تحميل Pilot لنظام Windows — وكيل ذكاء اصطناعي لسطح المكتب', 'Download Pilot for Windows — Desktop AI Agent'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  home: ['الرئيسية', 'Home'],
  plans: ['الباقات', 'Plans'],
  signIn: ['تسجيل الدخول', 'Sign in'],
  platform: ['Windows 10 / 11 · x64', 'Windows 10 / 11 · x64'],
  headline: ['حمّل Pilot', 'Download Pilot'],
  intro: ['مثبّت مجاني على Windows 10 و11. جاهز خلال دقائق.', 'A free installer for Windows 10 and 11. Set up in minutes.'],
  download: ['التحميل على Windows', 'Download for Windows'],
  installerKind: ['مثبّت 64-bit', '64-bit installer'],
  stepsTitle: ['ثلاث خطوات وتبدأ', 'Three steps and you\'re in'],
  step1Title: ['التحميل', 'Download'],
  step1Body: ['حمّل المثبّت من الزر أعلاه.', 'Get the installer above.'],
  step2Title: ['التثبيت', 'Install'],
  step2Body: ['افتحه واتبع خطوات الإعداد القصيرة.', 'Open it and follow the short setup.'],
  step3Title: ['ابدأ البناء', 'Start building'],
  step3Body: ['سجّل الدخول، افتح مشروعاً، وأخبر Pilot بما تريد.', 'Sign in, open a project and tell Pilot what to build.'],
  release: ['تفاصيل الإصدار على GitHub', 'Release details on GitHub']
})

refreshInstaller().catch(error => console.warn('Pilot version check failed', error))
