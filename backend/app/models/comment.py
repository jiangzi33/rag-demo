from dataclasses import dataclass
from datetime import datetime


@dataclass
class Comment:
    """文档评论实体，对应 comments 表的一行。

    两级结构：root_id 为空的是顶层评论（对整篇文档，或带 quote 的划词评论）；
    回复一律挂在顶层评论下（root_id），回复某条回复时用 reply_to_user_id 记录回复对象。
    """

    id: int
    doc_id: int
    kb_id: int
    user_id: int  # 评论人
    root_id: int | None  # 所属顶层评论，None 表示本身是顶层评论
    reply_to_user_id: int | None  # 回复的用户
    content: str
    quote: str | None  # 划词评论选中的原文
    quote_start: int | None  # 选中原文在正文纯文本中的起始位置
    created_at: datetime

    def __post_init__(self):
        if isinstance(self.created_at, str):
            self.created_at = datetime.fromisoformat(self.created_at)
