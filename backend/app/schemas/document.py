from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.html_sanitizer import clean_html
from app.schemas.user import UserBriefOut

# 正文为富文本 HTML，图片以 URL 引用（不内嵌 base64），按字符数限制，远小于 MEDIUMTEXT 的 16MB 上限
CONTENT_MAX_LENGTH = 2_000_000


def _strip_title(v: str) -> str:
    v = v.strip()
    if not v:
        raise ValueError("文档标题不能为空")
    return v


# ---------- 请求体 ----------

class DocumentIn(BaseModel):
    """创建和编辑共用：标题 + 正文（富文本 HTML）"""
    title: str = Field(min_length=1, max_length=128)
    content: str = Field(default="", max_length=CONTENT_MAX_LENGTH)

    _title = field_validator("title")(_strip_title)

    @field_validator("content")
    @classmethod
    def _clean_content(cls, v: str) -> str:
        return clean_html(v)


# ---------- 响应体 ----------

class DocumentBriefOut(BaseModel):
    """列表项，不含正文"""
    id: int
    kb_id: int
    title: str
    author_id: int
    author: UserBriefOut | None = None  # 作者被物理删除时为 None
    my_permission: str | None = None  # 当前用户对文档的有效权限：owner / manage / write / read
    pending_permission: str | None = None  # 当前用户对该文档待审批的申请：read / write / manage，审批期间 my_permission 不变
    published_at: datetime
    updated_at: datetime


class SummaryIn(BaseModel):
    """文档摘要；关注点折叠空白后作为缓存的键（summary_service.normalize_focus）"""
    focus: str | None = Field(None, max_length=200, description="只总结与之相关的内容，如“部署步骤”；不填总结全文")
    refresh: bool = Field(False, description="忽略已保存的摘要，重新生成并覆盖")


class ExpandIn(BaseModel):
    """编辑中的文档扩写选中片段：正文为编辑器当前（可能未保存）的 HTML，只用作上下文，不保存、不过滤"""
    doc_id: int | None = Field(None, description="编辑已有文档时填写（需要文档写权限）；新建文档不填（需要知识库写权限）")
    title: str = Field("", max_length=128)
    content: str = Field("", max_length=CONTENT_MAX_LENGTH)
    selection: str = Field(min_length=1, max_length=4000, description="选中的片段（纯文本）")
    instruction: str | None = Field(None, max_length=200, description="扩写要求（可选），如“补充一个具体例子”")

    @field_validator("selection")
    @classmethod
    def _strip_selection(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("请先选中要扩写的内容")
        return v


class ChunkOut(BaseModel):
    """文档切分块：从检索结果跳转到文档时，用于在正文中定位并高亮"""
    model_config = ConfigDict(from_attributes=True)

    id: int
    doc_id: int
    chunk_index: int
    heading_path: list[str]  # 所在章节的标题路径，从高层级到低层级
    content: str


class ImageOut(BaseModel):
    url: str


class DocumentOut(DocumentBriefOut):
    """详情，含正文"""
    content: str
