// 最近文档：最近浏览 / 编辑 / 评论过的文档，每篇文档一条，按最近一次的时间倒序分页。
// - 浏览：在文档阅读页打开时记录（编辑页不记录）
// - 编辑：新建、导入、保存且内容有变化时记录
// - 评论：来自文档中的评论 / 回复，点击定位到最近一条评论；不能在这里删除
// 权限列为当前的有效权限，失去读权限后不再提供“查看”入口。
// 依赖 permissions.js 中的 PermTag / UserCell；首页（home.js）复用这里的 RECENT_TYPES / openRecentDoc。

const RECENT_TYPES = [
  { value: 'view', label: '浏览', timeLabel: '最近浏览', countLabel: '浏览次数', verb: '浏览', empty: '还没有浏览过文档', removable: true },
  { value: 'edit', label: '编辑', timeLabel: '最近编辑', countLabel: '编辑次数', verb: '编辑', empty: '还没有编辑过文档', removable: true },
  { value: 'comment', label: '评论', timeLabel: '最近评论', countLabel: '评论数', verb: '评论', empty: '还没有评论过文档', removable: false },
]
const RECENT_TYPE = Object.fromEntries(RECENT_TYPES.map((t) => [t.value, t]))

const canOpenRecent = (row) => !!row.title && hasPerm(row.my_permission, 'read')
// 打开文档；评论记录定位到最近一条评论
const recentDocLink = (row) =>
  `/kb/${row.kb_id}/docs/${row.doc_id}` + (row.type === 'comment' && row.comment_id ? `?comment=${row.comment_id}` : '')
const openRecentDoc = (router, row) => {
  if (canOpenRecent(row)) router.push(recentDocLink(row))
  else if (row.title) ElementPlus.ElMessage.warning('已没有该文档的读权限，可在知识库中申请')
}

const HistoryPage = {
  components: { PermTag, UserCell },
  template: `
  <div class="page perm-page">
    <div class="kb-toolbar">
      <h2 class="page-title">最近文档</h2>
      <el-radio-group v-model="query.type" @change="switchType">
        <el-radio-button v-for="t in RECENT_TYPES" :key="t.value" :value="t.value">{{ t.label }}</el-radio-button>
      </el-radio-group>
      <el-button v-if="meta.removable" :disabled="!total" @click="clearAll">清空{{ meta.label }}记录</el-button>
    </div>
    <el-card shadow="never">
      <el-table :data="items" v-loading="loading" :empty-text="meta.empty" @row-click="open" row-class-name="clickable-row">
        <el-table-column label="文档" min-width="220">
          <template #default="{ row }">
            <div v-if="row.title" class="history-title">{{ row.title }}</div>
            <div v-else class="muted">文档已删除</div>
            <div v-if="row.comment_content" class="history-comment muted" :title="row.comment_content">“{{ row.comment_content }}”</div>
          </template>
        </el-table-column>
        <el-table-column label="所在知识库" min-width="140">
          <template #default="{ row }">
            <el-button v-if="row.kb_name" link @click.stop="$router.push('/kb/' + row.kb_id)">{{ row.kb_name }}</el-button>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>
        <el-table-column v-if="!isNarrow" label="作者" min-width="130">
          <template #default="{ row }"><user-cell v-if="row.author" :user="row.author" /></template>
        </el-table-column>
        <el-table-column :label="meta.timeLabel" width="170">
          <template #default="{ row }">{{ formatTime(row.last_at) }}</template>
        </el-table-column>
        <el-table-column v-if="!isNarrow" :label="meta.countLabel" width="90" align="center" prop="count" />
        <el-table-column v-if="!isNarrow" label="我的权限" width="100">
          <template #default="{ row }"><perm-tag :perm="row.my_permission" partial="无权限" /></template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <span @click.stop>
              <el-button v-if="canOpenRecent(row)" link type="primary" @click="open(row)">查看</el-button>
              <el-button v-if="meta.removable" link type="danger" @click="remove(row)">删除</el-button>
            </span>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination v-if="total > query.size" class="pager" background layout="total, prev, pager, next"
        :total="total" v-model:current-page="query.page" :page-size="query.size" @current-change="load" />
    </el-card>
  </div>`,
  setup() {
    const router = VueRouter.useRouter()
    const route = VueRouter.useRoute()
    const items = Vue.ref([])
    const total = Vue.ref(0)
    const loading = Vue.ref(false)
    // 当前标签记在地址栏（?type=edit），首页“查看全部”直接进入对应标签，刷新后保持
    const query = Vue.reactive({ type: RECENT_TYPE[route.query.type] ? route.query.type : 'view', page: 1, size: 20 })
    const meta = Vue.computed(() => RECENT_TYPE[query.type])
    const isNarrow = window.innerWidth < 768

    const load = async () => {
      loading.value = true
      const type = query.type
      try {
        const page = await api.listRecentDocs(type, { page: query.page, size: query.size })
        if (type !== query.type) return // 加载期间切换了标签，丢弃旧结果
        // 删除后当前页空了：回到上一页
        if (!page.items.length && query.page > 1) {
          query.page -= 1
          return load()
        }
        items.value = page.items
        total.value = page.total
      } finally {
        if (type === query.type) loading.value = false
      }
    }
    const switchType = () => {
      router.replace({ query: { ...route.query, type: query.type } })
      query.page = 1
      items.value = []
      load()
    }
    const open = (row) => openRecentDoc(router, row)
    const remove = async (row) => {
      await api.removeRecentDoc(query.type, row.doc_id)
      load()
    }
    const clearAll = async () => {
      const label = meta.value.label
      await ElementPlus.ElMessageBox.confirm(`确定清空全部${label}记录吗？文档本身不受影响。`, `清空${label}记录`, { type: 'warning' })
      await api.clearRecentDocs(query.type)
      ElementPlus.ElMessage.success('已清空')
      query.page = 1
      load()
    }
    Vue.onMounted(load)
    return { RECENT_TYPES, items, total, loading, query, meta, isNarrow, load, switchType, canOpenRecent, open, remove, clearAll, formatTime }
  },
}
