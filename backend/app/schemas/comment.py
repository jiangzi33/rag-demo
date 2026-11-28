from datetime import datetime

from pydantic import BaseModel, Field, field_validator, model_validator

from app.schemas.user import UserBriefOut

COMMENT_MAX_CHARS = 2000
QUOTE_MAX_CHARS = 500


class CommentIn(BaseModel):
    """发表评论。三种用法：
    - 对整篇文档评论：只填 content
    - 划词评论：content + quote（选中的原文）+ quote_start（在正文纯文本中的位置）
    - 回复：content + parent_id（被回复的评论，可以是顶层评论或其下的回复）
    """
    content: str = Field(min_length=1, max_length=COMMENT_MAX_CHARS)
    parent_id: int | None = Field(default=None, ge=1, description="回复的评论 id，不填表示发表顶层评论")
    quote: str | None = Field(default=None, max_length=QUOTE_MAX_CHARS, description="划词评论选中的原文")
    quote_start: int | None = Field(default=None, ge=0, description="选中原文在正文纯文本中的起始位置")

    @field_validator("content")
    @classmethod
    def _strip_content(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("评论内容不能为空")
        return v

    @field_validator("quote")
    @classmethod
    def _strip_quote(cls, v: str | None) -> str | None:
        return (v.strip() or None) if v is not None else None

    @model_validator(mode="after")
    def _check(self):
        if self.parent_id is not None and self.quote is not None:
            raise ValueError("回复不能引用原文")
        if self.quote is None:
            self.quote_start = None
        return self


class CommentOut(BaseModel):
    id: int
    doc_id: int
    user_id: int
    user: UserBriefOut | None = None  # 评论人，用户被物理删除时为 None
    root_id: int | None
    reply_to_user_id: int | None
    reply_to_user: UserBriefOut | None = None
    content: str
    quote: str | None
    quote_start: int | None
    created_at: datetime
    can_delete: bool  # 本人的评论，或对文档有管理权限


class CommentThreadOut(CommentOut):
    """顶层评论及其下的全部回复（按时间正序）。"""
    replies: list[CommentOut] = []


class CommentListOut(BaseModel):
    items: list[CommentThreadOut]  # 顶层评论按时间倒序
    total: int  # 评论总数（含回复）
