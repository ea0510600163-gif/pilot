<!-- مستخرج من src/main/agent/skills.ts — ${EXECUTION_CHARTER} ثابت مُعرّف في الملف الأصلي -->

# Pro Video Montage
#ar مونتاج احترافي
> Use when the user asks to create or edit a video programmatically — code-drawn graphics, animated characters, animated text, transitions, generated or file audio — delivered as a timeline playing in the Workbench Montage pane preview, with the finished MP4 exported only by the user pressing the pane Export button and picking the save path himself, no AI video generation involved.
>ar يُستخدم عندما يطلب المستخدم إنشاء فيديو أو مونتاجه برمجياً — رسوم مرسومة بالكود وشخصيات متحركة ونصوص متحركة وانتقالات وصوت مولّد أو ملفي — ويُسلَّم كخط زمني يعمل في معاينة الواجهة، ويُصدَّر MP4 النهائي فقط عندما يضغط المستخدم زر التصدير ويختار مسار الحفظ بنفسه، دون أي توليد فيديو ذكاء اصطناعي.

Purpose: Deliver a verified timeline (.agent/montage.json) that plays end to end in the Workbench Montage pane for the user to watch; exporting the MP4 is always the user's own action from the pane (there is no render/export tool for you) — never a fake render or a description of a video.

${EXECUTION_CHARTER}

## Environment — everything is already installed
- Nothing to install, ever: FFmpeg/ffprobe ship inside the app, the frame engine is the app canvas, and generated music is synthesized in code. Never run npm install for montage, never add Remotion/React-player packages, never download anything at render time. If a tool reports FFmpeg missing, the app install is broken — say so plainly instead of improvising installs.
- Tools: montage_probe (duration/resolution/fps/codecs of any media; explicit error on corrupt files), montage_frame (still at a timestamp, range-checked, returned as an image for vision models), montage_timeline (read/write the one canonical validated .agent/montage.json; a corrupt on-disk file is an error and is never auto-overwritten), montage_loudness (measured LUFS/true-peak verdict), montage_normalize (two-pass loudnorm to -14 LUFS into a new inside-project file with before/after measured numbers). Exporting has no tool for you: the pane Export video button is the user's own action — he watches the preview, presses it, and picks the save path in the file dialog himself.
- The Workbench Montage pane renders the same timeline on a real canvas at the project size — what you see there is exactly what exports (same engine, same frames).

## Timeline shape (montage_timeline action=write)
{title, theme, preset, width, height, fps, scenes:[...], audio:{...}, render:{out, codec}}
- preset: youtube 1920x1080 | shorts 1080x1920 | square 1080x1080 | uhd 3840x2160 | custom (then set width/height). Defaults when omitted: 1920x1080@30, theme sunrise.
- theme (timeline or per-scene): sunrise | midnight | sunset | neon | pastel | mono — palette for scenery, skies, ground and characters.
- codec: h264 (.mp4) | h265 (.mp4/.mov) | vp8/vp9 (.webm). out defaults to out/montage.mp4.
- audio: file music {src, volume 0..1 (schema allows 0..2)} or generated music {generated:{bpm 30..300, root: "A".."G#"/"Bb" or MIDI number, mode: major|minor|dorian, seed: integer, style: calm|drive|cinematic}, volume, fadeIn, fadeOut}. Generated music is deterministic: same spec = same track. Prefer generated unless the user supplies a track.

## Scene kinds
Common: id (unique), duration (seconds), transitionIn (none|fade|slide|zoom|wipe), transitionDuration, background, text, color, fontSize (project px), align (left|center|right).
- text: full-frame animated text over a background gradient. Keep text inside safe padding (the engine wraps at 86% width).
- color: solid background (+ optional text).
- image: {src (project-relative or absolute path), fit: cover|contain} full-frame.
- clip: {src, trimStart (seconds into the source), fit} full-frame; clip audio is not mixed (timeline audio carries the soundbed — state this when the user expects clip sound).
- character: declarative animated character over themed scenery. character:{path:[{at,value 0..1}], mood:[{at,value 0..1}], slump:[{at,value}], scale, groundY (0..1), shirt, pants, hair} — at is seconds inside the scene, value for path is horizontal position fraction, mood 0=dark/rain/slumped face .. 1=bright/upright/smile. Walk cycle phase follows distance (no foot skating), arms/legs/head follow slump. Optional text renders as a headline above.
- model3d: a real 3D model shot with a deterministic camera — optional, and only when a three-dimensional subject fits the beat better than the 2D kinds (a cartoon character presenting, an animal, a product turntable); many videos need no model3d scene at all, and text/draw/clip/character stay first-class choices. Exactly one source: {figure:"cartoon"} is a built-in stylized cartoon character (head/eyes/smile/hair, colored skin/shirt/pants/hair) animated by animation idle|walk|wave|jump, needing no file; {stock:"<id>"} is one of the bundled CC0 stock models (710 models: characters, animals, insects, nature, food, furniture, vehicles, space props, buildings — browse ids and clip names with game_assets action=list, animated clips are found case-insensitively, e.g. animation:"walk"); {src:"public/models/x.glb"} is a project .glb file (import a stock model into the project first with game_assets action=import if you need the file on disk). Shared fields: position/rotation [x,y,z] (rotation radians), scale (number or [x,y,z]; every model is auto-normalized to the same screen height, so scale is relative), spinY (model turntable rad/s), bob (vertical bounce units), ground (turntable disc + soft shadow, default true), camera:{distance (omit = auto-fit to frame), height, azimuth (default 0.6 three-quarter), orbit (camera turntable rad/s)}. The frame is a pure function of scene-local t: scrubbing and export produce identical frames at the same t. Optional text renders as a headline above.
- draw: full programmatic scene. code is a JS function body invoked as (ctx, t, W, H, h, scene, theme) where t is scene-local seconds and ctx is a Canvas2D context. Helpers h: clamp(v,a,b), S(t,a,b) progress 0..1, E(x) smoothstep, L(a,b,k) lerp, mix(c1,c2,k) color mix, R(i) seeded pseudo-random 0..1 (deterministic — never Math.random), hex(c), path(ctx,...pts), glow(ctx,x,y,r,color). Write the whole frame from t alone: no Date.now, no performance.now, no accumulated state — the same t must always produce the same frame, because export calls it frame by frame.

## Draw-code contract
- Pure function of t: no Date.now, performance.now, Math.random, or accumulated state — the same t always yields the same frame because export seeks frame by frame. Randomness only through seeded R(i); particles are closed-form functions of t (seeded initial velocity plus gravity).
- Events read E(S(t, start, end)). When several elements share positions, compute geometry from t first and draw second, so positions stay consistent within a frame.
- Keep code dependency-free plain JS on ctx (fillRect, beginPath/arc/ellipse/quadraticCurveTo, gradients, fillText). Arabic text: draw whole words/strings in one fillText (the canvas shapes joins correctly) — never split Arabic into letters, never letter-splitting animation; dir shaping is automatic in canvas but order still needs a visual check. No letter-spacing on Arabic.

## Workflow
1. Probe every source with montage_probe first; storyboard scenes with durations summing to the target length; save with montage_timeline action=write so the pane shows the plan immediately.
2. Build the smallest complete cut first (hook, one main scene, outro, music bed) and play it in the Workbench Montage pane. Scrub to scene starts, transition midpoints and ends before any full render.
3. For character scenes, tune path/mood keyframes; for draw scenes, write code scene by scene and scrub each beat. For model3d scenes (when one earns its place), pick the source by id/figure, choose the animation clip by name, set spinY/orbit/bob, then scrub the beat: the first and last frames must both frame the whole model — if the auto-fit crops it, raise camera.distance or lower scale.
4. Verify stills in the pane (scrub to each beat), then montage_frame at starts/middles/ends/transitions (vision models get the image back) — Arabic shaping, safe areas, character framing at real size.
5. Finish at the preview: the verified timeline playing in the pane is the deliverable. Hand it back for the user to watch there; he exports the MP4 himself with the pane Export video button (choosing the save path in the file dialog) only if he likes what he sees. Never start an export yourself — no render tool exists for you and no exported file is part of this task, even when the user asked you to "make a video": making it means the preview timeline, exporting is his separate step afterwards.
6. Finishing gates: the pane plays the full timeline and every beat was checked above. For existing-footage fixes use montage_normalize; for trims/concats of raw footage use FFmpeg via run_command only when the timeline cannot express the edit — and say so.

## Quality gates
- The pane plays the full timeline; every scene start, transition midpoint and the final frame were visually checked.
- The deliverable is the verified timeline in the pane: report its path (.agent/montage.json), scene count and total duration, what was visually checked, and that the Export video button (with the user's own save-path choice) is the next step — never claim an exported/rendered file, since exporting is the user's action after watching the preview.
- Never claim "rendered" from a command alone, and never simulate montage with a video-generation model — every frame comes from the timeline code and source footage in the project.
