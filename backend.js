// 在线影视插件后端（QuickJS-WASM 沙箱，零外部依赖）

const USER_CONFIG_KEY = "vod_sub:user_config_v1"
const LEGACY_SUB_CACHE_KEY = "vod_sub:remote_sources_v1"
const SUB_CACHE_V2_KEY = "vod_sub:sub_cache_v2"
const PROBE_CACHE_KEY = "vod_sub:probe_cache_v1"
const WATCH_PROGRESS_KEY = "vod_sub:watch_progress_v1"

const SUB_CACHE_TTL_SEC = 1800
const PROBE_CACHE_TTL_SEC = 1800
const MAX_WATCH_PROGRESS_ENTRIES = 200
const FETCH_BATCH_SIZE = 8
const DEFAULT_UA = "Mozilla/5.0 (compatible; lzc-movie-plugin/1.2)"

function clampInt(val, fallback, min, max) {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeApiUrl(raw) {
  const str = String(raw || "").trim()
  if (!str) return ""
  try {
    const u = new URL(str)
    if (u.protocol !== "http:" && u.protocol !== "https:") return ""
    return u.toString().replace(/\/+$/, "")
  } catch {
    return ""
  }
}

function inferSubscriptionName(url, index) {
  try {
    const u = new URL(url)
    const parts = u.pathname.split("/").filter(Boolean)
    const tail = parts.length > 0 ? parts[parts.length - 1] : ""
    if (
      (u.hostname === "raw.githubusercontent.com" || u.hostname === "gist.githubusercontent.com") &&
      parts.length >= 2
    ) {
      const owner = parts[0]
      const repoOrFile = tail || parts[1]
      return `${owner} / ${repoOrFile}`
    }
    if (u.hostname.endsWith("jsdelivr.net") && tail) {
      return tail
    }
    if (tail && tail !== "vod" && tail !== "api.php" && tail.length <= 28) {
      return `${u.hostname} (${tail})`
    }
    return u.hostname || `订阅源 ${index}`
  } catch {
    return `订阅源 ${index}`
  }
}

function makeSubId(url) {
  let hash = 2166136261
  const str = String(url || "")
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `sub_${(hash >>> 0).toString(36)}`
}

function normalizeSubscriptions(rawList, legacyUrl) {
  const out = []
  const seenUrls = new Set()

  const pushSub = (item, idx) => {
    if (!item) return
    const url = normalizeApiUrl(typeof item === "string" ? item : item.url)
    if (!url || seenUrls.has(url)) return
    seenUrls.add(url)
    const id = String((item && item.id) || "").trim() || makeSubId(url)
    const name =
      String((item && item.name) || "").trim() || inferSubscriptionName(url, idx + 1)
    const enabled = item && typeof item.enabled === "boolean" ? item.enabled : true
    out.push({ id, name, url, enabled })
  }

  if (Array.isArray(rawList)) {
    for (let i = 0; i < rawList.length; i++) {
      pushSub(rawList[i], i)
    }
  } else if (legacyUrl) {
    const lines = String(legacyUrl)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    for (let i = 0; i < lines.length; i++) {
      pushSub(lines[i], i)
    }
  }

  return out
}

function getConfig() {
  const kvRes = host.kv.get(USER_CONFIG_KEY, { scope: "user" })
  const saved = kvRes && kvRes.found && kvRes.value && typeof kvRes.value === "object" ? kvRes.value : {}
  const fallbackSettings =
    (host.settings && typeof host.settings.all === "function" ? host.settings.all() : {}) || {}

  const legacyUrl = String(
    saved.subscriptionUrl !== undefined
      ? saved.subscriptionUrl
      : fallbackSettings.subscriptionUrl || ""
  ).trim()

  const subscriptions = normalizeSubscriptions(saved.subscriptions, legacyUrl)
  const disabledSourceKeys = Array.isArray(saved.disabledSourceKeys)
    ? [...new Set(saved.disabledSourceKeys.map((k) => String(k || "").trim()).filter(Boolean))]
    : []

  return {
    subscriptions,
    subscriptionUrl: subscriptions[0] ? subscriptions[0].url : "",
    customSources: String(
      saved.customSources !== undefined ? saved.customSources : fallbackSettings.customSources || ""
    ).trim(),
    disabledSourceKeys,
    timeoutMs: clampInt(
      saved.timeoutMs !== undefined ? saved.timeoutMs : fallbackSettings.timeoutMs,
      6000,
      1500,
      20000
    ),
    maxSources: clampInt(
      saved.maxSources !== undefined ? saved.maxSources : fallbackSettings.maxSources,
      12,
      1,
      32
    ),
  }
}

function writeConfig(nextCfg) {
  const normalizedSubs = normalizeSubscriptions(nextCfg.subscriptions, nextCfg.subscriptionUrl)
  const clean = {
    subscriptions: normalizedSubs,
    subscriptionUrl: normalizedSubs[0] ? normalizedSubs[0].url : "",
    customSources: String(nextCfg.customSources || "").trim(),
    disabledSourceKeys: Array.isArray(nextCfg.disabledSourceKeys)
      ? [...new Set(nextCfg.disabledSourceKeys.map((k) => String(k || "").trim()).filter(Boolean))]
      : [],
    timeoutMs: clampInt(nextCfg.timeoutMs, 6000, 1500, 20000),
    maxSources: clampInt(nextCfg.maxSources, 12, 1, 32),
  }
  host.kv.set(USER_CONFIG_KEY, clean, { scope: "user" })
  return clean
}

function saveUserConfig(patch) {
  const prev = getConfig()
  const p = patch || {}
  let subscriptions = prev.subscriptions
  if (Array.isArray(p.subscriptions)) {
    subscriptions = normalizeSubscriptions(p.subscriptions, "")
  } else if (p.subscriptionUrl !== undefined) {
    subscriptions = normalizeSubscriptions(null, p.subscriptionUrl)
  }

  const next = writeConfig({
    subscriptions,
    customSources: p.customSources !== undefined ? p.customSources : prev.customSources,
    disabledSourceKeys:
      Array.isArray(p.disabledSourceKeys) ? p.disabledSourceKeys : prev.disabledSourceKeys,
    timeoutMs: p.timeoutMs !== undefined ? p.timeoutMs : prev.timeoutMs,
    maxSources: p.maxSources !== undefined ? p.maxSources : prev.maxSources,
  })
  return next
}

function readSubCacheMap() {
  const res = host.kv.get(SUB_CACHE_V2_KEY, { scope: "user" })
  const map =
    res && res.found && res.value && typeof res.value === "object" && !Array.isArray(res.value)
      ? { ...res.value }
      : {}

  // 无缝兼容 v1 单订阅缓存
  const legacy = host.kv.get(LEGACY_SUB_CACHE_KEY, { scope: "user" })
  if (
    legacy &&
    legacy.found &&
    legacy.value &&
    typeof legacy.value.url === "string" &&
    Array.isArray(legacy.value.sources)
  ) {
    const normUrl = normalizeApiUrl(legacy.value.url)
    const subId = makeSubId(normUrl)
    if (normUrl && !map[subId]) {
      map[subId] = {
        url: normUrl,
        sources: legacy.value.sources,
        syncedAt: Number(legacy.value.syncedAt || 0),
        error: "",
        kind: "bundle",
      }
    }
  }
  return map
}

function writeSubCacheMap(map) {
  host.kv.set(SUB_CACHE_V2_KEY, map, { scope: "user", ttlSec: SUB_CACHE_TTL_SEC })
}

function readProbeCacheMap() {
  const res = host.kv.get(PROBE_CACHE_KEY, { scope: "user" })
  if (res && res.found && res.value && typeof res.value === "object" && !Array.isArray(res.value)) {
    return { ...res.value }
  }
  return {}
}

function updateProbeCache(entries) {
  if (!entries || typeof entries !== "object") return readProbeCacheMap()
  const current = readProbeCacheMap()
  const merged = { ...current, ...entries }
  // 限制最大缓存条目数，防止无限膨胀
  const keys = Object.keys(merged)
  if (keys.length > 300) {
    keys
      .sort((a, b) => Number((merged[a] && merged[a].checkedAt) || 0) - Number((merged[b] && merged[b].checkedAt) || 0))
      .slice(0, keys.length - 300)
      .forEach((k) => delete merged[k])
  }
  host.kv.set(PROBE_CACHE_KEY, merged, { scope: "user", ttlSec: PROBE_CACHE_TTL_SEC })
  return merged
}

function readWatchProgressMap() {
  const res = host.kv.get(WATCH_PROGRESS_KEY, { scope: "user" })
  if (res && res.found && res.value && typeof res.value === "object" && !Array.isArray(res.value)) {
    return { ...res.value }
  }
  return {}
}

function saveWatchProgressRecord(payload) {
  const p = payload || {}
  const rawTitle = String(p.title || "").trim()
  const titleKey = String(p.titleKey || "").trim() || normalizeTitleForMatch(rawTitle)
  if (!titleKey) return readWatchProgressMap()

  const current = readWatchProgressMap()
  const prev = current[titleKey] && typeof current[titleKey] === "object" ? current[titleKey] : {}
  const nextEpIndex =
    p.episodeIndex !== undefined
      ? clampInt(p.episodeIndex, 0, 0, 10000)
      : clampInt(prev.episodeIndex, 0, 0, 10000)
  const incomingEpTitle = String(p.episodeTitle || "").trim()
  const sameEpisode =
    prev.episodeIndex === nextEpIndex &&
    (!incomingEpTitle || !prev.episodeTitle || incomingEpTitle === prev.episodeTitle)

  const positionSec =
    p.positionSec !== undefined && Number.isFinite(Number(p.positionSec))
      ? Math.max(0, Math.floor(Number(p.positionSec)))
      : sameEpisode
        ? Math.max(0, Math.floor(Number(prev.positionSec || 0)))
        : 0
  const durationSec =
    p.durationSec !== undefined && Number.isFinite(Number(p.durationSec)) && Number(p.durationSec) > 0
      ? Math.max(0, Math.floor(Number(p.durationSec)))
      : sameEpisode
        ? Math.max(0, Math.floor(Number(prev.durationSec || 0)))
        : 0

  current[titleKey] = {
    titleKey,
    title: rawTitle || String(prev.title || "").trim(),
    poster: String(p.poster || prev.poster || "").trim(),
    year: String(p.year || prev.year || "").trim(),
    area: String(p.area || prev.area || "").trim(),
    typeName: String(p.typeName || prev.typeName || "").trim(),
    remarks: String(p.remarks || prev.remarks || "").trim(),
    episodeCount:
      p.episodeCount !== undefined && Number(p.episodeCount) > 0
        ? clampInt(p.episodeCount, 0, 0, 10000)
        : clampInt(prev.episodeCount, 0, 0, 10000),
    sourceKey: String(p.sourceKey || prev.sourceKey || "").trim(),
    sourceName: String(p.sourceName || prev.sourceName || "").trim(),
    vodId: String(p.vodId || prev.vodId || "").trim(),
    lineName: String(p.lineName || prev.lineName || "").trim(),
    episodeIndex: nextEpIndex,
    episodeTitle: incomingEpTitle || String((sameEpisode ? prev.episodeTitle : "") || "").trim(),
    positionSec,
    durationSec,
    updatedAt: Date.now(),
  }
  const keys = Object.keys(current)
  if (keys.length > MAX_WATCH_PROGRESS_ENTRIES) {
    keys
      .sort(
        (a, b) =>
          Number((current[a] && current[a].updatedAt) || 0) -
          Number((current[b] && current[b].updatedAt) || 0)
      )
      .slice(0, keys.length - MAX_WATCH_PROGRESS_ENTRIES)
      .forEach((k) => delete current[k])
  }
  host.kv.set(WATCH_PROGRESS_KEY, current, { scope: "user" })
  return current
}

function removeWatchProgressRecord(payload) {
  const p = payload || {}
  const titleKey =
    String(p.titleKey || "").trim() || normalizeTitleForMatch(String(p.title || "").trim())
  const current = readWatchProgressMap()
  if (titleKey && current[titleKey]) {
    delete current[titleKey]
    host.kv.set(WATCH_PROGRESS_KEY, current, { scope: "user" })
  }
  return current
}

function clearWatchProgressRecords() {
  host.kv.delete(WATCH_PROGRESS_KEY, { scope: "user" })
  return {}
}

function makeSourceKey(api, fallbackKey, index) {
  const clean = String(fallbackKey || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
  if (clean) return clean
  try {
    const u = new URL(api)
    return `${u.hostname.replace(/[^a-zA-Z0-9]/g, "_")}_${index}`
  } catch {
    return `src_${index}`
  }
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
const BASE58_MAP = (() => {
  const m = new Int16Array(128).fill(-1)
  for (let i = 0; i < BASE58_ALPHABET.length; i++) {
    m[BASE58_ALPHABET.charCodeAt(i)] = i
  }
  return m
})()

function tryDecodeBase64Utf8(text) {
  const clean = text.replace(/\s+/g, "")
  if (!clean || clean.length < 16 || clean.length % 4 === 1) return ""
  if (!/^[A-Za-z0-9+/=_-]+$/.test(clean)) return ""
  try {
    const std = clean.replace(/-/g, "+").replace(/_/g, "/")
    const padded = std.length % 4 === 0 ? std : std + "=".repeat(4 - (std.length % 4))
    const bin = atob(padded)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder("utf-8").decode(bytes).trim()
  } catch {
    return ""
  }
}

function tryDecodeBase58Utf8(text) {
  const s = text.replace(/\s+/g, "")
  if (!s || s.length < 16) return ""
  let zeros = 0
  while (zeros < s.length && s[zeros] === "1") zeros++

  const CHUNK = 9
  const chunks = []
  const lens = []
  for (let i = zeros; i < s.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, s.length)
    let val = 0
    for (let j = i; j < end; j++) {
      const code = s.charCodeAt(j)
      if (code >= 128) return ""
      const digit = BASE58_MAP[code]
      if (digit < 0) return ""
      val = val * 58 + digit
    }
    chunks.push(BigInt(val))
    lens.push(end - i)
  }

  let bigVal = 0n
  if (chunks.length > 0) {
    const powCache = new Map()
    const pow58 = (n) => {
      if (powCache.has(n)) return powCache.get(n)
      const p = 58n ** BigInt(n)
      powCache.set(n, p)
      return p
    }
    const combine = (l, r) => {
      if (l === r) return { v: chunks[l], len: lens[l] }
      const mid = (l + r) >> 1
      const left = combine(l, mid)
      const right = combine(mid + 1, r)
      return {
        v: left.v * pow58(right.len) + right.v,
        len: left.len + right.len,
      }
    }
    bigVal = combine(0, chunks.length - 1).v
  }

  let hex = bigVal === 0n ? "" : bigVal.toString(16)
  if (hex.length % 2 === 1) hex = "0" + hex
  const bytes = new Uint8Array(zeros + hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[zeros + (i >> 1)] = parseInt(hex.slice(i, i + 2), 16)
  }

  try {
    return new TextDecoder("utf-8").decode(bytes).trim()
  } catch {
    return ""
  }
}

function isMacCmsApiPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false
  if (Array.isArray(data.list)) {
    if (data.list.length === 0 && (data.page !== undefined || data.pagecount !== undefined || data.code !== undefined)) {
      return true
    }
    if (data.list.some((it) => it && typeof it === "object" && (it.vod_id !== undefined || it.vod_name !== undefined || it.type_name !== undefined))) {
      return true
    }
  }
  if (Array.isArray(data.class) && (data.code !== undefined || data.msg !== undefined)) {
    return true
  }
  return false
}

function parseSourcesFromPayload(rawText) {
  let text = String(rawText || "").trim()
  if (!text) return []

  // 兼容加密/编码订阅（如 LunaTV-config.txt 的 Base58 编码或 Base64 编码 JSON）
  if (!text.startsWith("{") && !text.startsWith("[") && !/^https?:\/\//i.test(text)) {
    const b64 = tryDecodeBase64Utf8(text)
    if (b64 && (b64.startsWith("{") || b64.startsWith("["))) {
      text = b64
    } else {
      const b58 = tryDecodeBase58Utf8(text)
      if (b58 && (b58.startsWith("{") || b58.startsWith("["))) {
        text = b58
      }
    }
  }

  const results = []
  const pushSource = (key, name, api, detail) => {
    const normalized = normalizeApiUrl(api)
    if (!normalized) return
    const idx = results.length + 1
    results.push({
      key: makeSourceKey(normalized, key, idx),
      name: String(name || "").trim() || new URL(normalized).hostname,
      api: normalized,
      detail: detail ? normalizeApiUrl(detail) : "",
    })
  }

  // 1) 尝试按 JSON 解析（兼容 MoonTV / LibreTV / LunaTV / TVBox / 数组）
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const data = JSON.parse(text)
      if (Array.isArray(data)) {
        for (const item of data) {
          if (typeof item === "string") {
            pushSource("", "", item)
          } else if (item && typeof item === "object") {
            pushSource(
              item.key || item.id,
              item.name || item.title,
              item.api || item.url || item.ext,
              item.detail
            )
          }
        }
        return dedupeSources(results)
      }
      if (data && typeof data === "object") {
        const mapObj = data.api_site || data.apiSites || data.sources
        if (mapObj && typeof mapObj === "object" && !Array.isArray(mapObj)) {
          for (const [k, v] of Object.entries(mapObj)) {
            if (typeof v === "string") {
              pushSource(k, k, v)
            } else if (v && typeof v === "object") {
              pushSource(v.key || k, v.name || k, v.api || v.url, v.detail)
            }
          }
        }
        const listArr = Array.isArray(data.sites)
          ? data.sites
          : Array.isArray(data.list)
            ? data.list
            : Array.isArray(data.sources)
              ? data.sources
              : null
        if (listArr) {
          for (const item of listArr) {
            if (!item || typeof item !== "object") continue
            const api = item.api || item.url
            if (typeof api === "string" && /^https?:\/\//i.test(api.trim())) {
              pushSource(item.key || item.id, item.name || item.title, api, item.detail)
            }
          }
        }
        if (results.length > 0) {
          return dedupeSources(results)
        }
      }
    } catch {
      // 非 JSON，降级按行解析
    }
  }

  // 2) 文本按行解析：支持 "名称,https://..." 或 "名称|https://..." 或直接 "https://..."
  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#") || line.startsWith("//")) continue
    let name = ""
    let api = ""
    const sepMatch = line.match(/^([^,|]+)[,|]\s*(https?:\/\/\S+)$/i)
    if (sepMatch) {
      name = sepMatch[1].trim()
      api = sepMatch[2].trim()
    } else if (/^https?:\/\//i.test(line)) {
      api = line
    }
    if (api) {
      pushSource("", name, api)
    }
  }
  return dedupeSources(results)
}

function dedupeSources(list) {
  const seenApi = new Set()
  const seenKey = new Set()
  const out = []
  for (const item of list) {
    if (!item || !item.api || seenApi.has(item.api)) continue
    seenApi.add(item.api)
    let key = item.key || makeSourceKey(item.api, "", out.length + 1)
    let suffix = 2
    while (seenKey.has(key)) {
      key = `${item.key}_${suffix++}`
    }
    seenKey.add(key)
    out.push({ ...item, key })
  }
  return out
}

function parseSubscriptionBody(sub, body) {
  const parsed = parseSourcesFromPayload(body)
  if (parsed.length > 0) {
    return {
      kind: "bundle",
      sources: parsed.map((s) => ({
        ...s,
        originId: sub.id,
        originName: sub.name,
      })),
    }
  }

  // 自动识别单个苹果CMS VOD 接口（如直接填入 https://.../api.php/provide/vod）
  try {
    const json = JSON.parse(String(body || "").trim())
    if (isMacCmsApiPayload(json)) {
      const cleanUrl = sub.url.replace(/[?&](ac|pg|wd|ids|t)=[^&]*/gi, "").replace(/[?&]+$/, "")
      const api = normalizeApiUrl(cleanUrl) || sub.url
      return {
        kind: "direct",
        sources: [
          {
            key: makeSourceKey(api, sub.id, 1),
            name: sub.name || new URL(api).hostname,
            api,
            detail: "",
            originId: sub.id,
            originName: sub.name,
          },
        ],
      }
    }
  } catch {
    // ignore
  }

  return { kind: "unknown", sources: [] }
}

async function fetchSingleSubscription(sub, timeoutMs) {
  try {
    const res = await host.fetch(sub.url, {
      timeoutMs: Math.max(timeoutMs, 10000),
      headers: {
        Accept: "application/json, text/plain, */*",
        "User-Agent": DEFAULT_UA,
      },
    })
    if (!res.ok) {
      return {
        url: sub.url,
        sources: [],
        syncedAt: Date.now(),
        error: `HTTP ${res.status}`,
        kind: "unknown",
      }
    }
    const body = await res.text()
    let parsed = parseSubscriptionBody(sub, body)

    // 部分苹果CMS不带参数默认输出 XML，尝试补 ?ac=list 探测一次 JSON
    if (parsed.sources.length === 0 && /\/provide\/vod/i.test(sub.url)) {
      try {
        const probeRes = await host.fetch(buildMacCmsUrl(sub.url, { ac: "list", pg: 1 }), {
          timeoutMs: Math.min(timeoutMs, 6000),
          headers: { Accept: "application/json, text/plain, */*", "User-Agent": DEFAULT_UA },
        })
        if (probeRes.ok) {
          const probeBody = await probeRes.text()
          parsed = parseSubscriptionBody(sub, probeBody)
        }
      } catch {
        // ignore
      }
    }

    if (parsed.sources.length === 0) {
      return {
        url: sub.url,
        sources: [],
        syncedAt: Date.now(),
        error: "未解析到有效的影视源 API",
        kind: "unknown",
      }
    }
    return {
      url: sub.url,
      sources: parsed.sources,
      syncedAt: Date.now(),
      error: "",
      kind: parsed.kind,
    }
  } catch (err) {
    return {
      url: sub.url,
      sources: [],
      syncedAt: Date.now(),
      error: err && err.message ? err.message : String(err),
      kind: "unknown",
    }
  }
}

function rankSourcesByProbe(sources, probeMap) {
  return [...sources].sort((a, b) => {
    const pa = probeMap[a.key]
    const pb = probeMap[b.key]
    const score = (p) => {
      if (!p) return 1 // 未检测排在已确认可用之后、已确认失效之前
      if (p.ok && p.streamOk) return 3
      if (p.ok) return 2
      return 0
    }
    const sa = score(pa)
    const sb = score(pb)
    if (sa !== sb) return sb - sa
    if (pa && pb && pa.ok && pb.ok) {
      const la = Number(pa.latencyMs || 99999)
      const lb = Number(pb.latencyMs || 99999)
      if (la !== lb) return la - lb
    }
    return 0
  })
}

function assembleState(cfg, cacheMap, probeMap) {
  const disabledSet = new Set(cfg.disabledSourceKeys || [])
  const remoteList = []
  const errorMessages = []
  let latestSyncedAt = 0

  const hydratedSubs = cfg.subscriptions.map((sub) => {
    const entry = cacheMap[sub.id]
    const validEntry = entry && entry.url === sub.url ? entry : null
    const subSources = validEntry && Array.isArray(validEntry.sources) ? validEntry.sources : []
    const syncedAt = validEntry ? Number(validEntry.syncedAt || 0) : 0
    const error = validEntry ? String(validEntry.error || "") : ""
    const kind = (validEntry && validEntry.kind) || "bundle"

    if (syncedAt > latestSyncedAt) latestSyncedAt = syncedAt
    if (sub.enabled) {
      for (const s of subSources) {
        remoteList.push({
          ...s,
          originId: sub.id,
          originName: sub.name,
        })
      }
      if (error) {
        errorMessages.push(`${sub.name}：${error}`)
      }
    }

    return {
      ...sub,
      sourceCount: subSources.length,
      syncedAt,
      error,
      kind,
    }
  })

  const customParsed = parseSourcesFromPayload(cfg.customSources).map((s) => ({
    ...s,
    originId: "custom",
    originName: "自定义源",
  }))

  const dedupedAll = dedupeSources([...customParsed, ...remoteList]).map((s) => ({
    ...s,
    enabled: !disabledSet.has(s.key),
    probe: probeMap[s.key] || null,
  }))

  const enabledSources = rankSourcesByProbe(
    dedupedAll.filter((s) => s.enabled),
    probeMap
  )

  return {
    config: cfg,
    subscriptions: hydratedSubs,
    allSources: dedupedAll,
    sources: enabledSources,
    probeMap,
    watchProgress: readWatchProgressMap(),
    remoteError: errorMessages.join("；"),
    syncedAt: latestSyncedAt,
    hasConfig: Boolean(cfg.subscriptions.length > 0 || cfg.customSources),
  }
}

function readCachedStateOnly() {
  const cfg = getConfig()
  const cacheMap = readSubCacheMap()
  const probeMap = readProbeCacheMap()
  return assembleState(cfg, cacheMap, probeMap)
}

async function loadAllSources(opts) {
  const forceRefresh = Boolean(opts && opts.forceRefresh)
  const targetSubId = String((opts && opts.subId) || "").trim()
  const cfg = getConfig()
  const cacheMap = readSubCacheMap()
  const probeMap = readProbeCacheMap()

  const toFetch = cfg.subscriptions.filter((sub) => {
    if (targetSubId) return sub.id === targetSubId
    if (!sub.enabled) return false
    if (forceRefresh) return true
    const cached = cacheMap[sub.id]
    return !cached || cached.url !== sub.url || !Array.isArray(cached.sources)
  })

  if (toFetch.length > 0) {
    // 并发批量拉取订阅地址
    for (let i = 0; i < toFetch.length; i += FETCH_BATCH_SIZE) {
      const chunk = toFetch.slice(i, i + FETCH_BATCH_SIZE)
      const results = await Promise.all(
        chunk.map((sub) => fetchSingleSubscription(sub, cfg.timeoutMs))
      )
      for (let j = 0; j < chunk.length; j++) {
        const sub = chunk[j]
        const nextEntry = results[j]
        // 若刷新临时失败且之前有可用缓存，在非强制或保留旧源时给出错误提示
        const prev = cacheMap[sub.id]
        if (
          nextEntry.error &&
          !forceRefresh &&
          prev &&
          prev.url === sub.url &&
          Array.isArray(prev.sources) &&
          prev.sources.length > 0
        ) {
          cacheMap[sub.id] = { ...prev, error: nextEntry.error }
        } else {
          cacheMap[sub.id] = nextEntry
        }
      }
    }
    writeSubCacheMap(cacheMap)
  }

  return assembleState(cfg, cacheMap, probeMap)
}

function buildMacCmsUrl(baseApi, params) {
  const u = new URL(baseApi)
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== "") {
      u.searchParams.set(k, String(v))
    }
  }
  return u.toString()
}

function stripHtml(text) {
  return String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function normalizeTitleForMatch(title) {
  return String(title || "")
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_:：()（）【】[\]《》"'“”‘’!！?？,，.。]+/g, "")
}

function isWebPlayerPageUrl(url) {
  return (
    /\.(html?|shtml)(\?|$)/i.test(url) ||
    /\/share\/[A-Za-z0-9_-]{6,}(\?|$)/i.test(url)
  )
}

function isDirectMediaStreamUrl(url) {
  return /\.(m3u8|mp4|mkv|flv|ts|webm|m4v)(\?|$)/i.test(url)
}

function parsePlayLines(vodPlayFrom, vodPlayUrl) {
  const fromList = String(vodPlayFrom || "")
    .split("$$$")
    .map((s) => s.trim())
  const urlGroups = String(vodPlayUrl || "").split("$$$")

  const lines = []
  for (let i = 0; i < urlGroups.length; i++) {
    const groupStr = String(urlGroups[i] || "").trim()
    if (!groupStr) continue
    const lineName = fromList[i] || `线路 ${i + 1}`
    const rawEpisodes = groupStr.split("#").filter(Boolean)
    const episodes = []
    let hasDirectStream = false

    for (let j = 0; j < rawEpisodes.length; j++) {
      const seg = rawEpisodes[j].trim()
      if (!seg) continue
      const dollarIdx = seg.indexOf("$")
      let title = `第 ${j + 1} 集`
      let playUrl = seg
      if (dollarIdx >= 0) {
        title = seg.slice(0, dollarIdx).trim() || title
        playUrl = seg.slice(dollarIdx + 1).trim()
      }
      if (!/^https?:\/\//i.test(playUrl)) continue
      const isDirect = isDirectMediaStreamUrl(playUrl)
      if (!isDirect && isWebPlayerPageUrl(playUrl)) continue
      if (isDirect || /m3u8|mp4/i.test(lineName)) {
        hasDirectStream = true
      }
      episodes.push({
        id: `${i}_${j}`,
        title,
        url: playUrl,
      })
    }

    if (episodes.length > 0) {
      lines.push({
        name: lineName,
        isM3u8: hasDirectStream,
        episodes,
      })
    }
  }

  // 若该源已提供 m3u8/mp4 直连流线路，自动剔除网页解析类线路（如 hnyun / lzyun / kkyun）
  const directLines = lines.filter((l) => l.isM3u8)
  if (directLines.length > 0) {
    return directLines
  }
  return lines
}

function normalizeVodItem(raw, source) {
  const lines = parsePlayLines(raw.vod_play_from, raw.vod_play_url)
  const episodeCount = lines.reduce((max, l) => Math.max(max, l.episodes.length), 0)
  return {
    id: `${source.key}:${raw.vod_id}`,
    vodId: String(raw.vod_id ?? ""),
    sourceKey: source.key,
    sourceName: source.name,
    title: String(raw.vod_name || "").trim(),
    poster: String(raw.vod_pic || "").trim(),
    remarks: String(raw.vod_remarks || "").trim(),
    year: String(raw.vod_year || "").trim(),
    area: String(raw.vod_area || "").trim(),
    typeName: String(raw.type_name || "").trim(),
    actor: String(raw.vod_actor || "").trim(),
    director: String(raw.vod_director || "").trim(),
    blurb: stripHtml(raw.vod_content || raw.vod_blurb || ""),
    updatedAt: String(raw.vod_time || "").trim(),
    lines,
    episodeCount,
    hasPlayable: lines.length > 0,
  }
}

async function fetchJsonSafe(url, timeoutMs) {
  const res = await host.fetch(url, {
    timeoutMs,
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": DEFAULT_UA,
    },
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  const text = await res.text()
  return JSON.parse(text)
}

async function fetchBatchJson(requests) {
  const out = []
  for (let i = 0; i < requests.length; i += FETCH_BATCH_SIZE) {
    const chunk = requests.slice(i, i + FETCH_BATCH_SIZE)
    const responses = await host.fetch(chunk)
    for (let j = 0; j < responses.length; j++) {
      const r = responses[j]
      if (!r || !r.ok) {
        out.push({ ok: false, error: (r && r.error) || `HTTP ${r ? r.status : 0}` })
        continue
      }
      try {
        const text = await r.text()
        out.push({ ok: true, data: JSON.parse(text) })
      } catch (err) {
        out.push({ ok: false, error: err && err.message ? err.message : "JSON parse failed" })
      }
    }
  }
  return out
}

// 安全探测播放流地址连通性（避免拉取 >8MiB 媒体文件：m3u8 校验 #EXTM3U，直链媒体优先 HEAD）
async function probeStreamUrl(playUrl, timeoutMs) {
  const url = String(playUrl || "").trim()
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, latencyMs: 0, message: "无效地址" }
  }
  const limitMs = clampInt(timeoutMs, 4000, 1500, 8000)
  const isLikelyHls = /\.m3u8(\?|$)/i.test(url) || /m3u8/i.test(url)
  const t0 = Date.now()

  try {
    if (isLikelyHls) {
      const res = await host.fetch(url, {
        method: "GET",
        timeoutMs: limitMs,
        headers: {
          Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*",
          Range: "bytes=0-32767",
          "User-Agent": DEFAULT_UA,
        },
      })
      const latencyMs = Math.max(1, Date.now() - t0)
      if (!res.ok && res.status !== 206) {
        return { ok: false, latencyMs, message: `HTTP ${res.status}` }
      }
      const ct = String((res.headers && res.headers.get("content-type")) || "").toLowerCase()
      const body = (await res.text()).slice(0, 4096).trim()
      if (body.includes("#EXTM3U")) {
        return { ok: true, latencyMs, message: `${latencyMs}ms` }
      }
      if (ct.includes("video/") || ct.includes("octet-stream")) {
        return { ok: true, latencyMs, message: `${latencyMs}ms` }
      }
      if (/^<!doctype html|^<html/i.test(body)) {
        return { ok: false, latencyMs, message: "失效页(HTML)" }
      }
      return { ok: false, latencyMs, message: "非标准流" }
    }

    // MP4 / MKV / 其他直链：先用 HEAD 避免下载大体积视频体
    const headRes = await host.fetch(url, {
      method: "HEAD",
      timeoutMs: limitMs,
      headers: { "User-Agent": DEFAULT_UA },
    })
    const headLatency = Math.max(1, Date.now() - t0)
    if (headRes.ok) {
      const ct = String((headRes.headers && headRes.headers.get("content-type")) || "").toLowerCase()
      if (ct.includes("text/html")) {
        return { ok: false, latencyMs: headLatency, message: "失效页(HTML)" }
      }
      return { ok: true, latencyMs: headLatency, message: `${headLatency}ms` }
    }

    if (headRes.status === 405 || headRes.status === 403 || headRes.status === 400) {
      const rangeRes = await host.fetch(url, {
        method: "GET",
        timeoutMs: Math.max(1500, limitMs - headLatency),
        headers: {
          Range: "bytes=0-1023",
          "User-Agent": DEFAULT_UA,
        },
      })
      const totalLatency = Math.max(1, Date.now() - t0)
      if (rangeRes.status === 206 || rangeRes.ok) {
        return { ok: true, latencyMs: totalLatency, message: `${totalLatency}ms` }
      }
      return { ok: false, latencyMs: totalLatency, message: `HTTP ${rangeRes.status}` }
    }

    return { ok: false, latencyMs: headLatency, message: `HTTP ${headRes.status}` }
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - t0)
    const rawMsg = err && err.message ? err.message : String(err)
    const isTimeout = /timeout|deadline|timed out/i.test(rawMsg)
    const isTooLarge = /413|exceeds/i.test(rawMsg)
    // 若因响应超过 8MiB 触发 413，说明真实视频流已在传输字节，实为可播放直链
    if (isTooLarge) {
      return { ok: true, latencyMs, message: `${latencyMs}ms` }
    }
    return {
      ok: false,
      latencyMs,
      message: isTimeout ? "连接超时" : "连接失败",
    }
  }
}

module.exports = {
  actions: {
    async getConfig() {
      // 仅读本地 KV 与缓存，确保页面与设置弹窗秒开
      return readCachedStateOnly()
    },

    async saveConfig(payload) {
      saveUserConfig(payload || {})
      return loadAllSources({ forceRefresh: Boolean(payload && payload.forceRefresh) })
    },

    async addSubscription(payload) {
      const rawUrlInput = String((payload && payload.url) || "").trim()
      const customName = String((payload && payload.name) || "").trim()
      if (!rawUrlInput) {
        throw new Error("请输入有效的订阅地址（http/https）")
      }

      const prev = getConfig()
      const nextSubs = [...prev.subscriptions]
      const existingUrls = new Set(nextSubs.map((s) => s.url))

      // 支持一次粘贴多行订阅地址或 "名称,https://..."
      const lines = rawUrlInput
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)

      const addedIds = []
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        let lineName = lines.length === 1 ? customName : ""
        let lineUrl = line
        const sepMatch = line.match(/^([^,|]+)[,|]\s*(https?:\/\/\S+)$/i)
        if (sepMatch) {
          lineName = lineName || sepMatch[1].trim()
          lineUrl = sepMatch[2].trim()
        }
        const normalizedUrl = normalizeApiUrl(lineUrl)
        if (!normalizedUrl) continue
        if (existingUrls.has(normalizedUrl)) continue
        existingUrls.add(normalizedUrl)
        const id = makeSubId(normalizedUrl)
        nextSubs.push({
          id,
          name: lineName || inferSubscriptionName(normalizedUrl, nextSubs.length + 1),
          url: normalizedUrl,
          enabled: true,
        })
        addedIds.push(id)
      }

      if (addedIds.length === 0) {
        if (lines.some((l) => existingUrls.has(normalizeApiUrl(l)))) {
          throw new Error("该订阅地址已存在")
        }
        throw new Error("未识别到有效的 http/https 订阅地址")
      }

      writeConfig({ ...prev, subscriptions: nextSubs })
      return loadAllSources({ forceRefresh: false })
    },

    async toggleSubscription(payload) {
      const id = String((payload && payload.id) || "").trim()
      const enabled = Boolean(payload && payload.enabled)
      const prev = getConfig()
      const nextSubs = prev.subscriptions.map((s) => (s.id === id ? { ...s, enabled } : s))
      writeConfig({ ...prev, subscriptions: nextSubs })
      return loadAllSources({ forceRefresh: false })
    },

    async removeSubscription(payload) {
      const id = String((payload && payload.id) || "").trim()
      const prev = getConfig()
      const nextSubs = prev.subscriptions.filter((s) => s.id !== id)
      writeConfig({ ...prev, subscriptions: nextSubs })
      const cacheMap = readSubCacheMap()
      if (cacheMap[id]) {
        delete cacheMap[id]
        writeSubCacheMap(cacheMap)
      }
      return readCachedStateOnly()
    },

    async refreshSubscription(payload) {
      const id = String((payload && payload.id) || "").trim()
      if (id) {
        return loadAllSources({ forceRefresh: true, subId: id })
      }
      return loadAllSources({ forceRefresh: true })
    },

    async syncSubscription() {
      return loadAllSources({ forceRefresh: true })
    },

    async toggleSourceEnabled(payload) {
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const enabled = Boolean(payload && payload.enabled)
      if (!sourceKey) return readCachedStateOnly()
      const prev = getConfig()
      const set = new Set(prev.disabledSourceKeys)
      if (enabled) {
        set.delete(sourceKey)
      } else {
        set.add(sourceKey)
      }
      writeConfig({ ...prev, disabledSourceKeys: [...set] })
      return readCachedStateOnly()
    },

    async batchSetSourcesEnabled(payload) {
      const keys = Array.isArray(payload && payload.sourceKeys) ? payload.sourceKeys : []
      const enabled = Boolean(payload && payload.enabled)
      const resetAll = Boolean(payload && payload.resetAll)
      const prev = getConfig()
      const set = resetAll ? new Set() : new Set(prev.disabledSourceKeys)
      for (const rawKey of keys) {
        const k = String(rawKey || "").trim()
        if (!k) continue
        if (enabled) set.delete(k)
        else set.add(k)
      }
      writeConfig({ ...prev, disabledSourceKeys: [...set] })
      return readCachedStateOnly()
    },

    async clearProbeCache() {
      host.kv.delete(PROBE_CACHE_KEY, { scope: "user" })
      return readCachedStateOnly()
    },

    async getSources() {
      return loadAllSources({ forceRefresh: false })
    },

    // 探测单个订阅影视源接口及播放流可用性（用于设置页批量测速 & 首页快速优选）
    async probeSource(payload) {
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const checkStream = payload && payload.checkStream !== undefined ? Boolean(payload.checkStream) : true
      const state = await loadAllSources({ forceRefresh: false })
      const src = state.allSources.find((s) => s.key === sourceKey)
      if (!src) {
        throw new Error("未找到指定的影视源")
      }

      const probeTimeout = Math.min(state.config.timeoutMs, 5500)
      const t0 = Date.now()
      try {
        const data = await fetchJsonSafe(
          buildMacCmsUrl(src.api, { ac: "detail", pg: 1 }),
          probeTimeout
        )
        const apiLatencyMs = Math.max(1, Date.now() - t0)
        const list = Array.isArray(data && data.list) ? data.list : []
        if (list.length === 0) {
          const entry = {
            ok: false,
            streamOk: false,
            status: "unavailable",
            latencyMs: apiLatencyMs,
            message: "无片源数据",
            checkedAt: Date.now(),
          }
          updateProbeCache({ [sourceKey]: entry })
          return { sourceKey, ...entry }
        }

        const sampleVod = list
          .filter((r) => r && r.vod_name)
          .map((r) => normalizeVodItem(r, src))
          .find((v) => v.lines.length > 0 && v.lines[0].episodes.length > 0)

        if (!sampleVod) {
          const entry = {
            ok: false,
            streamOk: false,
            status: "unavailable",
            latencyMs: apiLatencyMs,
            message: "无直连播放源",
            checkedAt: Date.now(),
          }
          updateProbeCache({ [sourceKey]: entry })
          return { sourceKey, ...entry }
        }

        if (!checkStream) {
          const entry = {
            ok: true,
            streamOk: true,
            status: "available",
            latencyMs: apiLatencyMs,
            message: `${apiLatencyMs}ms`,
            checkedAt: Date.now(),
          }
          updateProbeCache({ [sourceKey]: entry })
          return { sourceKey, ...entry }
        }

        const sampleUrl = sampleVod.lines[0].episodes[0].url
        const streamRes = await probeStreamUrl(sampleUrl, 3800)
        const entry = {
          ok: true,
          streamOk: Boolean(streamRes.ok),
          status: streamRes.ok ? "available" : "degraded",
          latencyMs: apiLatencyMs,
          streamLatencyMs: streamRes.latencyMs,
          message: streamRes.ok ? `${apiLatencyMs}ms` : `接口 ${apiLatencyMs}ms · 流${streamRes.message}`,
          checkedAt: Date.now(),
        }
        updateProbeCache({ [sourceKey]: entry })
        return { sourceKey, ...entry }
      } catch (err) {
        const latencyMs = Math.max(1, Date.now() - t0)
        const rawMsg = err && err.message ? err.message : String(err)
        const entry = {
          ok: false,
          streamOk: false,
          status: "unavailable",
          latencyMs,
          message: /timeout|deadline|timed out/i.test(rawMsg)
            ? "请求超时"
            : rawMsg.startsWith("HTTP ")
              ? rawMsg
              : "接口不可用",
          checkedAt: Date.now(),
        }
        updateProbeCache({ [sourceKey]: entry })
        return { sourceKey, ...entry }
      }
    },

    // 探测某部影片特定来源及其播放线路的真实可用性与延迟（用于影片详情换源弹窗）
    async probeVodSource(payload) {
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const vodId = String((payload && payload.vodId) || "").trim()
      if (!sourceKey || !vodId) {
        throw new Error("缺少 sourceKey 或 vodId")
      }

      const state = await loadAllSources({ forceRefresh: false })
      const src = state.allSources.find((s) => s.key === sourceKey)
      if (!src) {
        return {
          sourceKey,
          vodId,
          ok: false,
          status: "unavailable",
          latencyMs: 0,
          message: "源不存在",
          lineResults: {},
          detail: null,
        }
      }

      const t0 = Date.now()
      let detail = payload && payload.detail && Array.isArray(payload.detail.lines) && payload.detail.lines.length > 0
        ? payload.detail
        : null

      try {
        if (!detail) {
          const data = await fetchJsonSafe(
            buildMacCmsUrl(src.api, { ac: "detail", ids: vodId }),
            Math.min(state.config.timeoutMs, 6000)
          )
          const raw = Array.isArray(data && data.list) ? data.list[0] : null
          if (!raw) {
            return {
              sourceKey,
              vodId,
              ok: false,
              status: "unavailable",
              latencyMs: Math.max(1, Date.now() - t0),
              message: "未找到影片",
              lineResults: {},
              detail: null,
            }
          }
          detail = normalizeVodItem(raw, src)
        }

        const lines = Array.isArray(detail.lines) ? detail.lines : []
        if (lines.length === 0) {
          return {
            sourceKey,
            vodId,
            ok: false,
            status: "unavailable",
            latencyMs: Math.max(1, Date.now() - t0),
            message: "无直连剧集",
            lineResults: {},
            detail,
          }
        }

        // 并发探测前 3 条播放线路的首集地址
        const probeTargets = lines.slice(0, 3)
        const probeResults = await Promise.all(
          probeTargets.map((line) => {
            const firstEp = line.episodes && line.episodes[0]
            return firstEp ? probeStreamUrl(firstEp.url, 4000) : Promise.resolve({ ok: false, latencyMs: 0, message: "无剧集" })
          })
        )

        const lineResults = {}
        let bestLatency = Infinity
        let anyOk = false
        let firstFailMsg = "流不可用"

        for (let i = 0; i < probeResults.length; i++) {
          const r = probeResults[i]
          lineResults[String(i)] = r
          if (r.ok) {
            anyOk = true
            if (r.latencyMs > 0 && r.latencyMs < bestLatency) {
              bestLatency = r.latencyMs
            }
          } else if (i === 0 && r.message) {
            firstFailMsg = r.message
          }
        }

        const totalLatency = Number.isFinite(bestLatency)
          ? bestLatency
          : Math.max(1, Date.now() - t0)

        updateProbeCache({
          [sourceKey]: {
            ok: true,
            streamOk: anyOk,
            status: anyOk ? "available" : "degraded",
            latencyMs: totalLatency,
            message: anyOk ? `${totalLatency}ms` : firstFailMsg,
            checkedAt: Date.now(),
          },
        })

        return {
          sourceKey,
          vodId,
          ok: anyOk,
          status: anyOk ? "available" : "unavailable",
          latencyMs: totalLatency,
          message: anyOk ? `${totalLatency}ms` : firstFailMsg,
          lineResults,
          detail,
        }
      } catch (err) {
        const latencyMs = Math.max(1, Date.now() - t0)
        const rawMsg = err && err.message ? err.message : String(err)
        const msg = /timeout|deadline|timed out/i.test(rawMsg) ? "接口超时" : "接口失败"
        updateProbeCache({
          [sourceKey]: {
            ok: false,
            streamOk: false,
            status: "unavailable",
            latencyMs,
            message: msg,
            checkedAt: Date.now(),
          },
        })
        return {
          sourceKey,
          vodId,
          ok: false,
          status: "unavailable",
          latencyMs,
          message: msg,
          lineResults: {},
          detail: null,
        }
      }
    },

    // 从其他已启用订阅源中自动匹配同名影片（让默认浏览点开的影片也能一键换源和探测）
    async matchMovieSources(payload) {
      const title = String((payload && payload.title) || "").trim()
      const year = String((payload && payload.year) || "").trim()
      const excludeKey = String((payload && payload.excludeSourceKey) || "").trim()
      const targetKey = normalizeTitleForMatch(title)
      if (!title || !targetKey) {
        return { variants: [] }
      }

      const state = await loadAllSources({ forceRefresh: false })
      const candidates = state.sources
        .filter((s) => s.key !== excludeKey)
        .slice(0, Math.max(state.config.maxSources, 16))

      if (candidates.length === 0) {
        return { variants: [] }
      }

      const requests = candidates.map((src) => ({
        url: buildMacCmsUrl(src.api, { ac: "detail", wd: title, pg: 1 }),
        timeoutMs: Math.min(state.config.timeoutMs, 5500),
        headers: {
          Accept: "application/json, text/plain, */*",
          "User-Agent": DEFAULT_UA,
        },
      }))

      const batchResults = await fetchBatchJson(requests)
      const matched = []

      for (let i = 0; i < candidates.length; i++) {
        const src = candidates[i]
        const res = batchResults[i]
        if (!res || !res.ok || !res.data || !Array.isArray(res.data.list)) continue

        // 每个源挑选最匹配的一条（优先规范化标题完全一致，其次年份一致）
        let bestItem = null
        for (const raw of res.data.list) {
          if (!raw || !raw.vod_name) continue
          const norm = normalizeVodItem(raw, src)
          if (!norm.title || !norm.hasPlayable) continue
          const itemKey = normalizeTitleForMatch(norm.title)
          if (itemKey === targetKey) {
            if (!bestItem || (year && norm.year === year && bestItem.year !== year)) {
              bestItem = norm
            }
          }
        }
        if (bestItem) {
          matched.push(bestItem)
        }
      }

      return { variants: matched }
    },

    async search(payload) {
      const keyword = String((payload && payload.keyword) || "").trim()
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const page = clampInt(payload && payload.page, 1, 1, 50)
      const pageSize = clampInt(payload && payload.pageSize, 24, 1, 60)

      const state = await loadAllSources({ forceRefresh: false })
      const { sources, allSources, remoteError, config: cfg, probeMap } = state

      if (!keyword) {
        return { items: [], total: 0, hasMore: false, sources, allSources, probeMap, notice: remoteError || "" }
      }
      if (sources.length === 0) {
        return {
          items: [],
          total: 0,
          hasMore: false,
          sources: [],
          allSources,
          probeMap,
          notice:
            allSources.length > 0
              ? "当前所有订阅源均已被禁用，请在右上角「订阅设置」中启用。"
              : remoteError || "尚未配置影视订阅源，请点击右上角「订阅设置」添加订阅地址。",
        }
      }

      const targetSources = sourceKey
        ? allSources.filter((s) => s.key === sourceKey)
        : sources.slice(0, cfg.maxSources)

      if (targetSources.length === 0) {
        return { items: [], total: 0, hasMore: false, sources, allSources, probeMap, notice: "指定的订阅源不存在" }
      }

      const requests = targetSources.map((src) => ({
        url: buildMacCmsUrl(src.api, { ac: "detail", wd: keyword, pg: page }),
        timeoutMs: cfg.timeoutMs,
        headers: {
          Accept: "application/json, text/plain, */*",
          "User-Agent": DEFAULT_UA,
        },
      }))

      const batchResults = await fetchBatchJson(requests)
      const allItems = []
      const sourceCounts = {}
      let failedCount = 0
      let anyHasMore = false

      for (let i = 0; i < targetSources.length; i++) {
        const src = targetSources[i]
        const res = batchResults[i]
        if (!res || !res.ok || !res.data || !Array.isArray(res.data.list)) {
          failedCount++
          continue
        }
        const list = res.data.list
        const pageCount = Number(res.data.pagecount || 1)
        if (page < pageCount && list.length > 0) anyHasMore = true
        if (list.length > 0) {
          sourceCounts[src.key] = Number(res.data.total || list.length)
        }

        for (const raw of list) {
          if (!raw || !raw.vod_name) continue
          const normalized = normalizeVodItem(raw, src)
          if (normalized.title) {
            allItems.push(normalized)
          }
        }
      }

      const lowerKw = keyword.toLowerCase()
      allItems.sort((a, b) => {
        const aExact = a.title.toLowerCase() === lowerKw ? 1 : 0
        const bExact = b.title.toLowerCase() === lowerKw ? 1 : 0
        if (aExact !== bExact) return bExact - aExact
        const aPlay = a.hasPlayable ? 1 : 0
        const bPlay = b.hasPlayable ? 1 : 0
        if (aPlay !== bPlay) return bPlay - aPlay
        return b.updatedAt.localeCompare(a.updatedAt)
      })

      const noticeParts = []
      if (remoteError && page === 1) noticeParts.push(remoteError)
      if (failedCount > 0 && failedCount < targetSources.length && page === 1) {
        noticeParts.push(`已查询 ${targetSources.length} 个源（${failedCount} 个无响应）`)
      } else if (failedCount === targetSources.length && page === 1) {
        noticeParts.push("当前查询源均无响应，可在「订阅设置 → 源测速」中探测并禁用失效源")
      }

      return {
        items: sourceKey ? allItems.slice(0, pageSize) : allItems,
        total: allItems.length,
        hasMore: Boolean(anyHasMore && allItems.length > 0),
        sourceCounts,
        sources,
        allSources,
        probeMap,
        watchProgress: state.watchProgress,
        notice: noticeParts.join("；"),
      }
    },

    async listLatest(payload) {
      const requestedKey = String((payload && payload.sourceKey) || "").trim()
      const page = clampInt(payload && payload.page, 1, 1, 100)
      const pageSize = clampInt(payload && payload.pageSize, 24, 1, 48)

      const state = await loadAllSources({ forceRefresh: false })
      const { sources, allSources, remoteError, config: cfg, probeMap } = state

      if (sources.length === 0) {
        return {
          items: [],
          total: 0,
          hasMore: false,
          sources: [],
          allSources,
          probeMap,
          notice:
            allSources.length > 0
              ? "当前所有订阅源均已被禁用，请在右上角「订阅设置」中启用。"
              : remoteError || "请点击右上角「订阅设置」添加远程订阅地址或自定义影视源。",
        }
      }

      const explicitSrc = requestedKey ? allSources.find((s) => s.key === requestedKey) : null
      const candidates = explicitSrc ? [explicitSrc] : sources.slice(0, Math.min(4, sources.length))

      let lastErrMsg = ""
      const failedPatch = {}

      for (let i = 0; i < candidates.length; i++) {
        const src = candidates[i]
        const t0 = Date.now()
        try {
          const data = await fetchJsonSafe(
            buildMacCmsUrl(src.api, { ac: "detail", pg: page }),
            cfg.timeoutMs
          )
          const latencyMs = Math.max(1, Date.now() - t0)
          const list = Array.isArray(data && data.list) ? data.list : []
          const items = list
            .filter((raw) => raw && raw.vod_name)
            .map((raw) => normalizeVodItem(raw, src))
            .slice(0, pageSize)

          // 默认优选模式下若首个源返回空列表，自动尝试下一个源
          if (!explicitSrc && page === 1 && items.length === 0 && i < candidates.length - 1) {
            failedPatch[src.key] = {
              ok: false,
              streamOk: false,
              status: "unavailable",
              latencyMs,
              message: "无片源数据",
              checkedAt: Date.now(),
            }
            continue
          }

          if (!probeMap[src.key] || !probeMap[src.key].ok) {
            failedPatch[src.key] = {
              ok: true,
              streamOk: Boolean(probeMap[src.key] && probeMap[src.key].streamOk),
              status: "available",
              latencyMs,
              message: `${latencyMs}ms`,
              checkedAt: Date.now(),
            }
          }
          if (Object.keys(failedPatch).length > 0) {
            updateProbeCache(failedPatch)
          }

          const pageCount = Number((data && data.pagecount) || 1)
          const total = Number((data && data.total) || items.length)
          const fallbackNote =
            !explicitSrc && i > 0 ? `已自动切换至可用源「${src.name}」` : ""

          return {
            items,
            total,
            hasMore: page < pageCount && items.length > 0,
            activeSourceKey: src.key,
            activeSourceName: src.name,
            sources,
            allSources,
            probeMap: { ...probeMap, ...failedPatch },
            watchProgress: state.watchProgress,
            notice: [remoteError, fallbackNote].filter(Boolean).join("；"),
          }
        } catch (err) {
          const latencyMs = Math.max(1, Date.now() - t0)
          lastErrMsg = err && err.message ? err.message : String(err)
          failedPatch[src.key] = {
            ok: false,
            streamOk: false,
            status: "unavailable",
            latencyMs,
            message: /timeout|deadline/i.test(lastErrMsg) ? "请求超时" : "不可用",
            checkedAt: Date.now(),
          }
        }
      }

      if (Object.keys(failedPatch).length > 0) {
        updateProbeCache(failedPatch)
      }

      const targetSrc = candidates[0]
      return {
        items: [],
        total: 0,
        hasMore: false,
        activeSourceKey: targetSrc ? targetSrc.key : "",
        activeSourceName: targetSrc ? targetSrc.name : "",
        sources,
        allSources,
        probeMap: { ...probeMap, ...failedPatch },
        notice: `源「${targetSrc ? targetSrc.name : ""}」拉取失败：${lastErrMsg || "无响应"}`,
      }
    },

    async getDetail(payload) {
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const vodId = String((payload && payload.vodId) || "").trim()
      if (!sourceKey || !vodId) {
        throw new Error("缺少 sourceKey 或 vodId")
      }
      const state = await loadAllSources({ forceRefresh: false })
      const src = state.allSources.find((s) => s.key === sourceKey)
      if (!src) {
        throw new Error("未找到对应的订阅源")
      }
      const data = await fetchJsonSafe(
        buildMacCmsUrl(src.api, { ac: "detail", ids: vodId }),
        state.config.timeoutMs
      )
      const raw = Array.isArray(data && data.list) ? data.list[0] : null
      if (!raw) {
        throw new Error("未获取到影片详情")
      }
      return normalizeVodItem(raw, src)
    },

    async saveWatchProgress(payload) {
      const watchProgress = saveWatchProgressRecord(payload || {})
      return { ok: true, watchProgress }
    },

    async removeWatchProgress(payload) {
      const watchProgress = removeWatchProgressRecord(payload || {})
      return { ok: true, watchProgress }
    },

    async clearWatchProgress() {
      const watchProgress = clearWatchProgressRecords()
      return { ok: true, watchProgress }
    },
  },
}
