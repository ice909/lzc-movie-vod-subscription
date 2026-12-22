import { computed, defineComponent, h, onMounted, ref, watch } from "vue"

const MAX_PLAYLIST_ITEMS = 100

function normalizeTitleKey(title) {
  return String(title || "")
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_:：()（）【】[\]]+/g, "")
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
      group.variants.push(item)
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
    return new Date(ts).toLocaleString()
  } catch {
    return ""
  }
}

export function register(ctx) {
  const { PosterCard, Button, Input, Textarea, Select, Tabs, Tag, FormItem, EmptyState, Loading } =
    ctx.ui.components

  async function playEpisodes(vod, line, episodeIndex) {
    const episodes = Array.isArray(line && line.episodes) ? line.episodes : []
    if (episodes.length === 0) {
      ctx.ui.toast.warning("该线路暂无可播放剧集")
      return
    }

    let sliceStart = 0
    if (episodes.length > MAX_PLAYLIST_ITEMS) {
      sliceStart = Math.max(0, Math.min(episodeIndex - 10, episodes.length - MAX_PLAYLIST_ITEMS))
    }
    const sliced = episodes.slice(sliceStart, sliceStart + MAX_PLAYLIST_ITEMS)
    const startIndex = Math.max(0, episodeIndex - sliceStart)

    try {
      await ctx.player.playCustomStream({
        items: sliced.map((ep) => ({
          id: `${vod.sourceKey}_${vod.vodId}_${ep.id}`,
          title: episodes.length > 1 ? `${vod.title} - ${ep.title}` : vod.title,
          url: ep.url,
          logo: vod.poster || undefined,
          isLive: false,
        })),
        startIndex,
      })
    } catch (err) {
      ctx.ui.toast.error(
        `播放失败：${err && err.message ? err.message : "请检查播放地址或播放器版本"}`
      )
    }
  }

  // ===== 影片详情 / 换源 / 选集弹窗 =====
  const VodDetailDialog = defineComponent({
    name: "VodSubDetailDialog",
    props: {
      item: { type: Object, required: true },
    },
    setup(props) {
      const variants = computed(() =>
        Array.isArray(props.item.variants) && props.item.variants.length > 0
          ? props.item.variants
          : [props.item]
      )
      const activeVariantIdx = ref(0)
      const activeLineIdx = ref("0")
      const loadingDetail = ref(false)
      const detailCache = ref({})

      const currentVod = computed(() => {
        const base = variants.value[activeVariantIdx.value] || variants.value[0]
        return detailCache.value[base.id] || base
      })

      const lineTabs = computed(() =>
        (currentVod.value.lines || []).map((l, idx) => ({
          key: String(idx),
          label: `${l.name} (${l.episodes.length})`,
        }))
      )

      const currentLine = computed(() => {
        const lines = currentVod.value.lines || []
        const idx = Number(activeLineIdx.value)
        return lines[idx] || lines[0] || null
      })

      async function ensureDetail(vod) {
        if (!vod || (Array.isArray(vod.lines) && vod.lines.length > 0)) return
        if (detailCache.value[vod.id]) return
        loadingDetail.value = true
        try {
          const fresh = await ctx.plugin.invoke("getDetail", {
            sourceKey: vod.sourceKey,
            vodId: vod.vodId,
          })
          if (fresh) {
            detailCache.value = { ...detailCache.value, [vod.id]: fresh }
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "加载影片详情失败")
        } finally {
          loadingDetail.value = false
        }
      }

      watch(
        activeVariantIdx,
        () => {
          activeLineIdx.value = "0"
          ensureDetail(currentVod.value)
        },
        { immediate: true }
      )

      onMounted(() => {
        ensureDetail(currentVod.value)
      })

      return () => {
        const vod = currentVod.value
        const metaParts = [vod.year, vod.area, vod.typeName, vod.remarks].filter(Boolean)

        return h("div", { class: "vodsub-dialog" }, [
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
              h("div", { class: "vodsub-title-row" }, [
                h("h3", { class: "vodsub-title" }, vod.title),
                h(Tag, { type: "info" }, () => vod.sourceName),
              ]),
              metaParts.length > 0 ? h("div", { class: "vodsub-meta" }, metaParts.join(" · ")) : null,
              vod.actor ? h("div", { class: "vodsub-subline" }, `主演：${vod.actor}`) : null,
              vod.blurb ? h("p", { class: "vodsub-blurb" }, vod.blurb) : null,
              currentLine.value && currentLine.value.episodes.length > 0
                ? h("div", { class: "vodsub-primary-actions" }, [
                    h(
                      Button,
                      {
                        variant: "primary",
                        size: "small",
                        onClick: () => playEpisodes(vod, currentLine.value, 0),
                      },
                      () =>
                        currentLine.value.episodes.length > 1
                          ? `立即播放（${currentLine.value.episodes[0].title}）`
                          : "立即播放"
                    ),
                  ])
                : null,
            ]),
          ]),

          variants.value.length > 1
            ? h("div", { class: "vodsub-section" }, [
                h("div", { class: "vodsub-section-label" }, `切换来源（${variants.value.length}）`),
                h(
                  "div",
                  { class: "vodsub-source-list" },
                  variants.value.map((v, idx) =>
                    h(
                      Button,
                      {
                        key: v.id,
                        size: "small",
                        variant: idx === activeVariantIdx.value ? "primary" : "default",
                        onClick: () => {
                          activeVariantIdx.value = idx
                        },
                      },
                      () => (v.remarks ? `${v.sourceName} · ${v.remarks}` : v.sourceName)
                    )
                  )
                ),
              ])
            : null,

          h("div", { class: "vodsub-section" }, [
            loadingDetail.value
              ? h("div", { class: "vodsub-loading" }, [h(Loading), h("span", "正在加载选集...")])
              : lineTabs.value.length === 0
                ? h(EmptyState, {
                    title: "暂无可直连播放的地址",
                    description: "可以尝试切换其他订阅源，或在订阅设置中添加更多源。",
                  })
                : h("div", { class: "vodsub-lines" }, [
                    lineTabs.value.length > 1
                      ? h(Tabs, {
                          modelValue: activeLineIdx.value,
                          items: lineTabs.value,
                          "onUpdate:modelValue": (val) => {
                            activeLineIdx.value = val
                          },
                        })
                      : null,
                    h(
                      "div",
                      { class: "vodsub-episodes" },
                      (currentLine.value ? currentLine.value.episodes : []).map((ep, idx) =>
                        h(
                          "button",
                          {
                            key: ep.id,
                            type: "button",
                            class: "vodsub-ep-btn",
                            title: ep.title,
                            onClick: () => playEpisodes(vod, currentLine.value, idx),
                          },
                          ep.title
                        )
                      )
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

  // ===== 订阅设置面板（可内嵌在页面 Tab，也可作为弹窗打开） =====
  const VodSettingsPanel = defineComponent({
    name: "VodSubSettingsPanel",
    props: {
      onSaved: { type: Function, default: null },
    },
    setup(props) {
      const loading = ref(true)
      const saving = ref(false)
      const syncing = ref(false)
      const subscriptionUrl = ref("")
      const customSources = ref("")
      const timeoutMs = ref("6000")
      const maxSources = ref("12")
      const sources = ref([])
      const remoteError = ref("")
      const syncedAt = ref(0)

      function applyResult(res) {
        if (!res) return
        if (res.config) {
          subscriptionUrl.value = String(res.config.subscriptionUrl || "")
          customSources.value = String(res.config.customSources || "")
          timeoutMs.value = String(res.config.timeoutMs || 6000)
          maxSources.value = String(res.config.maxSources || 12)
        }
        sources.value = Array.isArray(res.sources) ? res.sources : []
        remoteError.value = String(res.remoteError || "")
        syncedAt.value = Number(res.syncedAt || 0)
      }

      async function loadConfig() {
        loading.value = true
        try {
          const res = await ctx.plugin.invoke("getConfig")
          applyResult(res)
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "加载订阅配置失败")
        } finally {
          loading.value = false
        }
      }

      async function saveConfig() {
        saving.value = true
        try {
          const res = await ctx.plugin.invoke("saveConfig", {
            subscriptionUrl: subscriptionUrl.value,
            customSources: customSources.value,
            timeoutMs: Number(timeoutMs.value) || 6000,
            maxSources: Number(maxSources.value) || 12,
          })
          applyResult(res)
          if (res && res.remoteError) {
            ctx.ui.toast.warning(res.remoteError)
          } else {
            ctx.ui.toast.success(`已保存并同步 ${sources.value.length} 个订阅源`)
          }
          if (typeof props.onSaved === "function") {
            props.onSaved(res)
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "保存订阅配置失败")
        } finally {
          saving.value = false
        }
      }

      async function syncOnly() {
        syncing.value = true
        try {
          const res = await ctx.plugin.invoke("syncSubscription")
          applyResult(res)
          if (res && res.remoteError) {
            ctx.ui.toast.warning(res.remoteError)
          } else {
            ctx.ui.toast.success(`已刷新，当前共 ${sources.value.length} 个可用源`)
          }
          if (typeof props.onSaved === "function") {
            props.onSaved(res)
          }
        } catch (err) {
          ctx.ui.toast.error(err && err.message ? err.message : "刷新订阅失败")
        } finally {
          syncing.value = false
        }
      }

      onMounted(loadConfig)

      return () => {
        if (loading.value) {
          return h("div", { class: "vodsub-loading" }, [h(Loading), h("span", "正在加载配置...")])
        }

        return h("div", { class: "vodsub-settings" }, [
          h(
            FormItem,
            {
              label: "远程订阅地址",
              description:
                "支持 MoonTV / LibreTV / LunaTV 格式 JSON（api_site / sites），或每行“名称,API地址”的纯文本订阅。",
            },
            () =>
              h(Input, {
                modelValue: subscriptionUrl.value,
                placeholder: "https://example.com/config.json",
                clearable: true,
                "onUpdate:modelValue": (v) => {
                  subscriptionUrl.value = v
                },
              })
          ),

          h(
            FormItem,
            {
              label: "自定义订阅源",
              description:
                "每行一个源（名称,https://.../api.php/provide/vod），或直接粘贴 JSON，会与远程订阅自动合并去重。",
            },
            () =>
              h(Textarea, {
                modelValue: customSources.value,
                rows: 5,
                placeholder: "示例源,https://example.com/api.php/provide/vod",
                "onUpdate:modelValue": (v) => {
                  customSources.value = v
                },
              })
          ),

          h("div", { class: "vodsub-settings-grid" }, [
            h(
              FormItem,
              {
                label: "单源超时（毫秒）",
                description: "建议 4000~10000，避免慢源拖慢搜索",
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
                label: "单次最大搜索源数",
                description: "聚合搜索最多并发查询源数（1~24）",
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

          remoteError.value ? h("div", { class: "vodsub-error-banner" }, remoteError.value) : null,

          h("div", { class: "vodsub-settings-actions" }, [
            h(
              Button,
              {
                variant: "primary",
                loading: saving.value,
                onClick: saveConfig,
              },
              () => "保存并同步"
            ),
            h(
              Button,
              {
                variant: "default",
                loading: syncing.value,
                disabled: saving.value,
                onClick: syncOnly,
              },
              () => "仅刷新远程订阅"
            ),
          ]),

          h("div", { class: "vodsub-sources-box" }, [
            h("div", { class: "vodsub-sources-head" }, [
              h("span", { class: "vodsub-section-label" }, `当前已解析订阅源（${sources.value.length}）`),
              syncedAt.value
                ? h("span", { class: "vodsub-sync-time" }, `上次同步：${formatSyncTime(syncedAt.value)}`)
                : null,
            ]),
            sources.value.length === 0
              ? h("div", { class: "vodsub-sources-empty" }, "暂无可用订阅源，请先在上方填写并保存。")
              : h(
                  "div",
                  { class: "vodsub-sources-table" },
                  sources.value.map((s) =>
                    h("div", { key: s.key, class: "vodsub-source-row" }, [
                      h("span", { class: "vodsub-source-name" }, s.name),
                      h("span", { class: "vodsub-source-api", title: s.api }, s.api),
                    ])
                  )
                ),
          ]),
        ])
      }
    },
  })

  function openSettingsDialog(onSaved) {
    let handle = null
    handle = ctx.ui.openDialog({
      title: "第三方影视订阅设置",
      component: VodSettingsPanel,
      props: {
        onSaved: (res) => {
          if (typeof onSaved === "function") onSaved(res)
          if (res && !res.remoteError && res.sources && res.sources.length > 0 && handle) {
            handle.close()
          }
        },
      },
    })
  }

  // ===== 通用海报卡 =====
  const VodPosterCard = defineComponent({
    name: "VodSubPosterCard",
    props: {
      item: { type: Object, required: true },
    },
    setup(props) {
      return () => {
        const it = props.item
        const variantCount = Array.isArray(it.variants) ? it.variants.length : 1
        const badge = variantCount > 1 ? `${variantCount} 个源` : it.sourceName || ""
        const subtitleParts = [it.year, it.typeName].filter(Boolean)
        return h(PosterCard, {
          title: it.title,
          subtitle: subtitleParts.join(" · ") || it.sourceName,
          poster: it.poster,
          badge,
          meta: it.remarks || (it.episodeCount > 1 ? `共${it.episodeCount}集` : ""),
          onClick: () => openVodDetail(it),
        })
      }
    },
  })

  // ===== 侧边栏独立页面（内置「影片浏览」+「订阅设置」双 Tab） =====
  const VodSubscriptionPage = defineComponent({
    name: "VodSubMainPage",
    setup() {
      const activeTab = ref("browse")
      const keyword = ref("")
      const submittedKeyword = ref("")
      const selectedSource = ref("")
      const sources = ref([])
      const items = ref([])
      const page = ref(1)
      const hasMore = ref(false)
      const loading = ref(false)
      const loadingMore = ref(false)
      const notice = ref("")
      const initialized = ref(false)

      const tabItems = computed(() => [
        { key: "browse", label: "影片浏览" },
        {
          key: "settings",
          label: sources.value.length > 0 ? `订阅设置 (${sources.value.length})` : "订阅设置",
        },
      ])

      const sourceOptions = computed(() => [
        { value: "", label: submittedKeyword.value ? "全部订阅源" : "默认订阅源" },
        ...sources.value.map((s) => ({ value: s.key, label: s.name })),
      ])

      async function fetchItems(reset) {
        if (reset) {
          page.value = 1
          loading.value = true
        } else {
          loadingMore.value = true
        }
        notice.value = ""
        try {
          const kw = submittedKeyword.value.trim()
          const targetPage = reset ? 1 : page.value + 1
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
                sourceKey: selectedSource.value,
              })

          const list = Array.isArray(res && res.items) ? res.items : []
          const nextItems = kw && !selectedSource.value ? groupByTitle(list) : list
          if (Array.isArray(res && res.sources)) {
            sources.value = res.sources
          }
          notice.value = String((res && res.notice) || "")
          hasMore.value = Boolean(res && res.hasMore)
          page.value = targetPage
          items.value = reset ? nextItems : [...items.value, ...nextItems]
        } catch (err) {
          notice.value = err && err.message ? err.message : "加载失败"
          if (reset) items.value = []
        } finally {
          loading.value = false
          loadingMore.value = false
        }
      }

      async function initPage() {
        loading.value = true
        try {
          const cfgRes = await ctx.plugin.invoke("getConfig")
          sources.value = Array.isArray(cfgRes && cfgRes.sources) ? cfgRes.sources : []
          initialized.value = true
          if (sources.value.length === 0) {
            activeTab.value = "settings"
            loading.value = false
            return
          }
          await fetchItems(true)
        } catch {
          initialized.value = true
          loading.value = false
        }
      }

      function onSearchSubmit() {
        submittedKeyword.value = keyword.value.trim()
        fetchItems(true)
      }

      function onSearchClear() {
        keyword.value = ""
        if (submittedKeyword.value) {
          submittedKeyword.value = ""
          fetchItems(true)
        }
      }

      watch(selectedSource, () => {
        if (!initialized.value || activeTab.value !== "browse") return
        fetchItems(true)
      })

      onMounted(initPage)

      return () =>
        h("div", { class: "vodsub-page" }, [
          h("div", { class: "vodsub-page-tabs" }, [
            h(Tabs, {
              modelValue: activeTab.value,
              items: tabItems.value,
              "onUpdate:modelValue": (val) => {
                activeTab.value = val
                if (val === "browse" && items.value.length === 0 && sources.value.length > 0) {
                  fetchItems(true)
                }
              },
            }),
          ]),

          activeTab.value === "settings"
            ? h("div", { class: "vodsub-page-settings-wrap" }, [
                h(VodSettingsPanel, {
                  onSaved: (res) => {
                    sources.value = Array.isArray(res && res.sources) ? res.sources : []
                    if (sources.value.length > 0 && !(res && res.remoteError)) {
                      activeTab.value = "browse"
                      fetchItems(true)
                    }
                  },
                }),
              ])
            : h("div", { class: "vodsub-page-browse" }, [
                h("div", { class: "vodsub-toolbar" }, [
                  h("div", { class: "vodsub-search-input" }, [
                    h(Input, {
                      modelValue: keyword.value,
                      placeholder: "聚合搜索第三方订阅影片（回车搜索）...",
                      clearable: true,
                      "onUpdate:modelValue": (v) => {
                        keyword.value = v
                      },
                      onEnter: onSearchSubmit,
                      onClear: onSearchClear,
                    }),
                  ]),
                  h(
                    Button,
                    {
                      variant: "primary",
                      onClick: onSearchSubmit,
                    },
                    () => "搜索"
                  ),
                  sources.value.length > 0
                    ? h("div", { class: "vodsub-source-select" }, [
                        h(Select, {
                          modelValue: selectedSource.value,
                          options: sourceOptions.value,
                          "onUpdate:modelValue": (v) => {
                            selectedSource.value = String(v || "")
                          },
                        }),
                      ])
                    : null,
                ]),

                notice.value ? h("div", { class: "vodsub-notice" }, notice.value) : null,

                loading.value
                  ? h("div", { class: "vodsub-loading" }, [h(Loading), h("span", "正在加载影片...")])
                  : items.value.length === 0
                    ? h(
                        EmptyState,
                        {
                          title: sources.value.length === 0 ? "尚未配置订阅源" : "未找到相关影片",
                          description:
                            sources.value.length === 0
                              ? "先在「订阅设置」中填写远程订阅地址或自定义源。"
                              : "可以尝试更换关键词或切换订阅源。",
                        },
                        {
                          default: () =>
                            sources.value.length === 0
                              ? h(
                                  Button,
                                  {
                                    variant: "primary",
                                    onClick: () => {
                                      activeTab.value = "settings"
                                    },
                                  },
                                  () => "去配置订阅源"
                                )
                              : null,
                        }
                      )
                    : h("div", { class: "vodsub-grid-wrap" }, [
                        h(
                          "div",
                          { class: "vodsub-poster-grid" },
                          items.value.map((it) => h(VodPosterCard, { key: it.id, item: it }))
                        ),
                        hasMore.value
                          ? h("div", { class: "vodsub-load-more" }, [
                              h(
                                Button,
                                {
                                  loading: loadingMore.value,
                                  onClick: () => fetchItems(false),
                                },
                                () => "加载更多"
                              ),
                            ])
                          : null,
                      ]),
              ]),
        ])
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
        label: "第三方订阅",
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
            onClick: () => openSettingsDialog(),
          },
        ],
        itemKey: (it) => it.id,
        itemComponent: VodPosterCard,
        emptyText: "未在第三方订阅源中搜到相关影片",
        emptyAction: {
          label: "配置订阅源",
          tone: "primary",
          onClick: () => openSettingsDialog(),
        },
        async search({ keyword, page, pageSize, filters }) {
          const sourceKey = (filters && filters.sourceKey) || ""
          const res = await ctx.plugin.invoke("search", {
            keyword,
            page,
            pageSize,
            sourceKey,
          })
          const rawItems = Array.isArray(res && res.items) ? res.items : []
          const items = sourceKey ? rawItems : groupByTitle(rawItems)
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
        label: "第三方订阅 · 最新更新",
        layout: "poster-row",
        defaultOrder: 80,
        itemKey: (it) => it.id,
        itemComponent: VodPosterCard,
        async load() {
          const res = await ctx.plugin.invoke("listLatest", { page: 1, pageSize: 12 })
          return Array.isArray(res && res.items) ? res.items : []
        },
        morePage: {
          title: "第三方订阅 · 最新更新",
          layout: "poster-grid",
          pageSize: 24,
          filters: [
            {
              key: "sourceKey",
              label: "来源",
              options: [{ value: "", label: "默认订阅源" }],
            },
          ],
          toolbarActions: [
            {
              label: "订阅设置",
              tone: "primary",
              onClick: () => openSettingsDialog(),
            },
          ],
          itemKey: (it) => it.id,
          itemComponent: VodPosterCard,
          emptyText: "尚未配置第三方订阅源",
          emptyAction: {
            label: "配置订阅源",
            tone: "primary",
            onClick: () => openSettingsDialog(),
          },
          async load({ page, pageSize, filters }) {
            const res = await ctx.plugin.invoke("listLatest", {
              page,
              pageSize,
              sourceKey: (filters && filters.sourceKey) || "",
            })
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
      label: "第三方订阅",
      title: "第三方影视订阅",
      icon: "movie",
      component: VodSubscriptionPage,
    },
  }
}
