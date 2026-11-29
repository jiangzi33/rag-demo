const { ref, reactive, onMounted, computed } = Vue
const { ElMessage, ElMessageBox } = ElementPlus

// 登录 / 注册后的默认落地页：首页（常用功能 + 最近浏览 + 我的知识库）
const HOME_PATH = '/home'

const confirmRule = (form, field = 'password') => ({
  validator: (_, value, cb) => (value === form[field] ? cb() : cb(new Error('两次输入的密码不一致'))),
  trigger: 'blur',
})

// 登录 / 注册后回到原页面：只允许知识库页面和邀请链接（未登录打开邀请链接时先登录 / 注册），其余一律进入知识库主页
const safeRedirect = (redirect) =>
  typeof redirect === 'string' && (redirect.startsWith('/kb') || redirect.startsWith('/home') || redirect.startsWith('/invite/')) ? redirect : HOME_PATH

// ---------------- 登录 ----------------
const LoginPage = {
  template: `
  <div class="auth-wrap">
    <el-card class="auth-card" shadow="never">
      <h2 class="auth-title">登录知识库</h2>
      <el-form ref="formRef" :model="form" :rules="formRules" size="large" @keyup.enter="submit">
        <el-form-item prop="account">
          <el-input v-model="form.account" placeholder="用户名 / 邮箱" />
        </el-form-item>
        <el-form-item prop="password">
          <el-input v-model="form.password" type="password" placeholder="密码" show-password />
        </el-form-item>
        <el-button type="primary" class="full" :loading="loading" @click="submit">登 录</el-button>
      </el-form>
      <div class="auth-foot">还没有账号？<router-link :to="{ path: '/register', query: $route.query }">立即注册</router-link></div>
    </el-card>
  </div>`,
  setup() {
    const router = VueRouter.useRouter()
    const route = VueRouter.useRoute()
    const formRef = ref()
    const loading = ref(false)
    const form = reactive({ account: '', password: '' })
    const formRules = {
      account: [{ required: true, message: '请输入用户名或邮箱', trigger: 'blur' }],
      password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
    }
    const submit = async () => {
      if (!(await formRef.value.validate().catch(() => false))) return
      loading.value = true
      try {
        auth.setLogin(await api.login(form))
        ElMessage.success('登录成功')
        router.replace(safeRedirect(route.query.redirect))
      } finally {
        loading.value = false
      }
    }
    return { formRef, form, formRules, loading, submit }
  },
}

// ---------------- 注册 ----------------
const RegisterPage = {
  template: `
  <div class="auth-wrap">
    <el-card class="auth-card" shadow="never">
      <h2 class="auth-title">注册账号</h2>
      <el-form ref="formRef" :model="form" :rules="formRules" size="large" label-position="top">
        <el-form-item label="用户名" prop="username">
          <el-input v-model="form.username" placeholder="字母开头，4-32 位" />
        </el-form-item>
        <el-form-item label="昵称" prop="nickname">
          <el-input v-model="form.nickname" placeholder="选填，默认同用户名" />
        </el-form-item>
        <el-form-item label="邮箱" prop="email">
          <el-input v-model="form.email" placeholder="name@example.com" />
        </el-form-item>
        <el-form-item label="密码" prop="password">
          <el-input v-model="form.password" type="password" show-password placeholder="6-64 位，含字母和数字" />
        </el-form-item>
        <el-form-item label="确认密码" prop="confirm">
          <el-input v-model="form.confirm" type="password" show-password />
        </el-form-item>
        <el-button type="primary" class="full" :loading="loading" @click="submit">注 册</el-button>
      </el-form>
      <div class="auth-foot">已有账号？<router-link :to="{ path: '/login', query: $route.query }">去登录</router-link></div>
    </el-card>
  </div>`,
  setup() {
    const router = VueRouter.useRouter()
    const route = VueRouter.useRoute()
    const formRef = ref()
    const loading = ref(false)
    const form = reactive({ username: '', nickname: '', email: '', password: '', confirm: '' })
    const formRules = {
      ...rules,
      confirm: [{ required: true, message: '请再次输入密码', trigger: 'blur' }, confirmRule(form)],
    }
    const submit = async () => {
      if (!(await formRef.value.validate().catch(() => false))) return
      loading.value = true
      try {
        const { confirm, ...payload } = form
        auth.setLogin(await api.register({ ...payload, nickname: payload.nickname || null }))
        ElMessage.success('注册成功')
        router.replace(safeRedirect(route.query.redirect))
      } finally {
        loading.value = false
      }
    }
    return { formRef, form, formRules, loading, submit }
  },
}

// ---------------- 个人中心 ----------------
// 展示与编辑合一：所有资料以只读输入框展示，可编辑的字段末尾带编辑图标，点击后就地编辑，
// Enter / ✓ 保存，Esc / ✕ 取消；密码点击编辑图标后在弹窗中修改。
const ICON_EDIT = '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>'
const ICON_OK = '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>'
const ICON_CANCEL = '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>'

const ProfilePage = {
  template: `
  <div class="page profile-page">
    <el-card shadow="never">
      <div class="profile-head">
        <el-upload class="avatar-uploader" :show-file-list="false" :http-request="uploadAvatar"
                   :before-upload="beforeUpload" accept="image/png,image/jpeg,image/gif,image/webp">
          <el-avatar :size="88" :src="user.avatar">{{ user.nickname?.slice(0, 1) }}</el-avatar>
          <div class="avatar-mask">更换头像</div>
        </el-upload>
        <div class="profile-head-text">
          <h2>{{ user.nickname }} <el-tag v-if="user.is_vip" type="warning" effect="dark" size="small" round>VIP</el-tag></h2>
          <div class="muted">@{{ user.username }} · 注册于 {{ formatTime(user.created_at) }}</div>
        </div>
      </div>

      <el-form ref="formRef" :model="form" :rules="formRules" label-width="80px" label-position="left"
               class="profile-form" @submit.prevent>
        <el-form-item v-for="f in FIELDS" :key="f.key" :label="f.label" :prop="f.editable ? f.key : undefined">
          <el-input :ref="(el) => (inputs[f.key] = el)" :model-value="f.editable ? form[f.key] : display(f.key)"
                    @update:model-value="(v) => (form[f.key] = v)" :readonly="editing !== f.key"
                    :class="{ 'is-view': editing !== f.key }" :type="f.key === 'password' ? 'password' : 'text'"
                    @keydown.enter.prevent="save(f.key)" @keydown.esc="cancel">
            <template v-if="f.editable" #suffix>
              <span v-if="editing === f.key" class="field-actions">
                <span class="field-icon ok" title="保存" @mousedown.prevent @click="save(f.key)" v-html="ICON_OK"></span>
                <span class="field-icon" title="取消" @mousedown.prevent @click="cancel" v-html="ICON_CANCEL"></span>
              </span>
              <span v-else class="field-icon edit" :title="'编辑' + f.label" @click="startEdit(f.key)"
                    v-html="ICON_EDIT"></span>
            </template>
          </el-input>
        </el-form-item>
        <el-form-item label="状态">
          <div class="profile-static">
            <el-tag :type="USER_STATUS[user.status].type" size="small">{{ USER_STATUS[user.status].text }}</el-tag>
          </div>
        </el-form-item>
      </el-form>
    </el-card>

    <el-dialog v-model="pwdVisible" title="修改密码" width="420px" @closed="resetPwd">
      <el-form ref="pwdRef" :model="pwd" :rules="pwdRules" label-width="80px" @submit.prevent>
        <el-form-item label="原密码" prop="old_password">
          <el-input v-model="pwd.old_password" type="password" show-password />
        </el-form-item>
        <el-form-item label="新密码" prop="new_password">
          <el-input v-model="pwd.new_password" type="password" show-password />
        </el-form-item>
        <el-form-item label="确认密码" prop="confirm">
          <el-input v-model="pwd.confirm" type="password" show-password @keydown.enter.prevent="savePassword" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="pwdVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="savePassword">确认修改</el-button>
      </template>
    </el-dialog>
  </div>`,
  setup() {
    const router = VueRouter.useRouter()
    const user = computed(() => auth.user)
    const FIELDS = [
      { key: 'nickname', label: '昵称', editable: true },
      { key: 'email', label: '邮箱', editable: true },
      { key: 'password', label: '密码', editable: true },
      { key: 'username', label: '用户名' },
      { key: 'id', label: '用户ID' },
      { key: 'vip', label: '会员' },
      { key: 'created_at', label: '注册时间' },
    ]
    const display = (key) => ({
      username: user.value.username,
      id: String(user.value.id),
      vip: user.value.is_vip ? 'VIP 会员' : '普通用户',
      created_at: formatTime(user.value.created_at),
    })[key]

    // ---------- 昵称 / 邮箱：就地编辑 ----------
    const formRef = ref()
    const inputs = {}
    const form = reactive({ nickname: auth.user.nickname, email: auth.user.email, password: '********' })
    const formRules = {
      nickname: [{ required: true, message: '请输入昵称', trigger: 'blur' }, ...rules.nickname],
      email: rules.email,
    }
    const editing = ref(null)
    const saving = ref(false)
    const reset = () => {
      Object.assign(form, { nickname: auth.user.nickname, email: auth.user.email })
      formRef.value?.clearValidate()
    }
    const startEdit = (key) => {
      if (key === 'password') {
        pwdVisible.value = true
        return
      }
      reset()
      editing.value = key
      Vue.nextTick(() => inputs[key]?.select())
    }
    const cancel = () => {
      editing.value = null
      reset()
    }
    const save = async (key) => {
      if (editing.value !== key || saving.value) return
      if (form[key].trim() === String(auth.user[key])) return cancel()
      if (!(await formRef.value.validateField(key).catch(() => false))) return
      saving.value = true
      try {
        auth.user = await api.updateMe({ [key]: form[key].trim() })
        ElMessage.success('资料已更新')
        cancel()
      } finally {
        saving.value = false
      }
    }

    // ---------- 密码：弹窗修改 ----------
    const pwdVisible = ref(false)
    const pwdRef = ref()
    const pwd = reactive({ old_password: '', new_password: '', confirm: '' })
    const pwdRules = {
      old_password: [{ required: true, message: '请输入原密码', trigger: 'blur' }],
      new_password: rules.password,
      confirm: [{ required: true, message: '请再次输入新密码', trigger: 'blur' }, confirmRule(pwd, 'new_password')],
    }
    const resetPwd = () => {
      Object.assign(pwd, { old_password: '', new_password: '', confirm: '' })
      pwdRef.value?.clearValidate()
    }
    const savePassword = async () => {
      if (!(await pwdRef.value.validate().catch(() => false))) return
      saving.value = true
      try {
        await api.changePassword({ old_password: pwd.old_password, new_password: pwd.new_password })
        ElMessage.success('密码已修改，请重新登录')
        pwdVisible.value = false
        auth.logout()
        router.replace('/login')
      } finally {
        saving.value = false
      }
    }

    // ---------- 头像 ----------
    const beforeUpload = (file) => {
      if (file.size > 2 * 1024 * 1024) {
        ElMessage.error('头像不能超过 2MB')
        return false
      }
      return true
    }
    const uploadAvatar = async ({ file }) => {
      auth.user = await api.uploadAvatar(file)
      ElMessage.success('头像已更新')
    }

    return {
      ICON_EDIT, ICON_OK, ICON_CANCEL, FIELDS, USER_STATUS, user, display, formRef, inputs, form, formRules,
      editing, saving, startEdit, cancel, save, pwdVisible, pwdRef, pwd, pwdRules, resetPwd, savePassword,
      beforeUpload, uploadAvatar, formatTime,
    }
  },
}

// ---------------- 用户管理（管理员） ----------------
const AdminUsersPage = {
  template: `
  <div class="page">
    <el-card shadow="never">
      <el-form :inline="true" :model="query" @submit.prevent>
        <el-form-item>
          <el-input v-model="query.keyword" placeholder="用户名 / 昵称 / 邮箱" clearable @keyup.enter="search" @clear="search" />
        </el-form-item>
        <el-form-item>
          <el-select v-model="query.status" placeholder="状态" clearable style="width: 120px" @change="search">
            <el-option v-for="(s, k) in USER_STATUS" :key="k" :label="s.text" :value="Number(k)" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-select v-model="query.is_vip" placeholder="会员" clearable style="width: 120px" @change="search">
            <el-option label="VIP" :value="true" /><el-option label="普通" :value="false" />
          </el-select>
        </el-form-item>
        <el-form-item><el-button type="primary" @click="search">查询</el-button></el-form-item>
      </el-form>

      <el-table :data="list" v-loading="loading" border stripe>
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column label="用户" min-width="200">
          <template #default="{ row }">
            <div class="user-cell">
              <el-avatar :size="32" :src="row.avatar">{{ row.nickname.slice(0, 1) }}</el-avatar>
              <div><div>{{ row.nickname }}</div><div class="muted">@{{ row.username }}</div></div>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="email" label="邮箱" min-width="180" />
        <el-table-column label="注册时间" width="170">
          <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
        </el-table-column>
        <el-table-column label="VIP" width="80" align="center">
          <template #default="{ row }">
            <el-switch :model-value="row.is_vip" @change="(v) => toggleVip(row, v)" />
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="USER_STATUS[row.status].type" size="small">{{ USER_STATUS[row.status].text }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="160" fixed="right">
          <template #default="{ row }">
            <template v-if="row.id !== me.id">
              <el-button v-if="row.status !== 1" link type="primary" @click="changeStatus(row, 1)">启用</el-button>
              <el-button v-if="row.status === 1" link type="warning" @click="changeStatus(row, 0)">禁用</el-button>
              <el-button v-if="row.status !== 2" link type="danger" @click="changeStatus(row, 2)">注销</el-button>
            </template>
            <span v-else class="muted">当前账号</span>
          </template>
        </el-table-column>
      </el-table>

      <el-pagination class="pager" background layout="total, sizes, prev, pager, next"
        :total="total" v-model:current-page="query.page" v-model:page-size="query.size"
        :page-sizes="[10, 20, 50]" @current-change="load" @size-change="search" />
    </el-card>
  </div>`,
  setup() {
    const me = computed(() => auth.user)
    const loading = ref(false)
    const list = ref([])
    const total = ref(0)
    const query = reactive({ page: 1, size: 10, keyword: '', status: null, is_vip: null })

    const load = async () => {
      loading.value = true
      try {
        const params = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== '' && v !== null))
        const data = await api.adminListUsers(params)
        list.value = data.items
        total.value = data.total
      } finally {
        loading.value = false
      }
    }
    const search = () => { query.page = 1; load() }

    const replaceRow = (u) => {
      const i = list.value.findIndex((r) => r.id === u.id)
      if (i >= 0) list.value[i] = u
    }
    const toggleVip = async (row, v) => {
      replaceRow(await api.adminSetVip(row.id, v))
      ElMessage.success(v ? '已设为 VIP' : '已取消 VIP')
    }
    const STATUS_ACTION = { 0: '禁用', 1: '启用', 2: '注销' }
    const changeStatus = async (row, status) => {
      const ok = await ElMessageBox.confirm(
        `确定要${STATUS_ACTION[status]}用户「${row.nickname}」吗？`, '提示', { type: 'warning' },
      ).catch(() => false)
      if (!ok) return
      replaceRow(await api.adminSetStatus(row.id, status))
      ElMessage.success('操作成功')
    }

    onMounted(load)
    return { me, loading, list, total, query, load, search, toggleVip, changeStatus, formatTime, USER_STATUS }
  },
}

// ---------------- 知识库：创建 / 编辑弹窗 ----------------
// 传入 kb 时为编辑，否则为创建；保存成功后触发 saved(知识库)
const KbFormDialog = {
  props: { modelValue: Boolean, kb: Object },
  emits: ['update:modelValue', 'saved'],
  template: `
  <el-dialog :model-value="modelValue" :title="kb ? '编辑知识库' : '新建知识库'" width="440px"
             @update:model-value="$emit('update:modelValue', $event)" @open="onOpen" @opened="focus">
    <el-form ref="formRef" :model="form" :rules="formRules" label-position="top" @submit.prevent="submit">
      <el-form-item label="知识库名称" prop="name">
        <el-input ref="inputRef" v-model="form.name" maxlength="64" show-word-limit placeholder="例如：产品文档" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">{{ kb ? '保存' : '创建' }}</el-button>
    </template>
  </el-dialog>`,
  setup(props, { emit }) {
    const formRef = ref()
    const inputRef = ref()
    const saving = ref(false)
    const form = reactive({ name: '' })
    const formRules = { name: rules.kbName }

    const onOpen = () => {
      form.name = props.kb?.name || ''
      formRef.value?.clearValidate()
    }
    const focus = () => inputRef.value?.focus()
    const submit = async () => {
      if (!(await formRef.value.validate().catch(() => false))) return
      saving.value = true
      try {
        const data = { name: form.name.trim() }
        const kb = props.kb ? await api.updateKb(props.kb.id, data) : await api.createKb(data)
        ElMessage.success(props.kb ? '已保存' : '创建成功')
        emit('update:modelValue', false)
        emit('saved', kb)
      } finally {
        saving.value = false
      }
    }
    return { formRef, inputRef, saving, form, formRules, onOpen, focus, submit }
  },
}

const confirmDeleteKb = async (kb) => {
  const ok = await ElMessageBox.confirm(
    `知识库及其中的所有文档都将被删除且不可恢复，确定要删除「${kb.name}」吗？`, '删除知识库',
    { type: 'warning', confirmButtonText: '删除', confirmButtonClass: 'el-button--danger' },
  ).catch(() => false)
  if (!ok) return false
  await api.deleteKb(kb.id)
  ElMessage.success('已删除')
  return true
}

// ---------------- 知识库主页 ----------------
// 知识库列表只展示我有权限的，分 4 个标签（与后端 permission 参数一致）：
// 所有有权限的（含只被授权了部分文档的）/ 管理（含我拥有的）/ 读 / 写，后三者按知识库本身的权限，互不重叠
const KB_TABS = [
  { value: 'mine', label: '所有有权限的', empty: '还没有你有权限的知识库' },
  { value: 'manage', label: '管理权限', empty: '还没有你可以管理的知识库' },
  { value: 'read', label: '读权限', empty: '还没有你只有读权限的知识库' },
  { value: 'write', label: '写权限', empty: '还没有你有写权限的知识库' },
]
const KB_TAB = Object.fromEntries(KB_TABS.map((t) => [t.value, t]))

const KbListPage = {
  components: { KbFormDialog, PermTag, PendingTag },
  template: `
  <div class="page">
    <div class="kb-toolbar">
      <h2 class="page-title">知识库</h2>
      <el-input v-model="query.keyword" placeholder="搜索知识库名称" clearable class="kb-search"
                @keyup.enter="search" @clear="search" />
      <el-button type="primary" @click="openCreate">+ 新建知识库</el-button>
    </div>

    <el-tabs v-model="query.tab" class="kb-tabs" @tab-change="switchTab">
      <el-tab-pane v-for="t in KB_TABS" :key="t.value" :name="t.value">
        <template #label>
          {{ t.label }}<span v-if="counts[t.value] != null" class="kb-tab-count">{{ counts[t.value] }}</span>
        </template>
      </el-tab-pane>
    </el-tabs>

    <div v-loading="loading" class="kb-body">
      <el-empty v-if="!loading && !list.length"
                :description="query.keyword ? '没有匹配的知识库' : KB_TAB[query.tab].empty">
        <el-button v-if="!query.keyword && ['mine', 'manage'].includes(query.tab)" type="primary" @click="openCreate">创建第一个知识库</el-button>
      </el-empty>
      <el-row v-else :gutter="16">
        <el-col v-for="kb in list" :key="kb.id" :xs="24" :sm="12" :lg="8">
          <el-card shadow="hover" class="kb-card" @click="$router.push('/kb/' + kb.id)">
            <div class="kb-card-head">
              <div class="kb-icon">{{ kb.name.slice(0, 1) }}</div>
              <div class="kb-name" :title="kb.name">{{ kb.name }}</div>
              <span @click.stop>
              <el-dropdown trigger="click" @command="(cmd) => onCommand(cmd, kb)">
                <el-button link class="kb-more">···</el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="detail">查看详情</el-dropdown-item>
                    <el-dropdown-item v-if="hasPerm(kb.my_permission, 'manage')" command="edit">编辑</el-dropdown-item>
                    <el-dropdown-item v-if="hasPerm(kb.my_permission, 'owner')" command="delete" divided class="danger-item">删除</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              </span>
            </div>
            <!-- 最近编辑的 3 篇文档：有读权限的直接打开，没有的进入知识库（可在列表中申请） -->
            <ul class="kb-recent">
              <li v-for="d in kb.recent_docs" :key="d.id" class="kb-recent-doc" :class="{ locked: !hasPerm(d.my_permission, 'read') }"
                  :title="d.title" @click.stop="openRecentKbDoc(kb, d)">
                <svg class="kb-recent-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>
                </svg>
                <span class="kb-recent-title">{{ d.title }}</span>
                <span class="kb-recent-time">{{ shortDate(d.updated_at) }}</span>
              </li>
              <li v-if="kb.recent_docs && !kb.recent_docs.length" class="kb-recent-empty">还没有文档</li>
            </ul>
            <div class="muted kb-meta">
              <perm-tag :perm="kb.my_permission" partial="未授权" />
              <pending-tag :perm="kb.pending_permission" />
              <span>{{ kb.my_permission === 'owner' ? '' : '管理员：' + (kb.owner?.nickname || '-') + ' · ' }}更新于 {{ formatTime(kb.updated_at) }}</span>
            </div>
          </el-card>
        </el-col>
      </el-row>
    </div>

    <el-pagination v-if="total > query.size" class="pager" background layout="total, prev, pager, next"
      :total="total" v-model:current-page="query.page" :page-size="query.size" @current-change="load" />

    <kb-form-dialog v-model="dialog.visible" :kb="dialog.kb" @saved="reload" />
  </div>`,
  setup() {
    const router = VueRouter.useRouter()
    const route = VueRouter.useRoute()
    const loading = ref(false)
    const list = ref([])
    const total = ref(0)
    // 当前标签记在地址栏（?tab=manage），刷新后保持
    const query = reactive({ page: 1, size: 12, keyword: '', tab: KB_TAB[route.query.tab] ? route.query.tab : 'mine' })
    const counts = reactive({})
    const dialog = reactive({ visible: false, kb: null })

    // 各标签的数量（随关键词变化）；失败不影响列表
    const loadCounts = async () => {
      try {
        Object.assign(counts, await api.kbPermissionCounts({ keyword: query.keyword || undefined }))
      } catch { /* 忽略 */ }
    }
    const load = async () => {
      loading.value = true
      const tab = query.tab
      try {
        const filter = tab === 'mine' ? { scope: 'mine' } : { permission: tab }
        // recent_docs：每个知识库附带最近编辑的 3 篇文档标题
        const params = { page: query.page, size: query.size, keyword: query.keyword || undefined, recent_docs: 3, ...filter }
        const data = await api.listKbs(params)
        if (tab !== query.tab) return // 加载期间切换了标签，丢弃旧结果
        // 删除最后一页的最后一条后回退一页
        if (!data.items.length && query.page > 1) {
          query.page -= 1
          return load()
        }
        list.value = data.items
        total.value = data.total
      } finally {
        if (tab === query.tab) loading.value = false
      }
    }
    const search = () => { query.page = 1; load(); loadCounts() }
    const switchTab = () => {
      router.replace({ query: { ...route.query, tab: query.tab } })
      query.page = 1
      list.value = []
      load()
    }
    // 新建 / 编辑 / 删除后刷新列表和数量
    const reload = () => { load(); loadCounts() }

    const openCreate = () => Object.assign(dialog, { visible: true, kb: null })
    // 今年的只显示月-日，往年的带上年份
    const thisYear = String(new Date().getFullYear())
    const shortDate = (s) => { const t = formatTime(s); return t.startsWith(thisYear) ? t.slice(5, 10) : t.slice(0, 10) }
    const openRecentKbDoc = (kb, d) =>
      router.push(hasPerm(d.my_permission, 'read') ? `/kb/${kb.id}/docs/${d.id}` : `/kb/${kb.id}`)
    const onCommand = async (cmd, kb) => {
      if (cmd === 'detail') router.push('/kb/' + kb.id)
      else if (cmd === 'edit') Object.assign(dialog, { visible: true, kb })
      else if (cmd === 'delete' && (await confirmDeleteKb(kb))) reload()
    }

    onMounted(reload)
    return { KB_TABS, KB_TAB, loading, list, total, query, counts, dialog, load, search, switchTab, reload, openCreate, openRecentKbDoc, shortDate, onCommand, formatTime, hasPerm }
  },
}

// ---------------- 知识库详情（含文档列表） ----------------
// 文档只能在知识库内创建和浏览，没有独立的文档入口
// 导入外部文件为文档：可一次选择多个文件，逐个上传，每个文件生成一篇文档（标题为文件名）
// 与后端 import_service.SUPPORTED_EXTENSIONS / IMPORT_MAX_BYTES 保持一致
const IMPORT_ACCEPT = '.docx,.md,.markdown,.txt,.html,.htm,.pdf'
const IMPORT_MAX_BYTES = 20 * 1024 * 1024
const IMPORT_STATUS = {
  waiting: { text: '等待导入', type: 'info' },
  uploading: { text: '导入中', type: 'primary' },
  done: { text: '已导入', type: 'success' },
  failed: { text: '失败', type: 'danger' },
}

const DocImportDialog = {
  props: { modelValue: Boolean, kbId: { required: true } },
  emits: ['update:modelValue', 'imported'],
  template: `
  <el-dialog :model-value="modelValue" title="导入文档" width="560px" :close-on-click-modal="!running"
             :close-on-press-escape="!running" :show-close="!running" @update:model-value="$emit('update:modelValue', $event)"
             @closed="reset">
    <el-upload drag multiple :auto-upload="false" :show-file-list="false" :accept="IMPORT_ACCEPT" :disabled="running"
               :on-change="add">
      <div class="el-upload__text">把文件拖到这里，或<em>点击选择</em></div>
      <template #tip>
        <div class="el-upload__tip">
          支持 Word（.docx）、Markdown、纯文本、网页（.html）和 PDF，单个文件不超过 20MB；每个文件导入为一篇文档，标题为文件名。
          PDF 只导入文字，扫描件无法导入。
        </div>
      </template>
    </el-upload>
    <div v-if="items.length" class="import-list">
      <div v-for="(item, i) in items" :key="item.uid" class="import-item">
        <span class="import-name" :title="item.file.name">{{ item.file.name }}</span>
        <el-tag :type="IMPORT_STATUS[item.status].type" size="small">{{ IMPORT_STATUS[item.status].text }}</el-tag>
        <router-link v-if="item.doc" :to="'/kb/' + kbId + '/docs/' + item.doc.id" @click="$emit('update:modelValue', false)">
          查看
        </router-link>
        <el-button v-else-if="item.status === 'waiting'" link type="danger" :disabled="running" @click="items.splice(i, 1)">
          移除
        </el-button>
        <div v-if="item.error" class="import-error">{{ item.error }}</div>
      </div>
    </div>
    <template #footer>
      <el-button :disabled="running" @click="$emit('update:modelValue', false)">{{ finished ? '完成' : '取消' }}</el-button>
      <el-button type="primary" :loading="running" :disabled="!pending" @click="start">
        {{ pending ? '导入 ' + pending + ' 个文件' : '导入' }}
      </el-button>
    </template>
  </el-dialog>`,
  setup(props, { emit }) {
    const items = ref([]) // { uid, file, status, error, doc }
    const running = ref(false)
    const pending = computed(() => items.value.filter((i) => i.status === 'waiting').length)
    const finished = computed(() => items.value.some((i) => i.status === 'done' || i.status === 'failed'))

    const add = (uploadFile) => {
      const file = uploadFile.raw
      const ext = file.name.includes('.') ? '.' + file.name.split('.').pop().toLowerCase() : ''
      let error = ''
      if (ext === '.doc') error = '暂不支持 .doc 格式，请在 Word 中另存为 .docx 后导入'
      else if (!IMPORT_ACCEPT.split(',').includes(ext)) error = '不支持的文件格式'
      else if (file.size > IMPORT_MAX_BYTES) error = '文件不能超过 20MB'
      items.value.push({ uid: uploadFile.uid, file, status: error ? 'failed' : 'waiting', error, doc: null })
    }

    // 逐个上传，避免同时解析多个大文件；单个失败不影响其余文件
    const start = async () => {
      running.value = true
      let imported = 0
      for (const item of items.value) {
        if (item.status !== 'waiting') continue
        item.status = 'uploading'
        try {
          item.doc = await api.importDoc(props.kbId, item.file)
          item.status = 'done'
          imported += 1
        } catch (e) {
          item.status = 'failed'
          item.error = e.message
        }
      }
      running.value = false
      if (imported) {
        ElMessage.success(`已导入 ${imported} 篇文档`)
        emit('imported')
      }
    }
    const reset = () => { items.value = [] }
    return { IMPORT_ACCEPT, IMPORT_STATUS, items, running, pending, finished, add, start, reset }
  },
}

const KbDetailPage = {
  components: { KbFormDialog, PermTag, PendingTag, PermissionDrawer, ApplyPermissionDialog, NoAccess, DocImportDialog },
  template: `
  <div class="page">
    <el-page-header @back="$router.push('/kb')" class="kb-header">
      <template #content><span class="page-title">{{ kb?.name || '知识库详情' }}</span></template>
      <template #extra v-if="kb">
        <div class="header-actions">
          <el-button type="primary" plain @click="$router.push({ path: '/search', query: { kb: kb.id } })">在此知识库中检索</el-button>
          <el-button v-if="can('manage')" @click="openMembers('kb', kb.id, kb.name)">成员与权限</el-button>
          <el-button v-else-if="kb.pending_permission" disabled>{{ PERMISSION_TYPE_LABEL[kb.pending_permission] }}权限审批中</el-button>
          <el-button v-else @click="applying = true">申请{{ kb.my_permission ? '更高' : '' }}权限</el-button>
          <el-button v-if="can('manage')" @click="editing = true">编辑知识库</el-button>
          <el-button v-if="can('owner')" type="danger" plain @click="remove">删除知识库</el-button>
        </div>
      </template>
    </el-page-header>

    <el-card shadow="never" v-loading="loading" class="kb-info">
      <el-descriptions v-if="kb" :column="isNarrow ? 1 : 2" border size="small">
        <el-descriptions-item label="管理员">
          <div class="user-cell" v-if="kb.owner">
            <el-avatar :size="22" :src="kb.owner.avatar">{{ kb.owner.nickname.slice(0, 1) }}</el-avatar>
            <span>{{ kb.owner.nickname }}</span><span class="muted">@{{ kb.owner.username }}</span>
          </div>
          <span v-else class="muted">用户已删除</span>
        </el-descriptions-item>
        <el-descriptions-item label="我的权限">
          <perm-tag :perm="kb.my_permission" partial="未授权" />
          <pending-tag :perm="kb.pending_permission" style="margin-left: 6px" />
        </el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ formatTime(kb.created_at) }}</el-descriptions-item>
        <el-descriptions-item label="更新时间">{{ formatTime(kb.updated_at) }}</el-descriptions-item>
      </el-descriptions>
      <no-access v-else-if="!loading" target-type="kb" :target-id="kbId" />
      <p v-if="kb && !can('write')" class="muted perm-hint kb-perm-hint">
        所有文档对你可见：有读权限才能打开，有写权限才能编辑，有管理权限才能删除。可以对整个知识库申请权限，也可以在下方针对单篇文档申请。
      </p>
    </el-card>

    <el-card v-if="kb" shadow="never">
      <div class="kb-toolbar">
        <h3 class="section-title">文档 <span class="muted">{{ docTotal }}</span></h3>
        <el-input v-model="docQuery.keyword" placeholder="搜索文档标题" clearable class="kb-search"
                  @keyup.enter="searchDocs" @clear="searchDocs" />
        <el-button v-if="can('write')" @click="importing = true">导入文档</el-button>
        <el-button v-if="can('write')" type="primary" @click="$router.push(docBase + '/new')">+ 新建文档</el-button>
      </div>

      <el-empty v-if="!docLoading && !docs.length" :description="docQuery.keyword ? '没有匹配的文档' : '这个知识库还没有文档'">
        <el-button v-if="!docQuery.keyword && can('write')" type="primary" @click="$router.push(docBase + '/new')">写第一篇文档</el-button>
        <el-button v-if="!docQuery.keyword && can('write')" @click="importing = true">导入已有文档</el-button>
      </el-empty>
      <el-table v-else :data="docs" v-loading="docLoading" @row-click="openDoc" row-class-name="clickable-row">
        <el-table-column label="标题" min-width="220">
          <template #default="{ row }">
            <span class="doc-title-cell" :class="{ locked: !hasPerm(row.my_permission, 'read') }">
              <span v-if="!hasPerm(row.my_permission, 'read')" class="lock-icon" title="没有读权限">🔒</span>{{ row.title }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="作者" width="140">
          <template #default="{ row }">{{ row.author?.nickname || '-' }}</template>
        </el-table-column>
        <el-table-column label="最近编辑" width="170">
          <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
        </el-table-column>
        <el-table-column label="发布日期" width="170">
          <template #default="{ row }">{{ formatTime(row.published_at) }}</template>
        </el-table-column>
        <el-table-column label="我的权限" width="130">
          <template #default="{ row }">
            <div class="perm-cell">
              <perm-tag :perm="row.my_permission" partial="无权限" />
              <pending-tag :perm="row.pending_permission" />
            </div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="220" fixed="right">
          <template #default="{ row }">
            <span @click.stop>
              <el-button v-if="hasPerm(row.my_permission, 'read')" link type="primary"
                         @click="$router.push(docBase + '/' + row.id)">查看</el-button>
              <el-button v-if="hasPerm(row.my_permission, 'write')" link type="primary"
                         @click="$router.push(docBase + '/' + row.id + '/edit')">编辑</el-button>
              <el-button v-if="hasPerm(row.my_permission, 'manage')" link type="primary"
                         @click="openMembers('doc', row.id, row.title)">权限</el-button>
              <el-button v-if="canDeleteDoc(row)" link type="danger" @click="removeDoc(row)">删除</el-button>
              <el-button v-if="!hasPerm(row.my_permission, 'manage') && !row.pending_permission" link type="warning"
                         @click="openApply(row)">申请{{ row.my_permission ? '更高' : '' }}权限</el-button>
            </span>
          </template>
        </el-table-column>
      </el-table>

      <el-pagination v-if="docTotal > docQuery.size" class="pager" background layout="total, prev, pager, next"
        :total="docTotal" v-model:current-page="docQuery.page" :page-size="docQuery.size" @current-change="loadDocs" />
    </el-card>

    <kb-form-dialog v-model="editing" :kb="kb" @saved="(v) => (kb = v)" />
    <doc-import-dialog v-model="importing" :kb-id="kbId" @imported="loadDocs" />
    <permission-drawer v-model="members.visible" :target-type="members.targetType" :target-id="members.targetId"
                       :target-name="members.targetName" />
    <apply-permission-dialog v-if="kb" v-model="applying" target-type="kb" :target-id="kb.id" :target-name="kb.name"
                             :current="kb.my_permission" @applied="load" />
    <apply-permission-dialog v-model="docApply.visible" target-type="doc" :target-id="docApply.targetId"
                             :target-name="docApply.targetName" :current="docApply.current" @applied="loadDocs" />
  </div>`,
  setup() {
    const route = VueRouter.useRoute()
    const router = VueRouter.useRouter()
    const kbId = route.params.kbId
    const docBase = `/kb/${kbId}/docs`
    const kb = ref(null)
    const loading = ref(false)
    const editing = ref(false)
    const importing = ref(false)
    const isNarrow = window.innerWidth < 768

    const docs = ref([])
    const docTotal = ref(0)
    const docLoading = ref(false)
    const docQuery = reactive({ page: 1, size: 20, keyword: '' })

    const load = async () => {
      loading.value = true
      try {
        kb.value = await api.getKb(kbId)
      } catch {
        kb.value = null
        return
      } finally {
        loading.value = false
      }
      loadDocs()
    }
    const loadDocs = async () => {
      docLoading.value = true
      try {
        const params = { page: docQuery.page, size: docQuery.size, keyword: docQuery.keyword || undefined }
        const data = await api.listDocs(kbId, params)
        if (!data.items.length && docQuery.page > 1) {
          docQuery.page -= 1
          return loadDocs()
        }
        docs.value = data.items
        docTotal.value = data.total
      } finally {
        docLoading.value = false
      }
    }
    const searchDocs = () => { docQuery.page = 1; loadDocs() }

    const remove = async () => {
      if (await confirmDeleteKb(kb.value)) router.replace('/kb')
    }
    const removeDoc = async (doc) => {
      if (await confirmDeleteDoc(kbId, doc)) loadDocs()
    }

    // 权限：按 my_permission 显示操作按钮（后端同样会校验）
    const can = (need) => hasPerm(kb.value?.my_permission, need)
    const applying = ref(false)
    const members = reactive({ visible: false, targetType: 'kb', targetId: 0, targetName: '' })
    const openMembers = (targetType, targetId, targetName) =>
      Object.assign(members, { visible: true, targetType, targetId, targetName })
    // 针对单篇文档申请权限；没有读权限的文档点击时直接弹出申请
    const docApply = reactive({ visible: false, targetId: 0, targetName: '', current: null })
    const openApply = (doc) =>
      Object.assign(docApply, { visible: true, targetId: doc.id, targetName: doc.title, current: doc.my_permission })
    const openDoc = (doc) => {
      if (hasPerm(doc.my_permission, 'read')) router.push(`${docBase}/${doc.id}`)
      else if (doc.pending_permission) ElMessage.info('权限申请审批中，管理者同意后即可查看')
      else openApply(doc)
    }

    onMounted(load)
    return {
      kb, kbId, loading, editing, importing, isNarrow, docBase, docs, docTotal, docLoading, docQuery, applying, members, docApply,
      loadDocs, searchDocs, remove, removeDoc, can, openMembers, openApply, openDoc, hasPerm, canDeleteDoc, formatTime,
      PERMISSION_TYPE_LABEL,
    }
  },
}
