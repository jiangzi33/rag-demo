"""
DocumentActivityMapper —— document_views（浏览）/ document_edits（编辑）两张表的全部 SQL。

两张表结构相同，只是列名不同，按 ActivityType 选择表和列（相当于两个 mapper 共用一份 XML）。
列名统一映射为 count / first_at / last_at，对应 DocumentActivity。
"""
from sqlalchemy import Connection, text

from app.db.session import is_sqlite
from app.models.document_activity import ActivityType, DocumentActivity

# 表名, 次数列, 首次时间列, 最近时间列
_TABLES = {
    ActivityType.VIEW: ("document_views", "view_count", "first_viewed_at", "last_viewed_at"),
    ActivityType.EDIT: ("document_edits", "edit_count", "first_edited_at", "last_edited_at"),
}


def _table(type: ActivityType) -> tuple[str, str, str, str]:
    if type not in _TABLES:
        raise ValueError(f"{type} 没有对应的记录表")
    return _TABLES[type]


# ==================== 查询 select ====================

def count_by_user(conn: Connection, type: ActivityType, user_id: int) -> int:
    table, *_ = _table(type)
    return conn.execute(text(f"SELECT COUNT(*) FROM {table} WHERE user_id = :user_id"), {"user_id": user_id}).scalar_one()


def select_page_by_user(conn: Connection, type: ActivityType, user_id: int, offset: int, limit: int) -> list[DocumentActivity]:
    """按最近时间倒序；时间相同（同一秒内）时后插入的在前。"""
    table, count, first, last = _table(type)
    sql = f"""
        SELECT id, user_id, doc_id, kb_id, {count} AS count, {first} AS first_at, {last} AS last_at
        FROM {table} WHERE user_id = :user_id
        ORDER BY {last} DESC, id DESC LIMIT :limit OFFSET :offset
    """
    rows = conn.execute(text(sql), {"user_id": user_id, "limit": limit, "offset": offset}).mappings().all()
    return [DocumentActivity(**row) for row in rows]


# ==================== 新增 / 修改 upsert ====================

def upsert(conn: Connection, type: ActivityType, user_id: int, doc_id: int, kb_id: int) -> None:
    """首次插入一条；再次发生时累加次数并刷新最近时间（依赖 (user_id, doc_id) 唯一键，并发安全）。"""
    table, count, _, last = _table(type)
    if is_sqlite:
        on_conflict = f"ON CONFLICT (user_id, doc_id) DO UPDATE SET {count} = {count} + 1, {last} = CURRENT_TIMESTAMP"
    else:
        on_conflict = f"ON DUPLICATE KEY UPDATE {count} = {count} + 1, {last} = CURRENT_TIMESTAMP"
    sql = f"INSERT INTO {table} (user_id, doc_id, kb_id) VALUES (:user_id, :doc_id, :kb_id) {on_conflict}"
    conn.execute(text(sql), {"user_id": user_id, "doc_id": doc_id, "kb_id": kb_id})


# ==================== 删除 delete ====================

def delete_by_user_and_doc(conn: Connection, type: ActivityType, user_id: int, doc_id: int) -> int:
    table, *_ = _table(type)
    sql = f"DELETE FROM {table} WHERE user_id = :user_id AND doc_id = :doc_id"
    return conn.execute(text(sql), {"user_id": user_id, "doc_id": doc_id}).rowcount


def delete_by_user(conn: Connection, type: ActivityType, user_id: int) -> int:
    table, *_ = _table(type)
    return conn.execute(text(f"DELETE FROM {table} WHERE user_id = :user_id"), {"user_id": user_id}).rowcount


def delete_by_doc_id(conn: Connection, doc_id: int) -> None:
    """删除文档时清理全部浏览 / 编辑记录。"""
    for table, *_ in _TABLES.values():
        conn.execute(text(f"DELETE FROM {table} WHERE doc_id = :doc_id"), {"doc_id": doc_id})


def delete_by_kb_id(conn: Connection, kb_id: int) -> None:
    for table, *_ in _TABLES.values():
        conn.execute(text(f"DELETE FROM {table} WHERE kb_id = :kb_id"), {"kb_id": kb_id})
