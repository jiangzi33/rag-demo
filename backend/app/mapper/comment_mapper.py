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


def count_docs_by_user(conn: Connection, user_id: int) -> int:
    """用户评论过的文档数（“最近评论”分页用）。"""
    sql = "SELECT COUNT(DISTINCT doc_id) FROM comments WHERE user_id = :user_id"
    return conn.execute(text(sql), {"user_id": user_id}).scalar_one()


def select_recent_docs_by_user(conn: Connection, user_id: int, offset: int, limit: int) -> list[dict]:
    """用户评论过的文档，按最近一条评论倒序（id 自增，与评论时间顺序一致）。
    每篇文档返回：评论数、最早一条的时间，以及最近一条评论的 id / 内容 / 时间。"""
    sql = """
        SELECT c.doc_id, c.kb_id, c.id AS comment_id, c.content, c.created_at AS last_at,
               t.cnt AS count, f.created_at AS first_at
        FROM (
            SELECT doc_id, MAX(id) AS max_id, MIN(id) AS min_id, COUNT(*) AS cnt
            FROM comments WHERE user_id = :user_id GROUP BY doc_id
        ) t
        JOIN comments c ON c.id = t.max_id
        JOIN comments f ON f.id = t.min_id
        ORDER BY t.max_id DESC LIMIT :limit OFFSET :offset
    """
    rows = conn.execute(text(sql), {"user_id": user_id, "limit": limit, "offset": offset}).mappings().all()
    return [dict(row) for row in rows]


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
