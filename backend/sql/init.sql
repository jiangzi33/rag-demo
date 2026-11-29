-- 知识库管理系统建表脚本 (MySQL 8.x)
CREATE DATABASE IF NOT EXISTS knowledge_base
    DEFAULT CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci;

USE knowledge_base;

CREATE TABLE IF NOT EXISTS users
(
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    username   VARCHAR(32)     NOT NULL COMMENT '用户名（登录名，唯一）',
    password   VARCHAR(128)    NOT NULL COMMENT '密码（bcrypt 哈希，不存明文）',
    email      VARCHAR(128)    NOT NULL COMMENT '邮箱（唯一）',
    nickname   VARCHAR(32)     NOT NULL COMMENT '昵称',
    avatar     VARCHAR(255)    NULL     DEFAULT NULL COMMENT '头像URL',
    created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '注册时间',
    is_vip     TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否VIP：0-否 1-是',
    status     TINYINT         NOT NULL DEFAULT 1 COMMENT '用户状态：0-禁用 1-正常 2-已注销',
    PRIMARY KEY (id),
    UNIQUE KEY uk_username (username),
    UNIQUE KEY uk_email (email),
    KEY idx_created_at (created_at)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='用户表';

CREATE TABLE IF NOT EXISTS knowledge_bases
(
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    name       VARCHAR(64)     NOT NULL COMMENT '知识库名称（同一管理员下唯一）',
    owner_id   BIGINT UNSIGNED NOT NULL COMMENT '知识库管理员，关联 users.id',
    created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
    updated_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '更新时间（由 UPDATE 语句显式维护）',
    PRIMARY KEY (id),
    UNIQUE KEY uk_owner_name (owner_id, name),
    KEY idx_updated_at (updated_at)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='知识库表';

CREATE TABLE IF NOT EXISTS documents
(
    id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    kb_id        BIGINT UNSIGNED NOT NULL COMMENT '所在知识库，关联 knowledge_bases.id',
    title        VARCHAR(128)    NOT NULL COMMENT '文档标题',
    content      MEDIUMTEXT      NOT NULL COMMENT '文档正文（最大 16MB）',
    author_id    BIGINT UNSIGNED NOT NULL COMMENT '文档作者（创建者），关联 users.id',
    published_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发布日期',
    updated_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '最近编辑日期（由 UPDATE 语句显式维护）',
    PRIMARY KEY (id),
    KEY idx_kb_updated (kb_id, updated_at),
    KEY idx_author_id (author_id)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='文档表';

CREATE TABLE IF NOT EXISTS permissions
(
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    permission_type VARCHAR(16)     NOT NULL COMMENT '权限类型：read-读 write-写 manage-管理',
    user_id         BIGINT UNSIGNED NOT NULL COMMENT '被授权用户，关联 users.id',
    target_type     VARCHAR(16)     NOT NULL COMMENT '授权对象类型：kb-知识库 doc-文档',
    target_id       BIGINT UNSIGNED NOT NULL COMMENT '授权对象ID，关联 knowledge_bases.id 或 documents.id',
    status          VARCHAR(16)     NOT NULL DEFAULT 'pending' COMMENT '授权状态：pending-待处理 accept-已接受 reject-已拒绝',
    initiator_id    BIGINT UNSIGNED NOT NULL COMMENT '发起人：等于 user_id 为用户申请，否则为管理者邀请',
    created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发起时间（邀请 / 申请时间）',
    granted_at      DATETIME        NULL     DEFAULT NULL COMMENT '授权时间（状态变为 accept 时写入）',
    PRIMARY KEY (id),
    -- 每种状态最多一条：已生效权限与追加申请的更高权限（pending）可以并存
    UNIQUE KEY uk_user_target_status (user_id, target_type, target_id, status),
    KEY idx_target (target_type, target_id, status),
    CONSTRAINT chk_permission_type CHECK (permission_type IN ('read', 'write', 'manage')),
    CONSTRAINT chk_target_type CHECK (target_type IN ('kb', 'doc')),
    CONSTRAINT chk_status CHECK (status IN ('pending', 'accept', 'reject'))
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='权限表（知识库 / 文档授权）';

CREATE TABLE IF NOT EXISTS notifications
(
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    user_id     BIGINT UNSIGNED NOT NULL COMMENT '接收人，关联 users.id',
    actor_id    BIGINT UNSIGNED NOT NULL COMMENT '操作人，关联 users.id',
    type        VARCHAR(32)     NOT NULL COMMENT '类型：perm_invited / perm_approved / perm_rejected / perm_changed / perm_revoked / perm_withdrawn / kb_transferred / link_joined / doc_commented / comment_replied',
    content     VARCHAR(512)    NOT NULL COMMENT '通知内容（发生时生成，不含操作人）',
    target_type VARCHAR(16)     NULL     DEFAULT NULL COMMENT '相关对象类型：kb / doc',
    target_id   BIGINT UNSIGNED NULL     DEFAULT NULL COMMENT '相关对象ID',
    kb_id       BIGINT UNSIGNED NULL     DEFAULT NULL COMMENT '对象所在知识库，前端拼跳转链接用',
    comment_id  BIGINT UNSIGNED NULL     DEFAULT NULL COMMENT '评论类通知对应的评论ID，前端定位到评论位置用',
    is_read     TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否已读',
    created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '通知时间',
    PRIMARY KEY (id),
    KEY idx_user_read (user_id, is_read)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='站内通知表';

CREATE TABLE IF NOT EXISTS invite_links
(
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    token           VARCHAR(64)     NOT NULL COMMENT '链接令牌，前端拼成 /#/invite/{token}',
    target_type     VARCHAR(16)     NOT NULL COMMENT '授权对象类型：kb-知识库 doc-文档',
    target_id       BIGINT UNSIGNED NOT NULL COMMENT '授权对象ID，关联 knowledge_bases.id 或 documents.id',
    permission_type VARCHAR(16)     NOT NULL COMMENT '打开链接获得的权限：read-读 write-写 manage-管理',
    creator_id      BIGINT UNSIGNED NOT NULL COMMENT '生成人，关联 users.id；失去管理权限后链接失效',
    expires_at      DATETIME        NULL     DEFAULT NULL COMMENT '过期时间，NULL 表示永久有效',
    max_uses        INT UNSIGNED    NULL     DEFAULT NULL COMMENT '可使用次数，NULL 表示不限',
    use_count       INT UNSIGNED    NOT NULL DEFAULT 0 COMMENT '已使用次数（新获得 / 提升权限时计数）',
    created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '生成时间',
    PRIMARY KEY (id),
    UNIQUE KEY uk_token (token),
    KEY idx_target (target_type, target_id),
    CONSTRAINT chk_link_target_type CHECK (target_type IN ('kb', 'doc')),
    CONSTRAINT chk_link_permission_type CHECK (permission_type IN ('read', 'write', 'manage'))
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='邀请链接表';

CREATE TABLE IF NOT EXISTS document_chunks
(
    id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    doc_id       BIGINT UNSIGNED NOT NULL COMMENT '所属文档，关联 documents.id',
    kb_id        BIGINT UNSIGNED NOT NULL COMMENT '所属知识库（冗余，检索时按知识库过滤），关联 knowledge_bases.id',
    chunk_index  INT UNSIGNED    NOT NULL COMMENT '在文档内的序号，从 0 开始',
    heading_path TEXT            NOT NULL COMMENT '所在章节的标题路径（JSON 数组）',
    content      TEXT            NOT NULL COMMENT '块正文',
    created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '切分时间',
    PRIMARY KEY (id),
    UNIQUE KEY uk_doc_index (doc_id, chunk_index),
    KEY idx_kb_id (kb_id)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='文档切分块表（RAG 检索用，文档新建 / 编辑时重新生成）';

CREATE TABLE IF NOT EXISTS document_summaries
(
    id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    doc_id       BIGINT UNSIGNED NOT NULL COMMENT '所属文档，关联 documents.id',
    kb_id        BIGINT UNSIGNED NOT NULL COMMENT '所属知识库（冗余，删除知识库时级联删除），关联 knowledge_bases.id',
    focus        VARCHAR(200)    NOT NULL DEFAULT '' COMMENT '关注点，空字符串为全文摘要',
    fingerprint  CHAR(64)        NOT NULL COMMENT '生成时文档标题、正文和切分块 id 的 SHA-256，不一致说明文档已变化，摘要失效',
    mode         VARCHAR(16)     NOT NULL COMMENT '摘要方式：full / map_reduce / focus',
    stale        TINYINT         NOT NULL DEFAULT 0 COMMENT '是否基于临时切分（切分块未重建）',
    truncated    TINYINT         NOT NULL DEFAULT 0 COMMENT '文档过长，是否只总结了前面的部分',
    sources      MEDIUMTEXT      NOT NULL COMMENT '出处片段（JSON 数组，序号即摘要中的 [n]，不含正文）',
    summary      TEXT            NOT NULL COMMENT '摘要正文（Markdown）',
    model        VARCHAR(64)     NOT NULL COMMENT '生成摘要的模型',
    created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '生成时间',
    PRIMARY KEY (id),
    UNIQUE KEY uk_doc_focus (doc_id, focus),
    KEY idx_kb_id (kb_id)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='文档摘要表（大模型生成结果的缓存，文档变化后重新生成）';

CREATE TABLE IF NOT EXISTS comments
(
    id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    doc_id           BIGINT UNSIGNED NOT NULL COMMENT '所属文档，关联 documents.id',
    kb_id            BIGINT UNSIGNED NOT NULL COMMENT '所属知识库（冗余，删除知识库时级联删除），关联 knowledge_bases.id',
    user_id          BIGINT UNSIGNED NOT NULL COMMENT '评论人，关联 users.id',
    root_id          BIGINT UNSIGNED NULL     DEFAULT NULL COMMENT '所属的顶层评论，NULL 表示本身是顶层评论（对文档或划词的评论）',
    reply_to_user_id BIGINT UNSIGNED NULL     DEFAULT NULL COMMENT '回复的是谁（回复某条回复时展示“回复 @某人”），关联 users.id',
    content          TEXT            NOT NULL COMMENT '评论内容（纯文本）',
    quote            VARCHAR(500)    NULL     DEFAULT NULL COMMENT '划词评论选中的原文，NULL 表示对整篇文档的评论',
    quote_start      INT UNSIGNED    NULL     DEFAULT NULL COMMENT '选中原文在正文纯文本中的起始位置，前端定位高亮用',
    created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '评论时间',
    PRIMARY KEY (id),
    KEY idx_doc_root (doc_id, root_id),
    KEY idx_kb_id (kb_id),
    KEY idx_user_id (user_id)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='文档评论表（顶层评论 + 楼中楼回复，支持划词评论）';

CREATE TABLE IF NOT EXISTS document_views
(
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    user_id         BIGINT UNSIGNED NOT NULL COMMENT '浏览人，关联 users.id',
    doc_id          BIGINT UNSIGNED NOT NULL COMMENT '浏览的文档，关联 documents.id',
    kb_id           BIGINT UNSIGNED NOT NULL COMMENT '文档所在知识库（冗余，删除知识库时级联删除），关联 knowledge_bases.id',
    view_count      INT UNSIGNED    NOT NULL DEFAULT 1 COMMENT '累计浏览次数',
    first_viewed_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '首次浏览时间',
    last_viewed_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '最近一次浏览时间（列表按它倒序）',
    PRIMARY KEY (id),
    UNIQUE KEY uk_user_doc (user_id, doc_id),
    KEY idx_user_last (user_id, last_viewed_at),
    KEY idx_doc_id (doc_id),
    KEY idx_kb_id (kb_id)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='文档浏览记录表（每人每篇文档一条，重复浏览累加次数并刷新时间）';

CREATE TABLE IF NOT EXISTS document_edits
(
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    user_id         BIGINT UNSIGNED NOT NULL COMMENT '编辑人，关联 users.id',
    doc_id          BIGINT UNSIGNED NOT NULL COMMENT '编辑的文档，关联 documents.id',
    kb_id           BIGINT UNSIGNED NOT NULL COMMENT '文档所在知识库（冗余，删除知识库时级联删除），关联 knowledge_bases.id',
    edit_count      INT UNSIGNED    NOT NULL DEFAULT 1 COMMENT '累计编辑次数（新建 / 导入算一次，之后每次保存且内容有变化算一次）',
    first_edited_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '首次编辑时间',
    last_edited_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '最近一次编辑时间（列表按它倒序）',
    PRIMARY KEY (id),
    UNIQUE KEY uk_user_doc (user_id, doc_id),
    KEY idx_user_last (user_id, last_edited_at),
    KEY idx_doc_id (doc_id),
    KEY idx_kb_id (kb_id)
) ENGINE = InnoDB
  DEFAULT CHARSET = utf8mb4
  COLLATE = utf8mb4_unicode_ci COMMENT ='文档编辑记录表（每人每篇文档一条，重复编辑累加次数并刷新时间）';
