# حزمة تسليم: إضافة المونتاج الاحترافي — NT Studio / Pilot

لقطة مصدر بتاريخ 2026-12-11 من مستودع NT Studio. المشروع Electron + React + TypeScript.
هذه الحزمة تحتوي كل ملفات إضافة المونتاج وما يتصل بها مباشرة (المحرك، الأدوات، الواجهة، خط التصدير، المخزون ثلاثي الأبعاد، الاختبارات، والمستندات المستخرجة).

## البنية المعمارية باختصار

- **عقد البيانات**: `core/src/shared/montage.ts` — نوع `MontageTimeline` (مشاهد text|clip|image|color|draw|character|model3d، صوت، إعدادات التصدير) مع تحقق كامل وتطبيع واحد. يُحفظ في `.agent/montage.json` داخل مشروع المستخدم.
- **المحرك**: `core/src/renderer/lib/montageEngine.ts` — رسم الإطار (Canvas2D) كدالة حتمية من الزمن: نفس `t` = نفس الإطار (مطلوب للتصدير إطاراً بإطار). مشاهد `draw` تُنفَّذ في Web Worker معزول بمهلة وسقف طول ومنع رموز خطرة.
- **الثلاثي الأبعاد**: `core/src/renderer/lib/montage3d.ts` — عارض Three.js فوق Canvas2D لمشاهد `model3d` (شخصية كرتونية مولّدة، أو مجسّم من المخزون بمعرّفه، أو ملف .glb من المشروع) بكاميرا حتمية وملاءمة تلقائية للإطار.
- **الواجهة**: `core/src/renderer/components/stage/MontagePane.tsx` — لوحة المونتاج (معاينة حية، مسار الزمن، مفتّش المشاهد، الصوت والتصدير) و`MontageExportHost` الذي يستقبل مهام التصدير من العملية الرئيسية ويرسم الإطارات.
- **الأدوات (النموذج)**: `core/src/main/tools/montage.ts` — `montage_probe` و`montage_frame` و`montage_timeline` و`montage_loudness` و`montage_normalize`، إضافة إلى تجميع الإطارات بـ FFmpeg المدمج (H.264/H.265/VP8/VP9) وتطبيع الجهارة إلى ‎-14 LUFS‎.
- **خط التصدير**: زر التصدير في اللوحة → `prepareTimelineExport` (تحقق مسبق صارم) → حدث `montage:exportJob` → رسم الإطارات في الواجهة → `writeFrames` → `finishExport` (تجميع + دمج الصوت + قياس + تطبيع).
- **المخزون**: `stock/` — 710 مجسّماً CC0 مع فهرس وصف/وسوم لكل مجسّم، بحث `game_assets action=search`، معاينة بصرية `action=preview` (PNG يُرسم في الواجهة عبر `GameStockPreviewHost`)، واستيراد `action=import`.

## خريطة الملفات

| المجلد | المحتوى |
|---|---|
| `core/` | ملفات المونتاج الكاملة بمساراتها الأصلية |
| `integration/` | الملفات المشتركة التي يجب دمج التعديلات فيها: `ipc.ts` (العقد والمعالجات)، `preload/index.ts` (الجسر)، `App.tsx` (تركيب Hosts)، `styles.css` (كل الأنماط) |
| `stock/` | نظام المجسمات: الكتالوج والبحث والمعاينة، المانيفست (710 مجسّم)، وسكربتات جلب المجسمات وبناء الفهرس |
| `tests/` | اختبارات node:test الحقيقية (المحرك، الإطارات، العزل، المخزون) |
| `docs/` | المهارة الكاملة للنموذج، مقتطف الأنماط، ذكر المونتاج في دليل النظام، الاعتماديات |

## الاعتماديات المطلوبة

`three` (والأنواع `@types/three`) للعرض الثلاثي، `@ffmpeg-installer/ffmpeg` و`@ffprobe-installer/ffprobe` للوسائط، Electron وReact وVite. التفاصيل بإصداراتها في `docs/dependencies.json` و`package.json`.

## تشغيل الاختبارات

```powershell
npm test
# أو ملف محدد:
node --import ./tests/register-hooks.mjs --test tests/montage.test.mjs
```

## ملاحظة الأصول (مهمة)

ملفات المجسمات الثنائية (.glb) غير مضمّنة في هذه الحزمة (‏~171MB، 710 ملفاً). المضمّن هو `manifest.json` الكامل (الأوصاف والوسوم والحركات) والسكربتات:
```powershell
node stock/scripts/download-game-stock.mjs      # حزم Gobkit المجانية
node stock/scripts/download-polypizza-stock.mjs # حزم Poly Pizza (Quaternius/Kenney)
node stock/scripts/build-stock-index.mjs         # وصف ووسوم البحث لكل مجسّم
```
عند التغليف تُنسخ إلى موارد التطبيق عبر `electron-builder.yml` (`assets/game-stock` → `game-stock`).

## ملاحظات تكامل

- كل أدوات المونتاج متاحة للنموذج في وضعي studio وagent؛ التصنيف الأمني في `src/main/tools/permission.ts` (خارج الحزمة — ملف مشترك أكبر).
- بروتوكول الأصول `nt-asset://` يُسجَّل في العملية الرئيسية من `main/tools/montage.ts`؛ صفحات المعاينة لا تحصل على الجسر.
- مشهد `draw` كود JS قابل للتنفيذ: لا تقبل أي كود من مصدر غير موثوق بلا عزل (الموجود في المحرك)، وراجع قائمة الرموز الممنوعة قبل أي توسيع.
- `styles-montage.css` مقتطف للقراءة السريعة؛ دمِج من `integration/src/renderer/styles.css` الكامل.

## English summary

Montage add-on handoff: shared timeline contract and validation, deterministic Canvas2D engine with an isolated worker for code-drawn scenes, a Three.js 3D model renderer, the React pane and export host, main-process montage tools plus the FFmpeg frame-assembly/loudness pipeline, IPC contracts, a 710-model CC0 3D stock with description/tag search and visual preview, and the real node:test suites. Binary .glb assets are not bundled; the scripts and full manifest are.
