// 文档页面：阅读、新建、编辑。所有路由都挂在 /kb/:kbId/docs 下，文档不能脱离知识库存在。
// 正文为富文本 HTML（wangEditor 编辑），服务端已做白名单过滤，展示前再用 DOMPurify 过滤一次。

const sanitizeHtml = (html) => DOMPurify.sanitize(html || '', { ADD_ATTR: ['target'] })

// 正文是否为空：没有文字也没有图片 / 表格
const isEmptyHtml = (html) => {
  const div = document.createElement('div')
  div.innerHTML = sanitizeHtml(html)
  return !div.textContent.trim() && !div.querySelector('img, table, hr')
}

// 字体：中文字体在 Windows / macOS 名称不同，用字体栈保证两端都能显示。
// 取值里不能带引号：wangEditor 把取值直接拼进 data-value="..."，且再次加载时会去掉引号后按原值匹配本列表，
// 带空格的字体名不加引号在 CSS 中同样合法。编辑器自带“默认字体”选项，这里不再重复添加。
const FONT_FAMILIES = [
  { name: '微软雅黑', value: 'Microsoft YaHei, PingFang SC, sans-serif' },
  { name: '宋体', value: 'SimSun, Songti SC, serif' },
  { name: '黑体', value: 'SimHei, Heiti SC, sans-serif' },
  { name: '楷体', value: 'KaiTi, Kaiti SC, STKaiti, serif' },
  { name: '仿宋', value: 'FangSong, STFangsong, serif' },
  { name: 'Arial', value: 'Arial, sans-serif' },
  { name: 'Times New Roman', value: 'Times New Roman, serif' },
  { name: 'Courier New', value: 'Courier New, monospace' },
]
const FONT_SIZES = ['12px', '13px', '14px', '15px', '16px', '18px', '20px', '24px', '28px', '32px', '40px', '48px']
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const IMAGE_MAX_BYTES = 10 * 1024 * 1024

const confirmDeleteDoc = async (kbId, doc) => {
  const ok = await ElMessageBox.confirm(
    `删除后不可恢复，确定要删除文档「${doc.title}」吗？`, '删除文档',
    { type: 'warning', confirmButtonText: '删除', confirmButtonClass: 'el-button--danger' },
  ).catch(() => false)
  if (!ok) return false
  await api.deleteDoc(kbId, doc.id)
  ElMessage.success('已删除')
  return true
}

// 面包屑：知识库 / 某知识库 / 当前页
const DocBreadcrumb = {
  props: { kb: Object, current: String },
  template: `
  <el-breadcrumb separator="/" class="doc-breadcrumb">
    <el-breadcrumb-item :to="'/kb'">知识库</el-breadcrumb-item>
    <el-breadcrumb-item v-if="kb" :to="'/kb/' + kb.id">{{ kb.name }}</el-breadcrumb-item>
    <el-breadcrumb-item>{{ current }}</el-breadcrumb-item>
  </el-breadcrumb>`,
}

// ---------------- 检索结果定位 ----------------
// 从内容检索跳转过来时（?chunk=id），在正文中找到该切分块对应的段落，高亮并滚动到那里。
// 切分块文本由后端从同一份 HTML 解析得到（见 backend/app/rag/html_parser.py）：章节以标题划分，
// 块不跨章节，列表 / 引用 / 待办 / 代码 / 表格带有 Markdown 标记。这里先按标题路径找到所在章节，
// 再把章节内的段落与去掉标记、去掉空白后的块文本比对。
const CHUNK_HEADINGS = 'h1, h2, h3, h4, h5, h6'
const CHUNK_BLOCKS = 'p, li, pre, blockquote, tr, div[data-w-e-type="todo"]'
const CHUNK_PROBE = 20 // 用块文本首尾各 20 个字符匹配被切开的长段落

const compactText = (s) => (s || '').replace(/\s+/g, '')

// 去掉切分时加上的标记：代码围栏、表格分隔行和竖线、引用 / 列表 / 待办前缀、图片占位
const chunkPlainText = (content) => compactText(content.split('\n')
  .filter((line) => !/^```/.test(line) && !/^\|( --- \|)+$/.test(line))
  .map((line) => line.trim()
    .replace(/^(> ?)+/, '')
    .replace(/^([-*]|\d+\.) /, '')
    .replace(/^\[[ x]\] /, '')
    .replace(/\[图片: [^\]]*\]/g, '')
    .replace(/(?<!\\)\|/g, '')
    .replace(/\\\|/g, '|'))
  .join(''))

// 段落自身的文字：列表项不含嵌套的子列表
const blockOwnText = (el) => {
  if (el.tagName !== 'LI') return compactText(el.textContent)
  const clone = el.cloneNode(true)
  clone.querySelectorAll('ul, ol').forEach((n) => n.remove())
  return compactText(clone.textContent)
}

// 与后端一致的段落粒度：表格按行；列表项内的段落、引用内的段落归到外层，避免重复
const isChunkBlock = (el) => {
  if (el.closest('td, th') && el.tagName !== 'TR') return false
  if (el.tagName !== 'LI' && el.parentElement?.closest('li')) return false
  if (el.tagName !== 'PRE' && el.closest('pre')) return false
  if (el.tagName === 'BLOCKQUOTE' && el.querySelector(CHUNK_BLOCKS)) return false
  return true
}

// 把正文按标题拆成章节：[{ path: ['安装', 'Linux'], blocks: [{ el, text }] }]
const splitSections = (container) => {
  const sections = [{ path: [], blocks: [] }]
  const stack = [] // [{ level, text }]
  container.querySelectorAll(`${CHUNK_HEADINGS}, ${CHUNK_BLOCKS}`).forEach((el) => {
    if (/^H[1-6]$/.test(el.tagName)) {
      const level = Number(el.tagName[1])
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, text: compactText(el.textContent) })
      sections.push({ path: stack.map((h) => h.text), blocks: [] })
    } else if (isChunkBlock(el)) {
      const text = blockOwnText(el)
      if (text) sections[sections.length - 1].blocks.push({ el, text })
    }
  })
  return sections
}

// 段落中与切分块重合的部分（去空白后的字符区间）；整段都在块中时返回 null。
// 长段落会被切成多个块，相邻块之间还有重叠，所以块可能只覆盖段落的开头、中间或结尾
const overlapRange = (text, target, head, tail) => {
  if (target.includes(text)) return null
  const inside = text.indexOf(target)
  if (inside >= 0) return [inside, inside + target.length]
  const start = text.indexOf(head)
  if (start >= 0) return [start, text.length] // 块从这里开始，延续到后面的段落
  return [0, text.indexOf(tail) + tail.length] // 块从前面的段落延续到这里结束
}

// 把去空白后的字符区间换算成 DOM Range（跨越 <strong> 等行内标签也可以）
const textRange = (el, [start, end]) => {
  const range = document.createRange()
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let pos = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.data.length; i++) {
      if (/\s/.test(node.data[i])) continue
      if (pos === start) range.setStart(node, i)
      pos += 1
      if (pos === end) {
        range.setEnd(node, i + 1)
        return range
      }
    }
  }
  return null
}

// 返回切分块对应的段落（按正文顺序）：[{ el, range }]，range 为 null 表示整段；找不到时返回空数组
const locateChunk = (container, chunk) => {
  const target = chunkPlainText(chunk.content)
  if (!target) return []
  const head = target.slice(0, CHUNK_PROBE)
  const tail = target.slice(-CHUNK_PROBE)
  const path = chunk.heading_path.map(compactText).join('\u0000')
  let best = []
  let bestSize = 0
  for (const section of splitSections(container)) {
    if (section.path.join('\u0000') !== path) continue
    // 段落完整出现在块中，或块的开头 / 结尾出现在段落中（长段落被切开、相邻块重叠）
    const hit = section.blocks.map((b) => target.includes(b.text) || b.text.includes(head) || b.text.includes(tail))
    // 取命中文字最多的连续一段，避免很短的段落在别处偶然命中
    let run = []
    let size = 0
    section.blocks.forEach((b, i) => {
      if (hit[i]) {
        run.push(b)
        size += b.text.length
        if (size > bestSize) [best, bestSize] = [run.slice(), size]
      } else {
        run = []
        size = 0
      }
    })
  }
  return best.map((b) => {
    // 列表项的文字不含子列表，与 DOM 文本节点对不上，整项高亮即可
    const part = b.el.tagName === 'LI' ? null : overlapRange(b.text, target, head, tail)
    return { el: b.el, range: part && textRange(b.el, part) }
  })
}

// 精确高亮段落中的一部分需要 CSS Custom Highlight API（Chrome 105+ / Safari 17.2+ / Firefox 140+），不支持时整段高亮
const CHUNK_HIGHLIGHT = 'chunk-hit'
const canHighlightRange = typeof Highlight !== 'undefined' && !!window.CSS?.highlights

const highlightChunk = (parts) => {
  const ranges = []
  parts.forEach(({ el, range }) => {
    if (range && canHighlightRange) ranges.push(range)
    else el.classList.add(CHUNK_HIGHLIGHT)
  })
  if (ranges.length) CSS.highlights.set(CHUNK_HIGHLIGHT, new Highlight(...ranges))
  // 滚动到块的开头：部分高亮时按文字位置，而不是整个长段落的顶部
  const first = parts[0]
  if (first.range && canHighlightRange) {
    const top = first.range.getBoundingClientRect().top + window.scrollY - window.innerHeight / 3
    window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' })
  } else {
    first.el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
}

const clearChunkHighlight = (container) => {
  container?.querySelectorAll(`.${CHUNK_HIGHLIGHT}`).forEach((el) => el.classList.remove(CHUNK_HIGHLIGHT))
  if (canHighlightRange) CSS.highlights.delete(CHUNK_HIGHLIGHT)
}

// ---------------- 文档摘要 ----------------
// 基于文档的切分块由大模型生成摘要（流式），[1] [2] 为出处片段，点击在正文中高亮；可填关注点只总结相关内容。
// streamSse / renderAnswer / sourceLink 定义在 qa.js
const SUMMARY_MODE_LABEL = { full: '全文', map_reduce: '长文档分段提炼后合并', focus: '按关注点检索相关片段' }

const DocSummary = {
  props: { kbId: { required: true }, docId: { required: true } },
  emits: ['close'],
  template: `
  <div class="doc-summary">
    <div class="doc-summary-head">
      <strong>AI 摘要</strong>
      <span v-if="mode" class="muted">基于{{ SUMMARY_MODE_LABEL[mode] }} · {{ sources.length }} 个片段</span>
      <span v-if="cachedAt" class="muted" :title="'生成模型：' + cachedModel">· 已保存的摘要，生成于 {{ formatTime(cachedAt) }}</span>
      <el-button link class="doc-summary-close" @click="close">收起</el-button>
    </div>
    <div class="doc-summary-input">
      <el-input v-model="focus" maxlength="200" clearable placeholder="关注点（可选），如“部署步骤”，不填总结全文"
                @keydown.enter.prevent="generate(false)" />
      <el-button v-if="streaming" @click="stop">停止</el-button>
      <template v-else>
        <el-button type="primary" @click="generate(false)">生成摘要</el-button>
        <!-- 已保存的摘要默认直接返回，重新生成时跳过并覆盖 -->
        <el-button v-if="content" @click="generate(true)">重新生成</el-button>
      </template>
    </div>
    <div v-if="status === 'preparing'" class="muted qa-status"><span class="qa-dots"></span>正在读取文档片段…</div>
    <div v-else-if="status === 'mapping'" class="muted qa-status">
      <span class="qa-dots"></span>文档较长，正在分段提炼要点（{{ progress.done }}/{{ progress.total }}）…
    </div>
    <div v-else-if="status === 'thinking'" class="muted qa-status"><span class="qa-dots"></span>正在生成摘要…</div>
    <el-alert v-if="stale" type="info" :closable="false" show-icon class="doc-summary-tip"
              title="文档编辑后尚未重建检索索引，摘要基于当前正文，出处只能定位到文档" />
    <el-alert v-if="truncated" type="warning" :closable="false" show-icon class="doc-summary-tip"
              title="文档过长，只总结了前面的部分" />
    <div v-if="content" class="qa-answer doc-content" :class="{ streaming: status === 'streaming' }"
         v-html="renderAnswer(content, sources)"></div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="qa-error" />
    <div v-if="status === 'stopped'" class="muted qa-status">已停止生成</div>
  </div>`,
  setup(props, { emit }) {
    const focus = ref('')
    const content = ref('')
    const sources = ref([])
    const mode = ref('')
    const stale = ref(false)
    const truncated = ref(false)
    const status = ref('')
    const error = ref('')
    const cachedAt = ref('')
    const cachedModel = ref('')
    const progress = Vue.reactive({ done: 0, total: 0 })
    const streaming = computed(() => ['preparing', 'mapping', 'thinking', 'streaming'].includes(status.value))
    let controller = null

    const generate = async (refresh) => {
      if (streaming.value) return
      Object.assign(progress, { done: 0, total: 0 })
      content.value = error.value = mode.value = cachedAt.value = cachedModel.value = ''
      sources.value = []
      stale.value = truncated.value = false
      status.value = 'preparing'
      controller = new AbortController()
      const body = { refresh, ...(focus.value.trim() ? { focus: focus.value.trim() } : {}) }
      try {
        await streamSse(`/knowledge-bases/${props.kbId}/documents/${props.docId}/summary`, body, controller.signal, (e) => {
          if (e.type === 'sources') {
            sources.value = e.sources
            mode.value = e.mode
            stale.value = e.stale
            truncated.value = e.truncated
            if (e.cached) {
              cachedAt.value = e.created_at
              cachedModel.value = e.model
            }
            status.value = e.mode === 'map_reduce' && !e.cached ? 'mapping' : 'thinking'
          } else if (e.type === 'progress') {
            Object.assign(progress, { done: e.done, total: e.total })
            if (e.done === e.total) status.value = 'thinking'
          } else if (e.type === 'delta') {
            content.value += e.text
            status.value = 'streaming'
          } else if (e.type === 'error') {
            error.value = e.message
            status.value = 'error'
          } else if (e.type === 'done') {
            status.value = 'done'
          }
        })
        if (!['done', 'error'].includes(status.value)) {
          status.value = 'error'
          error.value = '连接意外中断，摘要可能不完整'
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          status.value = 'stopped'
        } else {
          status.value = 'error'
          error.value = err.message || '网络异常'
        }
      } finally {
        controller = null
      }
    }
    const stop = () => controller?.abort()
    const close = () => {
      stop()
      emit('close')
    }

    onMounted(() => generate(false))
    Vue.onBeforeUnmount(stop)
    return {
      SUMMARY_MODE_LABEL, focus, content, sources, mode, stale, truncated, status, error, cachedAt, cachedModel, progress,
      streaming, generate, stop, close, renderAnswer, formatTime,
    }
  },
}

// ---------------- 文档扩写 ----------------
// 编辑时选中一段内容，结合整篇文档（编辑器中的当前内容，可以未保存）由大模型扩写（流式）。
// 扩写结果为 Markdown，预览确认后替换原文或插入到原文所在段落之后。
// 入口为工具栏和选中文字时浮出的工具条上的“AI 扩写”菜单，点击后在编辑器上触发 ai-expand 事件，由编辑页打开面板。
const EXPAND_MENU_KEY = 'aiExpand'
const EXPAND_ICON = '<svg viewBox="0 0 1024 1024"><path d="M512 64l96 288 288 96-288 96-96 288-96-288-288-96 288-96z'
  + 'M832 640l40 120 120 40-120 40-40 120-40-120-120-40 120-40z"/></svg>'

class AiExpandMenu {
  constructor() {
    this.title = 'AI 扩写'
    this.iconSvg = EXPAND_ICON
    this.tag = 'button'
  }
  getValue() { return '' }
  isActive() { return false }
  isDisabled(editor) { return !editor.getSelectionText().trim() }
  exec(editor) {
    if (!this.isDisabled(editor)) editor.emit('ai-expand')
  }
}
// 菜单全局注册，只能注册一次
wangEditor.Boot.registerMenu({ key: EXPAND_MENU_KEY, factory: () => new AiExpandMenu() })
// 选中文字时浮出的工具条：在默认菜单前加上 AI 扩写
const EXPAND_HOVERBAR_KEYS = [EXPAND_MENU_KEY, '|', 'headerSelect', 'insertLink', 'bulletedList', '|', 'bold', 'through', 'color', 'bgColor', 'clearStyle']

const DocExpand = {
  // target：{ text } 选中的原文；getDoc() 返回编辑器中当前的 { title, content }
  props: { kbId: { required: true }, docId: { default: null }, target: { type: Object, required: true }, getDoc: Function },
  emits: ['apply', 'close'],
  template: `
  <div class="doc-expand">
    <div class="doc-summary-head">
      <strong>AI 扩写</strong>
      <span class="muted">结合全文扩写选中的内容</span>
      <el-button link class="doc-summary-close" @click="close">关闭</el-button>
    </div>
    <div class="doc-expand-source muted">{{ target.text }}</div>
    <div class="doc-summary-input">
      <el-input v-model="instruction" maxlength="200" clearable placeholder="扩写要求（可选），如“补充一个具体例子”"
                @keydown.enter.prevent="generate" />
      <el-button v-if="streaming" @click="stop">停止</el-button>
      <el-button v-else type="primary" @click="generate">{{ content ? '重新扩写' : '扩写' }}</el-button>
    </div>
    <div v-if="status === 'thinking'" class="muted qa-status"><span class="qa-dots"></span>正在结合全文扩写…</div>
    <el-alert v-if="truncated" type="info" :closable="false" show-icon class="doc-summary-tip"
              title="文档较长，只参考了选中内容前后的部分" />
    <div v-if="content" class="qa-answer doc-content doc-expand-result" :class="{ streaming: status === 'streaming' }"
         v-html="rendered"></div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="qa-error" />
    <div v-if="status === 'stopped'" class="muted qa-status">已停止生成</div>
    <div v-if="content && !streaming" class="doc-expand-actions">
      <el-button type="primary" @click="$emit('apply', 'replace', content)">替换原文</el-button>
      <el-button @click="$emit('apply', 'after', content)">插入到下方</el-button>
      <el-button @click="copy">复制</el-button>
    </div>
  </div>`,
  setup(props, { emit }) {
    const instruction = ref('')
    const content = ref('')
    const truncated = ref(false)
    const status = ref('')
    const error = ref('')
    const streaming = computed(() => ['thinking', 'streaming'].includes(status.value))
    const rendered = computed(() => DOMPurify.sanitize(marked.parse(content.value)))
    let controller = null

    const generate = async () => {
      if (streaming.value) return
      content.value = error.value = ''
      truncated.value = false
      status.value = 'thinking'
      controller = new AbortController()
      const { title, content: html } = props.getDoc()
      const body = {
        title, content: html, selection: props.target.text,
        ...(props.docId ? { doc_id: Number(props.docId) } : {}),
        ...(instruction.value.trim() ? { instruction: instruction.value.trim() } : {}),
      }
      try {
        await streamSse(`/knowledge-bases/${props.kbId}/documents/expand`, body, controller.signal, (e) => {
          if (e.type === 'context') {
            truncated.value = e.truncated
          } else if (e.type === 'delta') {
            content.value += e.text
            status.value = 'streaming'
          } else if (e.type === 'error') {
            error.value = e.message
            status.value = 'error'
          } else if (e.type === 'done') {
            status.value = 'done'
          }
        })
        if (!['done', 'error'].includes(status.value)) {
          status.value = 'error'
          error.value = '连接意外中断，扩写结果可能不完整'
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          status.value = 'stopped'
        } else {
          status.value = 'error'
          error.value = err.message || '网络异常'
        }
      } finally {
        controller = null
      }
    }
    const stop = () => controller?.abort()
    const close = () => {
      stop()
      emit('close')
    }
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(content.value)
        ElMessage.success('已复制')
      } catch {
        ElMessage.error('复制失败，请手动选择文字复制')
      }
    }

    onMounted(generate)
    Vue.onBeforeUnmount(stop)
    return { instruction, content, truncated, status, error, streaming, rendered, generate, stop, close, copy }
  },
}

// ---------------- 文档导出 ----------------
// Word / Markdown / HTML 由后端转换后下载；PDF 用后端导出的 HTML（图片已内嵌）在隐藏的 iframe 中调用浏览器打印，
// 在打印对话框中选择“另存为 PDF”
const EXPORT_FORMATS = [
  { value: 'docx', label: 'Word（.docx）' },
  { value: 'md', label: 'Markdown（.md）' },
  { value: 'html', label: '网页（.html）' },
  { value: 'pdf', label: 'PDF（打印另存为）' },
]

const printHtml = (html, title) => new Promise((resolve) => {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'position: fixed; width: 0; height: 0; border: 0; visibility: hidden;'
  iframe.onload = () => {
    // Chrome 用顶层页面的标题作为 PDF 的默认文件名，打印期间临时换成文档标题
    const pageTitle = document.title
    document.title = title
    let finished = false
    const done = () => {
      if (finished) return
      finished = true
      document.title = pageTitle
      iframe.remove()
      resolve()
    }
    const win = iframe.contentWindow
    win.addEventListener('afterprint', () => setTimeout(done, 100))
    // 等图片解码完成再打印，否则 PDF 中图片可能是空白
    Promise.all([...win.document.images].map((img) => img.decode().catch(() => null))).then(() => {
      win.focus()
      const start = Date.now()
      win.print()
      // Chrome / Safari 的 print() 会阻塞到打印对话框关闭；有的浏览器在 iframe 中不触发 afterprint，阻塞返回后直接清理
      if (Date.now() - start > 500) done()
    })
  }
  iframe.srcdoc = html
  document.body.appendChild(iframe)
})

const exportDoc = async (kbId, doc, format) => {
  try {
    if (format === 'pdf') {
      const { blob } = await api.exportDoc(kbId, doc.id, 'html')
      await printHtml(await blob.text(), doc.title)
    } else {
      const { blob, filename } = await api.exportDoc(kbId, doc.id, format)
      saveBlob(blob, filename)
    }
  } catch (e) {
    ElMessage.error(e.message || '导出失败')
  }
}

// ---------------- 文档大纲 ----------------
// 正文右侧：按正文中的标题（h1~h6）生成层级大纲，点击滚动到对应标题；滚动正文时高亮当前所在章节。
// 层级按文档中实际出现的最高级标题对齐（如全文只用 h2/h3，h2 就是第一级）。
const OUTLINE_OFFSET = 80 // 标题滚动到距视口顶部这么远的位置，也用于判断“当前章节”
// 与左侧文档目录一样可收起为竖条，状态记在本地
const DOC_OUTLINE_COLLAPSED_KEY = 'docOutlineCollapsed'
const readOutlineCollapsed = () => {
  try {
    return localStorage.getItem(DOC_OUTLINE_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

const DocOutline = {
  props: {
    contentEl: { type: Object, default: null },
    contentKey: { type: String, default: '' }, // 正文变化时重新生成
  },
  template: `
  <aside v-if="items.length" class="doc-outline" :class="{ collapsed }">
    <div v-if="collapsed" class="doc-nav-rail" title="展开大纲" @click="toggle">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M8 12h12M12 18h8"/></svg>
      <span class="doc-nav-rail-text">大纲</span>
    </div>
    <div v-else class="doc-outline-head">
      <span>大纲</span>
      <span class="doc-nav-btn" title="收起大纲" @click="toggle">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>
      </span>
    </div>
    <nav v-if="!collapsed" ref="listEl" class="doc-outline-list">
      <a v-for="(h, i) in items" :key="i" class="doc-outline-item" :class="{ active: i === activeIndex }"
         :style="{ paddingLeft: 10 + h.depth * 14 + 'px' }" :data-index="i" :title="h.text" @click.prevent="go(i)">
        {{ h.text }}
      </a>
    </nav>
  </aside>`,
  setup(props) {
    const items = ref([]) // { el, text, depth }
    const activeIndex = ref(-1)
    const collapsed = ref(readOutlineCollapsed())
    const listEl = ref(null)
    const toggle = () => {
      collapsed.value = !collapsed.value
      try { localStorage.setItem(DOC_OUTLINE_COLLAPSED_KEY, collapsed.value ? '1' : '0') } catch { /* 无痕模式等 */ }
      if (!collapsed.value) {
        activeIndex.value = -1 // 展开后重新定位高亮项
        Vue.nextTick(spy)
      }
    }

    const build = () => {
      const root = props.contentEl
      const heads = root ? [...root.querySelectorAll(CHUNK_HEADINGS)].filter((el) => el.textContent.trim()) : []
      const top = Math.min(...heads.map((el) => Number(el.tagName[1])))
      items.value = heads.map((el) => ({ el, text: el.textContent.trim(), depth: Number(el.tagName[1]) - top }))
      spy()
    }
    Vue.watch([() => props.contentEl, () => props.contentKey], () => Vue.nextTick(build), { immediate: true })

    // 当前章节：最后一个已滚过视口顶部（含偏移）的标题
    const spy = () => {
      let idx = -1
      items.value.forEach((h, i) => {
        if (h.el.getBoundingClientRect().top <= OUTLINE_OFFSET + 1) idx = i
      })
      // 滚动到底部时，最后几个标题可能永远到不了顶部：直接选最后一个
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 && items.value.length) {
        const last = items.value.length - 1
        if (items.value[last].el.getBoundingClientRect().top < window.innerHeight) idx = last
      }
      if (idx === activeIndex.value) return
      activeIndex.value = idx
      // 大纲很长时让高亮项保持可见
      Vue.nextTick(() => listEl.value?.querySelector(`[data-index="${idx}"]`)?.scrollIntoView({ block: 'nearest' }))
    }
    let ticking = false
    const onScroll = () => {
      if (ticking) return
      ticking = true
      requestAnimationFrame(() => { ticking = false; spy() })
    }

    let flashTimer = null
    const go = (i) => {
      const el = items.value[i]?.el
      if (!el) return
      const top = el.getBoundingClientRect().top + window.scrollY - OUTLINE_OFFSET + 16
      window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' })
      el.classList.remove('outline-target')
      void el.offsetWidth // 重新触发动画
      el.classList.add('outline-target')
      clearTimeout(flashTimer)
      flashTimer = setTimeout(() => el.classList.remove('outline-target'), 1600)
    }

    onMounted(() => {
      window.addEventListener('scroll', onScroll, { passive: true })
      window.addEventListener('resize', onScroll)
    })
    Vue.onBeforeUnmount(() => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      clearTimeout(flashTimer)
    })
    return { items, activeIndex, collapsed, listEl, go, toggle }
  },
}

// ---------------- 文档正文 ----------------
const DocReader = {
  components: { HomeIcon, DocBreadcrumb, PermTag, PendingTag, PermissionDrawer, ApplyPermissionDialog, NoAccess, DocSummary, DocComments, DocOutline },
  template: `
  <div class="doc-page">
    <doc-breadcrumb :kb="kb" :current="doc?.title || '文档'" />
    <div class="doc-reader-row">
    <el-card shadow="never" v-loading="loading" class="doc-reader-card">
      <template v-if="doc">
        <div class="doc-head">
          <h1 class="doc-title">{{ doc.title }}</h1>
          <!-- 操作统一收进“···”菜单，标题区域不被按钮挤压 -->
          <el-dropdown trigger="click" placement="bottom-end" popper-class="doc-more-menu" @command="onAction">
            <el-button class="doc-more-btn" :loading="exporting" title="更多操作" aria-label="更多操作">
              <home-icon v-if="!exporting" name="more" :size="20" />
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-if="can('write')" command="edit"><home-icon name="edit" :size="16" />编辑</el-dropdown-item>
                <el-dropdown-item v-if="!empty" command="summary" :disabled="summarizing"><home-icon name="sparkle" :size="16" />AI 摘要</el-dropdown-item>
                <el-dropdown-item command="comments">
                  <home-icon name="comment" :size="16" />评论<span v-if="commentCount" class="doc-more-count">{{ commentCount }}</span>
                </el-dropdown-item>
                <el-dropdown-item v-for="(f, i) in EXPORT_FORMATS" :key="f.value" :command="'export:' + f.value" :divided="i === 0"
                                  :disabled="exporting">
                  <home-icon name="download" :size="16" />导出为 {{ f.label }}
                </el-dropdown-item>
                <el-dropdown-item v-if="can('manage')" command="members" divided><home-icon name="perm" :size="16" />权限管理</el-dropdown-item>
                <el-dropdown-item v-else-if="doc.pending_permission" disabled divided>
                  <home-icon name="key" :size="16" />{{ PERMISSION_TYPE_LABEL[doc.pending_permission] }}权限审批中
                </el-dropdown-item>
                <el-dropdown-item v-else command="apply" divided>
                  <home-icon name="key" :size="16" />申请{{ can('write') ? '管理' : '编辑' }}权限
                </el-dropdown-item>
                <el-dropdown-item v-if="canDeleteDoc(doc)" command="delete" divided class="danger-item">
                  <home-icon name="trash" :size="16" />删除
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <div class="doc-meta muted">
          <span v-if="doc.author" class="user-cell">
            <el-avatar :size="18" :src="doc.author.avatar">{{ doc.author.nickname.slice(0, 1) }}</el-avatar>
            {{ doc.author.nickname }}
          </span>
          <span v-else>作者已删除</span>
          <span>发布于 {{ formatTime(doc.published_at) }}</span>
          <span v-if="doc.updated_at !== doc.published_at">最近编辑 {{ formatTime(doc.updated_at) }}</span>
          <perm-tag :perm="doc.my_permission" />
          <pending-tag :perm="doc.pending_permission" />
        </div>
        <el-divider />
        <doc-summary v-if="summarizing" :key="doc.updated_at" :kb-id="kbId" :doc-id="doc.id" @close="summarizing = false" />
        <div v-if="chunkNotice" class="chunk-notice">
          <span>已定位到检索片段<template v-if="chunkNotice !== true">：{{ chunkNotice }}</template></span>
          <el-button link type="primary" @click="clearChunk">取消高亮</el-button>
        </div>
        <div v-if="!empty" ref="contentEl" class="doc-content" v-html="html"></div>
        <el-empty v-else description="这篇文档还没有内容" :image-size="80">
          <el-button v-if="can('write')" @click="$router.push(kbPath + '/docs/' + doc.id + '/edit')">开始编辑</el-button>
        </el-empty>
        <el-divider />
        <doc-comments ref="commentsEl" :kb-id="kbId" :doc-id="doc.id" :content-el="contentEl" :content-key="doc.updated_at"
                      :focus-id="focusComment" @count="commentCount = $event" />
      </template>
      <!-- 文档存在但没有读权限（403）时显示申请入口；不存在（404）时只提示 -->
      <no-access v-else-if="!loading" target-type="doc" :target-id="docId" :forbidden="forbidden" need="read"
                 :back-to="kb ? kbPath : '/kb'" />
    </el-card>
    <doc-outline v-if="doc && !empty" :content-el="contentEl" :content-key="doc.updated_at" />
    </div>

    <template v-if="doc">
      <permission-drawer v-model="members" target-type="doc" :target-id="doc.id" :target-name="doc.title" />
      <apply-permission-dialog v-model="applying" target-type="doc" :target-id="doc.id" :target-name="doc.title"
                               :current="doc.my_permission" @applied="load" />
    </template>
  </div>`,
  setup() {
    const route = VueRouter.useRoute()
    const router = VueRouter.useRouter()
    const { kbId, docId } = route.params
    const kbPath = `/kb/${kbId}`
    const kb = ref(null)
    const doc = ref(null)
    const loading = ref(true)
    const forbidden = ref(false)
    const html = computed(() => sanitizeHtml(doc.value?.content))
    const empty = computed(() => isEmptyHtml(doc.value?.content))

    const members = ref(false)
    const applying = ref(false)
    const summarizing = ref(false)
    const exporting = ref(false)
    const onExport = async (format) => {
      exporting.value = true
      try {
        await exportDoc(kbId, doc.value, format)
      } finally {
        exporting.value = false
      }
    }
    const can = (need) => hasPerm(doc.value?.my_permission, need)

    const commentsEl = ref(null)
    const commentCount = ref(0)
    const focusComment = computed(() => Number(route.query.comment) || null) // 从通知跳转：定位到该评论
    const scrollToComments = () => commentsEl.value?.$el?.scrollIntoView({ behavior: 'smooth', block: 'start' })

    // 检索结果定位：?chunk=切分块 id
    const contentEl = ref(null)
    const chunkNotice = ref(null) // 定位成功时为章节路径（无章节时为 true）
    const clearChunk = () => {
      clearChunkHighlight(contentEl.value)
      chunkNotice.value = null
    }
    const showChunk = async () => {
      clearChunk()
      const chunkId = Number(route.query.chunk)
      if (!chunkId || !doc.value) return
      let chunk
      try {
        chunk = await api.getDocChunk(kbId, docId, chunkId)
      } catch {
        // 文档编辑后切分块会重建，旧链接中的片段已不存在
        ElMessage.info('文档已更新，原检索片段已失效')
        return
      }
      await Vue.nextTick()
      const parts = contentEl.value ? locateChunk(contentEl.value, chunk) : []
      if (!parts.length) {
        ElMessage.info('未能在正文中定位到检索片段')
        return
      }
      highlightChunk(parts)
      chunkNotice.value = chunk.heading_path.join(' › ') || true
    }
    Vue.watch(() => route.query.chunk, showChunk)
    // 高亮注册在全局，离开页面时清除
    Vue.onBeforeUnmount(() => clearChunkHighlight(null))

    const load = async () => {
      try {
        kb.value = await api.getKb(kbId)
        doc.value = await api.getDoc(kbId, docId, true)
        loading.value = false
        showChunk()
      } catch (e) {
        doc.value = null
        forbidden.value = e.status === 403
      } finally {
        loading.value = false
      }
    }
    const remove = async () => {
      if (await confirmDeleteDoc(kbId, doc.value)) router.replace(kbPath)
    }
    // “···”菜单
    const onAction = (cmd) => {
      if (cmd.startsWith('export:')) return onExport(cmd.slice(7))
      const actions = {
        edit: () => router.push(`${kbPath}/docs/${doc.value.id}/edit`),
        summary: () => { summarizing.value = true },
        comments: scrollToComments,
        members: () => { members.value = true },
        apply: () => { applying.value = true },
        delete: remove,
      }
      actions[cmd]?.()
    }

    onMounted(load)
    return {
      PERMISSION_TYPE_LABEL, EXPORT_FORMATS, exporting, onExport,
      kb, doc, kbId, docId, loading, forbidden, html, empty, kbPath, members, applying, summarizing,
      can, canDeleteDoc, remove, onAction, formatTime, contentEl, chunkNotice, clearChunk, commentsEl, commentCount, scrollToComments, focusComment,
    }
  },
}

// ---------------- 文档导航栏 ----------------
// 文档阅读页左侧：同一知识库下的全部文档，点击切换文档而不离开阅读页。
// 导航栏在切换文档时不重建（见 DocViewPage 与 app.js 中的 viewKey），列表和滚动位置保持不变。
const DOC_NAV_COLLAPSED_KEY = 'docNavCollapsed'
const readNavCollapsed = () => {
  try {
    const v = localStorage.getItem(DOC_NAV_COLLAPSED_KEY)
    return v === null ? window.innerWidth < 900 : v === '1'
  } catch {
    return window.innerWidth < 900
  }
}

const DocNav = {
  props: { kbId: { type: [String, Number], required: true }, docId: { type: [String, Number], required: true } },
  template: `
  <aside class="doc-nav" :class="{ collapsed }">
    <div v-if="collapsed" class="doc-nav-rail" title="展开文档目录" @click="toggle">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>
      <span class="doc-nav-rail-text">文档目录</span>
    </div>
    <template v-else>
      <div class="doc-nav-head">
        <router-link :to="'/kb/' + kbId" class="doc-nav-kb" :title="kb?.name">📚 {{ kb?.name || '知识库' }}</router-link>
        <span class="doc-nav-btn" title="收起目录" @click="toggle">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 6l-6 6 6 6"/></svg>
        </span>
      </div>
      <div class="doc-nav-tools">
        <el-input v-model="keyword" size="small" clearable placeholder="筛选文档标题" />
        <el-button v-if="canWrite" size="small" title="新建文档" @click="$router.push('/kb/' + kbId + '/docs/new')">+</el-button>
      </div>
      <div class="doc-nav-count muted">共 {{ docs.length }} 篇<template v-if="keyword.trim()">，匹配 {{ shown.length }} 篇</template></div>
      <div ref="listEl" class="doc-nav-list" v-loading="loading">
        <router-link v-for="d in shown" :key="d.id" :to="'/kb/' + kbId + '/docs/' + d.id" class="doc-nav-item"
                     :class="{ active: d.id === Number(docId), locked: !hasPerm(d.my_permission, 'read') }"
                     :data-id="d.id" :title="d.title">
          <span v-if="!hasPerm(d.my_permission, 'read')" class="doc-nav-icon" title="没有读权限">🔒</span>
          <span v-else class="doc-nav-icon">📄</span>
          <span class="doc-nav-title">{{ d.title }}</span>
        </router-link>
        <div v-if="!loading && !shown.length" class="doc-nav-empty muted">{{ keyword.trim() ? '没有匹配的文档' : '暂无文档' }}</div>
      </div>
    </template>
  </aside>`,
  setup(props) {
    const kb = ref(null)
    const docs = ref([])
    const loading = ref(true)
    const keyword = ref('')
    const collapsed = ref(readNavCollapsed())
    const listEl = ref(null)
    const canWrite = computed(() => hasPerm(kb.value?.my_permission, 'write'))
    const shown = computed(() => {
      const k = keyword.value.trim().toLowerCase()
      return k ? docs.value.filter((d) => d.title.toLowerCase().includes(k)) : docs.value
    })

    // 当前文档滚动到导航栏可见区域
    const revealActive = () => Vue.nextTick(() => {
      listEl.value?.querySelector(`[data-id="${props.docId}"]`)?.scrollIntoView({ block: 'nearest' })
    })
    const load = async () => {
      loading.value = true
      try {
        api.getKb(props.kbId).then((v) => { kb.value = v }).catch(() => {})
        // 接口每页最多 100 条，分页取全
        const all = []
        for (let page = 1; ; page += 1) {
          const data = await api.listDocs(props.kbId, { page, size: 100 })
          all.push(...data.items)
          if (!data.items.length || all.length >= data.total) break
        }
        docs.value = all
      } catch {
        docs.value = []
      } finally {
        loading.value = false
        revealActive()
      }
    }
    const toggle = () => {
      collapsed.value = !collapsed.value
      try { localStorage.setItem(DOC_NAV_COLLAPSED_KEY, collapsed.value ? '1' : '0') } catch { /* 无痕模式等 */ }
      if (!collapsed.value) revealActive()
    }
    Vue.watch(() => props.docId, () => {
      // 窄屏上导航栏浮在正文之上：选中文档后自动收起（不记住该状态）
      if (window.innerWidth <= 768) collapsed.value = true
      revealActive()
    })
    onMounted(load)
    return { kb, docs, shown, loading, keyword, collapsed, listEl, canWrite, toggle, hasPerm }
  },
}

// ---------------- 文档阅读页 ----------------
// 左侧文档导航栏 + 右侧正文。切换文档时只重建右侧的 DocReader（按 docId 作 key），导航栏保持不变。
const DocViewPage = {
  components: { DocNav, DocReader },
  template: `
  <div class="page doc-shell">
    <doc-nav :kb-id="kbId" :doc-id="docId" />
    <doc-reader :key="docId" class="doc-shell-main" />
  </div>`,
  setup() {
    const route = VueRouter.useRoute()
    const kbId = computed(() => route.params.kbId)
    const docId = computed(() => route.params.docId)
    // 切换到另一篇文档：回到顶部（带 ?chunk / ?comment 时由正文自行定位）
    Vue.watch(docId, () => {
      if (!route.query.chunk && !route.query.comment) window.scrollTo({ top: 0 })
    })
    return { kbId, docId }
  },
}

// ---------------- 文档新建 / 编辑（富文本） ----------------
// 路由 /kb/:kbId/docs/new 为新建，/kb/:kbId/docs/:docId/edit 为编辑
const DocEditPage = {
  components: { DocBreadcrumb, NoAccess, DocExpand },
  template: `
  <div class="page doc-page">
    <doc-breadcrumb :kb="kb" :current="isNew ? '新建文档' : '编辑文档'" />
    <el-card shadow="never" v-loading="loading" class="doc-edit-card">
      <template v-if="ready">
        <div class="editor-bar">
          <el-form ref="formRef" :model="form" :rules="formRules" class="editor-title-form" @submit.prevent>
            <el-form-item prop="title">
              <el-input v-model="form.title" placeholder="请输入文档标题" maxlength="128" class="doc-title-input" />
            </el-form-item>
          </el-form>
          <span class="muted hide-narrow">{{ wordCount }} 字 · ⌘/Ctrl + S 保存</span>
          <el-button @click="cancel">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save">{{ isNew ? '发布' : '保存' }}</el-button>
        </div>
        <div class="rich-editor">
          <div ref="toolbarEl" class="rich-toolbar"></div>
          <div ref="editorEl" class="rich-body"></div>
        </div>
        <doc-expand v-if="expandTarget" :key="expandTarget.key" :kb-id="kbId" :doc-id="docId" :target="expandTarget"
                    :get-doc="currentDoc" @apply="applyExpand" @close="expandTarget = null" />
      </template>
      <!-- 没有写权限：新建需要知识库写权限，编辑需要文档写权限 -->
      <no-access v-else-if="!loading && denied" :target-type="isNew ? 'kb' : 'doc'" :target-id="isNew ? kbId : docId"
                 :target-name="isNew ? kb?.name : form.title" forbidden need="write" :current="current"
                 :back-to="isNew ? '/kb/' + kbId : '/kb/' + kbId + '/docs/' + docId" />
      <no-access v-else-if="!loading" :target-type="kb ? 'doc' : 'kb'" :target-id="kb ? docId : kbId"
                 :back-to="kb ? '/kb/' + kbId : '/kb'" />
    </el-card>
  </div>`,
  setup() {
    const route = VueRouter.useRoute()
    const router = VueRouter.useRouter()
    const { kbId, docId } = route.params
    const isNew = !docId
    const kb = ref(null)
    const loading = ref(true)
    const ready = ref(false)
    const denied = ref(false) // 没有写权限
    const current = ref(null) // 没有写权限时的当前权限（read 或 null）
    const saving = ref(false)
    const formRef = ref()
    const toolbarEl = ref()
    const editorEl = ref()
    const form = reactive({ title: '', content: '' })
    const formRules = { title: rules.docTitle }
    const wordCount = ref(0)
    // 编辑器实例不放进响应式对象，避免 Vue 深度代理
    let editor = null

    // 记录已保存的内容，用来判断是否有未保存修改
    let saved = { title: '', content: '' }
    const dirty = () => editor && (form.title !== saved.title || form.content !== saved.content)

    const uploadImage = async (file, insertFn) => {
      if (!IMAGE_TYPES.includes(file.type)) return ElMessage.error('仅支持 png / jpg / gif / webp 格式的图片')
      if (file.size > IMAGE_MAX_BYTES) return ElMessage.error('图片不能超过 10MB')
      try {
        const { url } = await api.uploadDocImage(kbId, file)
        insertFn(url, file.name, '')
      } catch {
        // 错误提示已由 http 拦截器统一弹出
      }
    }

    const createEditor = () => {
      editor = wangEditor.createEditor({
        selector: editorEl.value,
        html: form.content || '<p><br></p>',
        mode: 'default',
        config: {
          placeholder: '开始写作：可以设置字体、字号、颜色，粘贴或拖入图片……',
          hoverbarKeys: { text: { menuKeys: EXPAND_HOVERBAR_KEYS } },
          onChange(ed) {
            form.content = ed.isEmpty() ? '' : ed.getHtml()
            wordCount.value = ed.getText().replace(/\s/g, '').length
          },
          MENU_CONF: {
            fontFamily: { fontFamilyList: FONT_FAMILIES },
            fontSize: { fontSizeList: FONT_SIZES },
            // 本地图片（按钮选择 / 粘贴 / 拖入）统一上传到服务器，不内嵌 base64
            uploadImage: { allowedFileTypes: IMAGE_TYPES, maxFileSize: IMAGE_MAX_BYTES, base64LimitSize: 0, customUpload: uploadImage },
            insertImage: { checkImage: (src) => /^(https?:\/\/|\/uploads\/)/.test(src) || '图片地址需以 http:// 或 https:// 开头' },
          },
        },
      })
      wangEditor.createToolbar({
        editor,
        selector: toolbarEl.value,
        mode: 'default',
        config: {
          excludeKeys: ['group-video', 'insertVideo', 'uploadVideo', 'emotion', 'fullScreen'],
          insertKeys: { index: 0, keys: [EXPAND_MENU_KEY, '|'] },
        },
      })
      editor.on('ai-expand', openExpand)
      // 以编辑器规范化后的 HTML 作为“已保存”基准
      form.content = editor.isEmpty() ? '' : editor.getHtml()
      wordCount.value = editor.getText().replace(/\s/g, '').length
      saved = { title: form.title, content: form.content }
      if (isNew) Vue.nextTick(() => document.querySelector('.doc-title-input input')?.focus())
    }

    const load = async () => {
      try {
        kb.value = await api.getKb(kbId)
        let myPermission = kb.value.my_permission
        if (!isNew) {
          const doc = await api.getDoc(kbId, docId)
          Object.assign(form, { title: doc.title, content: doc.content })
          myPermission = doc.my_permission
        }
        if (!hasPerm(myPermission, 'write')) {
          denied.value = true
          current.value = myPermission
          return
        }
        ready.value = true
      } catch (e) {
        denied.value = e.status === 403 // 403：连读权限都没有；否则显示“不存在”
        return
      } finally {
        loading.value = false
      }
      await Vue.nextTick()
      createEditor()
    }

    // AI 扩写：打开面板时记下选区（面板中操作时编辑器会失去焦点），确认后在原选区替换或插入
    const expandTarget = ref(null) // { key, text, selection }
    let expandKey = 0
    const openExpand = () => {
      const text = editor.getSelectionText()
      if (!text.trim()) return
      expandTarget.value = { key: ++expandKey, text, selection: JSON.parse(JSON.stringify(editor.selection)) }
    }
    const currentDoc = () => ({ title: form.title.trim(), content: form.content })
    const applyExpand = (mode, markdown) => {
      const { SlateEditor, SlateTransforms, SlatePath, SlateRange } = wangEditor
      const { selection, text } = expandTarget.value
      // 打开面板后原文被修改过，记下的选区已对不上
      let current = null
      try { current = SlateEditor.string(editor, selection) } catch { /* 选区已不存在 */ }
      if (current !== text) return ElMessage.warning('原文已修改，请重新选中要扩写的内容')
      const html = DOMPurify.sanitize(marked.parse(markdown))
      editor.focus()
      editor.select(selection)
      if (mode === 'replace') {
        editor.deleteFragment()
      } else {
        // 在原文所在的顶层段落后插入一个空段落，扩写内容填入其中（空段落会被插入的内容替换）
        const [, path] = SlateEditor.above(editor, {
          at: SlateRange.end(selection), match: (n) => SlateEditor.isBlock(editor, n), mode: 'highest',
        })
        SlateTransforms.insertNodes(editor, { type: 'paragraph', children: [{ text: '' }] }, { at: SlatePath.next(path), select: true })
      }
      editor.dangerouslyInsertHtml(html)
      expandTarget.value = null
      ElMessage.success(mode === 'replace' ? '已替换原文' : '已插入到下方')
    }

    const save = async () => {
      if (saving.value || !(await formRef.value.validate().catch(() => false))) return
      saving.value = true
      try {
        const data = { title: form.title.trim(), content: form.content }
        const doc = isNew ? await api.createDoc(kbId, data) : await api.updateDoc(kbId, docId, data)
        saved = { title: form.title, content: form.content }
        ElMessage.success(isNew ? '发布成功' : '已保存')
        router.replace(`/kb/${kbId}/docs/${doc.id}`)
      } finally {
        saving.value = false
      }
    }
    const cancel = () => router.push(isNew ? `/kb/${kbId}` : `/kb/${kbId}/docs/${docId}`)

    // ⌘/Ctrl + S 保存（整个页面范围内生效）
    const onKeydown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        save()
      }
    }

    // 离开页面前提示未保存的修改
    VueRouter.onBeforeRouteLeave(async () => {
      if (!dirty()) return true
      return ElMessageBox.confirm('有未保存的修改，确定离开吗？', '提示', {
        type: 'warning', confirmButtonText: '离开', cancelButtonText: '继续编辑',
      }).then(() => true).catch(() => false)
    })
    const beforeUnload = (e) => { if (dirty()) { e.preventDefault(); e.returnValue = '' } }

    onMounted(() => {
      load()
      window.addEventListener('beforeunload', beforeUnload)
      window.addEventListener('keydown', onKeydown)
    })
    Vue.onBeforeUnmount(() => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.removeEventListener('keydown', onKeydown)
      editor?.destroy()
      editor = null
    })

    return {
      kb, kbId, docId, isNew, loading, ready, denied, current, saving, formRef, toolbarEl, editorEl, form, formRules, wordCount,
      save, cancel, expandTarget, currentDoc, applyExpand,
    }
  },
}
