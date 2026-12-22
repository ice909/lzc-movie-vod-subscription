// 第三方影视订阅插件后端（QuickJS-WASM 沙箱，零外部依赖）

const USER_CONFIG_KEY = "vod_sub:user_config_v1"
const SUB_CACHE_KEY = "vod_sub:remote_sources_v1"
const SUB_CACHE_TTL_SEC = 1800
const FETCH_BATCH_SIZE = 8

function clampInt(val, fallback, min, max) {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function getConfig() {
  const kvRes = host.kv.get(USER_CONFIG_KEY, { scope: "user" })
  const saved = kvRes && kvRes.found && kvRes.value && typeof kvRes.value === "object" ? kvRes.value : {}
  const fallbackSettings = (host.settings && typeof host.settings.all === "function" ? host.settings.all() : {}) || {}

  return {
    subscriptionUrl: String(
      saved.subscriptionUrl !== undefined ? saved.subscriptionUrl : fallbackSettings.subscriptionUrl || ""
    ).trim(),
    customSources: String(
      saved.customSources !== undefined ? saved.customSources : fallbackSettings.customSources || ""
    ).trim(),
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
      24
    ),
  }
}

function saveUserConfig(patch) {
  const prev = getConfig()
  const next = {
    subscriptionUrl:
      patch && patch.subscriptionUrl !== undefined
        ? String(patch.subscriptionUrl || "").trim()
        : prev.subscriptionUrl,
    customSources:
      patch && patch.customSources !== undefined
        ? String(patch.customSources || "").trim()
        : prev.customSources,
    timeoutMs:
      patch && patch.timeoutMs !== undefined
        ? clampInt(patch.timeoutMs, prev.timeoutMs, 1500, 20000)
        : prev.timeoutMs,
    maxSources:
      patch && patch.maxSources !== undefined
        ? clampInt(patch.maxSources, prev.maxSources, 1, 24)
        : prev.maxSources,
  }
  host.kv.set(USER_CONFIG_KEY, next, { scope: "user" })
  if (next.subscriptionUrl !== prev.subscriptionUrl) {
    host.kv.delete(SUB_CACHE_KEY, { scope: "user" })
  }
  return next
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

  // 每 9 位 Base58 打包成安全整数（58^9 < 2^53），再通过 BigInt 二分分治合并，QuickJS-WASM 下毫秒级完成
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
    if (!item.api || seenApi.has(item.api)) continue
    seenApi.add(item.api)
    let key = item.key
    let suffix = 2
    while (seenKey.has(key)) {
      key = `${item.key}_${suffix++}`
    }
    seenKey.add(key)
    out.push({ ...item, key })
  }
  return out
}

async function loadAllSources(forceRefresh) {
  const cfg = getConfig()
  let remoteSources = []
  let remoteError = ""
  let syncedAt = 0

  if (cfg.subscriptionUrl) {
    const cached = !forceRefresh ? host.kv.get(SUB_CACHE_KEY, { scope: "user" }) : { found: false }
    if (
      cached &&
      cached.found &&
      cached.value &&
      cached.value.url === cfg.subscriptionUrl &&
      Array.isArray(cached.value.sources)
    ) {
      remoteSources = cached.value.sources
      syncedAt = Number(cached.value.syncedAt || 0)
    } else {
      try {
        const res = await host.fetch(cfg.subscriptionUrl, {
          timeoutMs: Math.max(cfg.timeoutMs, 10000),
          headers: { Accept: "application/json, text/plain, */*" },
        })
        if (!res.ok) {
          remoteError = `订阅地址返回 HTTP ${res.status}`
        } else {
          const body = await res.text()
          remoteSources = parseSourcesFromPayload(body)
          syncedAt = Date.now()
          if (remoteSources.length === 0) {
            remoteError = "订阅内容中未解析到有效的影视源 API"
          } else {
            host.kv.set(
              SUB_CACHE_KEY,
              { url: cfg.subscriptionUrl, sources: remoteSources, syncedAt },
              { scope: "user", ttlSec: SUB_CACHE_TTL_SEC }
            )
          }
        }
      } catch (err) {
        remoteError = `拉取订阅失败：${err && err.message ? err.message : String(err)}`
      }
    }
  }

  const customSources = parseSourcesFromPayload(cfg.customSources)
  const sources = dedupeSources([...customSources, ...remoteSources])
  return { sources, remoteError, syncedAt, cfg }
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
      if (/\.(m3u8|mp4|mkv|flv|ts)(\?|$)/i.test(playUrl) || /m3u8/i.test(lineName)) {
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
        isM3u8: hasDirectStream || /m3u8/i.test(lineName),
        episodes,
      })
    }
  }

  lines.sort((a, b) => Number(b.isM3u8) - Number(a.isM3u8))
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
      "User-Agent": "Mozilla/5.0 (compatible; lzc-movie-plugin/1.1)",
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

function readCachedSourcesOnly() {
  const cfg = getConfig()
  let remoteSources = []
  let syncedAt = 0
  if (cfg.subscriptionUrl) {
    const cached = host.kv.get(SUB_CACHE_KEY, { scope: "user" })
    if (
      cached &&
      cached.found &&
      cached.value &&
      cached.value.url === cfg.subscriptionUrl &&
      Array.isArray(cached.value.sources)
    ) {
      remoteSources = cached.value.sources
      syncedAt = Number(cached.value.syncedAt || 0)
    }
  }
  const customSources = parseSourcesFromPayload(cfg.customSources)
  const sources = dedupeSources([...customSources, ...remoteSources])
  return { sources, syncedAt, cfg }
}

module.exports = {
  actions: {
    async getConfig() {
      // 仅读本地 KV 与缓存，绝不阻塞在远程拉取上，确保设置页秒开
      const { sources, syncedAt, cfg } = readCachedSourcesOnly()
      return {
        config: cfg,
        sources,
        remoteError: "",
        syncedAt,
        hasConfig: Boolean(cfg.subscriptionUrl || cfg.customSources),
      }
    },

    async saveConfig(payload) {
      saveUserConfig(payload || {})
      const { sources, remoteError, syncedAt, cfg } = await loadAllSources(true)
      return {
        config: cfg,
        sources,
        remoteError,
        syncedAt,
        hasConfig: Boolean(cfg.subscriptionUrl || cfg.customSources),
      }
    },

    async getSources() {
      const { sources, remoteError, syncedAt, cfg } = await loadAllSources(false)
      return {
        sources,
        remoteError,
        syncedAt,
        hasConfig: Boolean(cfg.subscriptionUrl || cfg.customSources),
      }
    },

    async syncSubscription() {
      const { sources, remoteError, syncedAt, cfg } = await loadAllSources(true)
      return {
        config: cfg,
        sources,
        remoteError,
        syncedAt,
        hasConfig: Boolean(cfg.subscriptionUrl || cfg.customSources),
      }
    },

    async search(payload) {
      const keyword = String((payload && payload.keyword) || "").trim()
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const page = clampInt(payload && payload.page, 1, 1, 50)
      const pageSize = clampInt(payload && payload.pageSize, 24, 1, 60)

      const { sources, remoteError, cfg } = await loadAllSources(false)
      if (!keyword) {
        return { items: [], total: 0, hasMore: false, sources, notice: remoteError || "" }
      }
      if (sources.length === 0) {
        return {
          items: [],
          total: 0,
          hasMore: false,
          sources: [],
          notice: remoteError || "尚未配置第三方订阅源，请先在订阅设置中填写订阅地址或自定义源。",
        }
      }

      const targetSources = sourceKey
        ? sources.filter((s) => s.key === sourceKey)
        : sources.slice(0, cfg.maxSources)

      if (targetSources.length === 0) {
        return { items: [], total: 0, hasMore: false, sources, notice: "指定的订阅源不存在" }
      }

      const requests = targetSources.map((src) => ({
        url: buildMacCmsUrl(src.api, { ac: "detail", wd: keyword, pg: page }),
        timeoutMs: cfg.timeoutMs,
        headers: {
          Accept: "application/json, text/plain, */*",
          "User-Agent": "Mozilla/5.0 (compatible; lzc-movie-plugin/1.1)",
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
        if (page < pageCount) anyHasMore = true
        sourceCounts[src.key] = list.length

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
      if (remoteError) noticeParts.push(remoteError)
      if (failedCount > 0 && failedCount < targetSources.length) {
        noticeParts.push(`已查询 ${targetSources.length} 个源（${failedCount} 个超时或不可用）`)
      } else if (failedCount === targetSources.length) {
        noticeParts.push("当前所有订阅源均无响应，请检查订阅地址或适当调大超时时间")
      }

      return {
        items: sourceKey ? allItems.slice(0, pageSize) : allItems,
        total: allItems.length,
        hasMore: Boolean(sourceKey && anyHasMore),
        sourceCounts,
        sources,
        notice: noticeParts.join("；"),
      }
    },

    async listLatest(payload) {
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const page = clampInt(payload && payload.page, 1, 1, 50)
      const pageSize = clampInt(payload && payload.pageSize, 20, 1, 40)

      const { sources, remoteError, cfg } = await loadAllSources(false)
      if (sources.length === 0) {
        return {
          items: [],
          total: 0,
          hasMore: false,
          sources: [],
          notice: remoteError || "请先在「订阅设置」中配置远程订阅地址或自定义源。",
        }
      }

      const src = (sourceKey && sources.find((s) => s.key === sourceKey)) || sources[0]
      try {
        const data = await fetchJsonSafe(
          buildMacCmsUrl(src.api, { ac: "detail", pg: page }),
          cfg.timeoutMs
        )
        const list = Array.isArray(data && data.list) ? data.list : []
        const items = list
          .filter((raw) => raw && raw.vod_name)
          .map((raw) => normalizeVodItem(raw, src))
          .slice(0, pageSize)
        const pageCount = Number((data && data.pagecount) || 1)
        const total = Number((data && data.total) || items.length)
        return {
          items,
          total,
          hasMore: page < pageCount && items.length > 0,
          activeSourceKey: src.key,
          sources,
          notice: remoteError || "",
        }
      } catch (err) {
        return {
          items: [],
          total: 0,
          hasMore: false,
          activeSourceKey: src.key,
          sources,
          notice: `源「${src.name}」拉取失败：${err && err.message ? err.message : String(err)}`,
        }
      }
    },

    async getDetail(payload) {
      const sourceKey = String((payload && payload.sourceKey) || "").trim()
      const vodId = String((payload && payload.vodId) || "").trim()
      if (!sourceKey || !vodId) {
        throw new Error("缺少 sourceKey 或 vodId")
      }
      const { sources, cfg } = await loadAllSources(false)
      const src = sources.find((s) => s.key === sourceKey)
      if (!src) {
        throw new Error("未找到对应的订阅源")
      }
      const data = await fetchJsonSafe(
        buildMacCmsUrl(src.api, { ac: "detail", ids: vodId }),
        cfg.timeoutMs
      )
      const raw = Array.isArray(data && data.list) ? data.list[0] : null
      if (!raw) {
        throw new Error("未获取到影片详情")
      }
      return normalizeVodItem(raw, src)
    },
  },
}
