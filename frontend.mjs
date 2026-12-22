import {
  Teleport,
  computed,
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue"

const MAX_PLAYLIST_ITEMS = 100
const PROBE_CONCURRENCY = 4

function normalizeTitleKey(title) {
  return String(title || "")
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_:：()（）【】[\]《》"'“”‘’!！?？,，.。]+/g, "")
}

function groupByTitle(items) {
  const map = new Map()
  for (const item of items) {
    const key = normalizeTitleKey(item.title) || item.id
    let group = map.get(key)
    if (!group) {
      group = {
        ...item,
        id: `group:${key}`,
        variants: [item],
      }
      map.set(key, group)
    } else {
      if (!group.variants.some((v) => v.id === item.id)) {
        group.variants.push(item)
      }
      if (!group.poster && item.poster) group.poster = item.poster
      if (!group.remarks && item.remarks) group.remarks = item.remarks
      if (!group.blurb && item.blurb) group.blurb = item.blurb
    }
  }
  return [...map.values()]
}

function formatSyncTime(ts) {
  if (!ts) return ""
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
  } catch {
    return ""
  }
}

function formatDurationClock(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, "0")
  const ss = String(s).padStart(2, "0")
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function isNearEpisodeCompletion(positionSec, durationSec) {
  const pos = Number(positionSec) || 0
  const dur = Number(durationSec) || 0
  if (dur <= 0 || pos <= 0) return false
  return (dur >= 90 && pos >= dur - 35 && pos / dur >= 0.92) || pos / dur >= 0.96
}

function formatEpisodeDisplayTitle(rawTitle) {
  const raw = String(rawTitle || "").trim()
  if (!raw) return ""
  // 综艺长日期前缀智能精简：20261109名场面特辑（上） -> 11-09 名场面特辑（上）
  const datePrefix = raw.match(/^20\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[\s_\-·]*(.+)$/)
  if (datePrefix && datePrefix[3]) {
    const suffix = datePrefix[3].trim()
    if (suffix && suffix !== "期") {
      return `${datePrefix[1]}-${datePrefix[2]} ${suffix}`
    }
  }
  return raw
}

function shortenEpisodeForButton(rawTitle, maxChars = 12) {
  const formatted = formatEpisodeDisplayTitle(rawTitle)
  if (formatted.length <= maxChars) return formatted
  return `${formatted.slice(0, maxChars - 1)}…`
}

function renderChevronIcon(isOpen = false) {
  return h(
    "svg",
    {
      class: ["vodsub-chevron-icon", isOpen ? "is-open" : ""],
      width: "15",
      height: "15",
      viewBox: "0 0 16 16",
      fill: "none",
      "aria-hidden": "true",
    },
    [
      h("path", {
        d: "M4 6L8 10L12 6",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    ]
  )
}

function renderCheckIcon() {
  return h(
    "svg",
    {
      class: "vodsub-check-icon",
      width: "14",
      height: "14",
      viewBox: "0 0 16 16",
      fill: "none",
      "aria-hidden": "true",
    },
    [
      h("path", {
        d: "M3.5 8.2L6.6 11.2L12.6 5.2",
        stroke: "currentColor",
        "stroke-width": "1.7",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    ]
  )
}

function formatSubDisplayName(sub) {
  const rawName = String((sub && sub.name) || "").trim()
  const rawUrl = String((sub && sub.url) || "").trim()
  if (
    rawUrl &&
    (!rawName ||
      rawName.startsWith("raw.githubusercontent.com") ||
      rawName.startsWith("gist.githubusercontent.com"))
  ) {
    try {
      const u = new URL(rawUrl)
      const parts = u.pathname.split("/").filter(Boolean)
      const tail = parts.length > 0 ? parts[parts.length - 1] : ""
      if (parts.length >= 2) {
        return `${parts[0]} / ${tail || parts[1]}`
      }
    } catch {
      // ignore
    }
  }
  return rawName || "未命名订阅"
}

function findScrollParent(el) {
  let node = el ? el.parentElement : null
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node)
    const overflowY = style ? style.overflowY : ""
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return node
    }
    node = node.parentElement
  }
  return null
}

function renderSearchIcon() {
  return h(
    "svg",
    {
      class: "vodsub-svg-icon",
      width: "15",
      height: "15",
      viewBox: "0 0 20 20",
      fill: "none",
      "aria-hidden": "true",
    },
    [
      h("circle", {
        cx: "9",
        cy: "9",
        r: "5.8",
        stroke: "currentColor",
        "stroke-width": "1.7",
      }),
      h("path", {
        d: "M13.5 13.5L17.2 17.2",
        stroke: "currentColor",
        "stroke-width": "1.7",
        "stroke-linecap": "round",
      }),
    ]
  )
}

function renderSettingsIcon() {
  return h(
    "svg",
    {
      class: "vodsub-svg-icon",
      width: "15",
      height: "15",
      viewBox: "0 0 20 20",
      fill: "none",
      "aria-hidden": "true",
    },
    [
      h("path", {
        d: "M3.5 5.5H16.5M3.5 10H16.5M3.5 14.5H16.5",
        stroke: "currentColor",
        "stroke-width": "1.6",
        "stroke-linecap": "round",
      }),
      h("circle", {
        cx: "7",
        cy: "5.5",
        r: "1.8",
        fill: "var(--card)",
        stroke: "currentColor",
        "stroke-width": "1.5",
      }),
      h("circle", {
        cx: "13",
        cy: "10",
        r: "1.8",
        fill: "var(--card)",
        stroke: "currentColor",
        "stroke-width": "1.5",
      }),
      h("circle", {
        cx: "8.5",
        cy: "14.5",
        r: "1.8",
        fill: "var(--card)",
        stroke: "currentColor",
        "stroke-width": "1.5",
      }),
    ]
  )
}

function renderBoltIcon() {
  return h(
    "svg",
    {
      class: "vodsub-svg-icon",
      width: "13",
      height: "13",
      viewBox: "0 0 16 16",
      fill: "none",
      "aria-hidden": "true",
    },
    [
      h("path", {
        d: "M8.8 1.8L3.5 9.1H7.7L7.1 14.2L12.5 6.9H8.3L8.8 1.8Z",
        stroke: "currentColor",
        "stroke-width": "1.4",
        "stroke-linejoin": "round",
      }),
    ]
  )
}

function renderHistoryIcon() {
  return h(
    "svg",
    {
      class: "vodsub-svg-icon",
      width: "13",
      height: "13",
      viewBox: "0 0 16 16",
      fill: "none",
      "aria-hidden": "true",
    },
    [
      h("circle", {
        cx: "8",
        cy: "8",
        r: "5.8",
        stroke: "currentColor",
        "stroke-width": "1.4",
      }),
      h("path", {
        d: "M8 4.8V8.2L10.4 9.7",
        stroke: "currentColor",
        "stroke-width": "1.4",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    ]
  )
}

async function runConcurrentPool(items, concurrency, worker, shouldStop) {
  let cursor = 0
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const runners = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      if (shouldStop && shouldStop()) break
      const idx = cursor++
      await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
}

export function register(ctx) {
  const {
    PosterCard,
    Button,
    Input,
    Textarea,
    Select,
    Tabs,
    Tag,
    Progress,
    FormItem,
    EmptyState,
    Loading,
    Switch,
  } = ctx.ui.components

  const EPISODE_CHUNK_SIZE = 30

  // 跨组件共享响应式状态（设置弹窗、浏览页、首页栏目与全局搜索保持实时同步）
  const sharedSources = ref([])
  const sharedAllSources = ref([])
  const sharedSubscriptions = ref([])
  const sharedProbeMap = ref({})
  const sharedProgressMap = ref({})
  const sharedSyncedAt = ref(0)
  const sharedRemoteError = ref("")
  const sharedConfig = ref({
    timeoutMs: 6000,
    maxSources: 12,
    customSources: "",
  })
  const stateVersion = ref(0)

  function syncSharedState(res, bumpVersion = false) {
    if (!res || typeof res !== "object") return
    if (Array.isArray(res.sources)) sharedSources.value = res.sources
    if (Array.isArray(res.allSources)) sharedAllSources.value = res.allSources
    if (Array.isArray(res.subscriptions)) sharedSubscriptions.value = res.subscriptions
    if (res.probeMap && typeof res.probeMap === "object") {
      sharedProbeMap.value = { ...sharedProbeMap.value, ...res.probeMap }
    }
    if (res.watchProgress && typeof res.watchProgress === "object" && !Array.isArray(res.watchProgress)) {
      sharedProgressMap.value = { ...res.watchProgress }
    }
    if (typeof res.syncedAt === "number") sharedSyncedAt.value = res.syncedAt
    if (typeof res.remoteError === "string") sharedRemoteError.value = res.remoteError
    if (res.config && typeof res.config === "object") {
      sharedConfig.value = {
        ...sharedConfig.value,
        ...res.config,
      }
    }
    if (bumpVersion) {
      stateVersion.value++
    }
  }

  function updateSingleProbeRecord(sourceKey, probeEntry) {
    if (!sourceKey || !probeEntry) return
    sharedProbeMap.value = {
      ...sharedProbeMap.value,
      [sourceKey]: probeEntry,
    }
    sharedAllSources.value = sharedAllSources.value.map((s) =>
      s.key === sourceKey ? { ...s, probe: probeEntry } : s
    )
    sharedSources.value = sharedSources.value.map((s) =>
      s.key === sourceKey ? { ...s, probe: probeEntry } : s
    )
  }

  function recordWatchProgress(vod, line, episodeIndex, extra = {}) {
    if (!vod || !vod.title) return
    const episodes = Array.isArray(line && line.episodes) ? line.episodes : []
    const ep = episodes[episodeIndex]
    if (!ep) return
    const titleKey = normalizeTitleKey(vod.title)
    if (!titleKey) return

    const prev = sharedProgressMap.value[titleKey] || {}
    const sameEpisode =
      prev.episodeIndex === episodeIndex &&
      (!prev.episodeTitle || prev.episodeTitle === ep.title)

    const positionSec =
      extra.positionSec !== undefined && Number.isFinite(Number(extra.positionSec))
        ? Math.max(0, Math.floor(Number(extra.positionSec)))
        : sameEpisode
          ? Math.max(0, Math.floor(Number(prev.positionSec || 0)))
          : 0
    const durationSec =
      extra.durationSec !== undefined && Number.isFinite(Number(extra.durationSec)) && Number(extra.durationSec) > 0
        ? Math.max(0, Math.floor(Number(extra.durationSec)))
        : sameEpisode
          ? Math.max(0, Math.floor(Number(prev.durationSec || 0)))
          : 0

    const entry = {
      titleKey,
      title: vod.title,
      poster: vod.poster || prev.poster || "",
      year: vod.year || prev.year || "",
      area: vod.area || prev.area || "",
      typeName: vod.typeName || prev.typeName || "",
      remarks: vod.remarks || prev.remarks || "",
      episodeCount: Math.max(
        episodes.length,
        Number(vod.episodeCount || 0),
        Number(prev.episodeCount || 0)
      ),
      sourceKey: vod.sourceKey,
      sourceName: vod.sourceName || prev.sourceName || "",
      vodId: vod.vodId,
      lineName: (line && line.name) || prev.lineName || "",
      episodeIndex,
      episodeTitle: ep.title,
      positionSec,
      durationSec,
      updatedAt: Date.now(),
    }
    sharedProgressMap.value = {
      ...sharedProgressMap.value,
      [titleKey]: entry,
    }
    void ctx.plugin.invoke("saveWatchProgress", entry).catch(() => {})
  }

  async function playEpisodes(vod, line, episodeIndex, opts = {}) {
    const episodes = Array.isArray(line && line.episodes) ? line.episodes : []
    if (episodes.length === 0) {
      ctx.ui.toast.warning("该线路暂无可播放剧集")
      return
    }

    const restart = Boolean(opts && opts.restart)
    const safeIndex = Math.max(0, Math.min(episodeIndex, episodes.length - 1))
    const targetEp = episodes[safeIndex]
    const titleKey = normalizeTitleKey(vod && vod.title)
    const prevProg = titleKey ? sharedProgressMap.value[titleKey] : null
    const isSavedEpisode = Boolean(
      prevProg &&
        ((prevProg.episodeTitle && targetEp && prevProg.episodeTitle === targetEp.title) ||
          prevProg.episodeIndex === safeIndex)
    )
    const savedPos = isSavedEpisode ? Math.max(0, Math.floor(Number(prevProg.positionSec || 0))) : 0
    const savedDur = isSavedEpisode ? Math.max(0, Math.floor(Number(prevProg.durationSec || 0))) : 0
    const resumeSec =
      !restart && savedPos >= 5 && !isNearEpisodeCompletion(savedPos, savedDur) ? savedPos : 0

    recordWatchProgress(vod, line, safeIndex, {
      positionSec: resumeSec,
      durationSec: resumeSec > 0 ? savedDur : 0,
    })

    let sliceStart = 0
    if (episodes.length > MAX_PLAYLIST_ITEMS) {
      sliceStart = Math.max(
        0,
        Math.min(safeIndex - 10, episodes.length - MAX_PLAYLIST_ITEMS)
      )
    }
    const sliced = episodes.slice(sliceStart, sliceStart + MAX_PLAYLIST_ITEMS)
    const startIndex = Math.max(0, safeIndex - sliceStart)

    const itemMetaById = new Map()
    const playItems = sliced.map((ep, idx) => {
      const itemId = `${vod.sourceKey}_${vod.vodId}_${ep.id}`
      const globalIndex = sliceStart + idx
      itemMetaById.set(itemId, { ep, globalIndex })
      const isResumeTarget = idx === startIndex && resumeSec > 0
      return {
        id: itemId,
        title: episodes.length > 1 ? `${vod.title} - ${ep.title}` : vod.title,
        url: ep.url,
        logo: vod.poster || undefined,
        isLive: false,
        ...(isResumeTarget ? { startTime: resumeSec } : {}),
        ...(isResumeTarget && savedDur > 0 ? { duration: savedDur } : {}),
      }
    })

    try {
      await ctx.player.playCustomStream({
        items: playItems,
        startIndex,
        onProgress: (ev) => {
          if (!ev || !ev.itemId) return
          const meta = itemMetaById.get(ev.itemId)
          if (meta) {
            recordWatchProgress(vod, line, meta.globalIndex, {
              positionSec: ev.positionSec,
              durationSec: ev.durationSec,
            })
          }
          if (ev.trigger === "episode-switch" && ev.nextItemId) {
            const nextMeta = itemMetaById.get(ev.nextItemId)
            if (nextMeta) {
              recordWatchProgress(vod, line, nextMeta.globalIndex, {
                positionSec: 0,
                durationSec: 0,
              })
            }
          }
        },
      })
    } catch (err) {
      ctx.ui.toast.error(
        `播放失败：${err && err.message ? err.message : "请检查播放地址或播放器版本"}`
      )
    }
  }

  // ===== 影片详情 / 跨源可用性探测 / 进度记忆与分段选集弹窗 =====
  const VodDetailDialog = defineComponent({
    name: "VodSubDetailDialog",
    props: {
      item: { type: Object, required: true },
    },
    setup(props) {
      const titleKey = normalizeTitleKey(props.item.title)
      const initialList =
        Array.isArray(props.item.variants) && props.item.variants.length > 0
          ? [...props.item.variants]
          : [props.item]

      const savedInitial = titleKey ? sharedProgressMap.value[titleKey] : null
      const preferredInitial =
        (savedInitial &&
          initialList.find((v) => v.sourceKey === savedInitial.sourceKey)) ||
        initialList[0]

      const variants = ref(initialList)
      const activeSourceId = ref(preferredInitial ? preferredInitial.id : "")
      const activeLineKey = ref("0")
      const activeChunkIdx = ref(0)
      const reverseOrder = ref(false)
      const blurbExpanded = ref(false)
      const loadingDetail = ref(false)
      const matchingSources = ref(false)
      const probingCount = ref(0)
      const userManuallyPicked = ref(false)
      const userPickedLine = ref(false)
      const userPickedChunk = ref(false)
      const detailCache = ref({})
      const probeState = reactive({})

      // 来源下拉框状态（展开期间冻结列表顺序，避免后台测速完成时条目跳动误触）
      const sourceDropdownOpen = ref(false)
      const sourceTriggerRef = ref(null)
      const sourceMenuRef = ref(null)
      const sourceMenuStyle = ref({})
      const frozenVariantIds = ref([])
      let dialogScrollEl = null
      let unmounted = false
      let probeRunSeq = 0

      for (const v of initialList) {
        if (Array.isArray(v.lines) && v.lines.length > 0) {
          detailCache.value[v.id] = v
        }
      }

      const savedProgress = computed(() => (titleKey ? sharedProgressMap.value[titleKey] || null : null))

      const currentVod = computed(() => {
        const base =
          variants.value.find((v) => v.id === activeSourceId.value) || variants.value[0] || props.item
        return detailCache.value[base.id] || base
      })

      const currentProbe = computed(() => probeState[currentVod.value.id] || null)

      const availableVariants = computed(() =>
        variants.value
          .filter((v) => probeState[v.id] && probeState[v.id].state === "ok")
          .sort((a, b) => (probeState[a.id].latencyMs || 99999) - (probeState[b.id].latencyMs || 99999))
      )

      const probedDoneCount = computed(
        () =>
          variants.value.filter((v) => probeState[v.id] && probeState[v.id].state !== "probing")
            .length
      )

      const fastestVariant = computed(() => availableVariants.value[0] || null)

      // 来源按测速结果自动优胜劣汰排序：可用低延迟优先 → 待测/探测中 → 失效源置后
      const sortedVariants = computed(() => {
        const orderMap = new Map(variants.value.map((v, i) => [v.id, i]))
        return [...variants.value].sort((a, b) => {
          const pa = probeState[a.id]
          const pb = probeState[b.id]
          const rank = (p) => (!p || p.state === "probing" ? 1 : p.state === "ok" ? 2 : 0)
          const ra = rank(pa)
          const rb = rank(pb)
          if (ra !== rb) return rb - ra
          if (ra === 2) {
            const la = pa.latencyMs || 99999
            const lb = pb.latencyMs || 99999
            if (la !== lb) return la - lb
          }
          return (orderMap.get(a.id) || 0) - (orderMap.get(b.id) || 0)
        })
      })

      const dropdownVariants = computed(() => {
        if (!sourceDropdownOpen.value || frozenVariantIds.value.length === 0) {
          return sortedVariants.value
        }
        const byId = new Map(variants.value.map((v) => [v.id, v]))
        const ordered = []
        const seen = new Set()
        for (const id of frozenVariantIds.value) {
          const item = byId.get(id)
          if (item) {
            ordered.push(item)
            seen.add(id)
          }
        }
        for (const item of sortedVariants.value) {
          if (!seen.has(item.id)) ordered.push(item)
        }
        return ordered
      })

      function getVariantEpisodeLabel(v) {
        if (!v) return ""
        const resolved = detailCache.value[v.id] || v
        const count = Number(resolved.episodeCount || 0)
        if (count > 1) return `${count}集`
        return ""
      }

      function updateSourceMenuPosition() {
        const el = sourceTriggerRef.value
        if (!el || typeof window === "undefined") return
        const rect = el.getBoundingClientRect()
        const spaceBelow = window.innerHeight - rect.bottom - 14
        const spaceAbove = rect.top - 14
        const placeBelow = spaceBelow >= 170 || spaceBelow >= spaceAbove
        const maxH = Math.min(280, Math.max(130, placeBelow ? spaceBelow : spaceAbove))
        sourceMenuStyle.value = placeBelow
          ? {
              top: `${Math.round(rect.bottom + 6)}px`,
              left: `${Math.round(rect.left)}px`,
              width: `${Math.round(rect.width)}px`,
              maxHeight: `${Math.round(maxH)}px`,
            }
          : {
              bottom: `${Math.round(window.innerHeight - rect.top + 6)}px`,
              left: `${Math.round(rect.left)}px`,
              width: `${Math.round(rect.width)}px`,
              maxHeight: `${Math.round(maxH)}px`,
            }
      }

      function handleOutsidePointerDown(e) {
        if (!sourceDropdownOpen.value) return
        const target = e.target
        if (sourceTriggerRef.value && sourceTriggerRef.value.contains(target)) return
        if (sourceMenuRef.value && sourceMenuRef.value.contains(target)) return
        closeSourceDropdown()
      }

      function handleDropdownKeydown(e) {
        if (!sourceDropdownOpen.value) return
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopImmediatePropagation()
          closeSourceDropdown()
        }
      }

      function detachDropdownListeners() {
        if (typeof window === "undefined") return
        document.removeEventListener("pointerdown", handleOutsidePointerDown, true)
        window.removeEventListener("keydown", handleDropdownKeydown, true)
        window.removeEventListener("resize", updateSourceMenuPosition)
        if (dialogScrollEl) {
          dialogScrollEl.removeEventListener("scroll", updateSourceMenuPosition)
          dialogScrollEl = null
        }
      }

      function closeSourceDropdown() {
        if (!sourceDropdownOpen.value) return
        sourceDropdownOpen.value = false
        frozenVariantIds.value = []
        detachDropdownListeners()
      }

      function toggleSourceDropdown() {
        if (sourceDropdownOpen.value) {
          closeSourceDropdown()
          return
        }
        frozenVariantIds.value = sortedVariants.value.map((v) => v.id)
        sourceDropdownOpen.value = true
        updateSourceMenuPosition()
        if (typeof window !== "undefined") {
          document.addEventListener("pointerdown", handleOutsidePointerDown, true)
          window.addEventListener("keydown", handleDropdownKeydown, true)
          window.addEventListener("resize", updateSourceMenuPosition)
          dialogScrollEl = findScrollParent(sourceTriggerRef.value)
          if (dialogScrollEl) {
            dialogScrollEl.addEventListener("scroll", updateSourceMenuPosition, { passive: true })
          }
        }
      }

      // 自动剔除已探测确认失效的附属网页线路（保留至少一条可用线路）
      const visibleLines = computed(() => {
        const rawLines = currentVod.value.lines || []
        const lineRes = (currentProbe.value && currentProbe.value.lineResults) || {}
        const decorated = rawLines.map((line, rawIdx) => ({
          line,
          key: String(rawIdx),
          probe: lineRes[String(rawIdx)] || null,
        }))
        const nonFailed = decorated.filter((d) => !d.probe || d.probe.ok !== false)
        return nonFailed.length > 0 ? nonFailed : decorated
      })

      const lineTabs = computed(() =>
        visibleLines.value.map((d) => {
          const suffix = d.probe
            ? d.probe.ok
              ? ` · ${d.probe.latencyMs}ms`
              : ` · ${d.probe.message || "不可用"}`
            : ""
          return {
            key: d.key,
            label: `${d.line.name} (${d.line.episodes.length})${suffix}`,
          }
        })
      )

      const currentLine = computed(() => {
        const list = visibleLines.value
        if (list.length === 0) return null
        const matched = list.find((d) => d.key === activeLineKey.value)
        return (matched || list[0]).line
      })

      // 匹配当前影片上次观看的集数（优先按剧集名精确匹配，跨源也能准确续播）
      const resumeEpisode = computed(() => {
        const prog = savedProgress.value
        const episodes = currentLine.value ? currentLine.value.episodes : []
        if (!prog || episodes.length === 0) return null
        if (prog.episodeTitle) {
          const byTitleIdx = episodes.findIndex((ep) => ep.title === prog.episodeTitle)
          if (byTitleIdx >= 0) {
            return { index: byTitleIdx, ep: episodes[byTitleIdx] }
          }
        }
        if (
          typeof prog.episodeIndex === "number" &&
          prog.episodeIndex >= 0 &&
          prog.episodeIndex < episodes.length
        ) {
          return { index: prog.episodeIndex, ep: episodes[prog.episodeIndex] }
        }
        return null
      })

      // 根据剧集标题长度自适应列数与每页分段数（综艺长标题自动切换为 2 列宽按钮，彻底告别前缀截断撞车）
      const episodeLayout = computed(() => {
        const episodes = currentLine.value ? currentLine.value.episodes : []
        let maxLen = 0
        const sampleCount = Math.min(episodes.length, 40)
        for (let i = 0; i < sampleCount; i++) {
          const display = formatEpisodeDisplayTitle(episodes[i] && episodes[i].title)
          if (display.length > maxLen) maxLen = display.length
        }
        if (maxLen > 10) {
          return { cols: 2, chunkSize: 16 }
        }
        if (maxLen > 6) {
          return { cols: 3, chunkSize: 24 }
        }
        return { cols: 5, chunkSize: EPISODE_CHUNK_SIZE }
      })

      const episodeChunks = computed(() => {
        const episodes = currentLine.value ? currentLine.value.episodes : []
        const size = episodeLayout.value.chunkSize
        if (episodes.length <= size) return []
        const chunks = []
        for (let start = 0; start < episodes.length; start += size) {
          const end = Math.min(start + size, episodes.length)
          chunks.push({
            idx: chunks.length,
            start,
            end,
            label: `${start + 1}-${end}`,
          })
        }
        return chunks
      })

      const displayedEpisodes = computed(() => {
        const list = currentLine.value ? currentLine.value.episodes : []
        const mapped = list.map((ep, idx) => ({ ep, originalIndex: idx }))
        if (episodeChunks.value.length > 0) {
          const safeChunk =
            episodeChunks.value[activeChunkIdx.value] || episodeChunks.value[0]
          const sliced = mapped.slice(safeChunk.start, safeChunk.end)
          return reverseOrder.value ? [...sliced].reverse() : sliced
        }
        return reverseOrder.value ? [...mapped].reverse() : mapped
      })

      function syncChunkToResume() {
        if (userPickedChunk.value) return
        const res = resumeEpisode.value
        const size = episodeLayout.value.chunkSize
        if (res && episodeChunks.value.length > 0) {
          activeChunkIdx.value = Math.floor(res.index / size)
        } else {
          activeChunkIdx.value = 0
        }
      }

      watch(
        visibleLines,
        (lines) => {
          if (userPickedLine.value || !lines || lines.length === 0) return
          const prog = savedProgress.value
          if (prog && prog.lineName) {
            const matched = lines.find((d) => d.line.name === prog.lineName)
            if (matched && activeLineKey.value !== matched.key) {
              activeLineKey.value = matched.key
            }
          }
        },
        { immediate: true }
      )

      watch(
        () => [currentLine.value, resumeEpisode.value && resumeEpisode.value.index],
        () => {
          syncChunkToResume()
        },
        { immediate: true }
      )

      async function ensureDetail(vod) {
        if (!vod) return
        const cached = detailCache.value[vod.id]
        if (cached && Array.isArray(cached.lines) && cached.lines.length > 0) return
        if (Array.isArray(vod.lines) && vod.lines.length > 0) {
          detailCache.value = { ...detailCache.value, [vod.id]: vod }
          return
        }
        loadingDetail.value = true
        try {
          const fresh = await ctx.plugin.invoke("getDetail", {
            sourceKey: vod.sourceKey,
            vodId: vod.vodId,
          })
          if (!unmounted && fresh) {
            detailCache.value = { ...detailCache.value, [vod.id]: fresh }
          }
        } catch (err) {
          if (!unmounted) {
            ctx.ui.toast.error(err && err.message ? err.message : "加载影片详情失败")
          }
        } finally {
          if (!unmounted) {
            loadingDetail.value = false
          }
        }
      }

      function maybeAutoFallback() {
        if (userManuallyPicked.value) return
        const curId = currentVod.value.id
        const curStatus = probeState[curId]
        if (curStatus && curStatus.state === "fail" && fastestVariant.value) {
          const best = fastestVariant.value
          if (best.id !== curId) {
            activeSourceId.value = best.id
            activeLineKey.value = "0"
            ctx.ui.toast.info(`当前源不可用，已自动切换至「${best.sourceName}」`)
          }
        }
      }

      async function probeSingleVariant(v, seq) {
        if (!v || unmounted || seq !== probeRunSeq) return
        probeState[v.id] = {
          state: "probing",
          latencyMs: 0,
          message: "探测中",
          lineResults: {},
        }
        probingCount.value++
        try {
          const knownDetail =
            detailCache.value[v.id] || (Array.isArray(v.lines) && v.lines.length > 0 ? v : null)
          const res = await ctx.plugin.invoke("probeVodSource", {
            sourceKey: v.sourceKey,
            vodId: v.vodId,
            detail: knownDetail,
          })
          if (unmounted || seq !== probeRunSeq) return
          if (res && res.detail) {
            detailCache.value = { ...detailCache.value, [v.id]: res.detail }
          }
          const ok = Boolean(res && res.ok)
          probeState[v.id] = {
            state: ok ? "ok" : "fail",
            latencyMs: Number((res && res.latencyMs) || 0),
            message: String((res && res.message) || (ok ? "可用" : "不可用")),
            lineResults: (res && res.lineResults) || {},
          }
          updateSingleProbeRecord(v.sourceKey, {
            ok,
            streamOk: ok,
            status: ok ? "available" : "unavailable",
            latencyMs: Number((res && res.latencyMs) || 0),
            message: String((res && res.message) || ""),
            checkedAt: Date.now(),
          })

          if (v.id === currentVod.value.id && res && res.lineResults) {
            const curLineRes = res.lineResults[activeLineKey.value]
            if (curLineRes && !curLineRes.ok) {
              const firstGoodLine = Object.keys(res.lineResults).find(
                (k) => res.lineResults[k] && res.lineResults[k].ok
              )
              if (firstGoodLine !== undefined) {
                activeLineKey.value = String(firstGoodLine)
              }
            }
          }
          maybeAutoFallback()
        } catch {
          if (!unmounted && seq === probeRunSeq) {
            probeState[v.id] = {
              state: "fail",
              latencyMs: 0,
              message: "探测失败",
              lineResults: {},
            }
            maybeAutoFallback()
          }
        } finally {
          if (!unmounted) {
            probingCount.value = Math.max(0, probingCount.value - 1)
          }
        }
      }

      async function probeAllVariants(forceAll = false) {
        const seq = forceAll ? ++probeRunSeq : probeRunSeq || ++probeRunSeq
        const targets = variants.value.filter((v) => forceAll || !probeState[v.id])
        if (targets.length === 0) return
        await runConcurrentPool(
          targets,
          PROBE_CONCURRENCY,
          (v) => probeSingleVariant(v, seq),
          () => unmounted || seq !== probeRunSeq
        )
      }

      async function discoverMoreSources() {
        const base = variants.value[0]
        if (!base || !base.title || variants.value.length > 1) return
        matchingSources.value = true
        try {
          const res = await ctx.plugin.invoke("matchMovieSources", {
            title: base.title,
            year: base.year,
            excludeSourceKey: base.sourceKey,
          })
          if (unmounted) return
          const extra = Array.isArray(res && res.variants) ? res.variants : []
          if (extra.length > 0) {
            const seen = new Set(variants.value.map((v) => v.sourceKey))
            const appended = []
            for (const item of extra) {
              if (!seen.has(item.sourceKey)) {
                seen.add(item.sourceKey)
                appended.push(item)
                if (Array.isArray(item.lines) && item.lines.length > 0) {
                  detailCache.value = { ...detailCache.value, [item.id]: item }
                }
              }
            }
            if (appended.length > 0) {
              variants.value = [...variants.value, ...appended]
              // 若存在上次观看的来源且用户尚未手动切换，自动对齐到上次观看的源
              const prog = savedProgress.value
              if (!userManuallyPicked.value && prog && prog.sourceKey) {
                const matchedSaved = appended.find((v) => v.sourceKey === prog.sourceKey)
                if (matchedSaved) {
                  activeSourceId.value = matchedSaved.id
                }
              }
              void probeAllVariants(false)
            }
          }
        } catch {
          // 跨源匹配失败静默降级
        } finally {
          if (!unmounted) {
            matchingSources.value = false
          }
        }
      }

      watch(activeSourceId, () => {
        activeLineKey.value = "0"
        userPickedLine.value = false
        userPickedChunk.value = false
        void ensureDetail(currentVod.value)
      })

      onMounted(() => {
        void ensureDetail(currentVod.value)
        probeRunSeq = 1
        void probeAllVariants(true)
        void discoverMoreSources()
      })

      onBeforeUnmount(() => {
        unmounted = true
        probeRunSeq++
        closeSourceDropdown()
      })

      return () => {
        const vod = currentVod.value
        const baseMetaParts = [vod.year, vod.area, vod.typeName].filter(Boolean)
        const best = fastestVariant.value
        const prog = savedProgress.value
        const resume = resumeEpisode.value
        const episodes = currentLine.value ? currentLine.value.episodes : []
        const hasNextEp = Boolean(resume && resume.index + 1 < episodes.length)
        const resumePos =
          resume && prog ? Math.max(0, Math.floor(Number(prog.positionSec || 0))) : 0
        const resumeDur =
          resume && prog ? Math.max(0, Math.floor(Number(prog.durationSec || 0))) : 0
        const nearEnd = Boolean(resume && isNearEpisodeCompletion(resumePos, resumeDur))
        const hasBreakpoint = resumePos >= 5 && !nearEnd
        const resumeClock = hasBreakpoint ? formatDurationClock(resumePos) : ""

        const renderPrimaryActions = () => {
          if (episodes.length === 0) return null
          if (resume && nearEnd && hasNextEp) {
            const nextEp = episodes[resume.index + 1]
            return h("div", { class: "vodsub-primary-actions" }, [
              h(
                Button,
                {
                  variant: "primary",
                  size: "small",
                  title: `${nextEp.title}`,
                  onClick: () => {
                    userManuallyPicked.value = true
                    playEpisodes(vod, currentLine.value, resume.index + 1)
                  },
                },
                () => `继续播放 · 下一集 (${shortenEpisodeForButton(nextEp.title, 10)})`
              ),
              h(
                Button,
                {
                  variant: "default",
                  size: "small",
                  title: resume.ep.title,
                  onClick: () => {
                    userManuallyPicked.value = true
                    playEpisodes(vod, currentLine.value, resume.index, { restart: true })
                  },
                },
                () => `重播 ${shortenEpisodeForButton(resume.ep.title, 8)}`
              ),
            ])
          }

          const shortCurTitle = resume ? shortenEpisodeForButton(resume.ep.title, 11) : ""
          const shortFirstTitle =
            episodes.length > 0 ? shortenEpisodeForButton(episodes[0].title, 12) : ""

          return h("div", { class: "vodsub-primary-actions" }, [
            h(
              Button,
              {
                variant: "primary",
                size: "small",
                title: resume ? resume.ep.title : episodes[0] ? episodes[0].title : "",
                onClick: () => {
                  userManuallyPicked.value = true
                  playEpisodes(vod, currentLine.value, resume ? resume.index : 0)
                },
              },
              () => {
                if (!resume) {
                  return episodes.length > 1 ? `立即播放 · ${shortFirstTitle}` : "立即播放"
                }
                if (episodes.length > 1) {
                  return resumeClock
                    ? `继续播放 · ${shortCurTitle} ${resumeClock}`
                    : `继续播放 · ${shortCurTitle}`
                }
                return resumeClock ? `继续播放 · ${resumeClock}` : "继续播放"
              }
            ),
            hasNextEp
              ? h(
                  Button,
                  {
                    variant: "default",
                    size: "small",
                    title: episodes[resume.index + 1].title,
                    onClick: () => {
                      userManuallyPicked.value = true
                      playEpisodes(vod, currentLine.value, resume.index + 1)
                    },
                  },
                  () =>
                    hasBreakpoint
                      ? "下一集"
                      : `下一集 (${shortenEpisodeForButton(episodes[resume.index + 1].title, 9)})`
                )
              : null,
            resume && (hasBreakpoint || nearEnd)
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "vodsub-link-btn vodsub-restart-btn",
                    onClick: () => {
                      userManuallyPicked.value = true
                      playEpisodes(vod, currentLine.value, resume.index, { restart: true })
                    },
                  },
                  "从头播放"
                )
              : null,
          ])
        }

        return h("div", { class: "vodsub-dialog" }, [
          // 紧凑无冗余头部：去除与弹窗顶栏重复的标题及三处重复标签
          h("div", { class: "vodsub-header" }, [
            vod.poster
              ? h("img", {
                  class: "vodsub-poster",
                  src: vod.poster,
                  alt: vod.title,
                  referrerpolicy: "no-referrer",
                })
              : null,
            h("div", { class: "vodsub-info" }, [
              baseMetaParts.length > 0 || vod.remarks
                ? h("div", { class: "vodsub-meta-row" }, [
                    baseMetaParts.length > 0
                      ? h("span", { class: "vodsub-meta-primary" }, baseMetaParts.join(" · "))
                      : null,
                    vod.remarks
                      ? h("span", { class: "vodsub-remark-pill" }, vod.remarks)
                      : null,
                  ])
                : null,
              vod.actor
                ? h(
                    "div",
                    { class: "vodsub-actor-line", title: `主演：${vod.actor}` },
                    `主演：${vod.actor}`
                  )
                : null,
              vod.blurb
                ? h(
                    "p",
                    {
                      class: ["vodsub-blurb", blurbExpanded.value ? "is-expanded" : ""],
                      title: blurbExpanded.value ? "" : "点击展开完整简介",
                      onClick: () => {
                        blurbExpanded.value = !blurbExpanded.value
                      },
                    },
                    vod.blurb
                  )
                : null,
              renderPrimaryActions(),
            ]),
          ]),

          // 影片来源切换：单行下拉选择器 + 一键切最快 + 重新测速（彻底告别拥挤的小滚动框）
          (() => {
            const curP = currentProbe.value
            const curStatus = curP
              ? curP.state === "ok"
                ? "is-ok"
                : curP.state === "fail"
                  ? "is-fail"
                  : "is-probing"
              : "is-idle"
            const curEpLabel = getVariantEpisodeLabel(vod)
            const summaryText = matchingSources.value
              ? "匹配中..."
              : probingCount.value > 0
                ? `测速 ${probedDoneCount.value}/${variants.value.length}`
                : variants.value.length > 1
                  ? `可用 ${availableVariants.value.length}/${variants.value.length}`
                  : ""

            return h("div", { class: "vodsub-source-bar" }, [
              h(
                "button",
                {
                  ref: sourceTriggerRef,
                  type: "button",
                  class: [
                    "vodsub-source-trigger",
                    sourceDropdownOpen.value ? "is-open" : "",
                  ],
                  "aria-haspopup": "listbox",
                  "aria-expanded": String(sourceDropdownOpen.value),
                  onClick: toggleSourceDropdown,
                },
                [
                  h("span", { class: "vodsub-source-trigger-left" }, [
                    h("span", { class: ["vodsub-status-dot", curStatus] }),
                    h("span", { class: "vodsub-source-trigger-name" }, vod.sourceName || "当前源"),
                    curEpLabel
                      ? h("span", { class: "vodsub-source-ep-badge" }, curEpLabel)
                      : null,
                  ]),
                  h("span", { class: "vodsub-source-trigger-right" }, [
                    curP
                      ? h(
                          "span",
                          { class: ["vodsub-variant-latency", curStatus] },
                          curP.state === "probing" ? "测速..." : curP.message
                        )
                      : null,
                    summaryText
                      ? h("span", { class: "vodsub-source-summary" }, summaryText)
                      : null,
                    renderChevronIcon(sourceDropdownOpen.value),
                  ]),
                ]
              ),
              best && best.id !== vod.id
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "vodsub-source-tool-btn is-accent",
                      title: `切换到最快可用源：${best.sourceName} (${(probeState[best.id] && probeState[best.id].message) || ""})`,
                      onClick: () => {
                        closeSourceDropdown()
                        userManuallyPicked.value = true
                        activeSourceId.value = best.id
                      },
                    },
                    [renderBoltIcon(), h("span", "最快")]
                  )
                : null,
              h(
                "button",
                {
                  type: "button",
                  class: "vodsub-source-tool-btn",
                  disabled: probingCount.value > 0,
                  title: "重新探测全部来源延迟与可用性",
                  onClick: () => {
                    closeSourceDropdown()
                    void probeAllVariants(true)
                  },
                },
                probingCount.value > 0 ? "测速中" : "重测"
              ),
              sourceDropdownOpen.value && typeof document !== "undefined"
                ? h(Teleport, { to: "body" }, [
                    h(
                      "div",
                      {
                        ref: sourceMenuRef,
                        class: "vodsub-source-menu",
                        role: "listbox",
                        style: sourceMenuStyle.value,
                        onClick: (e) => e.stopPropagation(),
                      },
                      dropdownVariants.value.map((v) => {
                        const p = probeState[v.id]
                        const isActive = v.id === vod.id
                        const statusClass = p
                          ? p.state === "ok"
                            ? "is-ok"
                            : p.state === "fail"
                              ? "is-fail"
                              : "is-probing"
                          : "is-idle"
                        const epLabel = getVariantEpisodeLabel(v)

                        return h(
                          "button",
                          {
                            key: v.id,
                            type: "button",
                            role: "option",
                            "aria-selected": String(isActive),
                            class: [
                              "vodsub-source-option",
                              isActive ? "is-active" : "",
                              statusClass,
                            ],
                            onClick: () => {
                              userManuallyPicked.value = true
                              activeSourceId.value = v.id
                              closeSourceDropdown()
                            },
                          },
                          [
                            h("span", { class: "vodsub-source-opt-left" }, [
                              h("span", { class: ["vodsub-status-dot", statusClass] }),
                              h("span", { class: "vodsub-source-opt-name" }, v.sourceName),
                            ]),
                            h("span", { class: "vodsub-source-opt-right" }, [
                              epLabel
                                ? h("span", { class: "vodsub-source-ep-badge" }, epLabel)
                                : null,
                              p
                                ? h(
                                    "span",
                                    { class: ["vodsub-variant-latency", statusClass] },
                                    p.state === "probing" ? "测速..." : p.message
                                  )
                                : null,
                              isActive
                                ? renderCheckIcon()
                                : h("span", { class: "vodsub-check-placeholder" }),
                            ]),
                          ]
                        )
                      })
                    ),
                  ])
                : null,
            ])
          })(),

          // 线路与分段选集
          h("div", { class: "vodsub-section" }, [
            loadingDetail.value && (!vod.lines || vod.lines.length === 0)
              ? h("div", { class: "vodsub-loading" }, [h(Loading, { class: "vodsub-spinner" })])
              : visibleLines.value.length === 0
                ? h(EmptyState, {
                    title: "该来源暂无可直连播放的剧集",
                    description:
                      availableVariants.value.length > 0
                        ? "上方已探测到其他可用来源，点击绿色来源即可切换播放。"
                        : "可以尝试点击「重新测速」或在右上角设置中添加更多源。",
                  })
                : h("div", { class: "vodsub-lines" }, [
                    // 仅当存在多条有效直连线路时才展示线路 Tab
                    lineTabs.value.length > 1
                      ? h("div", { class: "vodsub-lines-tabs" }, [
                          h(Tabs, {
                            modelValue: activeLineKey.value,
                            items: lineTabs.value,
                            "onUpdate:modelValue": (val) => {
                              userPickedLine.value = true
                              activeLineKey.value = val
                              userPickedChunk.value = false
                            },
                          }),
                        ])
                      : null,

                    // 选集头部：集数统计 + 分段区间 (1-30 / 31-60) + 正倒序
                    h("div", { class: "vodsub-ep-header" }, [
                      h("div", { class: "vodsub-ep-header-left" }, [
                        h("span", { class: "vodsub-section-label" }, `选集（${episodes.length}）`),
                        episodeChunks.value.length > 0
                          ? h(
                              "div",
                              { class: "vodsub-range-bar" },
                              episodeChunks.value.map((chunk) =>
                                h(
                                  "button",
                                  {
                                    key: chunk.idx,
                                    type: "button",
                                    class: [
                                      "vodsub-range-pill",
                                      activeChunkIdx.value === chunk.idx ? "is-active" : "",
                                    ],
                                    onClick: () => {
                                      userPickedChunk.value = true
                                      activeChunkIdx.value = chunk.idx
                                    },
                                  },
                                  chunk.label
                                )
                              )
                            )
                          : null,
                      ]),
                      episodes.length > 10
                        ? h(
                            "button",
                            {
                              type: "button",
                              class: "vodsub-link-btn vodsub-order-btn",
                              onClick: () => {
                                reverseOrder.value = !reverseOrder.value
                              },
                            },
                            reverseOrder.value ? "倒序 ↓" : "正序 ↑"
                          )
                        : null,
                    ]),

                    h(
                      "div",
                      {
                        class: [
                          "vodsub-episodes",
                          `is-cols-${episodeLayout.value.cols}`,
                        ],
                      },
                      displayedEpisodes.value.map(({ ep, originalIndex }) => {
                        const isWatched = Boolean(resume && resume.index === originalIndex)
                        const pct =
                          isWatched && resumeDur > 0 && resumePos > 0
                            ? Math.max(6, Math.min(100, Math.round((resumePos / resumeDur) * 100)))
                            : 0
                        const tip = isWatched
                          ? resumeClock
                            ? `${ep.title}（上次看至 ${resumeClock}）`
                            : `${ep.title}（上次观看）`
                          : ep.title
                        const displayTitle = formatEpisodeDisplayTitle(ep.title)
                        return h(
                          "button",
                          {
                            key: ep.id,
                            type: "button",
                            class: ["vodsub-ep-btn", isWatched ? "is-current" : ""],
                            title: tip,
                            onClick: () => {
                              userManuallyPicked.value = true
                              playEpisodes(vod, currentLine.value, originalIndex)
                            },
                          },
                          [
                            h("span", { class: "vodsub-ep-label" }, displayTitle),
                            pct > 0
                              ? h("span", {
                                  class: "vodsub-ep-progress",
                                  style: { width: `${pct}%` },
                                })
                              : null,
                          ]
                        )
                      })
                    ),
                  ]),
          ]),
        ])
      }
    },
  })

  function openVodDetail(item) {
    ctx.ui.openDialog({
      title: item.title || "影片详情",
      component: VodDetailDialog,
      props: { item },
    })
  }

  // ===== 订阅与源管理弹窗（多订阅源添加 + 全局源测速 + 参数配置） =====
  const VodSettingsDialog = defineComponent({
    name: "VodSubSettingsDialog",
    props: {
      initialTab: { type: String, default: "subs" },
      onChanged: { type: Function, default: null },
    },
    setup(props) {
      const activeTab = ref(props.initialTab || "subs")
      const loading = ref(true)
      const adding = ref(false)
      const syncingAll = ref(false)
      const syncingSubId = ref("")
      const savingParams = ref(false)
      const showCustomEditor = ref(false)

      const newSubUrl = ref("")
      const newSubName = ref("")
      const customSources = ref("")
      const timeoutMs = ref("6000")
      const maxSources = ref("12")

      // 源测速状态
      const probingAll = ref(false)
      const probingSingleKey = ref("")
      const probeDoneCount = ref(0)
      const probeTotalCount = ref(0)
      const sourceFilter = ref("all") // "all" | "ok" | "fail" | "disabled"
      const sourceKeyword = ref("")
      let stopBatchProbe = false
      let unmounted = false

      function notifyChanged(res) {
        syncSharedState(res, true)
        if (typeof props.onChanged === "function") {
          props.onChanged(res)
        }
      }

      function applyState(res) {
        if (!res) return
        syncSharedState(res, false)
        if (res.config) {
          customSources.value = String(res.config.customSources || "")
          timeoutMs.value = String(res.config.timeoutMs || 6000)
          maxSources.value = String(res.config.maxSources || 12)
          if (res.config.customSources && !sharedSubscriptions.value.length) {
            showCustomEditor.value = true
          }
        }
      }

      async function loadInitial() {
        loading.value = true
        try {
          const res = await ctx.plugin.invoke("getConfig")
          applyState(res)
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "加载订阅配置失败")
        } finally {
          loading.value = false
        }
      }

      async function handleAddSubscription() {
        const urlText = newSubUrl.value.trim()
        if (!urlText || adding.value) return
        adding.value = true
        try {
          const res = await ctx.plugin.invoke("addSubscription", {
            url: urlText,
            name: newSubName.value.trim(),
          })
          newSubUrl.value = ""
          newSubName.value = ""
          applyState(res)
          notifyChanged(res)
          if (res && res.remoteError) {
            ctx.ui.toast.warning(res.remoteError)
          } else {
            ctx.ui.toast.success(`已添加订阅，当前共 ${sharedSources.value.length} 个启用源`)
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "添加订阅失败")
        } finally {
          adding.value = false
        }
      }

      async function handleToggleSubscription(sub, enabled) {
        try {
          const res = await ctx.plugin.invoke("toggleSubscription", {
            id: sub.id,
            enabled,
          })
          applyState(res)
          notifyChanged(res)
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "切换状态失败")
        }
      }

      async function handleRefreshSubscription(sub) {
        if (syncingSubId.value) return
        syncingSubId.value = sub.id
        try {
          const res = await ctx.plugin.invoke("refreshSubscription", { id: sub.id })
          applyState(res)
          notifyChanged(res)
          const updated = (res.subscriptions || []).find((s) => s.id === sub.id)
          if (updated && updated.error) {
            ctx.ui.toast.warning(`${sub.name}：${updated.error}`)
          } else {
            ctx.ui.toast.success(`已刷新「${sub.name}」`)
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "刷新失败")
        } finally {
          syncingSubId.value = ""
        }
      }

      async function handleRemoveSubscription(sub) {
        const ok = await ctx.ui.confirm({
          title: "移除订阅源",
          message: `确定移除「${sub.name}」吗？`,
          confirmText: "移除",
        })
        if (!ok) return
        try {
          const res = await ctx.plugin.invoke("removeSubscription", { id: sub.id })
          applyState(res)
          notifyChanged(res)
          ctx.ui.toast.success("已移除订阅源")
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "移除失败")
        }
      }

      async function handleSyncAll() {
        if (syncingAll.value) return
        syncingAll.value = true
        try {
          const res = await ctx.plugin.invoke("syncSubscription")
          applyState(res)
          notifyChanged(res)
          if (res && res.remoteError) {
            ctx.ui.toast.warning(res.remoteError)
          } else {
            ctx.ui.toast.success(`已同步全部订阅，共 ${sharedSources.value.length} 个启用源`)
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "同步失败")
        } finally {
          syncingAll.value = false
        }
      }

      async function handleSaveCustomSources() {
        savingParams.value = true
        try {
          const res = await ctx.plugin.invoke("saveConfig", {
            customSources: customSources.value,
          })
          applyState(res)
          notifyChanged(res)
          ctx.ui.toast.success("已保存自定义影视源")
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "保存失败")
        } finally {
          savingParams.value = false
        }
      }

      async function handleSaveParams() {
        savingParams.value = true
        try {
          const res = await ctx.plugin.invoke("saveConfig", {
            timeoutMs: Number(timeoutMs.value) || 6000,
            maxSources: Number(maxSources.value) || 12,
          })
          applyState(res)
          notifyChanged(res)
          ctx.ui.toast.success("请求参数已保存")
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "保存参数失败")
        } finally {
          savingParams.value = false
        }
      }

      async function handleProbeSingleSource(src) {
        if (probingSingleKey.value) return
        probingSingleKey.value = src.key
        try {
          const res = await ctx.plugin.invoke("probeSource", { sourceKey: src.key })
          if (res && !unmounted) {
            updateSingleProbeRecord(src.key, res)
            stateVersion.value++
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "测速失败")
        } finally {
          probingSingleKey.value = ""
        }
      }

      async function handleBatchProbe() {
        if (probingAll.value) {
          stopBatchProbe = true
          return
        }
        const targets = sharedAllSources.value.filter((s) => s.enabled)
        if (targets.length === 0) {
          ctx.ui.toast.warning("暂无已启用的影视源可供探测")
          return
        }
        stopBatchProbe = false
        probingAll.value = true
        probeDoneCount.value = 0
        probeTotalCount.value = targets.length

        try {
          await runConcurrentPool(
            targets,
            PROBE_CONCURRENCY,
            async (src) => {
              try {
                const res = await ctx.plugin.invoke("probeSource", { sourceKey: src.key })
                if (!unmounted && res) {
                  updateSingleProbeRecord(src.key, res)
                }
              } catch {
                // 单源异常已在后端记录状态
              } finally {
                if (!unmounted) {
                  probeDoneCount.value++
                }
              }
            },
            () => unmounted || stopBatchProbe
          )
          if (!unmounted) {
            const refreshed = await ctx.plugin.invoke("getConfig")
            applyState(refreshed)
            notifyChanged(refreshed)
            if (!stopBatchProbe) {
              const okNum = sharedAllSources.value.filter(
                (s) => s.enabled && s.probe && s.probe.ok
              ).length
              ctx.ui.toast.success(`测速完成：${okNum}/${targets.length} 个源可用`)
            }
          }
        } finally {
          if (!unmounted) {
            probingAll.value = false
          }
        }
      }

      async function handleToggleSource(src, enabled) {
        try {
          const res = await ctx.plugin.invoke("toggleSourceEnabled", {
            sourceKey: src.key,
            enabled,
          })
          applyState(res)
          notifyChanged(res)
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "操作失败")
        }
      }

      async function handleDisableFailedSources() {
        const failedKeys = sharedAllSources.value
          .filter((s) => s.enabled && s.probe && !s.probe.ok)
          .map((s) => s.key)
        if (failedKeys.length === 0) return
        try {
          const res = await ctx.plugin.invoke("batchSetSourcesEnabled", {
            sourceKeys: failedKeys,
            enabled: false,
          })
          applyState(res)
          notifyChanged(res)
          ctx.ui.toast.success(`已自动禁用 ${failedKeys.length} 个失效源`)
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "批量禁用失败")
        }
      }

      async function handleEnableAllSources() {
        try {
          const res = await ctx.plugin.invoke("batchSetSourcesEnabled", {
            sourceKeys: [],
            enabled: true,
            resetAll: true,
          })
          applyState(res)
          notifyChanged(res)
          ctx.ui.toast.success("已恢复启用全部影视源")
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "操作失败")
        }
      }

      const sourceStats = computed(() => {
        const all = sharedAllSources.value
        let ok = 0
        let fail = 0
        let disabled = 0
        for (const s of all) {
          if (!s.enabled) disabled++
          if (s.probe) {
            if (s.probe.ok) ok++
            else fail++
          }
        }
        return { total: all.length, ok, fail, disabled }
      })

      const filteredSources = computed(() => {
        const kw = sourceKeyword.value.trim().toLowerCase()
        return sharedAllSources.value
          .filter((s) => {
            if (sourceFilter.value === "ok" && !(s.probe && s.probe.ok)) return false
            if (sourceFilter.value === "fail" && !(s.probe && !s.probe.ok)) return false
            if (sourceFilter.value === "disabled" && s.enabled) return false
            if (kw) {
              const hay = `${s.name} ${s.api} ${s.originName || ""}`.toLowerCase()
              if (!hay.includes(kw)) return false
            }
            return true
          })
          .sort((a, b) => {
            if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
            const pa = a.probe
            const pb = b.probe
            const score = (p) => (!p ? 1 : p.ok && p.streamOk ? 3 : p.ok ? 2 : 0)
            const diff = score(pb) - score(pa)
            if (diff !== 0) return diff
            if (pa && pb && pa.ok && pb.ok) {
              return (pa.latencyMs || 99999) - (pb.latencyMs || 99999)
            }
            return 0
          })
      })

      const dialogTabs = computed(() => [
        {
          key: "subs",
          label: `订阅源 (${sharedSubscriptions.value.length})`,
        },
        {
          key: "probe",
          label: `源测速 (${sharedSources.value.length}/${sharedAllSources.value.length})`,
        },
        {
          key: "params",
          label: "请求参数",
        },
      ])

      onMounted(loadInitial)
      onBeforeUnmount(() => {
        unmounted = true
        stopBatchProbe = true
      })

      return () => {
        if (loading.value) {
          return h("div", { class: "vodsub-loading" }, [h(Loading, { class: "vodsub-spinner" })])
        }

        return h("div", { class: "vodsub-settings-dialog" }, [
          h(Tabs, {
            modelValue: activeTab.value,
            items: dialogTabs.value,
            "onUpdate:modelValue": (v) => {
              activeTab.value = v
            },
          }),

          // Tab 1: 多订阅源管理
          activeTab.value === "subs"
            ? h("div", { class: "vodsub-tab-body" }, [
                h("div", { class: "vodsub-add-card" }, [
                  h("div", { class: "vodsub-add-url-row" }, [
                    h("div", { class: "vodsub-add-url-input" }, [
                      h(Input, {
                        modelValue: newSubUrl.value,
                        placeholder: "粘贴订阅链接或苹果CMS接口地址 (http/https)",
                        clearable: true,
                        "onUpdate:modelValue": (v) => {
                          newSubUrl.value = v
                        },
                        onEnter: handleAddSubscription,
                      }),
                    ]),
                    h(
                      Button,
                      {
                        variant: "primary",
                        loading: adding.value,
                        disabled: adding.value || !newSubUrl.value.trim(),
                        onClick: handleAddSubscription,
                      },
                      () => "添加"
                    ),
                  ]),
                  h("div", { class: "vodsub-add-meta-row" }, [
                    h(Input, {
                      modelValue: newSubName.value,
                      placeholder: "备注名称（选填，支持 MoonTV / LunaTV / 文本源列表）",
                      clearable: true,
                      "onUpdate:modelValue": (v) => {
                        newSubName.value = v
                      },
                      onEnter: handleAddSubscription,
                    }),
                  ]),
                ]),

                h("div", { class: "vodsub-list-header" }, [
                  h("div", { class: "vodsub-list-title-wrap" }, [
                    h("span", { class: "vodsub-section-label" }, "已添加订阅"),
                    h("span", { class: "vodsub-count-chip" }, String(sharedSubscriptions.value.length)),
                  ]),
                  h("div", { class: "vodsub-header-tools" }, [
                    h(
                      "button",
                      {
                        type: "button",
                        class: [
                          "vodsub-ghost-btn",
                          showCustomEditor.value || customSources.value.trim() ? "is-active" : "",
                        ],
                        onClick: () => {
                          showCustomEditor.value = !showCustomEditor.value
                        },
                      },
                      showCustomEditor.value ? "收起自定义源" : "自定义源"
                    ),
                    sharedSubscriptions.value.length > 0
                      ? h(
                          "button",
                          {
                            type: "button",
                            class: "vodsub-ghost-btn",
                            disabled: syncingAll.value,
                            onClick: handleSyncAll,
                          },
                          syncingAll.value ? "同步中..." : "全部同步"
                        )
                      : null,
                  ]),
                ]),

                showCustomEditor.value
                  ? h("div", { class: "vodsub-custom-box" }, [
                      h(Textarea, {
                        modelValue: customSources.value,
                        rows: 3,
                        placeholder:
                          "每行一个源：示例源,https://example.com/api.php/provide/vod\n或直接粘贴订阅 JSON",
                        "onUpdate:modelValue": (v) => {
                          customSources.value = v
                        },
                      }),
                      h("div", { class: "vodsub-custom-actions" }, [
                        h(
                          Button,
                          {
                            size: "small",
                            variant: "primary",
                            loading: savingParams.value,
                            onClick: handleSaveCustomSources,
                          },
                          () => "保存自定义源"
                        ),
                      ]),
                    ])
                  : null,

                sharedSubscriptions.value.length === 0 && !customSources.value.trim()
                  ? h(EmptyState, {
                      title: "尚未添加订阅源",
                      description: "在上方粘贴订阅链接并点击「添加」，可添加多个订阅源自动合并去重。",
                    })
                  : h(
                      "div",
                      { class: "vodsub-sub-list" },
                      sharedSubscriptions.value.map((sub) => {
                        const displayName = formatSubDisplayName(sub)
                        const isSyncingThis = syncingSubId.value === sub.id
                        return h(
                          "div",
                          {
                            key: sub.id,
                            class: ["vodsub-sub-item", !sub.enabled ? "is-disabled" : ""],
                          },
                          [
                            h("div", { class: "vodsub-sub-top" }, [
                              h("div", { class: "vodsub-sub-title-row" }, [
                                h(
                                  "span",
                                  { class: "vodsub-sub-name", title: displayName },
                                  displayName
                                ),
                                sub.error
                                  ? h(
                                      "span",
                                      { class: "vodsub-stat-pill is-danger" },
                                      "同步异常"
                                    )
                                  : h(
                                      "span",
                                      {
                                        class: [
                                          "vodsub-stat-pill",
                                          sub.enabled ? "is-success" : "is-muted",
                                        ],
                                      },
                                      `${sub.sourceCount || 0} 个源`
                                    ),
                              ]),
                              h("div", { class: "vodsub-compact-switch" }, [
                                h(Switch, {
                                  checked: Boolean(sub.enabled),
                                  label: `启用 ${displayName}`,
                                  onChange: (next) => handleToggleSubscription(sub, next),
                                }),
                              ]),
                            ]),
                            h("div", { class: "vodsub-sub-url", title: sub.url }, sub.url),
                            h("div", { class: "vodsub-sub-foot" }, [
                              sub.error
                                ? h("span", { class: "vodsub-sub-err", title: sub.error }, sub.error)
                                : h(
                                    "span",
                                    { class: "vodsub-sub-time" },
                                    sub.syncedAt ? `同步于 ${formatSyncTime(sub.syncedAt)}` : "待同步"
                                  ),
                              h("div", { class: "vodsub-sub-actions" }, [
                                h(
                                  "button",
                                  {
                                    type: "button",
                                    class: "vodsub-card-action",
                                    disabled: isSyncingThis,
                                    onClick: () => handleRefreshSubscription(sub),
                                  },
                                  isSyncingThis ? "刷新中..." : "刷新"
                                ),
                                h(
                                  "button",
                                  {
                                    type: "button",
                                    class: "vodsub-card-action is-danger",
                                    onClick: () => handleRemoveSubscription(sub),
                                  },
                                  "移除"
                                ),
                              ]),
                            ]),
                          ]
                        )
                      })
                    ),
              ])
            : null,

          // Tab 2: 影视源可用性探测与启停管理
          activeTab.value === "probe"
            ? h("div", { class: "vodsub-tab-body" }, [
                h("div", { class: "vodsub-probe-head" }, [
                  h("div", { class: "vodsub-segmented" }, [
                    [
                      { key: "all", label: `全部 ${sourceStats.value.total}` },
                      { key: "ok", label: `可用 ${sourceStats.value.ok}` },
                      { key: "fail", label: `失效 ${sourceStats.value.fail}` },
                      { key: "disabled", label: `停用 ${sourceStats.value.disabled}` },
                    ].map((f) =>
                      h(
                        "button",
                        {
                          key: f.key,
                          type: "button",
                          class: [
                            "vodsub-seg-item",
                            sourceFilter.value === f.key ? "is-active" : "",
                          ],
                          onClick: () => {
                            sourceFilter.value = f.key
                          },
                        },
                        f.label
                      )
                    ),
                  ]),
                  h("div", { class: "vodsub-probe-btns" }, [
                    sourceStats.value.fail > 0
                      ? h(
                          "button",
                          {
                            type: "button",
                            class: "vodsub-ghost-btn",
                            disabled: probingAll.value,
                            onClick: handleDisableFailedSources,
                          },
                          `禁用失效 (${sourceStats.value.fail})`
                        )
                      : null,
                    sourceStats.value.disabled > 0
                      ? h(
                          "button",
                          {
                            type: "button",
                            class: "vodsub-ghost-btn",
                            disabled: probingAll.value,
                            onClick: handleEnableAllSources,
                          },
                          "全部启用"
                        )
                      : null,
                    h(
                      Button,
                      {
                        size: "small",
                        variant: probingAll.value ? "danger" : "primary",
                        onClick: handleBatchProbe,
                      },
                      () => (probingAll.value ? "停止" : "一键测速")
                    ),
                  ]),
                ]),

                probingAll.value && probeTotalCount.value > 0
                  ? h("div", { class: "vodsub-probe-progress" }, [
                      h(Progress, {
                        percent: Math.round((probeDoneCount.value / probeTotalCount.value) * 100),
                        status: "normal",
                        showText: false,
                      }),
                      h(
                        "span",
                        { class: "vodsub-probe-progress-text" },
                        `${probeDoneCount.value} / ${probeTotalCount.value}`
                      ),
                    ])
                  : null,

                h("div", { class: "vodsub-probe-search" }, [
                  h(Input, {
                    modelValue: sourceKeyword.value,
                    placeholder: "搜索源名称或域名...",
                    clearable: true,
                    "onUpdate:modelValue": (v) => {
                      sourceKeyword.value = v
                    },
                  }),
                ]),

                filteredSources.value.length === 0
                  ? h("div", { class: "vodsub-sources-empty" }, "没有符合筛选条件的影视源")
                  : h(
                      "div",
                      { class: "vodsub-sources-table" },
                      filteredSources.value.map((s) => {
                        const p = s.probe
                        const isTesting = probingSingleKey.value === s.key
                        const dotState = isTesting
                          ? "is-probing"
                          : !p
                            ? "is-idle"
                            : p.ok && p.streamOk
                              ? "is-ok"
                              : p.ok
                                ? "is-warn"
                                : "is-fail"

                        return h(
                          "div",
                          {
                            key: s.key,
                            class: ["vodsub-source-row", !s.enabled ? "is-disabled" : ""],
                          },
                          [
                            h("div", { class: "vodsub-source-left" }, [
                              h("span", { class: ["vodsub-status-dot", dotState] }),
                              h("div", { class: "vodsub-source-meta" }, [
                                h("div", { class: "vodsub-source-name-row" }, [
                                  h("span", { class: "vodsub-source-name" }, s.name),
                                ]),
                                h("span", { class: "vodsub-source-api", title: s.api }, s.api),
                              ]),
                            ]),
                            h("div", { class: "vodsub-source-right" }, [
                              h(
                                "button",
                                {
                                  type: "button",
                                  class: ["vodsub-latency-badge", dotState],
                                  title: "点击单独探测此源",
                                  disabled: isTesting || probingAll.value,
                                  onClick: () => handleProbeSingleSource(s),
                                },
                                isTesting
                                  ? "测速..."
                                  : p
                                    ? p.message || (p.ok ? `${p.latencyMs}ms` : "不可用")
                                    : "测速"
                              ),
                              h("div", { class: "vodsub-compact-switch" }, [
                                h(Switch, {
                                  checked: Boolean(s.enabled),
                                  label: `启用 ${s.name}`,
                                  onChange: (next) => handleToggleSource(s, next),
                                }),
                              ]),
                            ]),
                          ]
                        )
                      })
                    ),
              ])
            : null,

          // Tab 3: 请求与并发参数
          activeTab.value === "params"
            ? h("div", { class: "vodsub-tab-body" }, [
                h("div", { class: "vodsub-params-grid" }, [
                  h(
                    FormItem,
                    {
                      label: "单源超时（毫秒）",
                      description: "建议 4000 ~ 10000",
                    },
                    () =>
                      h(Input, {
                        modelValue: timeoutMs.value,
                        type: "number",
                        placeholder: "6000",
                        "onUpdate:modelValue": (v) => {
                          timeoutMs.value = v
                        },
                      })
                  ),
                  h(
                    FormItem,
                    {
                      label: "搜索并发源数",
                      description: "优先挑选低延迟源（1 ~ 32）",
                    },
                    () =>
                      h(Input, {
                        modelValue: maxSources.value,
                        type: "number",
                        placeholder: "12",
                        "onUpdate:modelValue": (v) => {
                          maxSources.value = v
                        },
                      })
                  ),
                ]),
                h("div", { class: "vodsub-settings-actions" }, [
                  h(
                    Button,
                    {
                      size: "small",
                      variant: "primary",
                      loading: savingParams.value,
                      onClick: handleSaveParams,
                    },
                    () => "保存参数"
                  ),
                  h(
                    Button,
                    {
                      size: "small",
                      variant: "default",
                      onClick: async () => {
                        const res = await ctx.plugin.invoke("clearProbeCache")
                        sharedProbeMap.value = {}
                        applyState(res)
                        notifyChanged(res)
                        ctx.ui.toast.success("已清空测速缓存")
                      },
                    },
                    () => "清空测速缓存"
                  ),
                ]),
              ])
            : null,
        ])
      }
    },
  })

  function openSettingsDialog(initialTab = "subs", onChanged = null) {
    ctx.ui.openDialog({
      title: "设置",
      component: VodSettingsDialog,
      props: {
        initialTab: typeof initialTab === "string" ? initialTab : "subs",
        onChanged,
      },
    })
  }

  // ===== 通用海报卡 =====
  const VodPosterCard = defineComponent({
    name: "VodSubPosterCard",
    props: {
      item: { type: Object, required: true },
      removable: { type: Boolean, default: false },
      onRemove: { type: Function, default: null },
    },
    setup(props) {
      return () => {
        const it = props.item
        const variantCount = Array.isArray(it.variants) ? it.variants.length : 1
        const badge = variantCount > 1 ? `${variantCount} 个源` : it.sourceName || ""
        const tKey = it.titleKey || normalizeTitleKey(it.title)
        const prog = tKey ? sharedProgressMap.value[tKey] : null
        let watchedLabel = ""
        if (prog) {
          const pos = Math.max(0, Math.floor(Number(prog.positionSec || 0)))
          const dur = Math.max(0, Math.floor(Number(prog.durationSec || 0)))
          const nearEnd = isNearEpisodeCompletion(pos, dur)
          const clock = pos >= 5 && !nearEnd ? formatDurationClock(pos) : ""
          const isMulti =
            it.episodeCount > 1 ||
            Number(prog.episodeCount || 0) > 1 ||
            Number(prog.episodeIndex || 0) > 0
          if (isMulti && prog.episodeTitle) {
            watchedLabel = nearEnd
              ? `已看完${prog.episodeTitle}`
              : clock
                ? `看至${prog.episodeTitle} ${clock}`
                : `看至${prog.episodeTitle}`
          } else if (nearEnd) {
            watchedLabel = "已看完"
          } else if (clock) {
            watchedLabel = `看至 ${clock}`
          }
        }
        const subtitleParts = [watchedLabel, it.year, it.typeName].filter(Boolean)
        const card = h(PosterCard, {
          title: it.title,
          subtitle: subtitleParts.join(" · ") || it.sourceName,
          poster: it.poster,
          badge,
          meta: it.remarks || (it.episodeCount > 1 ? `共${it.episodeCount}集` : ""),
          onClick: () => openVodDetail(it),
        })

        if (!props.removable) {
          return card
        }
        return h("div", { class: "vodsub-card-wrap" }, [
          card,
          h(
            "button",
            {
              type: "button",
              class: "vodsub-card-remove",
              title: "移除此条观看记录",
              "aria-label": "移除此条观看记录",
              onClick: (e) => {
                e.stopPropagation()
                e.preventDefault()
                if (typeof props.onRemove === "function") {
                  props.onRemove(it)
                }
              },
            },
            "×"
          ),
        ])
      }
    },
  })

  // ===== 侧边栏独立主页面（右上角 PageHeader 搜索+设置 + 自动无限滚动列表） =====
  const VodSubscriptionPage = defineComponent({
    name: "VodSubMainPage",
    setup() {
      const rootRef = ref(null)
      const sentinelRef = ref(null)
      const headerInputRef = ref(null)
      const headerTarget = ref(null)

      const keyword = ref("")
      const submittedKeyword = ref("")
      const searchFocused = ref(false)
      const mobileSearchOpen = ref(false)
      const selectedSource = ref("")
      const viewMode = ref("browse") // "browse" | "history"
      const activeBrowseSourceKey = ref("")
      const activeBrowseSourceName = ref("")

      const rawItems = ref([])
      const sourceCounts = ref({})
      const page = ref(1)
      const totalReported = ref(0)
      const hasMore = ref(false)
      const loading = ref(false)
      const loadingMore = ref(false)
      const loadMoreError = ref("")
      const notice = ref("")
      const initialized = ref(false)
      const quickProbing = ref(false)

      let fetchSeq = 0
      let debounceTimer = null
      let observer = null
      let unmounted = false

      const items = computed(() => {
        if (submittedKeyword.value && !selectedSource.value) {
          return groupByTitle(rawItems.value)
        }
        return rawItems.value
      })

      const historyItems = computed(() => {
        const map = sharedProgressMap.value || {}
        return Object.entries(map)
          .filter(([, entry]) => entry && entry.title && entry.sourceKey && entry.vodId)
          .sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0))
          .map(([tKey, entry]) => ({
            id: `history:${tKey}`,
            vodId: entry.vodId,
            sourceKey: entry.sourceKey,
            sourceName: entry.sourceName || "",
            title: entry.title,
            titleKey: entry.titleKey || tKey,
            poster: entry.poster || "",
            remarks: entry.remarks || "",
            year: entry.year || "",
            area: entry.area || "",
            typeName: entry.typeName || "",
            episodeCount: Number(entry.episodeCount || 0),
            variants: [
              {
                id: `${entry.sourceKey}:${entry.vodId}`,
                vodId: entry.vodId,
                sourceKey: entry.sourceKey,
                sourceName: entry.sourceName || "",
                title: entry.title,
                poster: entry.poster || "",
                remarks: entry.remarks || "",
                year: entry.year || "",
                area: entry.area || "",
                typeName: entry.typeName || "",
                episodeCount: Number(entry.episodeCount || 0),
              },
            ],
          }))
      })

      const sourceOptions = computed(() => {
        const defaultLabel = submittedKeyword.value
          ? items.value.length > 0
            ? `全部订阅源 (${items.value.length})`
            : "全部订阅源"
          : activeBrowseSourceName.value && !selectedSource.value
            ? `优选源 · ${activeBrowseSourceName.value}`
            : "优选订阅源"

        const list = [{ value: "", label: defaultLabel }]
        for (const s of sharedSources.value) {
          const p = sharedProbeMap.value[s.key] || s.probe || null
          const count =
            submittedKeyword.value && typeof sourceCounts.value[s.key] === "number"
              ? sourceCounts.value[s.key]
              : undefined
          let suffix = ""
          if (typeof count === "number") {
            suffix = ` (${count})`
          } else if (p) {
            suffix = p.ok ? ` · ${p.latencyMs}ms` : " · 不可用"
          }
          list.push({
            value: s.key,
            label: `${s.name}${suffix}`,
          })
        }
        return list
      })

      function locateHeaderSlot() {
        const el = rootRef.value
        if (!el || typeof document === "undefined") return
        const pcPage = el.closest(".lzc-page")
        if (pcPage) {
          const slotContainer = pcPage.querySelector("header > div:last-child")
          if (slotContainer) {
            headerTarget.value = slotContainer
            return
          }
        }
        // 移动端 MobileAppBar 右侧操作槽
        const mobileRoot = el.parentElement && el.parentElement.parentElement
        if (mobileRoot) {
          const mobileRight = mobileRoot.querySelector("header .appbar-icon:last-child")
          if (mobileRight) {
            headerTarget.value = mobileRight
          }
        }
      }

      function setupInfiniteObserver() {
        if (observer) {
          observer.disconnect()
          observer = null
        }
        if (typeof IntersectionObserver === "undefined" || !sentinelRef.value) return
        const scrollRoot = findScrollParent(rootRef.value)
        observer = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) {
              if (hasMore.value && !loading.value && !loadingMore.value && !loadMoreError.value) {
                void fetchItems(false)
              }
            }
          },
          {
            root: scrollRoot,
            rootMargin: "420px 0px",
          }
        )
        observer.observe(sentinelRef.value)
      }

      function maybeFillViewport() {
        if (
          unmounted ||
          !hasMore.value ||
          loading.value ||
          loadingMore.value ||
          loadMoreError.value ||
          !sentinelRef.value
        ) {
          return
        }
        const rect = sentinelRef.value.getBoundingClientRect()
        const scrollRoot = findScrollParent(rootRef.value)
        const bottomEdge = scrollRoot
          ? scrollRoot.getBoundingClientRect().bottom
          : window.innerHeight
        if (rect.top <= bottomEdge + 260) {
          void fetchItems(false)
        }
      }

      async function fetchItems(reset) {
        if (!reset && (loading.value || loadingMore.value || !hasMore.value)) return
        const seq = ++fetchSeq

        if (reset) {
          page.value = 1
          hasMore.value = false
          loadMoreError.value = ""
          loading.value = true
          if (!selectedSource.value) {
            activeBrowseSourceKey.value = ""
            activeBrowseSourceName.value = ""
          }
        } else {
          loadMoreError.value = ""
          loadingMore.value = true
        }

        try {
          const kw = submittedKeyword.value.trim()
          const targetPage = reset ? 1 : page.value + 1
          // 默认优选浏览翻页时锁定第 1 页选中的可用源，确保无限滚动分页连续不跳源
          const effectiveSourceKey =
            selectedSource.value || (!kw && !reset ? activeBrowseSourceKey.value : "")

          const res = kw
            ? await ctx.plugin.invoke("search", {
                keyword: kw,
                page: targetPage,
                pageSize: 24,
                sourceKey: selectedSource.value,
              })
            : await ctx.plugin.invoke("listLatest", {
                page: targetPage,
                pageSize: 24,
                sourceKey: effectiveSourceKey,
              })

          if (unmounted || seq !== fetchSeq) return

          syncSharedState(res, false)

          const incoming = Array.isArray(res && res.items) ? res.items : []
          if (reset) {
            rawItems.value = incoming
            sourceCounts.value = (res && res.sourceCounts) || {}
            notice.value = String((res && res.notice) || "")
            if (res && res.activeSourceKey) {
              activeBrowseSourceKey.value = res.activeSourceKey
              activeBrowseSourceName.value = res.activeSourceName || ""
            }
          } else {
            const existingIds = new Set(rawItems.value.map((it) => it.id))
            const dedupedNew = incoming.filter((it) => !existingIds.has(it.id))
            rawItems.value = [...rawItems.value, ...dedupedNew]
            if (res && res.sourceCounts) {
              const mergedCounts = { ...sourceCounts.value }
              for (const [k, v] of Object.entries(res.sourceCounts)) {
                mergedCounts[k] = Math.max(mergedCounts[k] || 0, Number(v) || 0)
              }
              sourceCounts.value = mergedCounts
            }
            if (incoming.length === 0) {
              hasMore.value = false
              return
            }
          }

          page.value = targetPage
          totalReported.value = Number((res && res.total) || rawItems.value.length)
          hasMore.value = Boolean(res && res.hasMore && incoming.length > 0)
        } catch (err) {
          if (unmounted || seq !== fetchSeq) return
          const msg = err && err.message ? err.message : "加载失败"
          if (reset) {
            notice.value = msg
            rawItems.value = []
            hasMore.value = false
          } else {
            loadMoreError.value = msg
          }
        } finally {
          if (!unmounted && seq === fetchSeq) {
            loading.value = false
            loadingMore.value = false
            void nextTick(() => {
              setupInfiniteObserver()
              maybeFillViewport()
            })
          }
        }
      }

      function commitSearch(immediate = false) {
        if (debounceTimer) {
          clearTimeout(debounceTimer)
          debounceTimer = null
        }
        const run = () => {
          const nextKw = keyword.value.trim()
          if (nextKw && viewMode.value === "history") {
            viewMode.value = "browse"
          }
          if (nextKw === submittedKeyword.value && initialized.value && !immediate) return
          submittedKeyword.value = nextKw
          void fetchItems(true)
        }
        if (immediate) {
          run()
        } else {
          debounceTimer = setTimeout(run, 420)
        }
      }

      function clearSearch() {
        if (debounceTimer) {
          clearTimeout(debounceTimer)
          debounceTimer = null
        }
        keyword.value = ""
        if (submittedKeyword.value) {
          submittedKeyword.value = ""
          void fetchItems(true)
        }
      }

      async function handleRemoveHistoryItem(item) {
        const tKey = (item && item.titleKey) || normalizeTitleKey(item && item.title)
        if (!tKey) return
        const next = { ...sharedProgressMap.value }
        delete next[tKey]
        sharedProgressMap.value = next
        try {
          const res = await ctx.plugin.invoke("removeWatchProgress", {
            titleKey: tKey,
            title: item.title,
          })
          syncSharedState(res, false)
        } catch {
          // ignore
        }
      }

      async function handleClearAllHistory() {
        if (historyItems.value.length === 0) return
        const ok = await ctx.ui.confirm({
          title: "清空观看历史",
          message: `确定清空全部 ${historyItems.value.length} 条播放记录吗？`,
          confirmText: "清空",
        })
        if (!ok) return
        sharedProgressMap.value = {}
        try {
          const res = await ctx.plugin.invoke("clearWatchProgress")
          syncSharedState(res, false)
          ctx.ui.toast.success("已清空观看历史")
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "清空失败")
        }
      }

      async function handleQuickProbeTopSources() {
        if (quickProbing.value || sharedSources.value.length === 0) return
        quickProbing.value = true
        const targets = sharedSources.value.slice(0, Math.min(10, sharedSources.value.length))
        try {
          await runConcurrentPool(
            targets,
            PROBE_CONCURRENCY,
            async (src) => {
              try {
                const res = await ctx.plugin.invoke("probeSource", {
                  sourceKey: src.key,
                  checkStream: false,
                })
                if (!unmounted && res) {
                  updateSingleProbeRecord(src.key, res)
                }
              } catch {
                // ignore
              }
            },
            () => unmounted
          )
          if (!unmounted) {
            const refreshed = await ctx.plugin.invoke("getConfig")
            syncSharedState(refreshed, false)
            const okCount = targets.filter(
              (s) => sharedProbeMap.value[s.key] && sharedProbeMap.value[s.key].ok
            ).length
            ctx.ui.toast.success(`前 ${targets.length} 个源测速完成（${okCount} 个可用），已自动优选排序`)
            if (!selectedSource.value && !submittedKeyword.value) {
              const curKey = activeBrowseSourceKey.value
              if (curKey && sharedProbeMap.value[curKey] && !sharedProbeMap.value[curKey].ok) {
                void fetchItems(true)
              }
            }
          }
        } finally {
          if (!unmounted) {
            quickProbing.value = false
          }
        }
      }

      async function initPage() {
        loading.value = true
        try {
          const cfgRes = await ctx.plugin.invoke("getConfig")
          syncSharedState(cfgRes, false)
          initialized.value = true
          if (sharedSources.value.length === 0) {
            loading.value = false
            return
          }
          await fetchItems(true)
        } catch {
          initialized.value = true
          loading.value = false
        }
      }

      watch(selectedSource, () => {
        if (!initialized.value) return
        void fetchItems(true)
      })

      watch(stateVersion, () => {
        if (!initialized.value) return
        if (
          selectedSource.value &&
          !sharedSources.value.some((s) => s.key === selectedSource.value)
        ) {
          selectedSource.value = ""
          return
        }
        void fetchItems(true)
      })

      watch(sentinelRef, () => {
        setupInfiniteObserver()
      })

      onMounted(() => {
        locateHeaderSlot()
        void initPage()
      })

      onBeforeUnmount(() => {
        unmounted = true
        if (debounceTimer) clearTimeout(debounceTimer)
        if (observer) {
          observer.disconnect()
          observer = null
        }
      })

      function renderDesktopHeaderControls() {
        const hasSources = sharedSources.value.length > 0
        return h("div", { class: "vodsub-header-actions" }, [
          h(
            "form",
            {
              class: [
                "vodsub-header-search",
                searchFocused.value || keyword.value ? "is-expanded" : "",
              ],
              onSubmit: (e) => {
                e.preventDefault()
                commitSearch(true)
              },
            },
            [
              h("span", { class: "vodsub-header-search-icon" }, [renderSearchIcon()]),
              h("input", {
                ref: headerInputRef,
                class: "vodsub-header-search-input",
                type: "search",
                value: keyword.value,
                placeholder: "搜索在线影视...",
                autocomplete: "off",
                onFocus: () => {
                  searchFocused.value = true
                },
                onBlur: () => {
                  searchFocused.value = false
                },
                onInput: (e) => {
                  keyword.value = e.target.value
                  commitSearch(false)
                },
                onKeydown: (e) => {
                  if (e.key === "Escape") {
                    if (keyword.value) {
                      e.stopPropagation()
                      clearSearch()
                    } else {
                      e.target.blur()
                    }
                  }
                },
              }),
              keyword.value
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "vodsub-header-search-clear",
                      "aria-label": "清空搜索",
                      onClick: clearSearch,
                    },
                    "×"
                  )
                : null,
            ]
          ),
          h(
            "button",
            {
              type: "button",
              class: ["vodsub-header-btn", !hasSources ? "is-highlight" : ""],
              title: "设置",
              onClick: () => openSettingsDialog("subs"),
            },
            [
              renderSettingsIcon(),
              h("span", "设置"),
              hasSources
                ? h("span", { class: "vodsub-header-badge" }, String(sharedSources.value.length))
                : null,
            ]
          ),
        ])
      }

      function renderMobileHeaderControls() {
        return h("div", { class: "vodsub-mobile-header-actions" }, [
          h(
            "button",
            {
              type: "button",
              class: "vodsub-mobile-icon-btn",
              "aria-label": "订阅设置",
              onClick: () => openSettingsDialog("subs"),
            },
            [renderSettingsIcon()]
          ),
          h(
            "button",
            {
              type: "button",
              class: [
                "vodsub-mobile-icon-btn",
                mobileSearchOpen.value || submittedKeyword.value ? "is-active" : "",
              ],
              "aria-label": "搜索",
              onClick: () => {
                mobileSearchOpen.value = !mobileSearchOpen.value
              },
            },
            [renderSearchIcon()]
          ),
        ])
      }

      return () => {
        const isMobile = Boolean(ctx.ui.isMobile && ctx.ui.isMobile.value)

        return h("div", { ref: rootRef, class: "vodsub-page" }, [
          // 将搜索与设置直接挂载到宿主右上角 PageHeader 中（若未找到目标容器则优雅内联兜底）
          headerTarget.value
            ? h(
                Teleport,
                { to: headerTarget.value },
                isMobile ? [renderMobileHeaderControls()] : [renderDesktopHeaderControls()]
              )
            : h("div", { class: "vodsub-fallback-header" }, [renderDesktopHeaderControls()]),

          // 移动端展开的轻量搜索框
          isMobile && (mobileSearchOpen.value || submittedKeyword.value)
            ? h("div", { class: "vodsub-mobile-search-bar" }, [
                h(Input, {
                  modelValue: keyword.value,
                  placeholder: "搜索在线影视...",
                  clearable: true,
                  "onUpdate:modelValue": (v) => {
                    keyword.value = v
                    commitSearch(false)
                  },
                  onEnter: () => commitSearch(true),
                  onClear: clearSearch,
                }),
              ])
            : null,

          // 顶部来源下拉框 + 快速测速入口 + 观看历史入口
          sharedSources.value.length > 0 || historyItems.value.length > 0
            ? h("div", { class: "vodsub-subbar" }, [
                h("div", { class: "vodsub-subbar-left" }, [
                  sharedSources.value.length > 0
                    ? h("div", { class: "vodsub-source-select" }, [
                        h(Select, {
                          modelValue: selectedSource.value,
                          options: sourceOptions.value,
                          "onUpdate:modelValue": (v) => {
                            viewMode.value = "browse"
                            selectedSource.value = String(v || "")
                          },
                        }),
                      ])
                    : null,
                  sharedSources.value.length > 0
                    ? h(
                        "button",
                        {
                          type: "button",
                          class: "vodsub-probe-quick-btn",
                          disabled: quickProbing.value,
                          title: "探测前排订阅源延迟并自动优选",
                          onClick: handleQuickProbeTopSources,
                        },
                        [
                          renderBoltIcon(),
                          h("span", quickProbing.value ? "测速中..." : "测速优选"),
                        ]
                      )
                    : null,
                  h(
                    "button",
                    {
                      type: "button",
                      class: [
                        "vodsub-probe-quick-btn",
                        viewMode.value === "history" ? "is-active" : "",
                      ],
                      title: "查看观看历史与断点续播",
                      onClick: () => {
                        viewMode.value = viewMode.value === "history" ? "browse" : "history"
                        if (viewMode.value === "browse") {
                          void nextTick(() => {
                            setupInfiniteObserver()
                            maybeFillViewport()
                          })
                        }
                      },
                    },
                    [
                      renderHistoryIcon(),
                      h("span", "观看历史"),
                      historyItems.value.length > 0
                        ? h(
                            "span",
                            { class: "vodsub-subbar-badge" },
                            String(historyItems.value.length)
                          )
                        : null,
                    ]
                  ),
                ]),
                viewMode.value === "history"
                  ? h("div", { class: "vodsub-subbar-right" }, [
                      h("div", { class: "vodsub-active-query" }, [
                        h("span", `共 ${historyItems.value.length} 条记录`),
                        historyItems.value.length > 0
                          ? h(
                              "button",
                              {
                                type: "button",
                                class: "vodsub-link-btn is-danger",
                                onClick: handleClearAllHistory,
                              },
                              "清空记录"
                            )
                          : null,
                        h(
                          "button",
                          {
                            type: "button",
                            class: "vodsub-link-btn",
                            onClick: () => {
                              viewMode.value = "browse"
                              void nextTick(() => {
                                setupInfiniteObserver()
                                maybeFillViewport()
                              })
                            },
                          },
                          "返回列表"
                        ),
                      ]),
                    ])
                  : submittedKeyword.value
                    ? h("div", { class: "vodsub-subbar-right" }, [
                        h("div", { class: "vodsub-active-query" }, [
                          h("span", `搜索「${submittedKeyword.value}」`),
                          h(
                            "button",
                            {
                              type: "button",
                              class: "vodsub-link-btn",
                              onClick: clearSearch,
                            },
                            "返回最新"
                          ),
                        ]),
                      ])
                    : null,
              ])
            : null,

          viewMode.value !== "history" && notice.value
            ? h("div", { class: "vodsub-notice" }, notice.value)
            : null,

          viewMode.value === "history"
            ? historyItems.value.length === 0
              ? h(
                  EmptyState,
                  {
                    title: "暂无观看记录",
                    description: "播放任意在线影片后，会自动保存集数与秒级播放进度，随时断点续播。",
                  },
                  {
                    default: () =>
                      h("div", { class: "vodsub-empty-actions" }, [
                        h(
                          Button,
                          {
                            variant: "primary",
                            onClick: () => {
                              viewMode.value = "browse"
                            },
                          },
                          () => "浏览最新影片"
                        ),
                      ]),
                  }
                )
              : h("div", { class: "vodsub-grid-wrap" }, [
                  h(
                    "div",
                    { class: "vodsub-poster-grid" },
                    historyItems.value.map((it) =>
                      h(VodPosterCard, {
                        key: it.id,
                        item: it,
                        removable: true,
                        onRemove: handleRemoveHistoryItem,
                      })
                    )
                  ),
                ])
            : loading.value
              ? h("div", { class: "vodsub-loading vodsub-loading-main" }, [
                  h(Loading, { class: "vodsub-spinner" }),
                ])
              : items.value.length === 0
                ? h(
                    EmptyState,
                    {
                      title:
                        sharedSources.value.length === 0
                          ? "尚未配置有效订阅源"
                          : submittedKeyword.value
                            ? "未搜索到相关影片"
                            : "暂无影片内容",
                      description:
                        sharedSources.value.length === 0
                          ? "点击右上角「设置」，可添加多个远程订阅链接或自定义影视源。"
                          : "可以尝试更换关键词、切换其他订阅源，或在设置中进行源测速。",
                    },
                    {
                      default: () =>
                        h(
                          "div",
                          { class: "vodsub-empty-actions" },
                          [
                            h(
                              Button,
                              {
                                variant: "primary",
                                onClick: () =>
                                  openSettingsDialog(
                                    sharedAllSources.value.length > 0 && sharedSources.value.length === 0
                                      ? "probe"
                                      : "subs"
                                  ),
                              },
                              () =>
                                sharedSources.value.length === 0
                                  ? "添加订阅源"
                                  : "管理与测速订阅源"
                            ),
                            submittedKeyword.value
                              ? h(
                                  Button,
                                  {
                                    variant: "default",
                                    onClick: clearSearch,
                                  },
                                  () => "返回最新列表"
                                )
                              : null,
                          ].filter(Boolean)
                        ),
                    }
                  )
                : h("div", { class: "vodsub-grid-wrap" }, [
                    h(
                      "div",
                      { class: "vodsub-poster-grid" },
                      items.value.map((it) => h(VodPosterCard, { key: it.id, item: it }))
                    ),

                    // 滚动自动无限加载底部哨兵与状态栏
                    h("div", { class: "vodsub-scroll-footer" }, [
                      loadingMore.value
                        ? h("div", { class: "vodsub-loading-more" }, [
                            h(Loading, { width: 18, height: 18, class: "vodsub-spinner-sm" }),
                          ])
                        : loadMoreError.value
                          ? h("div", { class: "vodsub-more-error" }, [
                              h("span", `加载更多失败：${loadMoreError.value}`),
                              h(
                                "button",
                                {
                                  type: "button",
                                  class: "vodsub-link-btn",
                                  onClick: () => fetchItems(false),
                                },
                                "点击重试"
                              ),
                            ])
                          : hasMore.value
                            ? h("div", {
                                ref: sentinelRef,
                                class: "vodsub-scroll-sentinel",
                                "aria-hidden": "true",
                              })
                            : items.value.length >= 12
                              ? h(
                                  "span",
                                  { class: "vodsub-end-tip" },
                                  `已加载全部 ${items.value.length} 部影片`
                                )
                              : null,
                    ]),
                  ]),
        ])
      }
    },
  })

  function buildSourceFilterOptions(sources, sourceCounts) {
    const list = [{ value: "", label: "全部订阅源" }]
    for (const s of sources || []) {
      const count =
        sourceCounts && typeof sourceCounts[s.key] === "number" ? sourceCounts[s.key] : undefined
      list.push({
        value: s.key,
        label: s.name,
        ...(count !== undefined ? { count } : {}),
      })
    }
    return list
  }

  return {
    searchSections: [
      {
        id: "vod-sub-search",
        label: "在线影视",
        layout: "poster-grid",
        previewLayout: "poster-grid",
        previewTransform: (items) => groupByTitle(items),
        showInAll: true,
        order: 60,
        pageSize: 24,
        filters: [
          {
            key: "sourceKey",
            label: "来源",
            options: [{ value: "", label: "全部订阅源" }],
          },
        ],
        toolbarActions: [
          {
            label: "订阅设置",
            tone: "primary",
            onClick: () => openSettingsDialog("subs"),
          },
        ],
        itemKey: (it) => it.id,
        itemComponent: VodPosterCard,
        emptyText: "未在在线影视源中搜到相关影片",
        emptyAction: {
          label: "配置订阅源",
          tone: "primary",
          onClick: () => openSettingsDialog("subs"),
        },
        async search({ keyword, page, pageSize, filters }) {
          const sourceKey = (filters && filters.sourceKey) || ""
          const res = await ctx.plugin.invoke("search", {
            keyword,
            page,
            pageSize,
            sourceKey,
          })
          syncSharedState(res, false)
          const rawList = Array.isArray(res && res.items) ? res.items : []
          const items = sourceKey ? rawList : groupByTitle(rawList)
          return {
            items,
            total: items.length,
            hasMore: Boolean(res && res.hasMore),
            filterOptions: {
              sourceKey: buildSourceFilterOptions(res && res.sources, res && res.sourceCounts),
            },
            notice: (res && res.notice) || "",
          }
        },
      },
    ],

    homeSections: [
      {
        id: "vod-sub-latest",
        label: "在线影视",
        layout: "poster-row",
        defaultOrder: 80,
        itemKey: (it) => it.id,
        itemComponent: VodPosterCard,
        async load() {
          const res = await ctx.plugin.invoke("listLatest", { page: 1, pageSize: 12 })
          syncSharedState(res, false)
          return Array.isArray(res && res.items) ? res.items : []
        },
        morePage: {
          title: "在线影视",
          layout: "poster-grid",
          pageSize: 24,
          filters: [
            {
              key: "sourceKey",
              label: "来源",
              options: [{ value: "", label: "优选订阅源" }],
            },
          ],
          toolbarActions: [
            {
              label: "订阅设置",
              tone: "primary",
              onClick: () => openSettingsDialog("subs"),
            },
          ],
          itemKey: (it) => it.id,
          itemComponent: VodPosterCard,
          emptyText: "尚未配置影视订阅源",
          emptyAction: {
            label: "配置订阅源",
            tone: "primary",
            onClick: () => openSettingsDialog("subs"),
          },
          async load({ page, pageSize, filters }) {
            const res = await ctx.plugin.invoke("listLatest", {
              page,
              pageSize,
              sourceKey: (filters && filters.sourceKey) || "",
            })
            syncSharedState(res, false)
            return {
              items: Array.isArray(res && res.items) ? res.items : [],
              total: Number((res && res.total) || 0),
              hasMore: Boolean(res && res.hasMore),
              filterOptions: {
                sourceKey: buildSourceFilterOptions(res && res.sources),
              },
              notice: (res && res.notice) || "",
            }
          },
        },
      },
    ],

    page: {
      label: "在线影视",
      title: "在线影视",
      icon: "movie",
      component: VodSubscriptionPage,
    },
  }
}
