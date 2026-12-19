# NT Studio — دليل التطبيق

## 1. التعريف

NT Studio بيئة عمل مكتبية عامة على Windows، تمنح نموذج ذكاء اصطناعي اتصالاً مباشراً بجهاز المستخدم: ملفات، أوامر، ويب، معاينة حيّة، وتحكّم كامل بسطح المكتب.

التطبيق ليس مخصصاً لجهاز أو مستخدم أو مزوّد واحد. يُنشر لأشخاص مختلفين، ويعمل على أي جهاز Windows 10/11 بمقاس شاشة وDPI ولغة ومسار عمل مختلف. كل ما يخص البيئة يُقرأ وقت التشغيل، ولا يُثبَّت في الكود. التحكم البصري يستهدف الشاشة الأساسية؛ الشاشات المتعددة تُدار بنقل النافذة إلى الشاشة الأساسية أو بأوامر النظام.

**المبدأ الحاكم:** النموذج هو صاحب القرار. التطبيق يوفّر ثلاثة أشياء فقط:

1. **جسر آمن** بين النموذج والأدوات (Preload + IPC).
2. **دليل تعريفي وصفي** يشرح البيئة والأدوات وما تُرجعه، بلا أوامر سلوكية.
3. **حاوية** تعرض ما يفعله النموذج وتتيح للمستخدم المراقبة والتدخل.

أي كود يوجّه النموذج أو يفرض عليه سلوكاً أو يحجب عنه أداة يخالف هذا المبدأ ويُرفض. تنبيهات الحلقة والحدود التشغيلية ردود فعل على خطأ متكرر، لا أوامر مسبقة، ولا تمنع النموذج من اختيار أداة أو تغيير خطته.

---

## 2. القواعد الثابتة

| القاعدة | المعنى |
|---|---|
| عام لكل جهاز | لا مسارات أو أسماء مستخدمين أو مقاسات شاشات أو مفاتيح أو بيانات جهاز مثبّتة في الكود أو الوثائق. تُقرأ من `env/fingerprint.ts` و`screen` وقت التشغيل. |
| لا تعليقات في `src/` | لا `//` ولا `/* */` ولا TODO. الأسماء الواضحة تغني عن الشرح. |
| لا كود أو ملف ميت | دالة غير مستدعاة، أو تصدير غير مستخدم، أو استيراد زائد، أو ملف غير مستورد، أو غلاف توافق قديم = يُحذف فوراً. |
| لا تكرار | لكل سلوك مصدر واحد. لا تُنسخ المنطق بين وحدتين. |
| السبب الجذري | لا ترقيع، ولا `try/catch` صامت يخفي الخطأ، ولا قيمة افتراضية تخفي عطلاً. |
| أقل كود | الحل الأقوى بأصغر حجم. لا طبقات تجريد ولا تبعيات جديدة بلا ضرورة. |
| الـ prompt وصفي | دليل النظام يصف البيئة والأدوات والنتائج، بلا «افعل كذا» أو أرقام جهاز مصلّبة. رسائل الأخطاء والتكرار التشغيلية تشرح الفشل والبدائل ولا تمنع التنفيذ. |
| لا حجب للأدوات | كل الأدوات متاحة في أوضاع `studio` و`agent`. الوضع يغيّر الدليل والواجهة، لا صلاحيات الأدوات. |
| بوابة واحدة | كل فحص الخطر والموافقة في `tools/permission.ts` فقط، وفي وضع `full` تُتخطى كلياً بلا أسئلة. |
| لا مهلة للموافقة | حوار الموافقة ينتظر المستخدم بلا حد، ويُرفض تلقائياً فقط عند إيقاف الجلسة. |
| الرفض نتيجة أداة | رفض المستخدم يعود للنموذج كنص نتيجة، فيبدّل خطته بنفسه ولا يُكسر تسلسل `tool_use` / `tool_result`. |
| كل تخصيص قابل للتحرير | له قيمة افتراضية موصوفة وزر «استعادة الافتراضي» إن كان نصاً حراً. |
| تصميم بمقياس واحد | الألوان والمسافات والأنصاف والحركات من متغيرات `styles.css` (`--sp-*`, `--text-*`, `--r-*`, `--dur-*`, `--ease-out`). القيم التعسفية مسموحة فقط لأبعاد تخطيطية دقيقة لا يقابلها رمز، ولا تُستخدم للألوان. |
| عربي أولاً | الواجهة الرئيسية عربية باتجاه RTL أصلي، ولكل نص مرئي نسخة إنجليزية عبر `L(ar, en)`. قوالب التشغيل الداخلية تُعرّف نصوصها في مكان واحد. |
| مسار ASCII | مسار المشروع يجب أن يكون ASCII خالصاً، وإلا قد لا يقلع Electron. |
| شرح كل ميزة جديدة | تُضاف للزر أو الميزة المرئية خطوة في جولة صفحتها، تشمل نصاً وتسجيل نورة باللغتين ومرجعاً لعنصر الواجهة. يقتصر النقر أثناء الشرح على التنقل وفتح القوائم. |

---

## 3. البنية

```
src/shared/              عقود مشتركة بين العمليتين
  types.ts                 Settings، SessionMode (studio/agent)، PermissionMode (5)، ChatItem، ComputerState …
  ipc.ts                   EVENT_CHANNELS وواجهة NtApi (منها sessions.setPermissionMode وdictation وmontage/game/site/appConfig)
  endpoint.ts              بناء عنوان كل مزوّد وترويسة مصادقته من نوع الواجهة
  models.ts modelMeta.ts   القدرات الافتراضية والإعدادات الجاهزة واستخراج القدرات من بيانات المزوّدين
  catalogs.ts              كتالوجات OpenCode Go وCodeCraft
  connectors.ts integrations.ts  كتالوج الـ36 موصّلاً وسجل المنصات وتصنيف أدواتها
  composerRefs.ts          سطر المهارات والموصلات المحددة في رسالة المستخدم (يُخفى من العرض ويحمّل مجموعات أدواتها)
  accountService.ts        ثوابت خدمة الحساب ونقطة Madar
  images.ts diff.ts        تحقق المرفقات وحساب الفروق
  trusted.ts               تمييز الصفحات المحلية (file/loopback/LAN) عن الويب العام
  ask.ts                   حمولة إجابات ask_user وصياغتها وقائمة الأسئلة، واقتراحات الخطوة التالية (suggest_next) وتحليلها
  editing.ts              منحنيات الحركة وقوالب الألوان وتحليل الترجمة وفحص الطبقات وخفض الصوت
  montage.ts  عقود القص والمسارات والصوت ونقاط الحركة
  appTargets.ts            أدلة اكتشاف المنصات ومعرّفات التطبيقات المشتركة
  gameScene.ts             عقد مشهد اللعبة: تحقق وتطبيع وتحليل نصي
  robotPoseMap.ts robotContact.ts  وضعيات الروبوت ونقطة تماسه البصرية

src/preload/index.ts     جسر contextBridge لصفحات التطبيق فقط (renderer/index.html وrenderer/hud.html أو عنوان محلي غير file)؛ صفحات المعاينة لا preload لها أصلاً

src/main/
  index.ts                 الإقلاع والنافذة ودورة الخروج
  ipc.ts                   معالجات IPC مع تحقق المرسِل وسقوف الحمولة
  bus.ts                   ناقل الأحداث وتجميع الدلتا
  config.ts                الافتراضيات والحدود
  logger.ts ports.ts       السجل الدوّار والمنافذ
  account.ts accountSync.ts  الحساب والمحفظة وتفعيل الترخيص ومزامنة المحادثات السحابية
  transcribe.ts            تفريغ الصوت للإملاء: أول مزوّد متوافق مع OpenAI لدى المستخدم مفتاحه (مزوّد النموذج الافتراضي أولاً)، وإلا خدمة `nt-transcribe` بحساب Pilot ورصيده؛ `dictation.available` يُفحص قبل فتح الميكروفون
  agent/
    loop.ts                الحلقة: نداء النموذج ← الأدوات ← النتائج
    toolExecutor.ts        تحقق ثم موافقة ثم تشغيل مع مهلة
    prompt.ts              دليل Studio وبناء قسم ENVIRONMENT
    agentPrompt.ts         دليل تحكم الكمبيوتر (ومهارة computer-control تُحقن تلقائياً في وضع agent)
    persona.ts             شخصية المشغّل وقواعد سلوكه، تُحقن في كل وضع وكل وكيل فرعي
    context.ts             تقدير التوكن والتقليص والتلخيص
    session.ts             الجلسات والحفظ والاستئناف والإيقاف الشجري
    loopGuard.ts           كشف التكرار والإخفاق المتكرر (تنبيه لا منع؛ النداءات الناجحة لا تُعدّ تكراراً)
    agentMemory.ts         ذاكرة الحالة والذاكرة الدائمة
    agentNotes.ts          تخزين الذاكرة الدائمة
    chatItems.ts           تحويل الرسائل إلى عناصر عرض
    skills.ts              قوالب المهارات وقراءتها وكتابتها
    modelRef.ts            اختيار مرجع النموذج الصالح
  tools/                   كل أداة: Tool[] بمخطط JSON صارم
    types.ts               Tool وToolContext وschema() والتحقق
    registry.ts            ALL_TOOLS وgetTool وtoSchemas
    permission.ts          تصنيف الخطر وبوابة الموافقة (المصدر الوحيد)
    files.ts shell.ts psScript.ts processes.ts shellAdvice.ts system.ts
    browser.ts web.ts computer.ts upload.ts verify.ts imageMeta.ts
    project.ts memory.ts skills.ts subagent.ts worktree.ts publish.ts planMode.ts workflow.ts
    toolGroups.ts          مجموعات الأدوات المؤجلة وأداة load_tools (الأساسية ومنها الوكلاء الفرعيون وsuggest_next تُرسل دائماً، والمتخصصة عند الحاجة)
    voice.ts               أدوات اختيار صوت التعليق وتسعيره وحفظ تسجيلات المشروع عبر MCP
    montage.ts game.ts site.ts app.ts  أدوات ورش الإنشاء الأربع (فيديو ولعبة وموقع وتطبيق)
    montageStream.ts       فك المقاطع تدريجياً وترحيل الإطارات إلى FFmpeg عبر الأنابيب
  game/                    استوديو الألعاب: glb.ts (قراءة وحزم وفحص GLB) وlibrary.ts (مكتبة CC0 من Poly Haven وKayKit مع سجل .agent/assets.json)
                           وkaykitCatalog.json (يولّده scripts/build-kaykit-catalog.mjs) وkit.ts (نسخ المحرك والقالب) وserver.ts (خادم 127.0.0.1 لتشغيل اللعبة)
  desktop/
    controller.ts          منسّق التحكم بسطح المكتب
    win32Worker.ts         عامل PowerShell/C# مستمر (درع المؤشر: انتظار سكون يد المستخدم وامتصاص حركته أثناء الاستعارة، وOCR عبر Windows.Media.Ocr)
    workerScript.ts        سكربت Win32/UIA المضمّن
    axSnapshot.ts          تسطيح شجرة UIA وحساب فرقها (full/delta/no_change)
    cuaKeys.ts             أوتار المفاتيح والنص الاصطناعي ومرجع التطبيق
    hudRules.ts hudConversation.ts  قواعد ظهور HUD ومحادثته (تخطيط ووضعيات وكلام)
    geometry.ts visualDiff.ts floatingHud.ts appLaunch.ts appAliases.ts
                           floatingHud يثبّت الروبوت القابل للسحب داخل نافذة التطبيق لكل الأعمال، وينقله إلى سطح المكتب مع إطار الحواف أثناء التحكم الفعلي
  providers/               OpenAI / Anthropic / Responses + SSE والمحاولات
  integrations/            تكاملات MCP: hub (اتصال ودورة حياة وخوادم مخصصة واستيراد) وmcp وtools وtoolIndex وauth وgenericAuth وgumroadServer
  store/providerAccess.ts  إتاحة المزوّدين حسب اشتراك الحساب
  store/                   SQLite (مع بديل JSON) والمزوّدون والإعدادات والذاكرة العامة
  workspace/projects.ts    المشاريع وGit ونقاط الاسترجاع وخريطة المشروع
  preview/index.ts         المعاينة الحيّة (WebContentsView بلا preload)
  preview/bounds.ts        احتواء الحدود ومنع القفزات
  preview/logins.ts        تثبيت جلسات الدخول
  publish/github.ts pages.ts  النشر على GitHub Pages واستبعاد الملفات الحساسة من الحزمة
  env/                     fingerprint.ts (بصمة الجهاز، مجلدات المستخدم الفعلية ولغات ويندوز، والتاريخ المحلي) وinstalledApps.ts للتطبيقات المثبتة
  util/index.ts            أدوات مشتركة: تنفيذ، مسارات، إلغاء، اقتطاع
  util/                    sensitive.ts وwebUrl.ts وexternalUrl.ts وopenExternal.ts: حساسية المسارات وسياسات الروابط

src/renderer/
  assets/computer-control-hero.png  صورة شفافة تجمع شعار Pilot والمسارات المتفرعة في شاشة التحكم بالكمبيوتر
  main.tsx index.html      دخول التطبيق الرئيسي
  hud.html hud.tsx         دخول نافذة HUD المنفصلة (HudOverlay)
  env.d.ts                 تعريف window.nt من NtApi
  App.tsx                  التركيب العام والتخطيط (AccountGate يغلّف المحتوى وبوابة الإقلاع)
  styles.css               نظام التصميم كاملاً
  lib/store.ts             Zustand: الحالة ومعالجة أحداث الوكيل (Tab وSettingsTab)
  lib/welcomeTour.ts       جولة البداية وجولات الصفحات ونصوص نورة بالعربية والإنجليزية
  lib/montageEncode.ts     ترميز H.264 عبر WebCodecs قبل تغليف الفيديو ومزج الصوت
  assets/voice-samples/     عينات مسجلة محليًا لكل صوت بحسب معرّفه
  assets/tour/             تسجيلات الجولة المحلية بحسب اللغة ومعرّف الخطوة ومنها montage.mp3 لاستيراد الوسائط وتحريرها
  lib/groups.ts            تجميع المحادثة في أدوار ومجموعات
  lib/toolMeta.tsx         اسم وأيقونة وتصنيف كل أداة
  lib/i18n.tsx lang.ts theme.tsx  اللغة والسمة
  lib/                     clipboard وcomposerSubmit وcomputerUi وhighlight وmd وmontageEngine (تركيب طبقات الوسائط وتحريكها ومزامنة الصوت) وoverlay وplan وplatforms وpopover وproviderIcons وredact وrobotPoses (عشرون ملف PNG شفافاً في assets/robot، لكل وضعية حركة في styles.css ونقطتا تماس الإصبع والقلم في robotContact) وrobotVoice (جمل الروبوت الصوتية من assets/voice بلغة الواجهة أثناء التحكم بالكمبيوتر فقط، بلا تداخل ولا تكرار متتالٍ لنفس التسجيل، وتُسكت أثناء الجولة) وskillDisplay وskillTone وuseDictation (الإملاء الصوتي: يقطع عند وقفة الكلام بحد أقصى 25 ثانية ولا يرسل مقطعاً بلا كلام، ويتوقف عند أول فشل مع حفظ ما فُرّغ وعرض السبب الحقيقي)
  components/
    AccountGate.tsx AccountChip.tsx  بوابة تسجيل الدخول وشريحة الحساب
    WelcomeTour.tsx        حركة الروبوت والتظليل وتشغيل الشرح داخل الواجهة
    Chat.tsx               هيكل المحادثة
    chat/items.tsx         عرض الرسائل والأدوات والأدوار
    chat/Composer.tsx      صندوق الكتابة والمرفقات والأوامر السريعة والإملاء
    chat/StartComposer.tsx صندوق شاشة البداية وبطاقات الورش الأربع
    chat/ComposerKit.tsx   المشترك بين الصندوقين: لوحة / و@ ورقائق المهارات والموصلات المتعددة وقائمة الإضافة والربط المباشر عبر المتصفح
    Stage.tsx              هيكل المعاينة والورشة والكود والطرفية والسجل
    stage/PreviewPane.tsx  المعاينة وأدواتها
    stage/WorkshopControls.tsx + lib/workshopDraft.ts  أدوات التراجع والإعادة وحفظ مسودات المونتاج والألعاب والتطبيقات
    stage/WorkbenchPane.tsx وMontagePane.tsx  ورش الإنشاء: GamePane وSitePane وAppPane وMontagePane
    stage/EditDesk.tsx       معاينات الحركات والتصاميم والمزج واستيراد الترجمة ومراجعة المشاهد
    stage/VoiceStudio.tsx    عينات التعليق المشتركة مع المحادثة وتسجيلات المشروع
    stage/WorkshopStart.tsx  شاشة بداية كل ورشة: أفكار جاهزة بنقرة وفكرتي الخاصة
    stage/CodePane.tsx     شجرة الملفات وعارض الكود
    stage/TerminalPane.tsx طرفية العمليات
    stage/LogPane.tsx Empty.tsx  سجل الأدوات والتنبيهات والحالة الفارغة
    overlays/Modal.tsx     حوار عام
    overlays/ProjectsDrawer.tsx  المشاريع
    overlays/SettingsModal.tsx + overlays/settings/  الإعدادات بخمسة تبويبات مفصولة (Providers وPrompts وSkills وSubscription وSystem)
    integrations/          IntegrationsHub وIntegrationRow وIntegrationApproval
    computer/AgentConsole.tsx    لوحة تحكم الكمبيوتر
    computer/HudOverlay.tsx      واجهة نافذة HUD المنفصلة
    computer/EdgeGlow.tsx        إطار توهّج حواف الشاشة وشريط الحالة أثناء التحكم (hud.html#edge)
    …                      TopBar، WorkspaceRail، CommandPalette،
                           ModelPicker، PermissionPicker، ProviderForm،
                           ConfirmDialog، DiffView، ThinkPill، PlanCard،
                           ProjectPicker، ExecutionFlow، settingsShared

billing/                 موقع الفوترة والاشتراك الثابت وصورة المشاركة assets/pilot-windows.png
scripts/build-pages.mjs  تجهيز نسخة Cloudflare Pages للمعاينة في مجلد مستقل داخل dist
supabase/migrations/20261218001102_anchored_yearly_credits.sql  مواعيد حصص الاشتراك السنوي حسب تاريخ الشراء
supabase/migrations/20261219120415_pilot_windows_version_1021.sql  رقم إصدار Windows لروابط التنزيل
supabase/functions/_shared/voices.ts  كتالوج الأصوات وحساب تكلفة الوحدات
supabase/functions/nt-voice/index.ts  موصل Pilot Voice عبر MCP والتسوية من استهلاك المزوّد
supabase/functions/nt-transcribe/index.ts  إملاء Pilot عبر ElevenLabs Scribe: يقيس مدة Opus من الإطارات قبل الطلب، ويحجز حداً أعلى، ويسوّي بالمدة المفوترة × هامش Pilot Voice، بمعرّف مقطع يمنع الخصم المزدوج وحد يومي وتعرفة موثّقة (_shared/transcribe.ts)
supabase/migrations/20261219165834_pilot_transcribe.sql  جدول transcribe_jobs ودوال الحجز والتسوية والإفراج والانتهاء
supabase/tests/transcribe.test.ts  اختبار دفتر الإملاء على PGlite: الخصم والحد الأدنى والإفراج والرصيد والتكرار والحد اليومي
supabase/migrations/20261218212000_pilot_voice.sql  حجوزات الصوت والتسجيلات المحمية
tests/core/welcomeTour.test.mjs  تحقق من تسجيلات الجولة وعناصرها باللغتين
tests/voice.test.mjs      اختبار الخيارات والتسعير وحفظ الأداء
supabase/                خلفية الحساب والفوترة: migrations/ ودوال Edge العشر (منها nt-chat وnt-voice وnt-image وnt-photos وnt-search للبحث عبر Exa) و_shared
tests/                   register-hooks.mjs وhelpers/ (منها electronHooks.mjs: بديل electron للاختبارات) + حزمة الاختبار الكاملة (مونتاج ولعبة وموقع وتطبيق وفحوص حيّة)
  core/                  الحزمة السريعة: البوابة والأمان والجلسات والمزوّدون والحماية البصرية (بلا نوافذ ولا شبكة)
resources/game-kit/      قالب Canvas 2D (classic/index.html وclassic/src/main.js)، وقالب المغامرة (template/ وtemplate.json)، وقالب الاستكشاف الواقعي (realistic/src/main.js وrealistic.json)، ومحرك ومكوّنات مشتركة في engine/؛ يُشحن عبر extraResources
scripts/                 verify-agent-fixes.mjs وcheck-billing-parse.mjs وpreview-server.mjs وmake-ico.mjs وbuild-kaykit-catalog.mjs
```

هذه الشجرة وصفية لحظة كتابتها — تحقق منها بـ glob قبل أي تعديل معماري، وحدّثها مع كل ملف جديد.

---

## 4. دورة التشغيل

1. `session.ts` يحمّل الجلسة من قاعدة البيانات أو ينشئها.
2. `loop.ts` يبني رسالة النظام من `prompt.ts` (دليل + ENVIRONMENT + المشروع + الخطة + الذاكرة).
3. `providers/llm.ts` يرسل الطلب ويستقبل SSE، ويحوّله إلى `text` و`thinking` و`tool_use`.
4. `toolExecutor.ts` يتحقق من المخطط ثم يستشير `permission.ts` ثم يشغّل الأداة بمهلة.
5. النتائج تعود كـ `tool_result` وتُحفظ، ثم تتكرر الحلقة حتى رد نهائي أو حدّ تشغيل.
6. `bus.ts` يجمّع دلتا النص والتفكير كل 40ms قبل بثّها للواجهة، ويحفظ الترتيب.

---

## 5. الأوامر

```powershell
npm install          # تثبيت الاعتماديات
npm run dev          # تشغيل التطوير
npm run typecheck    # فحص الأنواع للعمليتين
npm test             # الحزمة السريعة (tests/core) — بلا نوافذ ولا شبكة
npm run test:all     # كل الاختبارات بما فيها الفحوص الحيّة وورش الإنشاء
npm run verify:agent-fixes  # حزمة تحقق مختارة
npm run build        # بناء electron-vite
npm run dist         # مثبّت .exe في release/
npm run release      # بناء المثبّت ونشره على GitHub والتحقق من رابط التحميل
```

بعد أي تعديل: `typecheck` ثم `test` ثم `build`. الاختبار تأكيد أخير، لا بديل عن قراءة الكود وتتبّع مسار التنفيذ.


### نشر إصدار جديد

1. ارفع `version` في `package.json` (مثلاً 1.0.8 → 1.0.9) عبر `npm version <x.y.z> --no-git-tag-version`.
2. حدّث أرقام الإصدار الثابتة في `billing/` (روابط `releases/download/v…` و`softwareVersion` ومعاملات `?v=`) ليطابق الموقع المنشور الإصدار دون JavaScript.
3. `npm run typecheck` ثم `npm test` ثم `npm run release`: يبني المثبّت، ويرفع `Pilot-Setup-<v>.exe` و`.blockmap` و`latest.yml` إلى إصدار `v<v>` في مستودع `publish.owner/repo` (بإعادة محاولة وحذف أي رفع ناقص)، ويتحقق أن رابط التحميل يعمل، ثم يكتب هجرة `pilot_windows_version` الجديدة.
4. طبّق الهجرة الجديدة على Supabase. هذه الخطوة هي ما يحوّل زر التحميل في الموقع الحي إلى الإصدار الجديد: `refreshInstaller` في `billing/config.js` يقرأ `pilot_windows_version` ويستبدل الروابط عند كل فتح للصفحة.
5. التطبيقات المثبّتة تكتشف التحديث من `latest.yml` (electron-updater) عند التركيز على النافذة أو كل 15 دقيقة، وتنزّله وتعرضه في الشريط العلوي.
6. commit وpush، ونشر موقع الفوترة على Cloudflare Pages (`npm run build:pages`) عند تغيّر ملفاته.

لا تُطبَّق هجرة رقم الإصدار قبل نجاح الرفع، وإلا يشير زر التحميل إلى ملف غير موجود.
---

## 6. كيف تُضاف أشياء

### أداة جديدة

1. ملف في `src/main/tools/` يُصدّر `const myTools: Tool[]`.
2. اسم فريد، و`description` بالإنجليزية يصف ما تفعله وما تُرجعه، و`schema()` بخاصية `additionalProperties: false`، و`run(input, ctx)`.
3. `parallel: true` للقراءات فقط.
4. سجّلها في `ALL_TOOLS` داخل `tools/registry.ts`.
5. أضف صفها في `renderer/lib/toolMeta.tsx` (اسم عربي وإنجليزي وأيقونة وتصنيف).
6. صنّفها في `tools/permission.ts` دائماً (مجموعة قراءة أو تعديل أو خطر افتراضي مقصود) — التصنيف الصامت يغيّر نتائج الأوضاع الخمسة.
7. اختبار في `tests/` يستدعي الأداة فعلياً.

### إعداد جديد

1. حقل في `Settings` داخل `shared/types.ts` وقيمة افتراضية في `main/config.ts`.
2. إن أثّر على النموذج: أضفه إلى قسم ENVIRONMENT في `agent/prompt.ts`.
3. حقل في التبويب المناسب ضمن `components/overlays/settings/` (التبويبات الخمسة ملفات مفصولة).
4. زر «استعادة الافتراضي» إن كان نصاً حراً.

### قناة IPC جديدة

1. أضف الاسم إلى `EVENT_CHANNELS` في `shared/ipc.ts` إن كانت حدثاً من العملية إلى الواجهة.
2. أضف الواجهة في `NtApi` و`preload/index.ts`، ثم المعالج في `main/ipc.ts`.
3. عند فكّ الاشتراك في الواجهة استدعِ دالة الإلغاء التي يعيدها `nt.on`.

### مهارة افتراضية

تُعرّف في `main/agent/skills.ts` ضمن `DEFAULT_SKILL_FILES` بصيغة `# عنوان` ثم `> وصف` ثم المحتوى، وتُزرع في مجلد المهارات عند أول تشغيل.

---

## 7. الصلاحيات

- خمسة أوضاع بنمط العينة حرفياً، والقرار كله في `gateTool` بفروع `checkPlanMode`/`checkEditMode`/`checkBuildMode` نفسها: `plan` يسمح بالقراءة فقط، ويسأل عن عمليات المنصات غير المدمّرة، ويرفض الباقي بنص رفض يشرح وضع الخطة؛ `ask` (الافتراضي، build) يسمح بالقراءة والأوامر الآمنة للقراءة المكتشفة ديناميكياً وحالات الجلسة منخفضة الخطر، ويسأل قبل كل تغيير ملف أو أمر آخر وبكل خطورة عالية أو حرجة؛ `edit` يسمح بتعديلات ملفات مساحة العمل تلقائياً (ما عدا الحسّاس الحرِج فيسأل) والباقي كـ`ask`؛ `guarded` (Autonomous) يتجاوز الأسئلة كلها إلا الأوامر الخطرة الموسومة من تحليل خطر الأمر نفسه، فيسأل عنها مرة لكل تنفيذ؛ `full` (yolo/Full access) يتجاوز الأسئلة كلياً بلا أي سؤال (عدا رفض `exit_plan_mode` خارج وضع الخطة، وهو رفض نصي لا سؤال)، ويُعرض تحذير مرة واحدة عند أول تفعيل.
- `autoApproveHighRisk`: بسقوط فرع الخطر العالي في `build` فقط؛ لا يتجاوز فرع `needsApproval`/الأثر الجانبي بعده — كما في العينة.
- التصنيف كله في `assess` و`capabilityOf` داخل `tools/permission.ts` (تحليل الخطر الديناميكي لكل أداة وأمر هو ما يقابل capability metadata في العينة). لا حارس مسار أو أمر أو نوع ملف في أي أداة أخرى.
- تجاوز لكل جلسة: `sessions.setPermissionMode` يكتب `permissionModeOverride` الجلسة (`null` تعني العام) ويحفظه معها ويبث حدث `permission_mode`؛ تغيير العام من الإعدادات يمسح التجاوزات الحية. الحلقة تقرأ الوضع الفعلي من التجاوز ثم العام، والبوابة واحدة في الحالتين.
- التطبيق يعمل بصلاحيات المستخدم (`asInvoker`) ولا يطلب رفعاً عند الإقلاع.

---

## 8. البيانات

| ما | أين |
|---|---|
| قاعدة البيانات (جلسات، مزوّدون، ذاكرة) | `%APPDATA%\NT Studio\nt-studio.db` أو `.json` كبديل |
| المهارات | `%APPDATA%\NT Studio\skills` |
| السجلات | `%APPDATA%\NT Studio\logs` |
| المشاريع | مجلد مساحة العمل المختار، افتراضياً `~/nt` |

المفاتيح مشفّرة عبر `safeStorage`، وتُحجب من السجلات. لا تُكتب بيانات جهاز أو مفاتيح في المستودع.

كل مشروع يحتفظ داخل `.agent/` بـ `PROJECT.md` و`TODO.md` و`memory.json` و`log.jsonl`، مع Git ونقاط استرجاع.

---

## 9. قرارات معمارية ثابتة

| القرار | السبب |
|---|---|
| `contextIsolation` و`sandbox` مع `nodeIntegration: false` | الواجهة لا تصل إلى Node إلا عبر الجسر. |
| صفحات المعاينة بلا جسر `nt` | عرض المعاينة `WebContentsView` بلا `preload` إطلاقاً، والجسر يُعرض لصفحات التطبيق فقط — أي صفحة مُعاينة لا تصل إلى IPC التطبيق. |
| كتابات الورش صريحة النتيجة | `montage:writeTimeline/writeFrames` و`game:writeScene` تعيد `{ok, …}` صادقاً، والإطارات المرفوضة تُحسب في `skipped` بدل نجاح صامت. |
| `force-ui-direction=ltr` عند الإقلاع | على ويندوز العربي تنعكس إحداثيات النوافذ الابنة فتنقلب المعاينة. |
| إطار مرسوم (`frame: false`) | هوية بصرية واحدة بلا أزرار ويندوز. |
| تجميع الدلتا كل 40ms | بثّ الرموز مفرداً يُغرق الواجهة، والتجميع يحفظ الترتيب. |
| `opencodeSessionKey` من المزوّد والمشروع | مفتاح ثابت يحافظ على تخزين الـ prompt المؤقت. |
| SQLite مع بديل JSON | إن فشل بناء `better-sqlite3` لا يتعطّل التطبيق. |
| `child_process` فقط على Windows | لا حاجة لـ`node-pty`؛ أقل تبعيات أصلية وأبسط بناء. |
| خمسة أوضاع صلاحيات | بنمط العينة من الخطة إلى الوصول الكامل غير المسؤول؛ الافتراضي متوازن والكامل لمن يريد حرية النموذج كاملة. |
| الرفض يُعاد نص نتيجة | النموذج يبدّل خطته دون كسر تسلسل الأدوات. |
| الذيل الثابت (`# USER BRIEFING` أخيراً) | بقاء بادئة الـ prompt ثابتة يحافظ على التخزين المؤقت. |
| مجموعات أدوات مؤجلة (`toolGroups.ts`) | مخطط كل الأدوات كان ~24K توكن في كل طلب؛ الأساسية تُرسل دائماً والمتخصصة تنضم بالمهارة أو الاستخدام أو `load_tools`، ووصف `load_tools` نفسه يشرح كل مجموعة، وأي أداة تبقى قابلة للتشغيل باسمها (لا حجب). |
| البيئة الحقيقية في الدليل | الصدفة التي تنفّذ `run_command` فعلاً (`shellFacts` في `psScript.ts`)، ومجلدات المستخدم ولغات ويندوز وحدود الجولة وعدد الشاشات تُقرأ وقت التشغيل وتُعرض في الوضعين وللوكلاء الفرعيين؛ مسارات النظام من `windowsSystemPaths` لا من `C:\` مثبّت. |
| إنهاء المهمة باقتراحات (`suggest_next`) | التحقق متناسب مع الطلب، والمتبقي الاختياري يُعرض أزراراً تحت الرد الأخير وتنتهي الجولة فوراً، والنقرة ترسل نص الاقتراح رسالةً من المستخدم. |
| المعاينة جاهزة عند DOMContentLoaded | خط أو صورة أو ملف CDN بطيء لا يُفشل `preview_open`؛ النتيجة تذكر أن حدث load لم يكتمل. |
| `batch` في سطح المكتب يلتقط لقطة نهائية | كل خطوة بلقطة تضاعف الزمن بلا فائدة للنموذج. |

---

## 10. تعريف «تم»

- [ ] `npm run typecheck` بلا أخطاء.
- [ ] `npm test` كلها خضراء، و`npm run test:all` قبل التسليم.
- [ ] `npm run build` ينجح.
- [ ] لا تعليق في `src/`، ولا ملف أو كود أو استيراد أو تصدير ميت.
- [ ] لا بيانات جهاز أو مستخدم أو مفاتيح في الكود أو الوثائق.
- [ ] `toolMeta.tsx` يصف كل أداة، و`permission.ts` يصنّف خطرها.
- [ ] كل تخصيص جديد ظاهر في الواجهة مع زر استعادة عند الحاجة.
- [ ] الـ prompt وصفي فقط، ولا حجب لأي أداة.
- [ ] الواجهة تستخدم متغيرات التصميم، والنصوص الرئيسية ثنائية اللغة.
