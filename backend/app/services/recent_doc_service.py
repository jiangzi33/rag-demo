"""
最近文档：当前用户最近浏览 / 编辑 / 评论过的文档，每篇文档一条，按最近一次的时间倒序分页。

- 浏览：阅读页打开文档时记录（document_views），编辑页加载正文不算
- 编辑：新建（含导入）以及保存且内容有变化时记录（document_edits），从该功能上线开始记录
- 评论：直接从 comments 表统计（发表评论或回复），历史评论都能查到，删除评论后随之变化

my_permission 为当前的有效权限（操作之后可能被撤销）。
删除文档 / 知识库时由 document_service / knowledge_base_service 一并删除浏览、编辑记录。
"""
from datetime import datetime

from sqlalchemy import Connection

from app.core.exceptions import BizError, ErrorCode
from app.mapper import comment_mapper, document_mapper, user_mapper
from app.mapper import document_activity_mapper as activity_mapper
from app.mapper import knowledge_base_mapper as kb_mapper
from app.models.document import Document
from app.models.document_activity import ActivityType
from app.models.user import User
from app.schemas.recent_doc import RecentDocOut
from app.schemas.user import Page, UserBriefOut
from app.services import access_service as access

COMMENT_SNIPPET_CHARS = 80


def record_view(conn: Connection, user: User, doc: Document) -> None:
    """记录一次浏览并提交（调用方已校验读权限）。"""
    activity_mapper.upsert(conn, ActivityType.VIEW, user.id, doc.id, doc.kb_id)
    conn.commit()


def record_edit(conn: Connection, user: User, doc: Document) -> None:
    """记录一次编辑，不提交：由调用方与文档的修改在同一事务中提交。"""
    activity_mapper.upsert(conn, ActivityType.EDIT, user.id, doc.id, doc.kb_id)


def _snippet(s: str) -> str:
    s = " ".join(s.split())
    return s if len(s) <= COMMENT_SNIPPET_CHARS else s[:COMMENT_SNIPPET_CHARS] + "…"


def _time(v: datetime | str) -> datetime:
    return datetime.fromisoformat(v) if isinstance(v, str) else v  # SQLite 中时间以字符串返回


def _to_out(conn: Connection, user: User, type: ActivityType, rows: list[dict]) -> list[RecentDocOut]:
    """rows：每项含 doc_id / kb_id / count / first_at / last_at，评论另含 comment_id / content。"""
    docs = {d["id"]: d for d in document_mapper.select_brief_by_ids(conn, [r["doc_id"] for r in rows])}
    kb_names = {kb.id: kb.name for kb in kb_mapper.select_by_ids(conn, list({r["kb_id"] for r in rows}))}
    authors = {
        u.id: UserBriefOut.model_validate(u)
        for u in user_mapper.select_by_ids(conn, list({d["author_id"] for d in docs.values()}))
    }
    levels = access.levels_for_docs(conn, user, list(docs.values()))
    out = []
    for r in rows:
        doc = docs.get(r["doc_id"])
        out.append(RecentDocOut(
            type=type,
            doc_id=r["doc_id"],
            kb_id=r["kb_id"],
            title=doc["title"] if doc else None,
            kb_name=kb_names.get(r["kb_id"]),
            author=authors.get(doc["author_id"]) if doc else None,
            my_permission=levels[r["doc_id"]].label if doc else None,
            count=r["count"],
            first_at=_time(r["first_at"]),
            last_at=_time(r["last_at"]),
            comment_id=r.get("comment_id"),
            comment_content=_snippet(r["content"]) if r.get("content") is not None else None,
        ))
    return out


def list_mine(conn: Connection, user: User, type: ActivityType, page: int, size: int) -> Page[RecentDocOut]:
    offset = (page - 1) * size
    if type == ActivityType.COMMENT:
        total = comment_mapper.count_docs_by_user(conn, user.id)
        rows = comment_mapper.select_recent_docs_by_user(conn, user.id, offset, size) if total else []
    else:
        total = activity_mapper.count_by_user(conn, type, user.id)
        items = activity_mapper.select_page_by_user(conn, type, user.id, offset, size) if total else []
        rows = [vars(a) for a in items]
    return Page(items=_to_out(conn, user, type, rows), total=total, page=page, size=size)


def _removable(type: ActivityType) -> None:
    if type == ActivityType.COMMENT:
        raise BizError("评论记录来自文档中的评论，请到文档中删除评论", ErrorCode.FORBIDDEN, 403)


def remove(conn: Connection, user: User, type: ActivityType, doc_id: int) -> None:
    _removable(type)
    if not activity_mapper.delete_by_user_and_doc(conn, type, user.id, doc_id):
        raise BizError("记录不存在", ErrorCode.NOT_FOUND, 404)
    conn.commit()


def clear(conn: Connection, user: User, type: ActivityType) -> int:
    _removable(type)
    count = activity_mapper.delete_by_user(conn, type, user.id)
    conn.commit()
    return count
