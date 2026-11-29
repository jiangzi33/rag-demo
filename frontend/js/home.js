// 首页：问候语 + 常用功能入口（带图标）+ 最近文档（浏览 / 编辑 / 评论）+ 我的知识库 + 待处理事项。
// 依赖 pages.js（KbFormDialog / DocImportDialog）、history.js、permissions.js（permissionBadge）、
// notifications.js（noticeStore）、qa.js（openQa），须在它们之后加载。

// 线性图标（24×24，描边随 currentColor），不依赖图标库
const HOME_ICONS = {
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 11v6M9 14h6"/>',
  kb: '<path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/><path d="M18 19v2H6"/><path d="M9 7h5"/>',
  import: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="M8.5 11h5"/>',
  qa: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-5A8 8 0 1 1 21 12z"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.3 2.4c-.5.2-.8.6-.8 1.1v.5"/><path d="M12 16.5h.01"/>',
  perm: '<path d="M12 3 4 6v6c0 4.5 3.4 8.2 8 9 4.6-.8 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  comment: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
  arrow: '<path d="m9 6 6 6-6 6"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  sparkle: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.2-8.2"/><path d="m16 7 3 3"/><path d="m14 9 2 2"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 11v5M14 11v5"/>',
}

const HomeIcon = {
  props: { name: String, size: { type: Number, default: 22 } },
  template: `<svg class="home-svg" :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="HOME_ICONS[name]"></svg>`,
  setup: () => ({ HOME_ICONS }),
}

// 新建文档 / 导入文档前选择目标知识库：只列出我有写权限的
const KbPickDialog = {
  props: { modelValue: Boolean, title: String },
  emits: ['update:modelValue', 'picked'],
  template: `
  <el-dialog :model-value="modelValue" :title="title" width="420px" @update:model-value="$emit('update:modelValue', $event)" @open="load">
    <div v-loading="loading">
      <el-empty v-if="!loading && !options.length" description="还没有可写入的知识库，先新建一个吧" :image-size="70" />
      <el-select v-else v-model="kbId" filterable placeholder="选择知识库" class="full">
        <el-option v-for="kb in options" :key="kb.id" :label="kb.name" :value="kb.id" />
      </el-select>
    </div>
    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :disabled="!kbId" @click="confirm">确定</el-button>
    </template>
  </el-dialog>`,
  setup(props, { emit }) {
    const options = Vue.ref([])
    const kbId = Vue.ref(null)
    const loading = Vue.ref(false)
    const load = async () => {
      loading.value = true
      try {
        const data = await api.listKbs({ scope: 'mine', size: 100 })
        options.value = data.items.filter((kb) => hasPerm(kb.my_permission, 'write'))
        if (!options.value.some((kb) => kb.id === kbId.value)) kbId.value = options.value[0]?.id ?? null
      } finally {
        loading.value = false
      }
    }
    const confirm = () => {
      emit('update:modelValue', false)
      emit('picked', kbId.value)
    }
    return { options, kbId, loading, load, confirm }
  },
}

const greeting = () => {
  const h = new Date().getHours()
  if (h < 6) return '夜深了'
  if (h < 11) return '早上好'
  if (h < 13) return '中午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

// 列表里的时间精确到分钟，与其他页面一样直接展示后端返回的时间
const shortTime = (s) => formatTime(s).slice(0, 16)

const HomePage = {
  components: { HomeIcon, KbPickDialog, KbFormDialog, DocImportDialog, PermTag },
  template: `
  <div class="page home-page">
    <div class="home-hello">
      <h1>{{ greeting() }}，{{ auth.user?.nickname }}</h1>
      <p class="muted">{{ today }} · 今天想记录点什么？</p>
    </div>

    <div class="home-actions">
      <button v-for="a in actions" :key="a.key" type="button" class="home-action" @click="a.run">
        <span class="home-action-icon" :style="{ color: a.color, background: a.bg }"><home-icon :name="a.icon" /></span>
        <span class="home-action-text">
          <b>{{ a.title }}</b>
          <span class="muted">{{ a.desc }}</span>
        </span>
      </button>
    </div>

    <div class="home-grid">
      <div class="home-main">
        <section class="home-section">
          <div class="home-section-head">
            <div class="home-tabs" role="tablist">
              <button v-for="t in RECENT_TYPES" :key="t.value" type="button" role="tab" class="home-tab"
                      :class="{ active: recentType === t.value }" :aria-selected="recentType === t.value" @click="switchRecent(t.value)">
                <home-icon :name="t.value" :size="16" /> 最近{{ t.label }}
              </button>
            </div>
            <el-button link @click="$router.push({ path: '/history', query: { type: recentType } })">查看全部</el-button>
          </div>
          <div v-loading="recentLoading" class="home-recent">
            <el-empty v-if="!recentLoading && !recent.length" :description="RECENT_TYPE[recentType].empty" :image-size="70" />
            <div v-for="v in recent" :key="v.doc_id" class="home-recent-item" :class="{ locked: !canOpenRecent(v) }" @click="openRecentDoc($router, v)">
              <span class="home-file-icon"><home-icon name="file" :size="18" /></span>
              <span class="home-recent-main">
                <span class="home-recent-title" :title="v.title">{{ v.title || '文档已删除' }}</span>
                <span v-if="v.comment_content" class="home-recent-sub muted" :title="v.comment_content">“{{ v.comment_content }}”</span>
              </span>
              <span class="home-recent-kb muted">{{ v.kb_name || '-' }}</span>
              <span class="home-recent-time muted">{{ RECENT_TYPE[recentType].verb }}于 {{ shortTime(v.last_at) }}</span>
            </div>
          </div>
        </section>

        <section class="home-section">
          <div class="home-section-head">
            <h3><home-icon name="kb" :size="18" /> 我的知识库</h3>
            <el-button link @click="$router.push('/kb')">全部知识库</el-button>
          </div>
          <div v-loading="kbLoading" class="home-kbs">
            <el-empty v-if="!kbLoading && !kbs.length" description="还没有你有权限的知识库" :image-size="70">
              <el-button type="primary" @click="creatingKb = true">新建知识库</el-button>
            </el-empty>
            <div v-for="kb in kbs" :key="kb.id" class="home-kb" @click="$router.push('/kb/' + kb.id)">
              <div class="kb-icon">{{ kb.name.slice(0, 1) }}</div>
              <div class="home-kb-text">
                <div class="home-kb-name" :title="kb.name">{{ kb.name }}</div>
                <div class="muted">更新于 {{ shortTime(kb.updated_at) }}</div>
              </div>
              <perm-tag :perm="kb.my_permission" />
            </div>
          </div>
        </section>
      </div>

      <aside class="home-side">
        <section class="home-section">
          <div class="home-section-head"><h3>待处理</h3></div>
          <div class="home-todo" @click="$router.push('/notifications')">
            <span class="home-todo-icon" style="color:#2f7cf6;background:#eaf2ff"><home-icon name="bell" :size="18" /></span>
            <span>未读通知</span><b>{{ noticeStore.unread }}</b><home-icon name="arrow" :size="16" />
          </div>
          <div class="home-todo" @click="$router.push('/permissions')">
            <span class="home-todo-icon" style="color:#e8890c;background:#fff4e5"><home-icon name="perm" :size="18" /></span>
            <span>权限待处理</span><b>{{ permissionBadge.count }}</b><home-icon name="arrow" :size="16" />
          </div>
        </section>
        <section class="home-section home-tip">
          <h3>小提示</h3>
          <p class="muted">在文档中选中文字可以划词评论；右下角的智能问答会基于你有权限的知识库回答问题，并标注出处。</p>
        </section>
      </aside>
    </div>

    <kb-pick-dialog v-model="pick.visible" :title="pick.title" @picked="onPicked" />
    <kb-form-dialog v-model="creatingKb" :kb="null" @saved="(kb) => kb && $router.push('/kb/' + kb.id)" />
    <doc-import-dialog v-if="importKbId" v-model="importing" :kb-id="importKbId" @imported="loadRecent" />
  </div>`,
  setup() {
    const router = VueRouter.useRouter()
    const recent = Vue.ref([])
    const recentLoading = Vue.ref(false)
    // 最近文档的当前标签，按浏览器记住（存储不可用时退回“浏览”）
    const RECENT_TAB_KEY = 'home_recent_type'
    const savedType = (() => { try { return localStorage.getItem(RECENT_TAB_KEY) } catch { return null } })()
    const recentType = Vue.ref(RECENT_TYPE[savedType] ? savedType : 'view')
    const kbs = Vue.ref([])
    const kbLoading = Vue.ref(false)
    const creatingKb = Vue.ref(false)
    const importing = Vue.ref(false)
    const importKbId = Vue.ref(null)
    const pick = Vue.reactive({ visible: false, title: '', mode: '' })
    const today = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })

    const choose = (mode, title) => Object.assign(pick, { visible: true, mode, title })
    const onPicked = (kbId) => {
      if (pick.mode === 'doc') router.push(`/kb/${kbId}/docs/new`)
      else {
        importKbId.value = kbId
        importing.value = true
      }
    }

    const actions = [
      { key: 'doc', icon: 'doc', title: '新建文档', desc: '在知识库中写一篇文档', color: '#00a35e', bg: '#e8f7f0',
        run: () => choose('doc', '新建文档到…') },
      { key: 'kb', icon: 'kb', title: '新建知识库', desc: '用知识库组织文档', color: '#2f7cf6', bg: '#eaf2ff',
        run: () => { creatingKb.value = true } },
      { key: 'import', icon: 'import', title: '导入文档', desc: 'Word / Markdown / PDF 等', color: '#7a5af5', bg: '#f1edff',
        run: () => choose('import', '导入文档到…') },
      { key: 'search', icon: 'search', title: '内容检索', desc: '按语义查找文档片段', color: '#e8890c', bg: '#fff4e5',
        run: () => router.push('/search') },
      { key: 'qa', icon: 'qa', title: '智能问答', desc: '基于知识库回答问题', color: '#e5484d', bg: '#ffeeee',
        run: openQa },
      { key: 'perm', icon: 'perm', title: '权限中心', desc: '邀请、申请与审批', color: '#0e9aa7', bg: '#e6f7f8',
        run: () => router.push('/permissions') },
    ]

    const loadRecent = async () => {
      const type = recentType.value
      recentLoading.value = true
      try {
        const items = (await api.listRecentDocs(type, { size: 8 })).items
        if (type === recentType.value) recent.value = items // 加载期间切换了标签，丢弃旧结果
      } finally {
        if (type === recentType.value) recentLoading.value = false
      }
    }
    const switchRecent = (type) => {
      if (type === recentType.value) return
      recentType.value = type
      try { localStorage.setItem(RECENT_TAB_KEY, type) } catch { /* 忽略 */ }
      recent.value = []
      loadRecent()
    }
    const loadKbs = async () => {
      kbLoading.value = true
      try {
        kbs.value = (await api.listKbs({ scope: 'mine', size: 6 })).items
      } finally {
        kbLoading.value = false
      }
    }

    Vue.onMounted(() => { loadRecent(); loadKbs() })
    return {
      auth, noticeStore, permissionBadge, greeting, today, actions, recent, recentLoading, kbs, kbLoading,
      creatingKb, importing, importKbId, pick, onPicked, loadRecent, shortTime,
      RECENT_TYPES, RECENT_TYPE, recentType, switchRecent, canOpenRecent, openRecentDoc,
    }
  },
}
