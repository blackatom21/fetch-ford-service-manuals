// Emulated user agent string
export const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.51 Safari/537.36";

// Emulated Sec-Ch-Ua header
export const SEC_CH_UA = '"Not/A)Brand";v="24", "Chromium";v="99"';

// Whether to use a proxy for requests
export const ENV_USE_PROXY = process.env.USE_PROXY === "true";

// Whether to launch the browser in headless mode
export const ENV_HEADLESS_BROWSER = process.env.HEADLESS_BROWSER !== "false";

/**
 * Reads a positive-integer env var, falling back to a default if unset or
 * unparseable.
 */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;

  const parsed = parseInt(raw, 10);
  if (isNaN(parsed) || parsed < 0) {
    console.warn(
      `Environment variable ${name} ("${raw}") isn't a non-negative integer, using default ${fallback}.`
    );
    return fallback;
  }
  return parsed;
}

// --- Request pacing ------------------------------------------------------
// Requests are already sent one at a time, but back-to-back requests fired at
// a perfectly constant machine cadence are themselves a bot fingerprint.
// A small randomized gap between requests looks more like a human clicking
// through PTS. Kept low by default so it doesn't meaningfully extend a run.

// Minimum gap between the end of one request and the start of the next.
export const REQUEST_MIN_DELAY_MS = envInt("REQUEST_MIN_DELAY_MS", 150);

// Additional random delay (0..N ms) added on top of the minimum gap.
export const REQUEST_JITTER_MS = envInt("REQUEST_JITTER_MS", 350);

// --- Retries -------------------------------------------------------------

// How many times to retry a failed request before giving up.
export const MAX_RETRIES = envInt("MAX_RETRIES", 4);

// Base delay for exponential backoff (doubles each attempt).
export const RETRY_BASE_DELAY_MS = envInt("RETRY_BASE_DELAY_MS", 1000);

// Ceiling on backoff delay, so a long retry chain doesn't stall for minutes.
export const RETRY_MAX_DELAY_MS = envInt("RETRY_MAX_DELAY_MS", 30000);
