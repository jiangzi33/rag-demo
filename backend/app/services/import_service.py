"""
导入外部文件为知识库文档：把文件转换成编辑器使用的富文本 HTML，再按新建文档的流程保存（切分块、后台向量化）。

支持的格式：
- Word（.docx）：用 mammoth 转换，保留标题、列表、表格、加粗 / 斜体、链接；内嵌图片保存到知识库的图片目录
  （.doc 为旧的二进制格式，需另存为 .docx 后导入）
- Markdown（.md / .markdown）：支持表格、代码块等扩展语法，去掉开头的 YAML front matter
- 网页（.html / .htm）：只取 <body> 中的内容，base64 内嵌的图片同样保存为文件
- 纯文本（.txt）：空行分段，自动识别编码（UTF-8 / GBK 等）
- PDF（.pdf）：只提取文字（不含图片和版式），按句末标点把被换行切断的段落重新拼接；扫描件没有文字层，无法导入

所有格式最后都经过 clean_html 白名单过滤；无法访问的图片（相对路径、本地文件等）直接去掉。
"""
import base64
import binascii
import html
import io
import logging
import re
from pathlib import PurePath

import mammoth
import markdown
from charset_normalizer import from_bytes
from pydantic import ValidationError
from pypdf import PdfReader
from sqlalchemy import Connection

from app.core.config import settings
from app.core.exceptions import BizError, ErrorCode
from app.core.html_sanitizer import clean_html
from app.models.document import Document
from app.models.user import User
from app.schemas.document import DocumentIn
from app.services import access_service as access
from app.services import document_service as doc_service
from app.services.access_service import Level

logger = logging.getLogger(__name__)

SUPPORTED_EXTENSIONS = {".docx", ".md", ".markdown", ".html", ".htm", ".txt", ".pdf"}
DEFAULT_TITLE = "导入的文档"

_IMG = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_SRC = re.compile(r"""\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.IGNORECASE)
_DATA_IMAGE = re.compile(r"^data:image/[\w.+-]+;base64,(.+)$", re.IGNORECASE | re.DOTALL)
_BODY = re.compile(r"<body\b[^>]*>(.*?)(?:</body>|$)", re.IGNORECASE | re.DOTALL)
_FRONT_MATTER = re.compile(r"\A---\s*\n.*?\n---\s*(?:\n|\Z)", re.DOTALL)
_BLANK_LINES = re.compile(r"\n\s*\n")
_SENTENCE_END = set("。！？!?.:：;；…”」』）)")


# ==================== 入口 ====================

def import_file(
    conn: Connection, user: User, kb_id: int, filename: str, data: bytes, title: str | None = None,
) -> tuple[Document, Level]:
    """把上传的文件导入为知识库中的新文档，返回同 document_service.create。"""
    access.require_kb(conn, user, kb_id, Level.WRITE)  # 先校验权限，避免无权限时也保存了文件中的图片
    ext = PurePath(filename).suffix.lower()
    if ext == ".doc":
        raise BizError("暂不支持 .doc 格式，请在 Word 中另存为 .docx 后导入", ErrorCode.FILE_INVALID)
    if ext not in SUPPORTED_EXTENSIONS:
        raise BizError("仅支持导入 docx / md / txt / html / pdf 格式的文件", ErrorCode.FILE_INVALID)
    if not data:
        raise BizError("文件是空的", ErrorCode.FILE_INVALID)
    if len(data) > settings.IMPORT_MAX_BYTES:
        raise BizError(f"文件不能超过 {settings.IMPORT_MAX_BYTES // 1024 // 1024}MB", ErrorCode.FILE_INVALID)

    content = convert(conn, user, kb_id, ext, data)
    if not content:
        tip = "（扫描件没有文字层，需要先做文字识别）" if ext == ".pdf" else ""
        raise BizError(f"没有从文件中提取到内容{tip}", ErrorCode.FILE_INVALID)
    try:
        body = DocumentIn(title=(title or "").strip() or default_title(filename), content=content)
    except ValidationError:
        raise BizError("文件内容过长，请拆分后再导入", ErrorCode.FILE_INVALID)
    return doc_service.create(conn, user, kb_id, body)


def default_title(filename: str) -> str:
    """文件名去掉扩展名作为标题，超长时截断。"""
    return PurePath(filename).stem.strip()[:128].strip() or DEFAULT_TITLE


def convert(conn: Connection, user: User, kb_id: int, ext: str, data: bytes) -> str:
    """文件转换成过滤后的正文 HTML；没有内容时返回空字符串。"""
    try:
        if ext == ".docx":
            raw = docx_to_html(data, lambda image: _save_image(conn, user, kb_id, image))
        elif ext in (".md", ".markdown"):
            raw = markdown_to_html(decode_text(data))
        elif ext in (".html", ".htm"):
            raw = html_body(decode_text(data))
        elif ext == ".txt":
            raw = text_to_html(decode_text(data))
        else:
            raw = pdf_to_html(data)
    except BizError:
        raise
    except Exception as e:  # 文件损坏、扩展名与实际格式不符等
        logger.info("导入文件解析失败（%s）：%s", ext, e)
        raise BizError("文件已损坏或格式不正确，无法解析", ErrorCode.FILE_INVALID)
    content = clean_html(_fix_images(raw, lambda image: _save_image(conn, user, kb_id, image))).strip()
    return "" if _is_empty(content) else content


def _is_empty(content: str) -> bool:
    text = re.sub(r"<[^>]+>", "", content)
    return not html.unescape(text).strip() and not re.search(r"<(img|table|hr)\b", content)


# ==================== 各格式转换 ====================

def decode_text(data: bytes) -> str:
    """文本文件解码：依次尝试 UTF-8（含 BOM）、GB18030（兼容 GBK / GB2312），都不是时自动识别编码（Big5 等）。
    自动识别对短文本不可靠（几个汉字的 GBK 文本会被认成 UTF-16），所以先尝试中文文档最常见的两种编码。"""
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    best = from_bytes(data).best()
    return str(best) if best else data.decode("gb18030", errors="replace")


def docx_to_html(data: bytes, save_image) -> str:
    """save_image(bytes) 返回图片地址，不支持的图片（如 emf）返回 None，转换结果中去掉。"""
    def convert_image(image):
        with image.open() as f:
            url = save_image(f.read())
        return {"src": url or "", "alt": image.alt_text or ""}

    result = mammoth.convert_to_html(io.BytesIO(data), convert_image=mammoth.images.img_element(convert_image))
    return result.value


def markdown_to_html(text: str) -> str:
    text = _FRONT_MATTER.sub("", text.lstrip("﻿"), count=1)
    return markdown.markdown(text, extensions=["extra", "sane_lists"])


def html_body(text: str) -> str:
    m = _BODY.search(text)
    return m.group(1) if m else text


def text_to_html(text: str) -> str:
    """空行分段，段内换行保留为 <br>。"""
    paragraphs = (p.strip("\n") for p in _BLANK_LINES.split(text.replace("\r\n", "\n").replace("\r", "\n")))
    return "".join(
        "<p>" + "<br>".join(html.escape(line.rstrip()) for line in p.split("\n")) + "</p>" for p in paragraphs if p.strip()
    )


def pdf_to_html(data: bytes) -> str:
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted and not reader.decrypt(""):
        raise BizError("PDF 已加密，请解除密码保护后再导入", ErrorCode.FILE_INVALID)
    paragraphs = []
    for page in reader.pages:
        paragraphs += pdf_paragraphs(page.extract_text() or "")
    return "".join(f"<p>{html.escape(p)}</p>" for p in paragraphs)


def pdf_paragraphs(text: str) -> list[str]:
    """PDF 提取的文字按版面换行，一段话会被切成多行：上一行不以句末标点结尾时与下一行拼接，空行处分段。"""
    paragraphs, current = [], ""
    for line in text.splitlines():
        line = line.strip()
        if not line:
            if current:
                paragraphs.append(current)
            current = ""
        elif current and current[-1] not in _SENTENCE_END:
            # 英文单词之间补空格，中文直接拼接
            sep = " " if current[-1].isascii() and current[-1].isalnum() and line[0].isascii() else ""
            current += sep + line
        else:
            if current:
                paragraphs.append(current)
            current = line
    if current:
        paragraphs.append(current)
    return paragraphs


# ==================== 图片 ====================

def _save_image(conn: Connection, user: User, kb_id: int, content: bytes) -> str | None:
    """保存到知识库图片目录，返回地址；格式不支持或超过大小限制时返回 None（导入时跳过该图片，不中断导入）。"""
    try:
        return doc_service.save_image(conn, user, kb_id, content)
    except BizError as e:
        logger.info("导入时跳过图片：%s", e.message)
        return None


def _fix_images(raw: str, save_image) -> str:
    """base64 内嵌的图片保存为文件；http(s) 和已上传的图片保留；其余（相对路径、本地文件、空地址）去掉。"""
    def replace(m: re.Match) -> str:
        tag = m.group(0)
        src_match = _SRC.search(tag)
        if not src_match:
            return ""
        src = html.unescape(src_match.group(1) if src_match.group(1) is not None else src_match.group(2)).strip()
        if re.match(r"^(https?://|/uploads/)", src, re.IGNORECASE):
            return tag
        data = _DATA_IMAGE.match(src)
        if data:
            try:
                url = save_image(base64.b64decode(data.group(1), validate=False))
            except (binascii.Error, ValueError):
                url = None
            if url:
                return tag[: src_match.start()] + f'src="{url}"' + tag[src_match.end():]
        return ""

    return _IMG.sub(replace, raw)
