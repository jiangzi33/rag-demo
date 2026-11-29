import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db.session import engine
from app.main import app


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
        with engine.connect() as conn:
            for table in ("document_views", "document_edits", "comments", "notifications", "permissions", "documents",
                          "knowledge_bases"):
                conn.execute(text(f"DELETE FROM {table}"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%@recent.com'"))
            conn.commit()


def login(client, username):
    r = client.post("/api/auth/register", json={"username": username, "email": f"{username}@recent.com", "password": "abc12345"})
    data = r.json()["data"]
    return {"Authorization": f"Bearer {data['access_token']}"}, data["user"]["id"]


def set_last(table, column, user_id, doc_id, ts):
    """同一秒内的时间相同，测试排序时直接指定时间。"""
    with engine.connect() as conn:
        conn.execute(text(f"UPDATE {table} SET {column} = :ts WHERE user_id = :u AND doc_id = :d"),
                     {"ts": ts, "u": user_id, "d": doc_id})
        conn.commit()


def recent(client, h, type, **params):
    r = client.get("/api/recent-docs", headers=h, params={"type": type, **params})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def setup_kb(client, h, name, n):
    kb_id = client.post("/api/knowledge-bases", headers=h, json={"name": name}).json()["data"]["id"]
    base = f"/api/knowledge-bases/{kb_id}/documents"
    ids = [client.post(base, headers=h, json={"title": f"文档{i}", "content": "<p>x</p>"}).json()["data"]["id"] for i in range(n)]
    return kb_id, base, ids


def test_recent_views(client):
    ho, uo = login(client, "rvowner")
    hr, _ = login(client, "rvreader")
    kb_id, base, doc_ids = setup_kb(client, ho, "浏览测试库", 3)

    # 默认类型为浏览；编辑页加载正文（不带 record_view）不记录
    assert client.get(f"{base}/{doc_ids[0]}", headers=ho).status_code == 200
    assert client.get("/api/recent-docs", headers=ho).json()["data"]["total"] == 0

    # 没有读权限：打开失败，不记录
    assert client.get(f"{base}/{doc_ids[0]}", headers=hr, params={"record_view": True}).status_code == 403
    assert recent(client, hr, "view")["total"] == 0

    for d in (doc_ids[0], doc_ids[1], doc_ids[0], doc_ids[2]):
        assert client.get(f"{base}/{d}", headers=ho, params={"record_view": True}).status_code == 200
    set_last("document_views", "last_viewed_at", uo, doc_ids[0], "2026-01-03 00:00:00")
    set_last("document_views", "last_viewed_at", uo, doc_ids[1], "2026-01-01 00:00:00")
    set_last("document_views", "last_viewed_at", uo, doc_ids[2], "2026-01-02 00:00:00")

    data = recent(client, ho, "view")
    assert data["total"] == 3
    assert [i["doc_id"] for i in data["items"]] == [doc_ids[0], doc_ids[2], doc_ids[1]]
    first = data["items"][0]
    assert first["type"] == "view" and first["count"] == 2 and first["title"] == "文档0"
    assert first["kb_name"] == "浏览测试库" and first["my_permission"] == "owner" and first["author"]["id"] == uo

    # 再次浏览 → 排到最前；分页
    client.get(f"{base}/{doc_ids[1]}", headers=ho, params={"record_view": True})
    assert recent(client, ho, "view")["items"][0]["doc_id"] == doc_ids[1]
    p1, p2 = recent(client, ho, "view", page=1, size=2), recent(client, ho, "view", page=2, size=2)
    assert len(p1["items"]) == 2 and len(p2["items"]) == 1
    assert {i["doc_id"] for i in p1["items"] + p2["items"]} == set(doc_ids)

    # 只属于自己；删除一条 / 删除文档 / 清空
    assert client.delete(f"/api/recent-docs/view/{doc_ids[0]}", headers=hr).status_code == 404
    assert client.delete(f"/api/recent-docs/view/{doc_ids[0]}", headers=ho).status_code == 200
    assert client.delete(f"{base}/{doc_ids[2]}", headers=ho).status_code == 200
    assert [i["doc_id"] for i in recent(client, ho, "view")["items"]] == [doc_ids[1]]
    assert client.delete("/api/recent-docs/view", headers=ho).status_code == 200
    assert recent(client, ho, "view")["total"] == 0


def test_recent_edits(client):
    ho, uo = login(client, "reowner")
    hw, uw = login(client, "rewriter")
    kb_id, base, doc_ids = setup_kb(client, ho, "编辑测试库", 2)

    # 新建算一次编辑
    data = recent(client, ho, "edit")
    assert data["total"] == 2 and all(i["count"] == 1 for i in data["items"])

    # 内容没变不算；有变化累加并排到最前
    set_last("document_edits", "last_edited_at", uo, doc_ids[0], "2026-01-01 00:00:00")
    body = {"title": "文档0", "content": "<p>x</p>"}
    assert client.put(f"{base}/{doc_ids[0]}", headers=ho, json=body).status_code == 200
    assert recent(client, ho, "edit")["items"][0]["doc_id"] == doc_ids[1]
    set_last("document_edits", "last_edited_at", uo, doc_ids[1], "2026-01-02 00:00:00")
    assert client.put(f"{base}/{doc_ids[0]}", headers=ho, json={**body, "content": "<p>y</p>"}).status_code == 200
    first = recent(client, ho, "edit")["items"][0]
    assert first["doc_id"] == doc_ids[0] and first["count"] == 2

    # 别人编辑记在别人名下，没有写权限时不记录
    assert client.put(f"{base}/{doc_ids[1]}", headers=hw, json={"title": "改", "content": ""}).status_code == 403
    assert recent(client, hw, "edit")["total"] == 0
    inv = {"username": "rewriter", "target_type": "kb", "target_id": kb_id, "permission_type": "write"}
    pid = client.post("/api/permissions/invitations", headers=ho, json=inv).json()["data"]["id"]
    assert client.post(f"/api/permissions/{pid}/accept", headers=hw).status_code == 200
    assert client.put(f"{base}/{doc_ids[1]}", headers=hw, json={"title": "改", "content": ""}).status_code == 200
    item = recent(client, hw, "edit")["items"][0]
    assert item["doc_id"] == doc_ids[1] and item["title"] == "改" and item["my_permission"] == "write"
    assert item["author"]["id"] == uo  # 作者仍是原作者

    # 删除知识库 → 记录一并删除
    assert client.delete(f"/api/knowledge-bases/{kb_id}", headers=ho).status_code == 200
    assert recent(client, ho, "edit")["total"] == 0 and recent(client, hw, "edit")["total"] == 0


def test_recent_comments(client):
    ho, _ = login(client, "rcowner")
    hr, _ = login(client, "rcreader")
    kb_id, base, doc_ids = setup_kb(client, ho, "评论记录库", 2)
    inv = {"username": "rcreader", "target_type": "kb", "target_id": kb_id, "permission_type": "read"}
    pid = client.post("/api/permissions/invitations", headers=ho, json=inv).json()["data"]["id"]
    assert client.post(f"/api/permissions/{pid}/accept", headers=hr).status_code == 200

    def comment(h, doc_id, content, parent_id=None):
        body = {"content": content, **({"parent_id": parent_id} if parent_id else {})}
        r = client.post(f"{base}/{doc_id}/comments", headers=h, json=body)
        assert r.status_code == 200, r.text
        return r.json()["data"]["id"]

    c1 = comment(hr, doc_ids[0], "第一条")
    comment(hr, doc_ids[1], "另一篇")
    comment(ho, doc_ids[0], "作者回复", parent_id=c1)  # 别人的评论不算我的
    c3 = comment(hr, doc_ids[0], "最新的一条评论  内容\n换行")

    data = recent(client, hr, "comment")
    assert data["total"] == 2
    first, second = data["items"]
    assert first["doc_id"] == doc_ids[0] and first["count"] == 2 and first["comment_id"] == c3
    assert first["comment_content"] == "最新的一条评论 内容 换行" and first["type"] == "comment"
    assert second["doc_id"] == doc_ids[1] and second["count"] == 1
    assert recent(client, hr, "comment", page=2, size=1)["items"][0]["doc_id"] == doc_ids[1]
    assert recent(client, ho, "comment")["total"] == 1

    # 评论记录不能删除 / 清空
    assert client.delete("/api/recent-docs/comment", headers=hr).status_code == 403
    assert client.delete(f"/api/recent-docs/comment/{doc_ids[0]}", headers=hr).status_code == 403

    # 删除评论后随之变化
    assert client.delete(f"{base}/{doc_ids[0]}/comments/{c3}", headers=hr).status_code == 200
    first = recent(client, hr, "comment")["items"]
    assert [i["doc_id"] for i in first] == [doc_ids[1], doc_ids[0]] and first[1]["comment_id"] == c1

    # 非法类型
    assert client.get("/api/recent-docs", headers=hr, params={"type": "foo"}).status_code == 422
