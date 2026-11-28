"""
文档评论：对整篇文档评论、划词评论（引用选中的原文）、对评论回复。

- 两级结构：顶层评论 + 其下的回复；回复某条回复时仍挂在同一个顶层评论下，用 reply_to_user_id 标明回复对象
- 有文档读权限即可查看和发表评论
- 删除：本人的评论，或对文档有管理权限；删除顶层评论时其下的回复一并删除
- 通知：顶层评论通知文档作者，回复通知被回复的人（自己评论自己不通知），与评论在同一事务中提交
"""
from sqlalchemy import Connection

from app.core.exceptions import BizError, ErrorCode
from app.mapper import comment_mapper, user_mapper
from app.models.comment import Comment
from app.models.document import Document
from app.models.notification import NotificationType
from app.models.user import User
from app.schemas.comment import CommentIn, CommentListOut, CommentOut, CommentThreadOut
from app.schemas.user import UserBriefOut
from app.services import access_service as access
from app.services import notification_service
from app.services.access_service import Level

SNIPPET_CHARS = 60  # 通知中展示的评论 / 原文片段长度


def _snippet(s: str, limit: int = SNIPPET_CHARS) -> str:
    s = " ".join(s.split())
    return s if len(s) <= limit else s[:limit] + "…"


def _not_found() -> BizError:
    return BizError("评论不存在", ErrorCode.NOT_FOUND, 404)


def _to_outs(conn: Connection, user: User, level: Level, comments: list[Comment]) -> list[CommentOut]:
    user_ids = {c.user_id for c in comments} | {c.reply_to_user_id for c in comments if c.reply_to_user_id}
    users = {u.id: UserBriefOut.model_validate(u) for u in user_mapper.select_by_ids(conn, list(user_ids))}
    can_manage = level >= Level.MANAGE
    return [
        CommentOut(
            id=c.id, doc_id=c.doc_id, user_id=c.user_id, user=users.get(c.user_id), root_id=c.root_id,
            reply_to_user_id=c.reply_to_user_id, reply_to_user=users.get(c.reply_to_user_id) if c.reply_to_user_id else None,
            content=c.content, quote=c.quote, quote_start=c.quote_start, created_at=c.created_at,
            can_delete=can_manage or c.user_id == user.id,
        )
        for c in comments
    ]


def list_by_doc(conn: Connection, user: User, kb_id: int, doc_id: int) -> CommentListOut:
    doc, level = access.require_doc(conn, user, kb_id, doc_id, Level.READ)
    outs = _to_outs(conn, user, level, comment_mapper.select_by_doc(conn, doc.id))
    threads: dict[int, CommentThreadOut] = {}
    for c in outs:
        if c.root_id is None:
            threads[c.id] = CommentThreadOut(**c.model_dump(), replies=[])
        elif c.root_id in threads:  # 正序遍历，顶层评论一定先于其回复出现
            threads[c.root_id].replies.append(c)
    return CommentListOut(items=list(reversed(threads.values())), total=len(outs))


def _notify(conn: Connection, user: User, doc: Document, data: CommentIn, parent: Comment | None, comment_id: int) -> None:
    """通知带上新评论的 id，点击后跳转到文档并定位到这条评论 / 回复。"""
    text = _snippet(data.content)
    if parent is not None:
        content = f"回复了你在文档「{doc.title}」中的评论：{text}"
        notification_service.notify(conn, parent.user_id, user, NotificationType.COMMENT_REPLIED, content, "doc", doc.id, doc.kb_id, comment_id)
        return
    if data.quote:
        content = f"评论了你的文档「{doc.title}」中的“{_snippet(data.quote, 30)}”：{text}"
    else:
        content = f"评论了你的文档「{doc.title}」：{text}"
    notification_service.notify(conn, doc.author_id, user, NotificationType.DOC_COMMENTED, content, "doc", doc.id, doc.kb_id, comment_id)


def create(conn: Connection, user: User, kb_id: int, doc_id: int, data: CommentIn) -> CommentOut:
    doc, level = access.require_doc(conn, user, kb_id, doc_id, Level.READ)
    parent = None
    root_id = reply_to_user_id = None
    if data.parent_id is not None:
        parent = comment_mapper.select_by_id(conn, data.parent_id)
        if not parent or parent.doc_id != doc.id:
            raise _not_found()
        root_id = parent.root_id or parent.id
        reply_to_user_id = parent.user_id
    comment_id = comment_mapper.insert(
        conn, doc_id=doc.id, kb_id=doc.kb_id, user_id=user.id, root_id=root_id, reply_to_user_id=reply_to_user_id,
        content=data.content, quote=data.quote, quote_start=data.quote_start,
    )
    _notify(conn, user, doc, data, parent, comment_id)
    conn.commit()
    return _to_outs(conn, user, level, [comment_mapper.select_by_id(conn, comment_id)])[0]


def delete(conn: Connection, user: User, kb_id: int, doc_id: int, comment_id: int) -> int:
    """返回删除的条数（删除顶层评论时包含其下的回复）。"""
    doc, level = access.require_doc(conn, user, kb_id, doc_id, Level.READ)
    comment = comment_mapper.select_by_id(conn, comment_id)
    if not comment or comment.doc_id != doc.id:
        raise _not_found()
    if comment.user_id != user.id and level < Level.MANAGE:
        raise BizError("只能删除自己的评论", ErrorCode.FORBIDDEN, 403)
    if comment.root_id is None:
        count = comment_mapper.delete_thread(conn, comment.id)
    else:
        count = comment_mapper.delete_by_id(conn, comment.id)
    conn.commit()
    return count
