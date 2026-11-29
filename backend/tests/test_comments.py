import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
        from sqlalchemy import text

        from app.db.session import engine

        with engine.connect() as conn:
            for table in ("comments", "notifications", "permissions", "documents", "knowledge_bases"):
                conn.execute(text(f"DELETE FROM {table}"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%@cmt.com'"))
            conn.commit()


def login(client, username):
    r = client.post("/api/auth/register", json={"username": username, "email": f"{username}@cmt.com", "password": "abc12345"})
    data = r.json()["data"]
    return {"Authorization": f"Bearer {data['access_token']}"}, data["user"]["id"]


def grant_read(client, owner_h, reader_h, username, kb_id):
    inv = {"username": username, "target_type": "kb", "target_id": kb_id, "permission_type": "read"}
    pid = client.post("/api/permissions/invitations", headers=owner_h, json=inv).json()["data"]["id"]
    assert client.post(f"/api/permissions/{pid}/accept", headers=reader_h).status_code == 200


def notices(client, h):
    return client.get("/api/notifications", headers=h).json()["data"]["items"]


def test_comment_flow(client):
    ho, uo = login(client, "cowner")
    ha, ua = login(client, "creader")
    hs, _ = login(client, "cstranger")
    kb_id = client.post("/api/knowledge-bases", headers=ho, json={"name": "评论测试库"}).json()["data"]["id"]
    doc_id = client.post(f"/api/knowledge-bases/{kb_id}/documents", headers=ho,
                         json={"title": "评论文档", "content": "<p>第一段文字</p>"}).json()["data"]["id"]
    base = f"/api/knowledge-bases/{kb_id}/documents/{doc_id}/comments"
    grant_read(client, ho, ha, "creader", kb_id)

    # 没有读权限：不能查看、不能评论
    assert client.get(base, headers=hs).status_code == 403
    assert client.post(base, headers=hs, json={"content": "hi"}).status_code == 403

    # 校验：空内容、回复带引用
    assert client.post(base, headers=ha, json={"content": "   "}).status_code == 422
    assert client.post(base, headers=ha, json={"content": "x", "parent_id": 1, "quote": "y"}).status_code == 422

    # 对整篇文档评论 → 通知文档作者
    r = client.post(base, headers=ha, json={"content": " 写得不错 "})
    assert r.status_code == 200, r.text
    c1 = r.json()["data"]
    assert c1["content"] == "写得不错" and c1["root_id"] is None and c1["quote"] is None and c1["can_delete"]
    assert c1["user"]["username"] == "creader"
    n = notices(client, ho)[0]
    assert n["type"] == "doc_commented" and n["target_id"] == doc_id and "写得不错" in n["content"]
    assert n["comment_id"] == c1["id"]  # 点击通知定位到这条评论

    # 划词评论：quote_start 只在有 quote 时保留
    c2 = client.post(base, headers=ha, json={"content": "这里有误", "quote": "第一段", "quote_start": 0}).json()["data"]
    assert c2["quote"] == "第一段" and c2["quote_start"] == 0
    assert "“第一段”" in notices(client, ho)[0]["content"]
    c3 = client.post(base, headers=ha, json={"content": "无引用", "quote_start": 5}).json()["data"]
    assert c3["quote"] is None and c3["quote_start"] is None

    # 回复顶层评论 → 通知被回复的人；回复回复 → 仍挂在同一个顶层评论下
    r1 = client.post(base, headers=ho, json={"content": "谢谢", "parent_id": c1["id"]}).json()["data"]
    assert r1["root_id"] == c1["id"] and r1["reply_to_user"]["username"] == "creader"
    n = notices(client, ha)[0]
    assert n["type"] == "comment_replied" and n["target_id"] == doc_id and n["comment_id"] == r1["id"]
    r2 = client.post(base, headers=ha, json={"content": "不客气", "parent_id": r1["id"]}).json()["data"]
    assert r2["root_id"] == c1["id"] and r2["reply_to_user_id"] == uo
    # 自己回复自己不通知
    before = len(notices(client, ha))
    client.post(base, headers=ha, json={"content": "补充", "parent_id": c2["id"]})
    assert len(notices(client, ha)) == before
    # 回复其他文档的评论
    assert client.post(base, headers=ha, json={"content": "x", "parent_id": 99999}).status_code == 404

    # 列表：顶层倒序，回复正序
    data = client.get(base, headers=ha).json()["data"]
    assert data["total"] == 6
    assert [t["id"] for t in data["items"]] == [c3["id"], c2["id"], c1["id"]]
    assert [r["content"] for r in data["items"][2]["replies"]] == ["谢谢", "不客气"]
    # 读者不能删除别人的评论；作者（拥有者）可以
    assert next(r for r in data["items"][2]["replies"] if r["id"] == r1["id"])["can_delete"] is False
    assert client.delete(f"{base}/{r1['id']}", headers=ha).status_code == 403

    # 删除回复只删一条；删除顶层评论连同回复
    assert client.delete(f"{base}/{r2['id']}", headers=ha).status_code == 200
    assert client.delete(f"{base}/{c1['id']}", headers=ho).status_code == 200
    data = client.get(base, headers=ha).json()["data"]
    assert data["total"] == 3 and c1["id"] not in [t["id"] for t in data["items"]]
    assert client.delete(f"{base}/{c1['id']}", headers=ho).status_code == 404

    # 删除文档时评论一并删除
    assert client.delete(f"/api/knowledge-bases/{kb_id}/documents/{doc_id}", headers=ho).status_code == 200
    from sqlalchemy import text

    from app.db.session import engine
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM comments WHERE doc_id = :d"), {"d": doc_id}).scalar_one() == 0
