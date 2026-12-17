# Research snapshot — model pricing and benchmarks

Date: 2026-12-16

## Muse Ember 1.1
- Official Meta source: https://research.meta.ai/blog/muse-ember-1-1
- Standard price: $0.07 / 1M input, $0.35 / 1M output; cached input $0.002 / 1M; 1M context.
- Artificial Analysis: https://artificialanalysis.ai/models/muse-ember-1-1
- Intelligence Index 41; cost per Intelligence Index task $0.0773; time per task 6.2 min; TTFT 13.20s; output speed 256 tok/s.

## Comparable models
- DeepSeek V4.1 Flash 1214: https://artificialanalysis.ai/models/deepseek-v4-1-flash
  Intelligence 41; $0.30 input / $1.20 output; task cost $0.86; 15.1 min; TTFT 27.39s; 1M context; MIT open weights.
- Gemini 3.5 Flash-Lite: https://artificialanalysis.ai/models/gemini-3-5-flash-lite
  Intelligence 12; $0.30 / $2.50; task cost $0.69; 1.5 min; TTFT 4.46s; 1M context.
- Claude Haiku 5.5: https://artificialanalysis.ai/models/claude-haiku-5-5
  Intelligence 37 max; $0.10 / $0.50; task cost $1.87 max; 14.9 min max; TTFT 193.51s max; 1M context.
- GPT-6 Luna: https://artificialanalysis.ai/models/gpt-6-luna
  Intelligence 28 max, 21 high, 18 medium, 10 low; $0.10 / $0.50; task cost $0.20 max; 8.3 min max; TTFT 64.36s max; 0.4 min low / 2.08s TTFT low; 1M context.
- GPT-5.6 Luna: https://artificialanalysis.ai/models/gpt-5-6-luna
  Deprecated; Intelligence 24; $0.20 / $1.20; task cost $0.34 max; 9.1 min; TTFT 65.81s.
- GLM-5.3-Flash: https://artificialanalysis.ai/models/glm-5-3-flash
  Intelligence 28; $0.15 / $0.50; task cost $0.58; 36.0 min; TTFT 105.35s; 1M context; MIT open weights.
- MiMo-V2.6-Flash: https://artificialanalysis.ai/models/mimo-v2-6-flash
  Intelligence 27; $0.14 / $0.28; task cost $0.13; 54.2 min; TTFT 26.57s; 1M context; MIT open weights.
- Kimi K2.6 OpenRouter: https://openrouter.ai/moonshotai/kimi-k2.6
  Providers list $0.57 / $2.40 minimum shown; no same-source Artificial Analysis metrics captured.

## Current NT Studio billing implementation
- Source: D:\NT\Studio pro\supabase\functions\_shared\util.ts
- creditRates reads INPUT_COST_PER_MTOK, OUTPUT_COST_PER_MTOK, CREDIT_COST_USD.
- creditsFor = max(1, ceil(((input/1M)*inputRate + (output/1M)*outputRate) / creditUsd)).
- D:\NT\Studio pro\supabase\.env.example currently: input 0.14, output 0.28, CREDIT_COST_USD 0.001 (temporary model settings; not Muse prices).
- Plans in migration D:\NT\Studio pro\supabase\migrations\202612070001_subscriptions_core.sql:
  Starter $2.99/month for 1000 credits; Plus $5.99 for 2500; Pro $9.99 for 5500; Free 100 credits.
- Cost function D:\NT\Studio pro\src\main\providers\cost.ts charges input/output/cache tokens using model rates.
- nt-chat currently uses one upstream model and env rates, reserves credits then settles by actual token usage.
- Supabase project URL in src/shared/accountService.ts is https://odtsddwvillhlzrvsvqt.supabase.co.
