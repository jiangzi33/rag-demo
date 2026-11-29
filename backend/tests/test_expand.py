import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api import documents
from app.core.config import settings
from app.db.session import engine
from app.main import app
from app.rag.llm import ChatError
from app.services import expand_service
from tests.test_qa import events

CONTENT = "<h2>安装</h2><p>执行 ./install.sh 完成安装。</p><h2>配置</h2><p>修改 config.yaml 中的端口。</p>"


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
        with engine.connect() as conn:
            conn.execute(text("DELETE FROM document_chunks"))
            conn.execute(text("DELETE FROM documents"))
            conn.execute(text("DELETE FROM knowledge_bases"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%@expand.com'"))
            conn.commit()


def register(client, name):
    r = client.post("/api/auth/register", json={"username": name, "email": f"{name}@expand.com", "password": "abc12345"})
    return {"Authorization": f"Bearer {r.json()['data']['access_token']}"}


@pytest.fixture(scope="module")
def setup(client):
    h = register(client, "expand")
    other = register(client, "expand_other")
    kb = client.post("/api/knowledge-bases", headers=h, json={"name": "扩写测试库"}).json()["data"]["id"]
    doc = client.post(f"/api/knowledge-bases/{kb}/documents", headers=h, json={"title": "部署手册", "content": CONTENT}).json()["data"]["id"]
    return h, other, kb, doc


class FakeChat:
    model = "gpt-test"

    def __init__(self, parts=("修改 config.yaml", " 中的 port 字段。"), fail=False):
        self.parts, self.fail = parts, fail
        self.calls: list[list[dict]] = []

    def stream(self, messages):
        self.calls.append(messages)
        yield from self.parts
        if self.fail:
            raise ChatError("连接中断")


def url(kb):
    return f"/api/knowledge-bases/{kb}/documents/expand"


def test_html_to_text_and_locate():
    t = expand_service.html_to_text(CONTENT)
    assert t == "## 安装\n\n执行 ./install.sh 完成安装。\n\n## 配置\n\n修改 config.yaml 中的端口。"
    # 编辑器取出的选中文字与解析后的空白不一致时也能定位
    assert expand_service.locate(t, "执行./install.sh\n完成") == t.index("执行")
    assert expand_service.locate(t, "不存在的内容") == -1


def test_build_context_truncates_around_selection(monkeypatch):
    html = "".join(f"<p>第{i}段{'字' * 20}</p>" for i in range(100))
    monkeypatch.setattr(settings, "EXPAND_CONTEXT_CHARS", 200)
    context, truncated = expand_service.build_context(html, "第50段")
    assert truncated and "第50段" in context
    assert context.startswith("……（前文省略）") and context.endswith("……（后文省略）")
    # 选中开头的内容时不需要前文省略
    context, _ = expand_service.build_context(html, "第0段")
    assert context.startswith("第0段") and context.endswith("……（后文省略）")
    # 短文档全部使用
    assert expand_service.build_context(CONTENT, "安装") == (expand_service.html_to_text(CONTENT), False)


def test_expand_with_unsaved_content(client, setup, monkeypatch):
    h, _, kb, doc = setup
    chat = FakeChat()
    monkeypatch.setattr(documents, "get_chat_client", lambda: chat)

    body = {"doc_id": doc, "title": "部署手册（草稿）", "content": CONTENT + "<p>未保存的新段落</p>",
            "selection": " 修改 config.yaml 中的端口。 ", "instruction": "补充一个例子"}
    assert client.post(url(kb), json=body).status_code == 401
    r = client.post(url(kb), headers=h, json=body)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    ev = events(r)
    assert ev[0] == {"type": "context", "truncated": False}
    assert [e["text"] for e in ev[1:-1]] == list(chat.parts) and ev[-1] == {"type": "done"}
    system, user = chat.calls[0]
    assert system["content"].endswith("作者的扩写要求：补充一个例子。在不违背以上要求的前提下优先满足。")
    assert "《部署手册（草稿）》" in user["content"] and "未保存的新段落" in user["content"]  # 用编辑器中的当前内容
    assert "需要扩写的片段：\n\n修改 config.yaml 中的端口。\n\n" in user["content"]


def test_expand_new_doc_needs_kb_write(client, setup, monkeypatch):
    h, other, kb, _ = setup
    monkeypatch.setattr(documents, "get_chat_client", lambda: FakeChat())
    body = {"title": "", "content": "<p>草稿</p>", "selection": "草稿"}
    assert client.post(url(kb), headers=h, json=body).status_code == 200
    assert client.post(url(kb), headers=other, json=body).status_code == 403


def test_expand_existing_doc_needs_doc_write(client, setup, monkeypatch):
    h, other, kb, doc = setup
    chat = FakeChat()
    monkeypatch.setattr(documents, "get_chat_client", lambda: chat)
    r = client.post(url(kb), headers=other, json={"doc_id": doc, "content": CONTENT, "selection": "安装"})
    assert r.status_code == 403 and chat.calls == []


def test_expand_validation(client, setup, monkeypatch):
    h, _, kb, doc = setup
    monkeypatch.setattr(documents, "get_chat_client", lambda: FakeChat())
    assert client.post(url(kb), headers=h, json={"doc_id": doc, "selection": "   "}).status_code == 422
    assert client.post(url(kb), headers=h, json={"doc_id": doc, "selection": "字" * 4001}).status_code == 422


def test_expand_stream_error(client, setup, monkeypatch):
    h, _, kb, doc = setup
    monkeypatch.setattr(documents, "get_chat_client", lambda: FakeChat(parts=("一半",), fail=True))
    ev = events(client.post(url(kb), headers=h, json={"doc_id": doc, "content": CONTENT, "selection": "安装"}))
    assert ev[1] == {"type": "delta", "text": "一半"}
    assert ev[-1]["type"] == "error" and "连接中断" in ev[-1]["message"]


def test_expand_llm_unavailable(client, setup, monkeypatch):
    h, _, kb, doc = setup

    def unavailable():
        raise ChatError("未配置 OPENAI_API_KEY")

    monkeypatch.setattr(documents, "get_chat_client", unavailable)
    r = client.post(url(kb), headers=h, json={"doc_id": doc, "content": CONTENT, "selection": "安装"})
    assert r.status_code == 503 and "OPENAI_API_KEY" in r.json()["message"]
