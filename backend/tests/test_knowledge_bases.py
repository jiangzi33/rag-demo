import os
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp())
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_tmp / 'test.db'}")
os.environ.setdefault("UPLOAD_DIR", str(_tmp / "uploads"))
os.environ.setdefault("ADMIN_USERNAMES", "admin")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
        # 与 test_users 共用同一个测试库，结束后清理本模块的数据
        from sqlalchemy import text

        from app.db.session import engine

        with engine.connect() as conn:
            conn.execute(text("DELETE FROM notifications"))
            conn.execute(text("DELETE FROM knowledge_bases"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%@kb.com'"))
            conn.commit()


def login(client, username):
    """注册（已存在则登录），返回 (请求头, 用户 id)。"""
    r = client.post("/api/auth/register", json={"username": username, "email": f"{username}@kb.com", "password": "abc12345"})
    if r.json()["code"] != 0:
        r = client.post("/api/auth/login", json={"account": username, "password": "abc12345"})
    data = r.json()["data"]
    return {"Authorization": f"Bearer {data['access_token']}"}, data["user"]["id"]


def test_knowledge_base_flow(client, monkeypatch):
    h1, uid1 = login(client, "kbowner")
    h2, uid2 = login(client, "kbother")

    assert client.get("/api/knowledge-bases").status_code == 401

    # 创建：创建者即管理员，名称去首尾空格
    r = client.post("/api/knowledge-bases", headers=h1, json={"name": "  产品文档 "})
    assert r.status_code == 200, r.text
    kb = r.json()["data"]
    assert kb["name"] == "产品文档" and kb["owner_id"] == uid1
    assert kb["owner"]["username"] == "kbowner" and "password" not in kb["owner"]
    assert kb["created_at"] and kb["updated_at"]

    # 同一管理员下重名不允许，不同管理员可以重名
    assert client.post("/api/knowledge-bases", headers=h1, json={"name": "产品文档"}).json()["code"] == 40030
    assert client.post("/api/knowledge-bases", headers=h2, json={"name": "产品文档"}).status_code == 200
    assert client.post("/api/knowledge-bases", headers=h1, json={"name": "   "}).status_code == 422

    client.post("/api/knowledge-bases", headers=h1, json={"name": "技术手册"})
    r = client.get("/api/knowledge-bases", headers=h1, params={"keyword": "手册"}).json()["data"]
    assert r["total"] == 1 and r["items"][0]["name"] == "技术手册"
    assert client.get("/api/knowledge-bases", headers=h1, params={"scope": "mine"}).json()["data"]["total"] == 2
    assert client.get("/api/knowledge-bases", headers=h1).json()["data"]["total"] == 3  # 所有人可见

    # 他人能查看，但不能修改 / 删除
    url = f"/api/knowledge-bases/{kb['id']}"
    assert client.get(url, headers=h2).json()["data"]["my_permission"] is None
    assert client.put(url, headers=h2, json={"name": "x"}).status_code == 403
    assert client.delete(url, headers=h2).status_code == 403

    # 改名
    r = client.put(url, headers=h1, json={"name": "产品文档V2"}).json()["data"]
    assert r["name"] == "产品文档V2" and r["created_at"] == kb["created_at"]
    assert client.put(url, headers=h1, json={"name": "技术手册"}).json()["code"] == 40030

    # 转让管理员：目标不存在 404；转让后原管理员失去权限
    assert client.patch(f"{url}/owner", headers=h1, json={"owner_id": 99999}).status_code == 404
    r = client.patch(f"{url}/owner", headers=h1, json={"owner_id": uid2}).json()["data"]
    assert r["owner_id"] == uid2 and r["owner"]["username"] == "kbother"
    assert client.get(url, headers=h1).json()["data"]["my_permission"] is None
    assert client.get(url, headers=h2).json()["data"]["my_permission"] == "owner"

    # 系统管理员可管理任意知识库
    monkeypatch.setattr(settings, "ADMIN_USERNAMES", "kbadmin")
    ha, _ = login(client, "kbadmin")
    assert client.get(url, headers=ha).status_code == 200

    assert client.delete(url, headers=h2).status_code == 200
    assert client.get(url, headers=h2).status_code == 404


def test_list_by_permission(client):
    """知识库列表按权限分标签：mine-所有有权限的；manage（含拥有者）/ write / read 按知识库级权限，互不重叠。"""
    ho, _ = login(client, "pfowner")
    hu, _ = login(client, "pfuser")

    def kb(h, name):
        return client.post("/api/knowledge-bases", headers=h, json={"name": name}).json()["data"]["id"]

    def grant(target_type, target_id, perm):
        inv = {"username": "pfuser", "target_type": target_type, "target_id": target_id, "permission_type": perm}
        r = client.post("/api/permissions/invitations", headers=ho, json=inv)
        assert r.status_code == 200, r.text
        assert client.post(f"/api/permissions/{r.json()['data']['id']}/accept", headers=hu).status_code == 200

    mine = kb(hu, "pf-自己的")
    k_manage, k_write, k_read, k_doc, k_none, k_pending = (
        kb(ho, n) for n in ("pf-管理", "pf-写", "pf-读", "pf-文档", "pf-无关", "pf-待处理")
    )
    grant("kb", k_manage, "manage")
    grant("kb", k_write, "write")
    grant("kb", k_read, "read")
    doc_id = client.post(f"/api/knowledge-bases/{k_doc}/documents", headers=ho, json={"title": "d", "content": ""}).json()["data"]["id"]
    grant("doc", doc_id, "write")  # 只被授权了其中一篇文档
    inv = {"username": "pfuser", "target_type": "kb", "target_id": k_pending, "permission_type": "read"}
    assert client.post("/api/permissions/invitations", headers=ho, json=inv).status_code == 200  # 未接受

    def ids(**params):
        r = client.get("/api/knowledge-bases", headers=hu, params={"size": 100, "keyword": "pf-", **params})
        assert r.status_code == 200, r.text
        return {k["id"] for k in r.json()["data"]["items"]}

    assert ids(scope="mine") == {mine, k_manage, k_write, k_read, k_doc}
    assert ids(permission="manage") == {mine, k_manage}
    assert ids(permission="write") == {k_write}
    assert ids(permission="read") == {k_read}
    assert ids(permission="read", scope="all") == {k_read}  # permission 优先于 scope
    assert ids(permission="manage", keyword="pf-自己") == {mine}

    r = client.get("/api/knowledge-bases/permission-counts", headers=hu, params={"keyword": "pf-"})
    assert r.json()["data"] == {"mine": 5, "manage": 2, "write": 1, "read": 1}
    assert client.get("/api/knowledge-bases", headers=hu, params={"permission": "owner"}).status_code == 422

    # 权限调整后随之变化
    perm_id = next(p["id"] for p in client.get("/api/permissions", headers=ho, params={"target_type": "kb", "target_id": k_read}).json()["data"]
                   if p["status"] == "accept")
    assert client.patch(f"/api/permissions/{perm_id}", headers=ho, json={"permission_type": "write"}).status_code == 200
    assert ids(permission="write") == {k_write, k_read} and ids(permission="read") == set()


def test_list_with_recent_docs(client):
    """知识库列表附带每个知识库最近编辑的 3 篇文档（标题对所有人可见，附带当前用户对文档的权限）。"""
    from sqlalchemy import text

    from app.db.session import engine

    ho, _ = login(client, "rdowner")
    hu, _ = login(client, "rduser")
    k1 = client.post("/api/knowledge-bases", headers=ho, json={"name": "rd-多文档"}).json()["data"]["id"]
    k2 = client.post("/api/knowledge-bases", headers=ho, json={"name": "rd-空库"}).json()["data"]["id"]
    base = f"/api/knowledge-bases/{k1}/documents"
    ids = [client.post(base, headers=ho, json={"title": f"文档{i}", "content": ""}).json()["data"]["id"] for i in range(5)]
    with engine.connect() as conn:  # 指定编辑时间：文档3 最新，其次 文档1、文档4
        for doc_id, ts in zip(ids, ["2026-01-01", "2026-01-04", "2026-01-02", "2026-01-05", "2026-01-03"]):
            conn.execute(text("UPDATE documents SET updated_at = :ts WHERE id = :id"), {"ts": f"{ts} 00:00:00", "id": doc_id})
        conn.commit()
    # 对 文档1 单独授权读
    inv = {"username": "rduser", "target_type": "doc", "target_id": ids[1], "permission_type": "read"}
    pid = client.post("/api/permissions/invitations", headers=ho, json=inv).json()["data"]["id"]
    assert client.post(f"/api/permissions/{pid}/accept", headers=hu).status_code == 200

    def kbs(h, **params):
        r = client.get("/api/knowledge-bases", headers=h, params={"keyword": "rd-", "size": 100, **params})
        assert r.status_code == 200, r.text
        return {k["id"]: k for k in r.json()["data"]["items"]}

    owner_view = kbs(ho, recent_docs=3)
    assert [d["title"] for d in owner_view[k1]["recent_docs"]] == ["文档3", "文档1", "文档4"]
    assert all(d["my_permission"] == "owner" for d in owner_view[k1]["recent_docs"])
    assert owner_view[k2]["recent_docs"] == []

    user_view = kbs(hu, recent_docs=3)  # 默认 scope=all：没有权限也能看到标题
    assert [(d["title"], d["my_permission"]) for d in user_view[k1]["recent_docs"]] == [
        ("文档3", None), ("文档1", "read"), ("文档4", None)
    ]
    assert kbs(ho)[k1]["recent_docs"] is None  # 不传不附带
    assert [d["title"] for d in kbs(ho, recent_docs=1)[k1]["recent_docs"]] == ["文档3"]
    assert client.get("/api/knowledge-bases", headers=ho, params={"recent_docs": 6}).status_code == 422

    # 编辑后排到最前
    assert client.put(f"{base}/{ids[0]}", headers=ho, json={"title": "文档0-改", "content": "<p>x</p>"}).status_code == 200
    assert kbs(ho, recent_docs=3)[k1]["recent_docs"][0]["title"] == "文档0-改"
