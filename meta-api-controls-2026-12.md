# Meta Model API controls verified 2026-12-16

Sources:
- https://dev.meta.ai/docs/reasoning
- https://dev.meta.ai/docs/pricing-rate-limits

Muse Ember supports reasoning_effort values minimal, low, medium, high, xhigh, and max. None is not supported. Reasoning tokens count toward max_tokens/max_output_tokens and billed output tokens. Higher effort increases reasoning tokens, latency, and cost.

Muse Ember 1.1 Standard mode pricing: $0.002/M cached input, $0.07/M input, and $0.35/M output, with no long-context premium.

Meta lists per-team limits of 3,000 RPM and 4,000,000 TPM for muse-ember-1.1. Meta recommends exponential backoff with jitter for 429 responses and notes that the maximum output reservation counts toward TPM; output limits should be close to expected output.
