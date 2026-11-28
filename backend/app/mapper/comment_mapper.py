"""
CommentMapper —— comments 表的全部 SQL，写法与其他 mapper 一致。
"""
from sqlalchemy import Connection, text

from app.models.comment import Comment

BASE_COLUMN_LIST = "id, doc_id, kb_id, user_id, root_id, reply_to_user_id, content, quote, quote_start, created_at"


# ==================== 查询 select ====================

def select_by_id(conn: Connection, id: int) -> Comment | None:
    row = conn.execute(text(f"SELECT {BASE_COLUMN_LIST} FROM comments WHERE id = :id"), {"id": id}).mappings().first()
    return Comment(**row) if row else None


def select_by_doc(conn: Connection, doc_id: int) -> list[Comment]:
    """文档的全部评论（顶层与回复），按时间正序（id 自增，与发生顺序一致），由 service 组装成评论串。"""
    sql = f"SELECT {BASE_COLUMN_LIST} FROM comments WHERE doc_id = :doc_id ORDER BY id"
    return [Comment(**row) for row in conn.execute(text(sql), {"doc_id": doc_id}).mappings().all()]


def count_by_doc(conn: Connection, doc_id: int) -> int:
    return conn.execute(text("SELECT COUNT(*) FROM comments WHERE doc_id = :doc_id"), {"doc_id": doc_id}).scalar_one()


# ==================== 新增 insert ====================

def insert(
    conn: Connection, *, doc_id: int, kb_id: int, user_id: int, root_id: int | None, reply_to_user_id: int | None,
    content: str, quote: str | None, quote_start: int | None,
) -> int:
    sql = """
        INSERT INTO comments (doc_id, kb_id, user_id, root_id, reply_to_user_id, content, quote, quote_start)
        VALUES (:doc_id, :kb_id, :user_id, :root_id, :reply_to_user_id, :content, :quote, :quote_start)
    """
    params = {
        "doc_id": doc_id, "kb_id": kb_id, "user_id": user_id, "root_id": root_id,
        "reply_to_user_id": reply_to_user_id, "content": content, "quote": quote, "quote_start": quote_start,
    }
    return conn.execute(text(sql), params).lastrowid


# ==================== 删除 delete ====================

def delete_thread(conn: Connection, root_id: int) -> int:
    """删除顶层评论及其下全部回复。"""
    sql = "DELETE FROM comments WHERE id = :id OR root_id = :id"
    return conn.execute(text(sql), {"id": root_id}).rowcount


def delete_by_id(conn: Connection, id: int) -> int:
    return conn.execute(text("DELETE FROM comments WHERE id = :id"), {"id": id}).rowcount


def delete_by_doc_id(conn: Connection, doc_id: int) -> int:
    return conn.execute(text("DELETE FROM comments WHERE doc_id = :doc_id"), {"doc_id": doc_id}).rowcount


def delete_by_kb_id(conn: Connection, kb_id: int) -> int:
    return conn.execute(text("DELETE FROM comments WHERE kb_id = :kb_id"), {"kb_id": kb_id}).rowcount
