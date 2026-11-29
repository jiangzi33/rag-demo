from datetime import datetime

from pydantic import BaseModel

from app.models.document_activity import ActivityType
from app.schemas.user import UserBriefOut


class RecentDocOut(BaseModel):
    """最近浏览 / 编辑 / 评论的文档列表项（每篇文档一条）"""
    type: ActivityType
    doc_id: int
    kb_id: int
    title: str | None  # 文档已不存在时为 None（正常情况下删除文档会一并删除记录）
    kb_name: str | None
    author: UserBriefOut | None = None
    my_permission: str | None = None  # 当前（而非操作时）的有效权限，失去读权限后前端不再提供打开入口
    count: int  # 浏览次数 / 编辑次数 / 评论条数
    first_at: datetime  # 首次浏览 / 编辑 / 评论时间
    last_at: datetime  # 最近一次的时间，列表按它倒序
    comment_id: int | None = None  # 仅评论：最近一条评论，前端据此定位
    comment_content: str | None = None  # 仅评论：最近一条评论的内容摘要
