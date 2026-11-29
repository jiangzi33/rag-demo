// 智能问答：右下角的机器人浮窗。每个问题先检索最相关的文档片段，再由大模型整合生成回答（流式输出）。
// 回答中的 [1] [2] 是参考片段的序号，点击跳转到文档并高亮该片段。
// 浮窗挂在 Layout 中、所有页面共用：切换页面或收起浮窗时对话不丢失，回答继续生成；换了登录用户时清空。

// open：浮窗是否展开；wide：大窗模式；unseen：收起期间有新回答完成（按钮上显示红点）
const qaStore = Vue.reactive({ userId: null, messages: [], kbIds: [], open: false, wide: false, unseen: false })
const openQa = () => { qaStore.open = true }

const ICON_ROBOT = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6"
  stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v3"/><circle cx="12" cy="2.6" r="1" fill="currentColor"/>
  <rect x="4" y="6.5" width="16" height="12" rx="4"/><circle cx="9" cy="12.5" r="1.4" fill="currentColor"/>
  <circle cx="15" cy="12.5" r="1.4" fill="currentColor"/><path d="M9.5 16h5"/><path d="M2 11.5v3M22 11.5v3"/></svg>`

// 读取 SSE 流：每个事件为一行 data: {json}
const readSse = async (response, onEvent) => {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n\n')
    buffer = parts.pop()
    parts.forEach((part) => {
      const line = part.split('\n').find((l) => l.startsWith('data:'))
      if (line) onEvent(JSON.parse(line.slice(5)))
    })
  }
}

// 流式接口不走 axios（浏览器中的 axios 不支持逐块读取响应），登录态和错误处理与 http 拦截器保持一致
// 问答和文档摘要（docs.js）共用
const streamSse = async (path, data, signal, onEvent) => {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
    body: JSON.stringify(data),
    signal,
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    if (res.status === 401 && auth.token) {
      stopNotificationPolling()
      auth.logout()
      window.location.hash = '#/login'
    }
    throw new Error(body?.message || `请求失败（${res.status}）`)
  }
  await readSse(res, onEvent)
}
const streamChat = (data, signal, onEvent) => streamSse('/qa/chat', data, signal, onEvent)

// 片段没有 id（文档摘要基于未重建的正文临时切分）时只跳转到文档
const sourceLink = (s) => `#/kb/${s.kb_id}/docs/${s.doc_id}${s.chunk_id ? `?chunk=${s.chunk_id}` : ''}`

// 回答渲染为 Markdown；[1]、[1, 2]、[1][2] 中的序号替换为跳转到对应片段的链接，不存在的序号原样保留
const renderAnswer = (text, sources) => {
  const linked = (text || '').replace(/\[(\d+(?:\s*[,，、]\s*\d+)*)\]/g, (match, nums) => {
    const ids = nums.split(/\s*[,，、]\s*/).map(Number)
    if (!ids.every((n) => sources[n - 1])) return match
    return ids.map((n) => `<a class="qa-cite" href="${sourceLink(sources[n - 1])}" title="${escapeAttr(sources[n - 1].doc_title)}">${n}</a>`).join('')
  })
  return DOMPurify.sanitize(marked.parse(linked, { breaks: true }))
}
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

const QaWidget = {
  template: `
  <div class="qa-widget">
    <transition name="qa-pop">
      <div v-show="store.open" class="qa-panel" :class="{ wide: store.wide }" @keydown.esc="close">
        <div class="qa-head">
          <span class="qa-head-icon" v-html="ICON_ROBOT"></span>
          <strong class="qa-head-title">智能问答</strong>
          <el-button link :disabled="!store.messages.length || streaming" title="开始新对话" @click="reset">新对话</el-button>
          <span class="qa-head-btn" :title="store.wide ? '缩小' : '放大'" @click="store.wide = !store.wide">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path v-if="store.wide" d="M9 4v5H4M15 20v-5h5"/><path v-else d="M4 9V4h5M20 15v5h-5"/>
            </svg>
          </span>
          <span class="qa-head-btn" title="收起" @click="close">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>
          </span>
        </div>
        <div class="qa-scope">
          <span class="muted">检索范围</span>
          <el-select v-model="store.kbIds" multiple collapse-tags collapse-tags-tooltip filterable clearable size="small"
                     :loading="kbLoading" placeholder="全部知识库" class="qa-kb-select">
            <el-option v-for="kb in kbs" :key="kb.id" :label="kb.name" :value="kb.id" />
          </el-select>
        </div>

        <div ref="listEl" class="qa-list" @scroll="onScroll">
          <div v-if="!store.messages.length" class="qa-welcome">
            <div class="qa-welcome-icon" v-html="ICON_ROBOT"></div>
            <h3>有什么可以帮你？</h3>
            <p class="muted">我会先在知识库中检索相关内容，再整理成回答，并标注出处。只会用到你有阅读权限的文档。</p>
            <p v-if="!kbLoading && !kbs.length" class="muted">
              你还没有任何知识库的权限，<router-link to="/kb">去知识库</router-link>创建或申请权限后再来提问。
            </p>
          </div>

          <div v-for="(m, i) in store.messages" :key="i" class="qa-msg" :class="m.role">
            <div class="qa-avatar">
              <el-avatar v-if="m.role === 'user'" :size="28" :src="auth.user?.avatar">{{ auth.user?.nickname?.slice(0, 1) }}</el-avatar>
              <span v-else class="qa-bot" v-html="ICON_ROBOT"></span>
            </div>
            <div class="qa-bubble">
              <div v-if="m.role === 'user'" class="qa-user-text">{{ m.content }}</div>
              <template v-else>
                <div v-if="m.status === 'searching'" class="muted qa-status"><span class="qa-dots"></span>正在检索知识库…</div>
                <div v-else-if="m.status === 'thinking'" class="muted qa-status"><span class="qa-dots"></span>找到 {{ m.sources.length }} 条相关内容，正在生成回答…</div>
                <div v-if="m.content" class="qa-answer doc-content" :class="{ streaming: m.status === 'streaming' }"
                     v-html="renderAnswer(m.content, m.sources)"></div>
                <el-alert v-if="m.error" :title="m.error" type="error" :closable="false" show-icon class="qa-error" />
                <div v-if="m.status === 'stopped'" class="muted qa-status">已停止生成</div>
                <div v-if="m.query && !['searching', 'thinking'].includes(m.status)" class="muted qa-rewrite" title="检索前已将问题改写为更清晰的说法">
                  已将问题理解为：{{ m.query }}
                </div>
                <div v-if="m.sources?.length && !['searching', 'thinking'].includes(m.status)" class="qa-sources">
                  <div class="muted qa-sources-title">参考来源</div>
                  <a v-for="(s, n) in m.sources" :key="s.chunk_id" :href="sourceLink(s)" class="qa-source">
                    <span class="qa-source-no">{{ n + 1 }}</span>
                    <span class="qa-source-title">{{ s.doc_title }}<template v-if="s.heading"> › {{ s.heading.split(' > ').join(' › ') }}</template></span>
                    <span v-if="s.keyword_score != null" class="kw-tag" title="片段中包含问题的关键词">关键词</span>
                    <span class="muted">{{ (s.score * 100).toFixed(0) }}%</span>
                  </a>
                </div>
              </template>
            </div>
          </div>
        </div>

        <div class="qa-input">
          <el-input ref="inputEl" v-model="input" type="textarea" :autosize="{ minRows: 1, maxRows: 5 }" resize="none" maxlength="1000"
                    placeholder="输入问题，Enter 发送，Shift + Enter 换行" @keydown.enter.exact.prevent="send" />
          <el-button v-if="streaming" size="small" @click="stop">停止</el-button>
          <el-button v-else type="primary" size="small" :disabled="!input.trim()" @click="send">发送</el-button>
        </div>
      </div>
    </transition>

    <div class="qa-fab" :class="{ open: store.open, busy: streaming && !store.open }"
         :title="store.open ? '收起智能问答' : '智能问答'" @click="toggle">
      <span v-if="store.open" class="qa-fab-close">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </span>
      <span v-else v-html="ICON_ROBOT"></span>
      <span v-if="store.unseen && !store.open" class="qa-fab-dot"></span>
    </div>
  </div>`,
  setup() {
    const kbs = ref([])
    const kbLoading = ref(true)
    const input = ref('')
    const streaming = ref(false)
    const listEl = ref(null)
    const inputEl = ref(null)
    let controller = null
    let stickToBottom = true // 用户向上翻看历史时不强制滚到底部

    if (qaStore.userId !== auth.user?.id) {
      // 首次加载保留 open（从旧链接 /qa 跳转过来时已展开）；换了用户则收起
      const open = qaStore.userId === null && qaStore.open
      Object.assign(qaStore, { userId: auth.user?.id, messages: [], kbIds: [], open, unseen: false })
    }

    const scrollToBottom = async (force = false) => {
      await Vue.nextTick()
      const el = listEl.value
      if (el && (force || stickToBottom)) el.scrollTop = el.scrollHeight
    }
    const onScroll = () => {
      const el = listEl.value
      stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
    }

    // 只列出有权限的知识库（含只被授权部分文档的），检索范围在后端按权限再次限定；每次展开时刷新
    const loadKbs = async () => {
      kbLoading.value = true
      try {
        kbs.value = (await api.listKbs({ scope: 'mine', size: 100 }, { silent: true })).items
        qaStore.kbIds = qaStore.kbIds.filter((id) => kbs.value.some((kb) => kb.id === id))
      } catch {
        // 加载失败时保留上次的列表
      } finally {
        kbLoading.value = false
      }
    }

    const close = () => { qaStore.open = false }
    const toggle = () => { qaStore.open = !qaStore.open }
    Vue.watch(() => qaStore.open, (open) => {
      if (!open) return
      qaStore.unseen = false
      loadKbs()
      scrollToBottom(true)
      Vue.nextTick(() => inputEl.value?.focus())
    }, { immediate: true })

    const send = async () => {
      const question = input.value.trim()
      if (!question || streaming.value) return
      const kbIds = qaStore.kbIds.length ? qaStore.kbIds : kbs.value.map((kb) => kb.id)
      if (!kbIds.length) {
        ElMessage.warning('还没有可以提问的知识库')
        return
      }
      // 只携带正常完成的对话作为上下文
      const history = qaStore.messages
        .filter((m) => m.role === 'user' || (m.status === 'done' && m.content))
        .map((m) => ({ role: m.role, content: m.content }))
        .slice(-6)
      qaStore.messages.push({ role: 'user', content: question })
      qaStore.messages.push({ role: 'assistant', content: '', sources: [], query: '', status: 'searching', error: '' })
      const answer = qaStore.messages[qaStore.messages.length - 1]
      input.value = ''
      streaming.value = true
      controller = new AbortController()
      scrollToBottom(true)
      try {
        await streamChat({ question, kb_ids: kbIds, history }, controller.signal, (e) => {
          if (e.type === 'sources') {
            answer.sources = e.sources
            answer.query = e.query || ''
            answer.status = 'thinking'
          } else if (e.type === 'delta') {
            answer.content += e.text
            answer.status = 'streaming'
          } else if (e.type === 'error') {
            answer.error = e.message
            answer.status = 'error'
          } else if (e.type === 'done') {
            answer.status = 'done'
          }
          scrollToBottom()
        })
        if (!['done', 'error'].includes(answer.status)) {
          answer.status = 'error'
          answer.error = '连接意外中断，回答可能不完整'
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          answer.status = 'stopped'
        } else {
          answer.status = 'error'
          answer.error = err.message || '网络异常'
        }
      } finally {
        streaming.value = false
        controller = null
        if (!qaStore.open && answer.status !== 'stopped') qaStore.unseen = true
        scrollToBottom()
      }
    }

    const stop = () => controller?.abort()
    const reset = () => {
      qaStore.messages = []
      input.value = ''
      Vue.nextTick(() => inputEl.value?.focus())
    }

    // 退出登录（Layout 卸载）时停止生成
    Vue.onBeforeUnmount(stop)

    return {
      ICON_ROBOT, auth, store: qaStore, kbs, kbLoading, input, streaming, listEl, inputEl,
      send, stop, reset, close, toggle, onScroll, renderAnswer, sourceLink,
    }
  },
}
