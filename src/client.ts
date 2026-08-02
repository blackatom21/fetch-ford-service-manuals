import axios, { AxiosError, AxiosRequestConfig } from "axios";

import {
  ENV_USE_PROXY,
  USER_AGENT,
  REQUEST_MIN_DELAY_MS,
  REQUEST_JITTER_MS,
  MAX_RETRIES,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
} from "./constants";

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const client = axios.create({
  headers: {
    "User-Agent": USER_AGENT,
    Accept: "text/html, */*; q=0.01",
    "Accept-Language": "en-US,en;q=0.05",
    "Accept-Encoding": "gzip, deflate, br",
    Origin: "https://www.fordtechservice.dealerconnection.com",
    Connection: "keep-alive",
    Referer: "https://www.fordtechservice.dealerconnection.com/",
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "cross-site",
    "Sec-GPC": "1",
  },
  proxy: ENV_USE_PROXY
    ? {
        protocol: "http",
        host: "localhost",
        port: 8888,
      }
    : false,
});

// --- Request pacing ------------------------------------------------------

let lastRequestStartedAt = 0;
// Serializes pacing so two callers can't both read a stale lastRequestStartedAt
// and end up firing simultaneously.
let pacingChain: Promise<void> = Promise.resolve();

/**
 * Waits until enough time has passed since the previous request.
 *
 * Exported so that Playwright navigations against live PTS pages (which don't
 * go through Axios) can be paced with the same throttle as API requests.
 */
export async function pace(): Promise<void> {
  const previous = pacingChain;

  let release: () => void;
  pacingChain = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;

  try {
    const target =
      lastRequestStartedAt +
      REQUEST_MIN_DELAY_MS +
      Math.random() * REQUEST_JITTER_MS;
    const waitFor = target - Date.now();

    if (waitFor > 0) {
      await sleep(waitFor);
    }

    lastRequestStartedAt = Date.now();
  } finally {
    release!();
  }
}

client.interceptors.request.use(async (config) => {
  await pace();
  return config;
});

// --- Retries -------------------------------------------------------------

interface RetryableConfig extends AxiosRequestConfig {
  __retryCount?: number;
}

// Statuses that mean "this request is wrong" or "you aren't allowed" rather
// than "try again later". Retrying these is pointless at best; against a WAF
// it burns requests and makes a soft block more likely to become a hard one.
const NON_RETRYABLE_STATUSES = new Set([
  400, 401, 402, 403, 404, 405, 406, 409, 410, 451,
]);

// Transport-level failures worth another attempt.
const RETRYABLE_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EPIPE",
  "EAI_AGAIN",
  "ERR_NETWORK",
  "ERR_HTTP2_PROTOCOL_ERROR",
]);

function isRetryable(error: AxiosError): boolean {
  const status = error.response?.status;

  if (status !== undefined) {
    if (NON_RETRYABLE_STATUSES.has(status)) return false;
    // 429 (rate limited) and any 5xx are worth retrying.
    return status === 429 || status >= 500;
  }

  // No response at all: a network/transport failure.
  if (error.code && RETRYABLE_ERROR_CODES.has(error.code)) return true;

  // Request was sent but nothing came back.
  return !!error.request;
}

/**
 * Exponential backoff with full jitter, honoring Retry-After when the server
 * sends one. Jitter matters here beyond politeness: retrying on an exact
 * doubling schedule is a recognizable automated pattern.
 */
function backoffDelay(error: AxiosError, attempt: number): number {
  const retryAfter = error.response?.headers?.["retry-after"];
  if (retryAfter) {
    const seconds = parseInt(String(retryAfter), 10);
    if (!isNaN(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, RETRY_MAX_DELAY_MS);
    }
  }

  const exponential = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
  const capped = Math.min(exponential, RETRY_MAX_DELAY_MS);
  // Full jitter: random point between 0 and the capped delay, with a floor so
  // we never retry effectively instantly.
  return Math.max(RETRY_BASE_DELAY_MS / 2, Math.random() * capped);
}

client.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetryableConfig | undefined;
    const status = error.response?.status;

    // Surface auth failures clearly instead of letting them look like a
    // generic network problem: these almost always mean expired cookies.
    if (status === 401 || status === 403) {
      console.error(
        `Received HTTP ${status} from ${config?.url ?? "an unknown URL"}. ` +
          "This usually means your cookies have expired or been rejected. " +
          "Re-collect them (see the README) and try again. Not retrying."
      );
      throw error;
    }

    if (!config || !isRetryable(error)) {
      throw error;
    }

    config.__retryCount = (config.__retryCount ?? 0) + 1;

    if (config.__retryCount > MAX_RETRIES) {
      console.error(
        `Giving up on ${config.url} after ${MAX_RETRIES} retries: ${error.message}`
      );
      throw error;
    }

    const delay = backoffDelay(error, config.__retryCount);
    console.warn(
      `Request to ${config.url} failed (${
        status ? `HTTP ${status}` : error.code ?? error.message
      }). Retry ${config.__retryCount}/${MAX_RETRIES} in ${Math.round(
        delay
      )}ms...`
    );

    await sleep(delay);
    return client(config);
  }
);

export default client;
