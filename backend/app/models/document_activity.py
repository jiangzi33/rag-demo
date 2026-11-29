from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum


class ActivityType(StrEnum):
    VIEW = "view"  # 浏览：在阅读页打开文档（document_views）
    EDIT = "edit"  # 编辑：新建 / 导入 / 保存且内容有变化（document_edits）
    COMMENT = "comment"  # 评论：发表评论或回复，直接从 comments 表统计


@dataclass
class DocumentActivity:
    """用户对一篇文档的浏览 / 编辑记录（document_views / document_edits 的一行）：
    每人每篇文档一条，重复操作累加次数并刷新最近时间。"""

    id: int
    user_id: int
    doc_id: int
    kb_id: int  # 文档所在知识库（冗余，删除知识库时级联删除）
    count: int
    first_at: datetime
    last_at: datetime

    def __post_init__(self):
        # SQLite 中时间以字符串返回
        if isinstance(self.first_at, str):
            self.first_at = datetime.fromisoformat(self.first_at)
        if isinstance(self.last_at, str):
            self.last_at = datetime.fromisoformat(self.last_at)
