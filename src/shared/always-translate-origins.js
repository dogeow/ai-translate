/**
 * 「翻译该网站」白名单：origin 级别的自动翻译。
 *
 * 存储在 chrome.storage.sync 中，key 为 ALWAYS_TRANSLATE_ORIGINS_KEY，
 * 值为字符串数组（origin 形式：scheme + "//" + host + 可选端口）。
 *
 * Content script 加载后会检查当前 origin 是否在列表中；命中则自动启动整页翻译。
 */
import { ALWAYS_TRANSLATE_ORIGINS_KEY } from "./constants.js";

// Serialize read/modify/write operations within this extension context.
let mutationQueue = Promise.resolve();

function enqueueOriginMutation(mutate) {
  const result = mutationQueue.then(mutate);
  mutationQueue = result.catch(() => {});
  return result;
}

export function normalizeOrigin(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) return "";
    return `${url.protocol}//${url.host}`;
  } catch (_) {
    return "";
  }
}

function readOriginsFromStorage() {
  return new Promise((resolve) => {
    try {
      chrome.storage.sync.get([ALWAYS_TRANSLATE_ORIGINS_KEY], (result) => {
        if (chrome.runtime?.lastError) {
          resolve({ ok: false, origins: [] });
          return;
        }
        const value = result?.[ALWAYS_TRANSLATE_ORIGINS_KEY];
        resolve({
          ok: true,
          origins: Array.isArray(value)
            ? value.filter((item) => typeof item === "string" && item)
            : [],
        });
      });
    } catch (_) {
      resolve({ ok: false, origins: [] });
    }
  });
}

function writeOriginsToStorage(origins) {
  return new Promise((resolve) => {
    try {
      chrome.storage.sync.set(
        { [ALWAYS_TRANSLATE_ORIGINS_KEY]: origins },
        () => {
          resolve(!chrome.runtime?.lastError);
        },
      );
    } catch (_) {
      resolve(false);
    }
  });
}

export async function getAlwaysTranslateOrigins() {
  const { origins } = await readOriginsFromStorage();
  return origins;
}

export async function isAlwaysTranslateOrigin(origin) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  const list = await getAlwaysTranslateOrigins();
  return list.includes(normalized);
}

export async function addAlwaysTranslateOrigin(origin) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return enqueueOriginMutation(async () => {
    const { ok, origins: list } = await readOriginsFromStorage();
    if (!ok) return false;
    if (list.includes(normalized)) return true;
    return writeOriginsToStorage([...list, normalized]);
  });
}

export async function removeAlwaysTranslateOrigin(origin) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return enqueueOriginMutation(async () => {
    const { ok, origins: list } = await readOriginsFromStorage();
    if (!ok) return false;
    if (!list.includes(normalized)) return true;
    return writeOriginsToStorage(list.filter((item) => item !== normalized));
  });
}

export async function toggleAlwaysTranslateOrigin(origin) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return { ok: false, enabled: false };
  return enqueueOriginMutation(async () => {
    const { ok, origins: list } = await readOriginsFromStorage();
    if (!ok) return { ok: false, enabled: false, origin: normalized };
    const wasEnabled = list.includes(normalized);
    const written = await writeOriginsToStorage(
      wasEnabled
        ? list.filter((item) => item !== normalized)
        : [...list, normalized],
    );
    return {
      ok: written,
      enabled: written ? !wasEnabled : wasEnabled,
      origin: normalized,
    };
  });
}
