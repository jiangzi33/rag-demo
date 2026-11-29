import base64
import io

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api import documents
from app.core.config import settings
from app.db.session import engine
from app.main import app
from app.services import import_service

# 1x1 像素的 PNG
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    settings_upload = settings.UPLOAD_DIR
    settings.UPLOAD_DIR = tmp_path_factory.mktemp("uploads")  # 导入的图片不写到项目目录
    with TestClient(app) as c:
        yield c
        with engine.connect() as conn:
            conn.execute(text("DELETE FROM document_chunks"))
            conn.execute(text("DELETE FROM documents"))
            conn.execute(text("DELETE FROM knowledge_bases"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%@import.com'"))
            conn.commit()
    settings.UPLOAD_DIR = settings_upload


def register(client, name):
    r = client.post("/api/auth/register", json={"username": name, "email": f"{name}@import.com", "password": "abc12345"})
    return {"Authorization": f"Bearer {r.json()['data']['access_token']}"}


@pytest.fixture(scope="module")
def setup(client, monkeypatch_module):
    monkeypatch_module.setattr(documents.embedding_service, "embed_document", lambda doc_id: None)
    h = register(client, "importer")
    other = register(client, "importer_other")
    kb = client.post("/api/knowledge-bases", headers=h, json={"name": "导入测试库"}).json()["data"]["id"]
    return h, other, kb


@pytest.fixture(scope="module")
def monkeypatch_module():
    mp = pytest.MonkeyPatch()
    yield mp
    mp.undo()


def upload(client, h, kb, filename, data, title=None):
    return client.post(
        f"/api/knowledge-bases/{kb}/documents/import", headers=h,
        files={"file": (filename, data)}, data={"title": title} if title else None,
    )


def make_docx() -> bytes:
    d = docx.Document()
    d.add_heading("安装", level=1)
    d.add_paragraph("执行 ./install.sh 完成安装。")
    d.add_paragraph("第一步", style="List Bullet")
    table = d.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = "端口", "8080"
    d.add_picture(io.BytesIO(PNG))
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def make_pdf(lines: list[str]) -> bytes:
    """最简单的单页 PDF，每个元素一行文字（只支持 ASCII）。"""
    ops = "BT /F1 12 Tf 14 TL 72 720 Td " + " ".join(f"({s}) Tj T*" for s in lines) + " ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(ops)} >>\nstream\n{ops}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = "%PDF-1.4\n", []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{obj}\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    return out.encode("latin-1")


# ==================== 转换 ====================

def test_markdown_to_html():
    md = "---\ntitle: x\n---\n# 安装\n\n- 第一步\n- 第二步\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```python\nprint(1)\n```\n"
    out = import_service.markdown_to_html(md)
    assert "title: x" not in out and "<h1>安装</h1>" in out and "<li>第一步</li>" in out
    assert "<table>" in out and '<code class="language-python">print(1)' in out


def test_text_to_html_and_decode():
    assert import_service.text_to_html("第一段\n第二行\r\n\r\n<第二段>") == "<p>第一段<br>第二行</p><p>&lt;第二段&gt;</p>"
    assert import_service.decode_text("中文内容，编码识别测试。".encode("gbk")) == "中文内容，编码识别测试。"
    assert import_service.decode_text("﻿utf8".encode("utf-8")) == "utf8"


def test_pdf_paragraphs():
    text = "这是被版面\n切断的一段话。\nNext line is\nan English sentence.\n\n新段落"
    assert import_service.pdf_paragraphs(text) == ["这是被版面切断的一段话。", "Next line is an English sentence.", "新段落"]


def test_fix_images():
    saved = []
    save = lambda data: saved.append(data) or "/uploads/doc-images/1/a.png"  # noqa: E731
    raw = (
        '<img src="https://x.com/a.png"><img src="./local.png"><img alt="no src">'
        f'<img src="data:image/png;base64,{base64.b64encode(PNG).decode()}" alt="内嵌">'
    )
    assert import_service._fix_images(raw, save) == '<img src="https://x.com/a.png"><img src="/uploads/doc-images/1/a.png" alt="内嵌">'
    assert saved == [PNG]


def test_default_title():
    assert import_service.default_title("部署手册 v2.docx") == "部署手册 v2"
    assert import_service.default_title(".md") == ".md"  # 以点开头的文件名没有扩展名
    assert import_service.default_title("") == import_service.DEFAULT_TITLE
    assert len(import_service.default_title("长" * 200 + ".txt")) == 128


# ==================== 接口 ====================

def test_import_docx(client, setup):
    h, _, kb = setup
    r = upload(client, h, kb, "部署手册.docx", make_docx())
    assert r.status_code == 200, r.text
    doc = r.json()["data"]
    assert doc["title"] == "部署手册" and doc["my_permission"] == "owner"
    content = doc["content"]
    assert "<h1>安装</h1>" in content and "执行 ./install.sh 完成安装。" in content
    assert "<li>第一步</li>" in content and "<table>" in content and "8080" in content
    assert f'src="/uploads/doc-images/{kb}/' in content  # 内嵌图片保存为文件
    # 与新建文档一样写入切分块，可以被检索
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM document_chunks WHERE doc_id = :d"), {"d": doc["id"]}).scalar() > 0


def test_import_markdown_html_txt_pdf(client, setup):
    h, _, kb = setup
    r = upload(client, h, kb, "readme.md", "# 标题\n\n正文 **加粗**".encode(), title="自定义标题")
    assert r.json()["data"]["title"] == "自定义标题" and "<strong>加粗</strong>" in r.json()["data"]["content"]

    page = "<html><head><title>t</title><style>p{}</style></head><body><p onclick='x()'>网页正文</p><script>alert(1)</script></body></html>"
    content = upload(client, h, kb, "page.html", page.encode()).json()["data"]["content"]
    assert content == "<p>网页正文</p>"

    content = upload(client, h, kb, "notes.txt", "第一段\n\n第二段".encode("gbk")).json()["data"]["content"]
    assert content == "<p>第一段</p><p>第二段</p>"

    content = upload(client, h, kb, "manual.pdf", make_pdf(["Install the package", "with pip.", "Done."])).json()["data"]["content"]
    assert "Install the package with pip." in content and "Done." in content


def test_import_errors(client, setup, monkeypatch):
    h, other, kb = setup
    assert upload(client, other, kb, "a.md", b"# x").status_code == 403  # 没有知识库写权限
    cases = [
        ("old.doc", b"x", ".docx"),
        ("a.exe", b"x", "仅支持"),
        ("empty.md", b"", "空的"),
        ("blank.md", b"   \n\n", "没有从文件中提取到内容"),
        ("broken.docx", b"not a zip", "无法解析"),
        ("scan.pdf", make_pdf([]), "扫描件"),
    ]
    for filename, data, message in cases:
        r = upload(client, h, kb, filename, data)
        assert r.status_code == 400 and message in r.json()["message"], (filename, r.text)
    monkeypatch.setattr(settings, "IMPORT_MAX_BYTES", 10)
    r = upload(client, h, kb, "big.md", b"x" * 11)
    assert r.status_code == 400 and "不能超过" in r.json()["message"]
