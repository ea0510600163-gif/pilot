import type { SettingsTab, Tab, WorkbenchMode } from './store'

type TourMenu = 'add' | 'model' | 'permission'

interface TourStep {
  id: string
  target: string
  title: readonly [string, string]
  narration: readonly [string, string]
  menu?: TourMenu
  view?: 'main' | 'skills' | 'connectors'
  press?: string
}

export const WELCOME_TOUR: readonly TourStep[] = [
  {
    id: 'welcome', target: 'welcome-hero',
    title: ['أهلًا، أنا بايلوت', 'Hi, I’m Pilot'],
    narration: ['هلا، أنا بايلوت. خلّني أتمشّى معك في مساحة العمل وأوريك وين تبدأ. تابعني، وتقدر توقفني أو تعيد أي خطوة في أي وقت.', 'Hi, I’m Pilot. Come with me around the workspace and I’ll show you where to start. You can pause me or replay any step along the way.']
  },
  {
    id: 'composer', target: 'prompt',
    title: ['ابدأ بفكرتك', 'Start with your idea'],
    narration: ['هنا اكتب المهمة بطريقتك. قل لي وش تبي أطلع لك وأي تفاصيل تهمّك. زر السهم يرسل الطلب، والمايك يحوّل كلامك إلى نص تقدر تراجعه قبل الإرسال.', 'Describe the task here in your own words. Tell me what you want to create and which details matter. The arrow sends your request. The microphone turns your speech into text you can review before sending.']
  },
  {
    id: 'mic', target: 'mic',
    title: ['الإملاء الصوتي', 'Voice dictation'],
    narration: ['اضغط المايك وقل طلبك. لما توقف التسجيل، يظهر الكلام مكتوب في صندوق الرسالة. تقدر تعدّله وتراجعه قبل ما ترسله.', 'Press the microphone and say your request. When you stop recording, the transcript appears in the message box. You can review and edit it before sending.']
  },
  {
    id: 'send', target: 'send',
    title: ['إرسال الطلب', 'Send a request'],
    narration: ['اضغط السهم بعد ما تجهز رسالتك. يبدأ بايلوت المهمة، وتتابع الرد والأدوات اللي يستخدمها داخل المحادثة.', 'Press the arrow when your message is ready. Pilot starts the task, and you can follow the reply and tool activity in the conversation.']
  },
  {
    id: 'add', target: 'add', menu: 'add', press: 'add',
    title: ['قائمة الإضافات', 'The add menu'],
    narration: ['خلّني أفتح لك زر الزائد. من هالقائمة تضيف مرفقات أو تختار مهارة أو موصل للمهمة. في مساحة الاستوديو تلقى فيها أيضًا الهدف ووضع الخطة.', 'Let me open the plus menu. This is where you add attachments or choose a skill or connector for the task. In Studio, you can also find Goal and Plan here.']
  },
  {
    id: 'attachments', target: 'attachments', menu: 'add', view: 'main',
    title: ['الصورة والملف والمجلد', 'Image, file, and folder'],
    narration: ['إضافة صورة ترفق لقطة أو مرجع بصري. وتقدر تلصقها مباشرة من الحافظة. إضافة ملف تختار بها ملفات محددة، وإضافة مجلد تحدد بها مجلد المهمة. بمرّ على الخيارات من هنا بدون ما أفتح نافذة الاختيار.', 'Add image attaches a screenshot or visual reference. You can also paste it from the clipboard. Add file picks specific files, and Add folder selects the task’s folder. I’ll point out the choices and leave the file picker closed.']
  },
  {
    id: 'goal', target: 'goal', menu: 'add', view: 'main',
    title: ['هدف المهمة', 'Task goal'],
    narration: ['زر هدف يفتح محرّر الهدف. اكتب فيه النتيجة اللي تبي توصل لها، مثل شروط اكتمال العمل أو الأشياء المطلوب تسليمها.', 'Goal opens the goal editor. Describe the outcome you want, such as what must be true for the task to be complete or what you expect to receive.']
  },
  {
    id: 'plan', target: 'plan', menu: 'add', view: 'main',
    title: ['وضع الخطة من قائمة الإضافات', 'Plan from the add menu'],
    narration: ['زر خطة يفعّل وضع الخطة. استخدمه لما تبي أفحص المشروع وأعرض عليك خطوات العمل قبل ما يبدأ التنفيذ.', 'The Plan button enables Plan mode. Use it when you want me to inspect the project and outline the work before execution begins.']
  },
  {
    id: 'skills', target: 'skills', menu: 'add', view: 'main', press: 'skills',
    title: ['المهارات', 'Skills'],
    narration: ['أفتح لك المهارات. المهارة تضيف تعليمات خاصة بالمهمة، مثل طريقة الشغل على لعبة أو فيديو. تقدر تبحث وتختار أكثر من مهارة. وكتابة الشرطة المائلة في صندوق الرسالة تفتح اقتراحاتها.', 'Let me open Skills. A skill adds task-specific instructions, such as how to work on a game or video. You can search and choose more than one. Type a slash in the message box to bring up skill suggestions.']
  },
  {
    id: 'connectors', target: 'connectors', menu: 'add', view: 'main', press: 'connectors',
    title: ['الموصلات', 'Connectors'],
    narration: ['الموصل يربط خدمة خارجية، مثل جيت هَب، بمساحة عملك. الخدمات المتصلة تقدر تشير لها في طلبك بعلامة آت. ولربط حساب جديد، تختار الخدمة وتكمل تسجيل الدخول في المتصفح.', 'A connector links an external service, such as GitHub, to your workspace. Type the at sign to reference a connected service in a request. To link a new account, pick a service and finish signing in through your browser.']
  },
  {
    id: 'models', target: 'model', menu: 'model', press: 'model',
    title: ['اختيار النموذج', 'Choosing a model'],
    narration: ['هنا تفتح قائمة النماذج المتاحة لك. النموذج هو اللي يفهم الطلب ويختار خطوات العمل. العلامة تبيّن اختيارك الحالي، وبعض النماذج تتطلب اشتراكًا.', 'Here you can see the models available to you. The model understands your request and decides how to work on it. The check mark shows your current choice. Some models require a subscription.']
  },
  {
    id: 'permissions', target: 'permission', menu: 'permission', press: 'permission',
    title: ['صلاحيات الأدوات', 'Tool permissions'],
    narration: ['من هنا تحدد متى أطلب موافقتك. وضع الخطة للفحص والتخطيط. السؤال قبل التغيير يطلب الموافقة على التغييرات والأوامر. قبول التعديلات يسمح بتعديل ملفات المشروع، والوضع المستقل يسأل عن الأوامر الخطرة. الوصول الكامل يتجاوز طلبات الموافقة.', 'This menu controls when I ask for approval. Plan mode is for inspection and planning. Ask before changes prompts for changes and commands. Accept edits allows project file edits, and Autonomous asks about dangerous commands. Full access skips approval prompts.']
  },
  {
    id: 'project-picker', target: 'project-picker',
    title: ['اختيار مشروع للمحادثة', 'Choose a project for the chat'],
    narration: ['هذا الزر يبيّن أي مشروع مفتوح للمحادثة. افتحه لاختيار مشروع، أو إضافة مجلد كمشروع، أو بدء محادثة بدون مشروع.', 'This button shows which project is open for the conversation. Open it to choose a project, add a folder as a project, or start a conversation without a project.']
  },
  {
    id: 'workshops', target: 'workshops',
    title: ['ورش الإنشاء', 'Creation workshops'],
    narration: ['إذا تبي تبدأ من ورشة جاهزة، هذي بطاقات لعبة ثلاثية الأبعاد، وموقع تفاعلي، وتطبيق، ومونتاج فيديو. كل ورشة تعرض أفكارًا تبدأ منها، وفيها خيار تدخل فكرتك الخاصة.', 'To start in a workshop, use these cards for a 3D game, an interactive site, an app, or a video edit. Each workshop offers ideas to start from and a way to describe your own.']
  },
  {
    id: 'montage', target: 'montage-card',
    title: ['مونتاج ملفاتك', 'Edit your footage'],
    narration: ["من هنا افتح المونتاج، واستورد مقاطعك وصورك والصوت. اكتب لي وش تبي أقص وأحرّك. تقدر تعدّل الطبقات والسرعة والصوت، وتعاين النتيجة قبل التصدير.","Open the video editor here and import your footage, images and audio. Tell me what to cut and animate. You can adjust layers, speed and sound, then preview the edit before exporting."]
  },
  {
    id: 'desk', target:'montage-card',
    title:['الحركة والتصميم والمزج','Motion, design and mixing'],
    narration:["في المونتاج، اختر طبقة وافتح الحركة أو التصميم. مرّر على البطاقات لمعاينة الحركة، وجرّب الألوان والأقنعة. من المزج، خفّض الموسيقى أثناء التعليق. تقدر تستورد الترجمة، وتراجع الفراغات قبل التصدير.","Select a layer, then open Motion or Design. Hover over a preset to preview it. Try a color grade or a mask. In Mix, lower music during narration. You can import subtitles and review gaps before export."]
  },
  {
    id: 'voice', target: 'montage-card',
    title: ['اختر صوت التعليق', 'Choose a narrator'],
    narration: ["ودّك تضيف تعليق صوتي؟ من بايلوت فويس، اختر اللغة واسمع العينات مجانًا. اختر الصوت، واكتب النص، وراجع التكلفة قبل التسجيل. تقدر تستخدم التسجيل المحفوظ مرة ثانية.","Want a voiceover? Open Pilot Voice, choose a language, and listen to the free samples. Pick a voice, enter your script, and check the estimate before recording. You can reuse saved takes."]
  },
  {
    id: 'studio', target: 'mode-studio',
    title: ['وضع الاستوديو', 'Studio mode'],
    narration: ['زر الكود يفتح وضع الاستوديو. استخدمه لبناء مشروع أو تطويره، ومتابعة الملفات والمعاينة من مساحة العمل.', 'The code button opens Studio mode. Use it to build or develop a project and follow its files and preview in the workspace.']
  },
  {
    id: 'agent', target: 'mode-agent',
    title: ['التحكم بالكمبيوتر', 'Computer control'],
    narration: ['زر الروبوت ينقلك إلى وضع التحكم بالكمبيوتر. اكتب المهمة فيه إذا احتجتني أشتغل داخل تطبيقات ويندوز وأتعامل مع الشاشة.', 'The robot button takes you to Computer Control mode. Describe your task there when you need me to work inside Windows applications and interact with the screen.']
  },
  {
    id: 'split', target: 'layout-split',
    title: ['المساحة المتكاملة', 'Split view'],
    narration: ['هذا الزر يعرض المحادثة ومساحة العمل جنب بعض إذا كان عرض النافذة يسمح. كذا تتابع كلامي والمعاينة أو الكود في نفس الوقت.', 'This button shows chat and the workspace side by side when the window is wide enough. You can follow my messages and the preview or code at the same time.']
  },
  {
    id: 'chat', target: 'layout-chat',
    title: ['تركيز المحادثة', 'Chat focus'],
    narration: ['أيقونة المحادثة توسّع مساحة الرسائل وتخفي لوحة العمل. ارجع لها لما يكون تركيزك على كتابة الطلب ومتابعة الرد.', 'The speech bubble gives messages the main area and hides the workspace panel. Use it to focus on writing a request or reading the reply.']
  },
  {
    id: 'stage', target: 'layout-stage',
    title: ['تركيز مساحة العمل', 'Workspace focus'],
    narration: ['هذا الزر يوسّع مساحة العمل ويخفي المحادثة. منها تنتقل بين المعاينة والورشة والكود والطرفية وسجل الوكيل.', 'This button expands the workspace and hides the conversation. Use it to switch between Preview, Workbench, Code, Terminal, and the agent log.']
  },
  {
    id: 'sidebar', target: 'sidebar',
    title: ['طي الشريط الجانبي', 'Collapse the sidebar'],
    narration: ['هذا السهم يطوي الشريط الجانبي ويوسّع المساحة. زر إظهار الشريط في رأس المحادثة يرجّعه لك.', 'This arrow collapses the sidebar and gives you more room. The Show Sidebar button in the chat header brings it back.']
  },
  {
    id: 'new-task', target: 'new-task',
    title: ['مهمة جديدة', 'New task'],
    narration: ['اضغط مهمة جديدة لما تبي تبدأ طلب مستقل بمحادثة جديدة. تقدر ترجع للمحادثات السابقة من القائمة هنا.', 'Choose New Task to start a separate conversation. You can return to earlier conversations from the list here.']
  },
  {
    id: 'projects', target: 'projects',
    title: ['المشاريع', 'Projects'],
    narration: ['من المشاريع تختار مساحة العمل اللي تخص المهمة. تقدر تفتح مجلد موجود أو تنشئ مشروع جديد، وتوصل إلى نقاط الاسترجاع للمشروع.', 'Projects lets you pick a workspace for your task. Open an existing folder or create a project, and access the project’s restore points.']
  },
  {
    id: 'skill-library', target: 'skill-library',
    title: ['مكتبة المهارات', 'Skill library'],
    narration: ['هذا الاختصار يفتح مكتبة المهارات في الإعدادات. من هناك تتصفح المهارات وتضيف أو تستورد مهارة، وبعدها تختار المناسبة للمهمة من قائمة الزائد.', 'This shortcut opens the skill library in Settings. Browse, add, or import skills there, then choose the ones for your task from the plus menu.']
  },
  {
    id: 'integrations', target: 'integrations',
    title: ['التكاملات', 'Integrations'],
    narration: ['من التكاملات تدير الخدمات المتصلة. تقدر تشوف حالة الربط، تربط خدمة، أو تفصلها من نفس الصفحة.', 'Integrations is where you manage connected services. Check their connection status, connect a service, or disconnect it from the same page.']
  },
  {
    id: 'task-search', target: 'task-search',
    title: ['البحث في المهام', 'Search tasks'],
    narration: ['اكتب كلمة من عنوان مهمة أو من المحادثة في هذا الحقل. اختر نتيجة البحث عشان ترجع للمحادثة المرتبطة بها.', 'Type a word from a task title or conversation in this field. Choose a result to return to its conversation.']
  },
  {
    id: 'account', target: 'account',
    title: ['الحساب والرصيد', 'Account and credits'],
    narration: ['هنا تشوف رصيد حسابك. الضغط على الحساب يعرض بريدك وباقتك، ومن نفس القائمة تفتح تفاصيل الباقات والرصيد أو تسجّل خروجك.', 'Your balance appears here. Open the account menu to see your email and plan, view plan and balance details, or sign out.']
  },
  {
    id: 'billing', target: 'billing',
    title: ['الاشتراك', 'Subscription'],
    narration: ['أيقونة البطاقة تفتح صفحة الاشتراك في المتصفح. منها تراجع خيارات الشراء وتتابع الدفع إذا اخترت باقة.', 'The card icon opens the subscription page in your browser. There you can review purchase options and go to checkout if you choose a plan.']
  },
  {
    id: 'theme', target: 'theme',
    title: ['المظهر الفاتح والداكن', 'Light and dark appearance'],
    narration: ['زر الشمس أو القمر يبدّل مظهر الواجهة بين الفاتح والداكن. يظل المشروع والمحادثة مفتوحين وأنت تبدّل.', 'The sun or moon button switches the interface between light and dark. Your project and conversation stay open as you switch.']
  },
  {
    id: 'finish', target: 'settings',
    title: ['تلقاني في الإعدادات', 'Find me in Settings'],
    narration: ['الحين دورك. وإذا بغيتني أمشي معك مرة ثانية، افتح الإعدادات ثم المساعدة والجولات. أشوفك في أول مهمة!', 'Now it’s your turn. If you want me to walk you through this again, open Settings, then Help and tours. See you in your first task!']
  }
]

type Copy = readonly [string, string]

interface TourGuide {
  title: Copy
  route?: { settings: SettingsTab } | { stage: Tab; workshop?: WorkbenchMode; computer?: boolean } | { projects: true }
  fallback: string
  steps: readonly TourStep[]
}

function steps(...entries: readonly [id: string, target: string, title: Copy, narration: Copy][]): TourStep[] {
  return entries.map(([id, target, title, narration]) => ({ id, target, title, narration }))
}

export const TOUR_GUIDES = {
  welcome: { title: ['واجهة البداية', 'Getting started'], fallback: 'brand', steps: WELCOME_TOUR },
  conversation: {
    title: ['المحادثات والمهام', 'Chats and tasks'], fallback: 'new-task',
    steps: steps(
      ['history-actions', 'history-actions', ['إدارة المحادثات', 'Manage chats'], ['بجوار المحادثة أزرار للتثبيت وإعادة التسمية والتفرّع والأرشفة. من الأرشيف تقدر تستعيدها أو تحذفها نهائيًا.', 'Use the buttons beside a chat to pin, rename, fork, or archive it. In the archive you can restore it or delete it permanently.']],
      ['conversation-actions', 'conversation-actions', ['أثناء المحادثة', 'During a chat'], ['أوقف المهمة من زر الإيقاف، أو أرسل توجيهًا أثناء العمل. اضغط على الأداة لقراءة نتيجتها، واختر اقتراحًا لإرساله كطلب جديد.', 'Use Stop to end the task, or send a note while it runs. Expand a tool to read its result, or click a suggestion to send it as a new request.']],
      ['conversation-approval', 'prompt', ['الأسئلة والموافقات', 'Questions and approvals'], ['إذا ظهر سؤال، اختر إجابة أو اكتبها ثم أرسلها. في نافذة الموافقة راجع الإجراء، ووافق أو ارفض مع سبب اختياري.', 'When a question appears, choose or type an answer and submit it. Review approval requests, then approve or decline with an optional reason.']]
    )
  },
  window: {
    title: ['النافذة والاختصارات', 'Window and shortcuts'], fallback: 'brand',
    steps: steps(
      ['window-controls', 'window-controls', ['أزرار النافذة', 'Window buttons'], ['صغّر النافذة أو كبّرها واستعد حجمها. زر الإغلاق يخفي النافذة ويترك روبوت بايلوت على سطح المكتب.', 'Minimize, maximize, or restore the window. Close hides the window and leaves Pilot’s robot on the desktop.']],
      ['app-update', 'app-update', ['تحديث بايلوت', 'Update Pilot'], ['يظهر زر التحديث عند توفر إصدار جديد. بعد التنزيل اضغط تحديث الآن لتثبيته وإعادة تشغيل التطبيق.', 'The update button appears when a new version is available. After it downloads, select Update now to install it and restart the app.']],
      ['command-shortcut', 'brand', ['لوحة الأوامر', 'Command palette'], ['اضغط كنترول مع حرف كيه لفتح لوحة الأوامر. اكتب اسم الأمر أو المشروع واختر النتيجة من القائمة.', 'Press Control K to open the command palette. Search for a command or project and choose a result.']]
    )
  },
  projects: {
    title: ['إدارة المشاريع', 'Managing projects'], route: { projects: true }, fallback: 'project-list',
    steps: steps(
      ['project-list', 'project-list', ['فتح مشروع', 'Open a project'], ['ابحث عن مشروع وافتحه من القائمة، أو اضغط مشروع جديد للبدء.', 'Search for a project and open it from the list, or select New project to start.']],
      ['project-actions', 'project-actions', ['أزرار المشروع', 'Project actions'], ['بجوار المشروع أزرار للتثبيت، ولبدء محادثة جديدة، وفتح المجلد، والرجوع لآخر نقطة استرجاع، والإزالة من القائمة.', 'Beside each project are buttons to pin it, start a chat, open its folder, revert to the last restore point, or remove it from the list.']],
      ['project-removed', 'project-removed', ['المشاريع المزالة', 'Removed projects'], ['من قائمة المشاريع المزالة تقدر ترجع مشروعًا للقائمة أو تحذفه نهائيًا مع محادثاته.', 'In Removed projects, restore a project to the list or permanently delete it and its chats.']]
    )
  },
  preview: {
    title: ['المعاينة', 'Preview'], route: { stage: 'preview' }, fallback: 'stage-preview',
    steps: steps(
      ['preview-device', 'preview-device', ['أحجام الشاشة', 'Screen sizes'], ['بدّل بين الجوال واللوحي وسطح المكتب لتشوف كيف تظهر الصفحة بكل مقاس.', 'Switch between phone, tablet, and desktop to check the page at each size.']],
      ['preview-actions', 'preview-toolbar', ['أزرار المعاينة', 'Preview controls'], ['أعد تحميل الصفحة أو افتحها في المتصفح أو أغلق المعاينة. رقم الأخطاء يرسل طلب إصلاح إذا ضغطته.', 'Reload the page, open it in your browser, or close the preview. Click the error count to request a fix.']]
    )
  },
  code: {
    title: ['الكود والملفات', 'Code and files'], route: { stage: 'code' }, fallback: 'stage-code',
    steps: steps(
      ['code-files', 'code-files', ['شجرة الملفات', 'File tree'], ['وسّع المجلدات واختر ملفًا لقراءة الكود. سهم الرأس يطوي الشجرة، وزر النسخ ينسخ محتوى الملف.', 'Expand folders and choose a file to read its code. The header arrow collapses the tree, and Copy copies the file contents.']]
    )
  },
  terminal: {
    title: ['الطرفية', 'Terminal'], route: { stage: 'terminal' }, fallback: 'stage-terminal',
    steps: steps(
      ['terminal-process', 'terminal-process', ['مخرجات العمليات', 'Process output'], ['اختر عملية من القائمة لمتابعة مخرجاتها. زر إيقاف ينهي العملية المختارة إذا كانت ما زالت تعمل.', 'Choose a process to follow its output. Stop ends the selected process while it is running.']]
    )
  },
  log: {
    title: ['سجل الوكيل', 'Agent log'], route: { stage: 'log' }, fallback: 'stage-log',
    steps: steps(
      ['log-filters', 'log-filters', ['قراءة السجل', 'Read the log'], ['استخدم الفلاتر لتحديد الأحداث المعروضة. كل سطر يبيّن وقت الحدث ونوعه وتفاصيله.', 'Use the filters to choose which events appear. Each entry shows its time, type, and details.']]
    )
  },
  computer: {
    title: ['لوحة التحكم بالكمبيوتر', 'Computer controls'], route: { stage: 'preview', computer: true }, fallback: 'stage-preview',
    steps: steps(
      ['computer-control', 'computer-control', ['التحكم أثناء المهمة', 'Controls during a task'], ['أوقف التحكم مؤقتًا أو استأنفه. استلم أنا يعطيك التحكم، وأعد الإيجنت يرجعه لبايلوت. تصغير يخفي النافذة، وإيقاف ينهي المهمة.', 'Pause or resume control. Take over gives you control, and Return agent hands it back to Pilot. Minimize hides the window. Stop ends the task.']]
    )
  },
  game: {
    title: ['ورشة الألعاب', 'Game workshop'], route: { stage: 'workbench', workshop: 'game' }, fallback: 'workshop-game',
    steps: steps(
      ['workshop-start', 'workshop-start', ['أفكار الورشة', 'Workshop ideas'], ['إذا بدأت من شاشة المحادثة، اختر بطاقة الورشة ثم فكرة جاهزة أو فكرتي الخاصة. راجع الطلب قبل إرساله.', 'From the chat start screen, choose a workshop card and pick an idea or use My own idea. Review the request before sending it.']],
      ['game-scene', 'game-scene', ['المشهد وعناصره', 'Scene and objects'], ['ابدأ بمشهد جديد ثم حدّد العنوان ونقطة الدخول. اختر عنصرًا أو أضف عنصرًا، واضبط موقعه ودورانه وحجمه أو احذفه.', 'Create a scene and set its title and entry point. Select or add an object, then move, rotate, resize, or delete it.']],
      ['workshop-save', 'workshop-save', ['حفظ والتراجع', 'Save and undo'], ['تراجع يرجع آخر تعديل، وإعادة تسترجعه. زر الحفظ يكتب التغييرات، ويعرض حالة الحفظ أو يعيد المحاولة عند الفشل.', 'Undo reverses the last change and Redo brings it back. Save writes your changes, shows their status, and lets you retry after a failure.']]
    )
  },
  site: {
    title: ['ورشة المواقع', 'Website workshop'], route: { stage: 'workbench', workshop: 'site' }, fallback: 'workshop-site',
    steps: steps(
      ['site-preview', 'site-preview', ['معاينة الموقع', 'Preview the website'], ['افتح المعاينة لرؤية الموقع. تقدر تعدّل التصميم من الورشة وتراجع النتيجة في المعاينة.', 'Open Preview to see your site. Adjust the design in the workshop and check the result in Preview.']],
      ['site-design', 'site-design', ['ضبط التصميم', 'Design settings'], ['أضف أو احذف الألوان والخطوط. اختر نمط العرض واللغة واتجاه النص، واضبط مقاسات التصميم من الحقول.', 'Add or remove colors and fonts. Set the appearance, language, and text direction, and use the fields to adjust design sizes.']]
    )
  },
  app: {
    title: ['ورشة التطبيقات', 'App workshop'], route: { stage: 'workbench', workshop: 'app' }, fallback: 'workshop-app',
    steps: steps(
      ['app-identity', 'app-identity', ['هوية التطبيق', 'App identity'], ['اكتب اسم التطبيق ومعرّف الحزمة لكل نظام. هذي المعرفات تميّز التطبيق عند بناء النسخة.', 'Enter the app name and platform identifiers. These IDs identify the app when it is built.']],
      ['app-platforms', 'app-platforms', ['المنصات والتوقيع', 'Platforms and signing'], ['فعّل المنصات من القائمة أو أضف المقترحة. حدّد لكل منصة إن كان التوقيع جاهزًا أو مفقودًا.', 'Enable platforms from the list or add the suggested ones. Mark signing as ready or missing for each platform.']]
    )
  },
  image: {
    title: ['ورشة الصور', 'Image workshop'], route: { stage: 'workbench', workshop: 'image' }, fallback: 'workshop-image',
    steps: steps(
      ['image-create', 'image-create', ['إنشاء صور', 'Create images'], ['اكتب وصف الصورة واختر النسبة والعدد، ثم أرسل طلب الإنشاء. بعد ظهور الصور تقدر تحذف صورة من المجموعة.', 'Describe the image, choose an aspect ratio and count, then send the creation request. You can remove an image from the collection once it appears.']]
    )
  },
  montage: {
    title: ['ورشة المونتاج', 'Montage workshop'], route: { stage: 'workbench', workshop: 'montage' }, fallback: 'workshop-montage',
    steps: steps(
      ['montage-import', 'montage-import', ['استيراد الوسائط', 'Import media'], ['استورد فيديو أو صورًا أو صوتًا للمشروع. بعد الاستيراد تظهر الوسائط في المسارات لتبدأ التحرير.', 'Import video, photos, or audio into the project. Imported media appears on the tracks for editing.']],
      ['montage-playback', 'montage-playback', ['التشغيل والخط الزمني', 'Playback and timeline'], ['شغّل المعاينة أو تحرّك إطارًا بإطار. اضغط على الخط الزمني لتغيير موضع التشغيل، وحرّك منزلق التكبير لرؤية التفاصيل.', 'Play the preview or step frame by frame. Click the timeline to seek and use the zoom slider to see more detail.']],
      ['montage-layers', 'montage-layers', ['تحرير الطبقات', 'Edit layers'], ['اختر طبقة، ثم قدّمها أو أخّرها أو احذفها. تضبط الحقول القص والسرعة والصوت، وتضيف نقاط الحركة عند أوقات مختلفة.', 'Select a layer to move it earlier or later, or delete it. Use the fields for trimming, speed, and audio, and add keyframes at different times.']],
      ['montage-desk', 'edit-desk', ['الحركة والتصميم والمزج', 'Motion, design, and mix'], ['عاين قوالب الحركة بالمرور عليها. من التصميم عدّل اللون والقناع. من المزج خفّض الموسيقى وقت التعليق، واستورد الترجمة أو راجع الفراغات.', 'Hover over motion presets to preview them. Adjust color and masks in Design. Use Mix to lower music under narration, and import captions or review gaps.']],
      ['montage-voice', 'voice-studio', ['بايلوت فويس', 'Pilot Voice'], ['اختر اللغة والصوت واسمع العينات. اكتب النص واضبط السرعة وراجع التكلفة، ثم ولّد التسجيل أو أضف تسجيلًا محفوظًا.', 'Choose a language and voice, then play samples. Enter your script, set the speed, and check the price before generating. You can also add a saved take.']],
      ['montage-export', 'montage-export', ['تصدير الفيديو', 'Export video'], ['اختر صيغة التصدير وابدأ التصدير. تقدر تلغيه أثناء العمل أو تفتح مجلد النتيجة بعد اكتماله.', 'Choose an export format and start exporting. You can cancel while it runs or open the output folder when it finishes.']]
    )
  },
  general: {
    title: ['الإعدادات العامة', 'General settings'], route: { settings: 'system' }, fallback: 'settings-system',
    steps: steps(
      ['settings-display', 'settings-display', ['اللغة والمظهر والصوت', 'Language, appearance, and voice'], ['اختر لغة الواجهة والمظهر الفاتح أو الداكن أو مظهر النظام. مفتاح صوت الروبوت يشغّل الجمل الصوتية أثناء المهام.', 'Choose your interface language and light, dark, or system appearance. Robot voice controls spoken cues during tasks.']],
      ['settings-browser', 'settings-browser', ['الجدولة ومتصفح الربط', 'Schedules and link browser'], ['مفتاح المهام المجدولة يتحكم في تشغيلها أثناء فتح التطبيق. اختر متصفح الربط، وفعّل النافذة الخاصة إذا أردت جلسة دخول جديدة.', 'Scheduled tasks controls whether they run while Pilot is open. Choose a browser for sign-in links and use a private window for a fresh sign-in.']],
      ['settings-workspace', 'settings-workspace', ['مجلد العمل', 'Workspace folder'], ['غيّر مجلد المشاريع الجديدة من هذا الحقل، أو اضغط استعادة الافتراضي لإرجاع المجلد الأساسي.', 'Change where new projects are created or select Restore default to use the original folder.']],
      ['settings-permissions', 'settings-permissions', ['الموافقات والاستثناءات', 'Approvals and exceptions'], ['حدّد متى يطلب بايلوت الموافقة. تحت القائمة تجد الموافقة التلقائية على الخطر العالي، وقوائم الأدوات المسموحة والممنوعة.', 'Choose when Pilot asks for approval. Below the menu are the high-risk auto-approval switch and the allowed and denied tool lists.']],
      ['settings-limits', 'settings-limits', ['حدود التشغيل', 'Runtime limits'], ['اضبط حدود المهمة والمدد من الحقول، أو اضغط استعادة الافتراضي بجوار الحد المعدّل.', 'Edit task limits and timeouts in the fields, or select Restore default next to a changed limit.']],
      ['settings-data', 'settings-data', ['البيانات والسجلات', 'Data and logs'], ['من قسم حول التطبيق تقدر تشوف الإصدار وتفتح مجلد البيانات أو السجلات في مستكشف الملفات.', 'In About, check the version or open the data or logs folder in File Explorer.']]
    )
  },
  billing: {
    title: ['الحساب والاشتراك', 'Account and billing'], route: { settings: 'subscription' }, fallback: 'settings-subscription',
    steps: steps(
      ['settings-billing', 'settings-billing', ['الباقة والرصيد', 'Plan and credits'], ['راجع اشتراكك ورصيدك. أزرار الباقات تفتح خيارات الدفع، وتحديث الحساب يجلب أحدث حالة لخطة الاشتراك والرصيد.', 'Check your subscription and balance. Plan buttons open payment options, and refreshing the account fetches the latest plan and balance.']],
      ['settings-account-actions', 'settings-account-actions', ['إجراءات الحساب', 'Account actions'], ['فعّل مفتاح الترخيص إذا ظهر حقله. من نفس الصفحة تراجع نشاط الرصيد، أو تسجّل الخروج، أو تطلب حذف الحساب نهائيًا.', 'Activate a license when its field is available. On the same page you can review credit activity, sign out, or request permanent account deletion.']]
    )
  },
  providers: {
    title: ['النماذج والمزوّدون', 'Models and providers'], route: { settings: 'providers' }, fallback: 'settings-providers',
    steps: steps(
      ['settings-models', 'settings-providers', ['إدارة المزوّدين', 'Manage providers'], ['اختر نموذجك من القائمة. إذا كانت إدارة المزوّدين متاحة لحسابك، تقدر تضيف مزوّدًا، وتختبر الاتصال، وتعدّل بياناته أو تحذفه.', 'Choose a model from the list. With provider access, you can add a provider, test the connection, edit its details, or remove it.']]
    )
  },
  skills: {
    title: ['مكتبة المهارات', 'Skill library'], route: { settings: 'skills' }, fallback: 'settings-skills',
    steps: steps(
      ['settings-skills', 'settings-skills', ['إدارة المهارات', 'Manage skills'], ['ابحث عن مهارة، أو أضف واحدة أو استوردها. أزرار كل مهارة تعرض محتواها وتتيح تعديلها وحذفها عندما تكون قابلة للتعديل.', 'Search for a skill, add one, or import it. The row controls show its contents and let you edit or delete it when supported.']]
    )
  },
  connectors: {
    title: ['إدارة التكاملات', 'Managing integrations'], route: { settings: 'integrations' }, fallback: 'settings-integrations',
    steps: steps(
      ['settings-connectors', 'settings-connectors', ['ربط الخدمات', 'Connect services'], ['ابحث عن خدمة وافتح بطاقتها. ابدأ الربط أو أعد التوثيق، وحدّث قائمة الأدوات أو افصل الخدمة من البطاقة نفسها.', 'Find a service and expand its card. Connect or reauthenticate it, refresh its tools, or disconnect it from the same card.']],
      ['settings-mcp', 'settings-mcp', ['إضافة خادم أدوات', 'Add a tool server'], ['من موصل مخصص، أدخل رابط الخادم أو أمر تشغيله، أو استورد إعداداته من تطبيق آخر واختر نطاق الاستيراد.', 'Use Custom connector to enter a server URL or command, or import its configuration from another app and choose the import scope.']]
    )
  },
  instructions: {
    title: ['تعليمات النموذج', 'Model instructions'], route: { settings: 'prompts' }, fallback: 'settings-prompts',
    steps: steps(
      ['settings-instructions', 'settings-prompts', ['تحرير التعليمات', 'Edit instructions'], ['حرّر نص التعليمات في الحقول، أو استعد النص الافتراضي. اضغط حفظ لتطبيق تعديلاتك.', 'Edit the instruction fields or restore their default text. Select Save to apply your changes.']]
    )
  }
} satisfies Record<string, TourGuide>

export type TourGuideId = keyof typeof TOUR_GUIDES

export function tourGuide(id: TourGuideId): TourGuide {
  return TOUR_GUIDES[id]
}
