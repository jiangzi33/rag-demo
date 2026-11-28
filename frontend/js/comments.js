// 文档评论区：对整篇文档评论、划词评论（在正文中选中文字后点“评论”）、对评论回复。
// 两级结构：顶层评论 + 其下的回复；回复某条回复时仍归在同一个顶层评论下，展示为“A 回复 B”。
// 划词评论保存选中的原文和它在正文纯文本（textContent）中的起始位置，展示时据此在正文中高亮；
// 文档编辑后位置对不上时，就近查找相同文字，找不到则提示“原文已修改”。
// 从通知跳转过来时（focusId），滚动到对应的评论 / 回复并短暂闪烁；划词评论同时在正文中高亮原文。
// 在 docs.js 之前加载：用到的 ref / ElMessage 等只在组件运行时使用。

const COMMENT_MAX_CHARS = 2000 // 与后端 schemas/comment.py 保持一致
const QUOTE_MAX_CHARS = 500
const COMMENT_QUOTE_HIGHLIGHT = 'comment-quote'
const COMMENT_ACTIVE_HIGHLIGHT = 'comment-active'
const canHighlightQuote = typeof Highlight !== 'undefined' && !!window.CSS?.highlights

// 容器开头到 (node, offset) 之间的字符数，与 container.textContent 的下标一致
const textOffsetOf = (container, node, offset) => {
  const range = document.createRange()
  range.setStart(container, 0)
  range.setEnd(node, offset)
  return range.toString().length
}

// 把 textContent 中的 [start, end) 换算成 DOM Range
const rangeFromOffsets = (container, start, end) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let pos = 0
  let started = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const len = node.data.length
    if (!started && start < pos + len) {
      range.setStart(node, start - pos)
      started = true
    }
    if (started && end <= pos + len) {
      range.setEnd(node, end - pos)
      return range
    }
    pos += len
  }
  return null
}

// 定位划词评论引用的原文：优先使用保存的位置，否则取离原位置最近的相同文字
const locateQuote = (container, quote, start) => {
  if (!container || !quote) return null
  const text = container.textContent
  let at = -1
  if (start != null && text.substr(start, quote.length) === quote) {
    at = start
  } else {
    let best = Infinity
    for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
      const dist = Math.abs(i - (start ?? 0))
      if (dist < best) [at, best] = [i, dist]
    }
  }
  return at === -1 ? null : rangeFromOffsets(container, at, at + quote.length)
}

// 当前选区（在正文内、非空）：返回 { quote, start, rect }，去掉首尾空白
const readSelection = (container) => {
  const sel = window.getSelection()
  if (!container || !sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!container.contains(range.commonAncestorContainer)) return null
  const raw = range.toString()
  const quote = raw.trim()
  if (!quote) return null
  const start = textOffsetOf(container, range.startContainer, range.startOffset) + (raw.length - raw.trimStart().length)
  return { quote, start, rect: range.getBoundingClientRect() }
}

const DocComments = {
  props: {
    kbId: { type: [String, Number], required: true },
    docId: { type: [String, Number], required: true },
    contentEl: { type: Object, default: null }, // 正文容器，用于划词和高亮
    contentKey: { type: String, default: '' }, // 正文变化时重新定位高亮
    focusId: { type: Number, default: null }, // 需要定位的评论 / 回复 id
  },
  emits: ['count'],
  template: `
  <div class="doc-comments" ref="rootEl">
    <div class="doc-comments-head">
      <strong>评论</strong><span class="muted">{{ total }}</span>
      <span class="muted doc-comments-tip">在正文中选中文字即可划词评论</span>
    </div>

    <div class="comment-editor">
      <el-avatar :size="32" :src="me?.avatar">{{ me?.nickname?.slice(0, 1) }}</el-avatar>
      <div class="comment-editor-main">
        <el-input v-model="draft" type="textarea" :autosize="{ minRows: 2, maxRows: 8 }" :maxlength="COMMENT_MAX_CHARS"
                  show-word-limit placeholder="对这篇文档发表评论（Ctrl + Enter 发送）"
                  @keydown.enter.ctrl.prevent="submitDoc" @keydown.enter.meta.prevent="submitDoc" />
        <div class="comment-editor-actions">
          <el-button type="primary" :loading="posting === 'doc'" :disabled="!draft.trim()" @click="submitDoc">发表评论</el-button>
        </div>
      </div>
    </div>

    <div v-loading="loading">
      <el-empty v-if="!loading && !threads.length" description="还没有评论，来说两句吧" :image-size="64" />
      <div v-for="t in threads" :key="t.id" :id="'comment-' + t.id" class="comment-thread"
           :class="{ active: activeId === t.id }">
        <div class="comment-item" :class="{ flash: flashId === t.id }">
          <el-avatar :size="32" :src="t.user?.avatar">{{ t.user?.nickname?.slice(0, 1) || '?' }}</el-avatar>
          <div class="comment-body">
            <div class="comment-meta">
              <span class="comment-author">{{ t.user?.nickname || '用户已删除' }}</span>
              <span class="muted">{{ formatTime(t.created_at) }}</span>
            </div>
            <div v-if="t.quote" class="comment-quote" :class="{ lost: !located[t.id] }"
                 :title="located[t.id] ? '在正文中定位' : '原文已被修改或删除'" @click="activate(t.id, true)">
              <span class="comment-quote-text">{{ t.quote }}</span>
              <span v-if="!located[t.id]" class="comment-quote-lost">原文已修改</span>
            </div>
            <div class="comment-text">{{ t.content }}</div>
            <div class="comment-ops">
              <el-button link size="small" @click="openReply(t, t)">回复</el-button>
              <el-button v-if="t.can_delete" link size="small" @click="remove(t)">删除</el-button>
            </div>

            <div v-if="t.replies.length" class="comment-replies">
              <div v-for="r in t.replies" :key="r.id" :id="'comment-' + r.id" class="comment-item reply"
                   :class="{ flash: flashId === r.id }">
                <el-avatar :size="24" :src="r.user?.avatar">{{ r.user?.nickname?.slice(0, 1) || '?' }}</el-avatar>
                <div class="comment-body">
                  <div class="comment-meta">
                    <span class="comment-author">{{ r.user?.nickname || '用户已删除' }}</span>
                    <template v-if="r.reply_to_user_id && r.reply_to_user_id !== t.user_id">
                      <span class="muted">回复</span>
                      <span class="comment-author">{{ r.reply_to_user?.nickname || '用户已删除' }}</span>
                    </template>
                    <span class="muted">{{ formatTime(r.created_at) }}</span>
                  </div>
                  <div class="comment-text">{{ r.content }}</div>
                  <div class="comment-ops">
                    <el-button link size="small" @click="openReply(t, r)">回复</el-button>
                    <el-button v-if="r.can_delete" link size="small" @click="remove(r)">删除</el-button>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="reply.threadId === t.id" class="comment-reply-box">
              <el-input ref="replyInput" v-model="reply.text" type="textarea" :autosize="{ minRows: 2, maxRows: 6 }"
                        :maxlength="COMMENT_MAX_CHARS" :placeholder="'回复 ' + reply.name + '（Ctrl + Enter 发送）'"
                        @keydown.enter.ctrl.prevent="submitReply" @keydown.enter.meta.prevent="submitReply"
                        @keydown.esc="closeReply" />
              <div class="comment-editor-actions">
                <el-button size="small" @click="closeReply">取消</el-button>
                <el-button size="small" type="primary" :loading="posting === 'reply'" :disabled="!reply.text.trim()"
                           @click="submitReply">回复</el-button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <teleport to="body">
      <!-- 选中正文后出现的“评论”按钮 -->
      <div v-if="tip.visible" class="comment-sel-tip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }"
           @mousedown.prevent @click="openComposer">
        <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor"
          d="M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8l-4 3.5V5a1 1 0 0 1 1-1z"/></svg>
        评论
      </div>
      <!-- 划词评论输入框 -->
      <div v-if="composer.visible" class="comment-composer" :style="{ left: composer.x + 'px', top: composer.y + 'px' }">
        <div class="comment-quote"><span class="comment-quote-text">{{ composer.quote }}</span></div>
        <el-input ref="composerInput" v-model="composer.text" type="textarea" :autosize="{ minRows: 3, maxRows: 8 }"
                  :maxlength="COMMENT_MAX_CHARS" placeholder="输入评论（Ctrl + Enter 发送）"
                  @keydown.enter.ctrl.prevent="submitQuote" @keydown.enter.meta.prevent="submitQuote"
                  @keydown.esc="closeComposer" />
        <div class="comment-editor-actions">
          <el-button size="small" @click="closeComposer">取消</el-button>
          <el-button size="small" type="primary" :loading="posting === 'quote'" :disabled="!composer.text.trim()"
                     @click="submitQuote">评论</el-button>
        </div>
      </div>
    </teleport>
  </div>`,
  setup(props, { emit }) {
    const me = Vue.computed(() => auth.user)
    const threads = ref([])
    const total = ref(0)
    const loading = ref(true)
    const posting = ref('') // doc / reply / quote
    const draft = ref('')
    const activeId = ref(null)
    const located = ref({}) // 顶层评论 id -> 是否在正文中找到了引用的原文
    let ranges = {} // 顶层评论 id -> Range

    const load = async () => {
      try {
        const data = await api.listComments(props.kbId, props.docId)
        threads.value = data.items
        total.value = data.total
        emit('count', data.total)
      } finally {
        loading.value = false
      }
    }

    // ---------- 定位到指定评论（从通知跳转） ----------
    const flashId = ref(null)
    let flashTimer = null
    const focus = async (id) => {
      if (!id) return
      const thread = threads.value.find((t) => t.id === id || t.replies.some((r) => r.id === id))
      if (!thread) {
        ElMessage.info('该评论已被删除')
        return
      }
      activeId.value = thread.id // 划词评论：正文中加深高亮所引用的原文
      paint()
      flashId.value = id
      clearTimeout(flashTimer)
      flashTimer = setTimeout(() => { flashId.value = null }, 2400)
      await Vue.nextTick()
      document.getElementById(`comment-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }

    // ---------- 正文高亮 ----------
    const paint = () => {
      if (!canHighlightQuote) return
      const all = Object.values(ranges)
      if (all.length) CSS.highlights.set(COMMENT_QUOTE_HIGHLIGHT, new Highlight(...all))
      else CSS.highlights.delete(COMMENT_QUOTE_HIGHLIGHT)
      const active = ranges[activeId.value]
      if (active) {
        const h = new Highlight(active)
        h.priority = 1
        CSS.highlights.set(COMMENT_ACTIVE_HIGHLIGHT, h)
      } else {
        CSS.highlights.delete(COMMENT_ACTIVE_HIGHLIGHT)
      }
    }
    const relocate = () => {
      ranges = {}
      const found = {}
      threads.value.forEach((t) => {
        if (!t.quote) return
        const range = locateQuote(props.contentEl, t.quote, t.quote_start)
        found[t.id] = !!range
        if (range) ranges[t.id] = range
      })
      located.value = found
      paint()
    }
    Vue.watch([threads, () => props.contentEl, () => props.contentKey], () => Vue.nextTick(relocate))

    // 激活一条评论：正文中加深高亮；fromList 时滚动到正文位置，否则滚动到评论
    const activate = (id, fromList) => {
      activeId.value = id
      paint()
      if (fromList) {
        const range = ranges[id]
        if (!range) return
        const top = range.getBoundingClientRect().top + window.scrollY - window.innerHeight / 3
        window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' })
      } else {
        document.getElementById(`comment-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }

    // 点击正文中被评论的文字：跳到对应的评论
    const caretAt = (x, y) => {
      if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(x, y)
        return p && { node: p.offsetNode, offset: p.offset }
      }
      const r = document.caretRangeFromPoint?.(x, y)
      return r && { node: r.startContainer, offset: r.startOffset }
    }
    const onContentClick = (e) => {
      if (!window.getSelection()?.isCollapsed) return
      const caret = caretAt(e.clientX, e.clientY)
      if (!caret) return
      // 有多条评论重叠时取引用文字最短的一条（更具体）
      let hit = null
      for (const [id, range] of Object.entries(ranges)) {
        let inside = false
        try {
          inside = range.isPointInRange(caret.node, caret.offset)
        } catch { /* 节点不在同一文档中 */ }
        const len = range.toString().length
        if (inside && (!hit || len < hit.len)) hit = { id: Number(id), len }
      }
      if (hit) activate(hit.id, false)
    }

    // ---------- 划词 ----------
    const tip = Vue.reactive({ visible: false, x: 0, y: 0, quote: '', start: 0 })
    const composer = Vue.reactive({ visible: false, x: 0, y: 0, quote: '', start: 0, text: '' })
    const composerInput = ref(null)
    const place = (rect, width) => ({
      x: Math.max(8, Math.min(rect.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - width - 8)),
      y: rect.bottom + window.scrollY + 8,
    })
    const onSelect = () => {
      // 等浏览器更新选区后再读取（mouseup 时双击选词等情况还没生效）
      setTimeout(() => {
        const sel = readSelection(props.contentEl)
        if (!sel) {
          tip.visible = false
          return
        }
        // 按钮放在选区末尾的下方
        Object.assign(tip, {
          visible: true, quote: sel.quote, start: sel.start,
          x: Math.max(8, sel.rect.right + window.scrollX - 36), y: sel.rect.bottom + window.scrollY + 8,
        })
      })
    }
    const openComposer = () => {
      if (tip.quote.length > QUOTE_MAX_CHARS) {
        ElMessage.warning(`划词评论最多选择 ${QUOTE_MAX_CHARS} 个字`)
        return
      }
      const rect = window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0).getBoundingClientRect() : null
      Object.assign(composer, { visible: true, quote: tip.quote, start: tip.start, text: '' },
        rect ? place(rect, 360) : { x: tip.x, y: tip.y })
      tip.visible = false
      Vue.nextTick(() => composerInput.value?.focus())
    }
    const closeComposer = () => { composer.visible = false }
    const onDocMouseDown = (e) => {
      if (!e.target.closest?.('.comment-sel-tip')) tip.visible = false
    }

    let bound = null
    const bind = (el) => {
      if (bound) {
        bound.removeEventListener('mouseup', onSelect)
        bound.removeEventListener('touchend', onSelect)
        bound.removeEventListener('click', onContentClick)
      }
      bound = el
      if (el) {
        el.addEventListener('mouseup', onSelect)
        el.addEventListener('touchend', onSelect)
        el.addEventListener('click', onContentClick)
      }
    }
    Vue.watch(() => props.contentEl, bind, { immediate: true })

    // ---------- 发表 / 回复 / 删除 ----------
    const post = async (kind, body) => {
      posting.value = kind
      try {
        const c = await api.createComment(props.kbId, props.docId, body)
        await load()
        return c
      } finally {
        posting.value = ''
      }
    }
    const submitDoc = async () => {
      if (!draft.value.trim() || posting.value) return
      await post('doc', { content: draft.value })
      draft.value = ''
      ElMessage.success('评论已发表')
    }
    const submitQuote = async () => {
      if (!composer.text.trim() || posting.value) return
      const c = await post('quote', { content: composer.text, quote: composer.quote, quote_start: composer.start })
      composer.visible = false
      window.getSelection()?.removeAllRanges()
      await Vue.nextTick()
      activate(c.id, false)
    }

    const reply = Vue.reactive({ threadId: null, parentId: null, name: '', text: '' })
    const replyInput = ref(null)
    const openReply = (thread, target) => {
      const keep = reply.threadId === thread.id ? reply.text : ''
      Object.assign(reply, { threadId: thread.id, parentId: target.id, name: target.user?.nickname || '该用户', text: keep })
      Vue.nextTick(() => [].concat(replyInput.value || [])[0]?.focus())
    }
    const closeReply = () => Object.assign(reply, { threadId: null, parentId: null, text: '' })
    const submitReply = async () => {
      if (!reply.text.trim() || posting.value) return
      await post('reply', { content: reply.text, parent_id: reply.parentId })
      closeReply()
    }

    const remove = async (c) => {
      const msg = c.root_id == null && c.replies?.length ? '删除这条评论及其下的全部回复？' : '确定删除这条评论？'
      const ok = await ElMessageBox.confirm(msg, '提示', { type: 'warning' }).catch(() => false)
      if (!ok) return
      await api.deleteComment(props.kbId, props.docId, c.id)
      if (activeId.value === c.id) activeId.value = null
      if (reply.parentId === c.id || reply.threadId === c.id) closeReply()
      await load()
    }

    onMounted(async () => {
      document.addEventListener('mousedown', onDocMouseDown)
      await load()
      focus(props.focusId)
    })
    // 已在本文档页时再点另一条通知：只变 query，组件不重建
    Vue.watch(() => props.focusId, (id) => { if (!loading.value) focus(id) })
    Vue.onBeforeUnmount(() => {
      clearTimeout(flashTimer)
      bind(null)
      document.removeEventListener('mousedown', onDocMouseDown)
      if (canHighlightQuote) {
        CSS.highlights.delete(COMMENT_QUOTE_HIGHLIGHT)
        CSS.highlights.delete(COMMENT_ACTIVE_HIGHLIGHT)
      }
    })

    return {
      COMMENT_MAX_CHARS, me, threads, total, loading, posting, draft, activeId, flashId, located, tip, composer, composerInput,
      reply, replyInput, submitDoc, submitQuote, openComposer, closeComposer, openReply, closeReply, submitReply,
      remove, activate, formatTime,
    }
  },
}
