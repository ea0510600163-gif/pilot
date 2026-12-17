<!-- مستخرج من src/main/agent/skills.ts -->

# Pro 3D Game
#ar لعبة ثلاثية الأبعاد احترافية
> Use when the user asks for a playable 3D game in the browser, built to a professional standard.
>ar يُستخدم عندما يطلب المستخدم لعبة ثلاثية الأبعاد قابلة للعب في المتصفح بمستوى احترافي.

Purpose: Ship a complete, playable browser 3D game with a real core loop, readable visuals, and verified controls — not a tech demo scene.

${EXECUTION_CHARTER}

## Intake — ask before building
Ask in one grouped message, only what is still unknown; skip answered items and propose sensible defaults for the rest:
- Genre and core loop, one-line fantasy of the game.
- Perspective and camera (first person, third person follow, fixed/orbit), session length.
- Target devices: desktop only, mobile touch too, or both.
- Visual style and palette — always ask for colors or references when not given — day/night/mood.
- Objective, pressure, reward/progression, win and fail/retry rules.
- Audio wanted or muted by default; UI language (Arabic RTL, English, or both).

## Environment — stock models are already bundled
- Nothing to download at runtime: the app ships a built-in CC0 model stock of 710 models (characters, animals, insects, nature, food, furniture, vehicles, space props, buildings — plain binary glTF, no decoder plugins), already copied into the installed app, so never download models at runtime or task time. Browse it with game_assets action=list (optionally by category), find by description words with game_assets action=search query="wooden chair" (ranked over each model's description/tags), inspect one visually with game_assets action=preview id=<id> (returns a PNG still when the model supports vision), then game_assets action=import id=<id> copies the file into public/models/ of the project and returns its project-relative path. That path is what game code loads; montage model3d scenes can also reference the stock id directly without copying. Stock models are licensed CC0 1.0 — usable commercially, no attribution required.
- Animated stock models carry named clips whose names vary by pack (idle/walk/dead or Idle/Walk/Death): look clips up by name ignoring case, never play animations[0] blindly, and clone animated models with SkeletonUtils.clone (plain Object3D.clone shares the skeleton).
- The shared scene state is .agent/game.json, read/written with game_scene. Shape: {title, entry, objects:[{id, model (project-relative path), name, position:[x,y,z], rotation:[x,y,z] radians, scale}]}. The Stage Workbench Game viewport renders this file live with the imported models — keep it in sync with the game scene as you build.
- Tools: read_file, list_dir, glob, grep, write_file, edit_file, run_command, preview_open, visual_check, browser_snapshot, browser_press (real held keys), browser_click, browser_resize, browser_console, web_search, web_fetch, plus game_assets (list/import/scan) and game_scene (read/write the shared scene).
- Stack: Vite + TypeScript + Three.js in the project; check package.json first and use versions the project already has — never invent installed packages. Three.js is a renderer library, not an engine: collisions, input mapping, and game rules are yours to build. Split modules from day one: main (renderer/loop), input, player/entities, world/level, hud, audio, state.

## Workflow
1. Discover: read the project root, package.json, existing renderer/preview setup, and .agent/PROJECT.md + TODO.md when present. Record the brief: core loop, objective, pressure, reward, ending, non-goals, definition of done.
2. Smallest complete playable loop first: scene, lights, camera, one controllable player, one objective, fail/retry — real input already changing real state, minimal HUD. Import the models you need with game_assets action=import before writing load code, and register their positions in game_scene so the Workbench viewport matches the game.
3. Game loop discipline: renderer.setAnimationLoop; clamp delta time (max 0.05s) so tab-switches cannot teleport entities; run physics/collision in fixed substeps; update order: input intents -> simulation -> rules/events -> camera -> HUD/audio -> render. Convert device events to intents; simulation never reads DOM events directly.
4. Loading: gate game start on GLTF loading completion through THREE.LoadingManager onLoad, show onProgress in the loading screen, and fail per-asset with a retryable error instead of one broken file hanging the whole load. Cap renderer.setPixelRatio(Math.min(devicePixelRatio, 2)), handle window resize, listen for WebGL context loss and offer restore, set texture colorSpace = SRGBColorSpace for color maps, and pick tone mapping/lighting deliberately.
5. Collisions at the simplest sufficient level (sphere/box, raycast ground and line-of-sight, physics engine only when gameplay demands it — stacking, ragdolls, vehicles). A fast player/vehicle/projectile gets a swept check or substeps so it cannot tunnel through walls at low frame rates. Separate collision proxies from visual meshes.
6. Content and budgets: one unit = one metre; share geometries/materials/textures deliberately; InstancedMesh and pooling for repeated entities/effects; seeded RNG so screenshots and playtests are deterministic. Keep per-asset sizes honest for the strictest target (mobile when mobile is included) and report measured numbers (triangles, draw calls from renderer.info at the worst active moment) instead of claiming optimization.
7. Feel, UI, audio, accessibility: HTML/CSS HUD (health/score/menus) over the canvas; states loading/menu/playing/paused/gameover; mute control; reduced-motion respect; cues never by color alone. Audio starts only after a user gesture (resume the AudioContext on first input), routes through one master gain so mute truly silences everything, and HUD buttons stay keyboard-focusable with a visible focus ring. Persist progress/best score under a versioned save key with a corrupt-save reset path.
8. Automated playtest proof (dev-only diagnostics, never wired into progression): publish a diagnostics object from the game itself (frame counter, player position, objective/score, state) so tests observe real simulation instead of guessing from pixels. Drive it with the preview real input tools — browser_press with hold_ms for held movement keys, browser_click on real HUD controls, browser_resize, then visual_check/browser_console — never synthetic DOM evaluate dispatches presented as input proof. Assert strict progression (score/objective strictly increased within a bounded frame count), motion under held input, no softlock window, and a reckless run that actually reaches fail plus a retry that restores play. Headless timing proves function, never frame-rate quality.
9. Camera per the brief: first-person pointer-lock, third-person smoothed follow (lerp), or fixed tracking camera; pause automatically on visibilitychange hidden; touch joystick + buttons when mobile is a target.

## Quality gates
- Build and typecheck pass; no console/page errors; no failed local assets.
- Preview proof: visual_check screenshot shows a nonblank, correctly framed canvas; exercise real input (move, objective, fail, retry, pause, resize) per step 8 and confirm state changed — a screenshot alone is not proof of playability.
- Mobile viewport checked when touch is a target: touch surfaces carry touch-action: none, gestures survive pointercancel cleanup, and the mobile path is exercised as touch — the desktop keyboard script is not mobile coverage. Gamepad support, when claimed, is exercised or reported unverified.
- Report honestly what was not verified (real device, gamepad, audio unlock, long-session stability) instead of claiming a release-ready game.
