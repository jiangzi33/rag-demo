import base64
import io
from urllib.parse import unquote

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api import documents
from app.core.config import settings
from app.db.session import engine
from app.main import app
from app.services import export_service

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def sample(img_src: str) -> str:
    """编辑器（wangEditor）会产生的各种内容。"""
    return (
        '<h1>安装</h1><p style="text-align: center;">执行 <code>./install.sh</code>，<strong>注意</strong>'
        '<span style="color: rgb(225, 60, 57); font-size: 20px;">权限</span>，详见<a href="https://example.com" target="_blank">文档</a>。</p>'
        "<ul><li>第一步<ul><li>子步骤</li></ul></li><li>第二步</li></ul><ol><li>编号一</li></ol>"
        "<blockquote>引用内容</blockquote>"
        '<pre><code class="language-bash">pip install -r requirements.txt\nuvicorn app.main:app</code></pre>'
        '<table><tbody><tr><th colspan="2">配置</th></tr><tr><td>端口</td><td>8080</td></tr></tbody></table>'
        '<div data-w-e-type="todo"><input type="checkbox" disabled checked>已完成</div>'
        f'<hr><p><img src="{img_src}" alt="截图"><img src="https://x.com/a.png" alt="外部图"></p>'
    )


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
        with engine.connect() as conn:
            conn.execute(text("DELETE FROM document_chunks"))
            conn.execute(text("DELETE FROM documents"))
            conn.execute(text("DELETE FROM knowledge_bases"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%@export.com'"))
            conn.commit()


def register(client, name):
    r = client.post("/api/auth/register", json={"username": name, "email": f"{name}@export.com", "password": "abc12345"})
    return {"Authorization": f"Bearer {r.json()['data']['access_token']}"}


@pytest.fixture(scope="module")
def setup(client):
    h = register(client, "exporter")
    other = register(client, "exporter_other")
    kb = client.post("/api/knowledge-bases", headers=h, json={"name": "导出测试库"}).json()["data"]["id"]
    img = client.post(f"/api/knowledge-bases/{kb}/documents/images", headers=h, files={"file": ("a.png", PNG)}).json()["data"]["url"]
    doc = client.post(
        f"/api/knowledge-bases/{kb}/documents", headers=h, json={"title": "部署/手册: v2", "content": sample(img)}
    ).json()["data"]["id"]
    yield h, other, kb, doc, img
    path = export_service.local_image(img)
    if path:
        path.unlink()


def url(kb, doc, fmt):
    return f"/api/knowledge-bases/{kb}/documents/{doc}/export?format={fmt}"


def test_filename_and_disposition():
    assert export_service.filename('部署/手册: v2?') == "部署_手册_ v2_"
    assert export_service.filename("...") == "document"
    d = export_service.content_disposition("部署手册.docx")
    assert d.startswith('attachment; filename="document.docx"') and unquote(d.split("''")[1]) == "部署手册.docx"


def test_local_image_rejects_traversal():
    assert export_service.local_image("/uploads/../app/main.py") is None
    assert export_service.local_image("https://x.com/a.png") is None


def test_export_docx(client, setup):
    h, _, kb, doc, _ = setup
    r = client.get(url(kb, doc, "docx"), headers=h)
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/vnd.openxmlformats")
    assert unquote(r.headers["content-disposition"].split("''")[1]) == "部署_手册_ v2.docx"

    d = docx.Document(io.BytesIO(r.content))
    paras = [(p.style.name, p.text) for p in d.paragraphs]
    assert paras[0] == ("Title", "部署/手册: v2") and ("Heading 1", "安装") in paras
    assert ("Normal", "执行 ./install.sh，注意权限，详见文档。") in paras
    assert ("List Bullet", "第一步") in paras and ("List Bullet 2", "子步骤") in paras and ("List Number", "编号一") in paras
    assert ("Quote", "引用内容") in paras and ("Normal", "☑ 已完成") in paras
    assert any(t == "pip install -r requirements.txt\nuvicorn app.main:app" for _, t in paras)  # 代码块保留换行

    body = next(p for p in d.paragraphs if p.text.startswith("执行"))
    assert body.alignment == 1  # 居中
    runs = {r.text: r for r in body.runs}
    assert runs["注意"].bold and runs["./install.sh"].font.name == "Consolas"
    assert str(runs["权限"].font.color.rgb) == "E13C39" and runs["权限"].font.size.pt == 15
    assert "https://example.com" in [rel.target_ref for rel in d.part.rels.values() if rel.is_external]

    cells = d.tables[0].rows
    assert cells[0].cells[0].text == "配置" and cells[0].cells[0]._tc is cells[0].cells[1]._tc  # colspan 合并
    assert [c.text for c in cells[1].cells] == ["端口", "8080"]
    assert len(d.inline_shapes) == 1  # 本站图片嵌入，外部图片写成链接
    assert any("[图片: 外部图]" in p.text for p in d.paragraphs)


def test_export_markdown(client, setup):
    h, _, kb, doc, img = setup
    r = client.get(url(kb, doc, "md"), headers=h)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/markdown")
    md = r.text
    assert md.startswith("# 部署/手册: v2\n\n# 安装")
    assert "**注意**" in md and "[文档](https://example.com)" in md and "`./install.sh`" in md
    assert "- 第一步" in md and "1. 编号一" in md and "> 引用内容" in md
    assert "```bash\npip install -r requirements.txt\nuvicorn app.main:app\n```" in md
    assert "| 端口 | 8080 |" in md and "- [x] 已完成" in md
    assert f"![截图](http://testserver{img})" in md  # 本站图片换成完整地址


def test_export_html(client, setup):
    h, _, kb, doc, img = setup
    r = client.get(url(kb, doc, "html"), headers=h)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    page = r.text
    assert "<title>部署/手册: v2</title>" in page and '<h1 class="doc-title">部署/手册: v2</h1>' in page
    assert img not in page and "data:image/png;base64," in page  # 本站图片内嵌
    assert 'src="https://x.com/a.png"' in page


def test_export_permission_and_format(client, setup):
    h, other, kb, doc, _ = setup
    assert client.get(url(kb, doc, "docx")).status_code == 401
    assert client.get(url(kb, doc, "docx"), headers=other).status_code == 403  # 没有读权限
    assert client.get(url(kb, doc, "pdf"), headers=h).status_code == 422
    assert client.get(f"/api/knowledge-bases/{kb}/documents/{doc}/export", headers=h).status_code == 200  # 默认 Word


def test_export_empty_doc(client, setup):
    h, _, kb, _, _ = setup
    doc = client.post(f"/api/knowledge-bases/{kb}/documents", headers=h, json={"title": "空文档"}).json()["data"]["id"]
    for fmt in export_service.FORMATS:
        assert client.get(url(kb, doc, fmt), headers=h).status_code == 200
    assert client.get(url(kb, doc, "md"), headers=h).text == "# 空文档\n"
