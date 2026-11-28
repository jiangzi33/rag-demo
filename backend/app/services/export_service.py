"""
导出文档：把正文（编辑器产生的富文本 HTML）转换成可下载的文件。

- Word（.docx）：用 python-docx 逐个转换块（标题、段落、列表、引用、代码块、表格、分割线、待办）和行内格式
  （加粗、斜体、下划线、删除线、上下标、行内代码、文字颜色、字号、链接、对齐）；本站上传的图片嵌入文件
- Markdown（.md）：用 markdownify 转换，本站图片换成完整地址（/uploads 无需登录即可访问）
- 网页（.html）：独立的 HTML 文件，带基础排版样式，本站图片以 base64 内嵌，离线也能打开；前端打印成 PDF 也用它

外部图片（http/https）不会由服务端下载（避免服务端请求任意地址）：Word 中写成图片链接，Markdown / HTML 保留原地址。
"""
import base64
import html
import io
import logging
import mimetypes
import re
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import quote

import docx
from bs4 import BeautifulSoup, NavigableString, Tag
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from docx.text.paragraph import Paragraph
from markdownify import markdownify

from app.core.config import settings
from app.models.document import Document

logger = logging.getLogger(__name__)

FORMATS = {
    "docx": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
    "md": ("text/markdown; charset=utf-8", ".md"),
    "html": ("text/html; charset=utf-8", ".html"),
}

UPLOAD_URL_PREFIX = "/uploads/"
_BLOCK_TAGS = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table", "hr"}
_SPACE = re.compile(r"\s+")
_UNSAFE_FILENAME = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')
_ALIGN = {"center": WD_ALIGN_PARAGRAPH.CENTER, "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY}
_CODE_FONT = "Consolas"
_BODY_FONT = "Microsoft YaHei"
_MAX_IMAGE_WIDTH = Cm(15)  # A4 去掉页边距后的可用宽度


def export(doc: Document, fmt: str, base_url: str) -> tuple[bytes, str, str]:
    """返回 (文件内容, Content-Type, 文件名)。base_url 为站点地址（如 http://host:8000/），用于 Markdown 中的图片地址。"""
    media_type, ext = FORMATS[fmt]
    if fmt == "docx":
        data = to_docx(doc.title, doc.content)
    elif fmt == "md":
        data = to_markdown(doc.title, doc.content, base_url).encode()
    else:
        data = to_html(doc.title, doc.content).encode()
    return data, media_type, filename(doc.title) + ext


def filename(title: str) -> str:
    """文档标题作为文件名，去掉各系统文件名中不允许的字符。"""
    return _UNSAFE_FILENAME.sub("_", title).strip(" .") or "document"


def content_disposition(name: str) -> str:
    """中文文件名按 RFC 5987 编码（filename*），filename 为不支持时的 ASCII 备用名。"""
    path = Path(name)
    ascii_stem = path.stem.encode("ascii", "ignore").decode().strip(" ._") or "document"
    ascii_name = ascii_stem + path.suffix
    return f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(name)}'


def local_image(src: str) -> Path | None:
    """本站上传的图片对应的本地文件；不是本站图片、文件不存在或路径越界时返回 None。"""
    if not src.startswith(UPLOAD_URL_PREFIX):
        return None
    root = settings.UPLOAD_DIR.resolve()
    path = (root / src[len(UPLOAD_URL_PREFIX):].split("?")[0]).resolve()
    return path if path.is_relative_to(root) and path.is_file() else None


def _soup(content: str) -> BeautifulSoup:
    return BeautifulSoup(content or "", "html.parser")


def _style(el: Tag, name: str) -> str | None:
    for decl in (el.get("style") or "").split(";"):
        key, _, value = decl.partition(":")
        if key.strip().lower() == name:
            return value.strip()
    return None


# ==================== Markdown ====================

def to_markdown(title: str, content: str, base_url: str) -> str:
    soup = _soup(content)
    for img in soup.find_all("img"):
        if (src := img.get("src", "")).startswith(UPLOAD_URL_PREFIX):
            img["src"] = base_url.rstrip("/") + src
    # 待办：复选框换成 Markdown 任务列表的标记
    for todo in soup.find_all("div", attrs={"data-w-e-type": "todo"}):
        box = todo.find("input")
        mark = "[x] " if box is not None and box.has_attr("checked") else "[ ] "
        if box is not None:
            box.decompose()
        todo.insert(0, NavigableString("- " + mark))
    body = markdownify(
        str(soup), heading_style="ATX", bullets="-", escape_underscores=False,
        code_language_callback=lambda el: _code_language(el),
    )
    body = re.sub(r"\n{3,}", "\n\n", body).strip()
    return f"# {title}\n\n{body}\n" if body else f"# {title}\n"


def _code_language(pre: Tag) -> str:
    code = pre.find("code")
    for cls in (code.get("class") or []) if code else []:
        if cls.startswith("language-"):
            return cls.removeprefix("language-")
    return ""


# ==================== HTML ====================

HTML_STYLE = """
body { max-width: 860px; margin: 40px auto; padding: 0 24px; color: #1f2328; font: 15px/1.75 -apple-system, "PingFang SC",
  "Microsoft YaHei", sans-serif; }
h1.doc-title { font-size: 28px; margin-bottom: 24px; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; margin: 12px 0; }
th, td { border: 1px solid #d0d7de; padding: 6px 12px; }
th { background: #f6f8fa; }
blockquote { margin: 12px 0; padding: 4px 16px; border-left: 4px solid #d0d7de; color: #59636e; }
pre { padding: 12px 16px; border-radius: 6px; background: #f6f8fa; overflow-x: auto; }
code { font-family: Consolas, Menlo, monospace; font-size: 13px; }
:not(pre) > code { padding: 2px 4px; border-radius: 4px; background: #f6f8fa; }
@media print { body { margin: 0; max-width: none; } pre { white-space: pre-wrap; } }
"""


def to_html(title: str, content: str) -> str:
    soup = _soup(content)
    for img in soup.find_all("img"):
        if path := local_image(img.get("src", "")):
            mime = mimetypes.guess_type(path.name)[0] or "image/png"
            img["src"] = f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"
    t = html.escape(title)
    return (
        f'<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
        f'<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>{t}</title>\n'
        f"<style>{HTML_STYLE}</style>\n</head>\n<body>\n<h1 class=\"doc-title\">{t}</h1>\n{soup}\n</body>\n</html>\n"
    )


# ==================== Word ====================

@dataclass(frozen=True)
class _Fmt:
    """行内格式，随标签嵌套逐层叠加。"""
    bold: bool = False
    italic: bool = False
    underline: bool = False
    strike: bool = False
    code: bool = False
    sup: bool = False
    sub: bool = False
    color: RGBColor | None = None
    size: Pt | None = None
    link: str | None = None


def to_docx(title: str, content: str) -> bytes:
    writer = _DocxWriter(title)
    writer.blocks(_soup(content))
    buf = io.BytesIO()
    writer.doc.save(buf)
    return buf.getvalue()


def _color(value: str | None) -> RGBColor | None:
    if not value:
        return None
    if m := re.fullmatch(r"#([0-9a-f]{6})", value.strip(), re.IGNORECASE):
        return RGBColor.from_string(m.group(1).upper())
    if m := re.fullmatch(r"#([0-9a-f]{3})", value.strip(), re.IGNORECASE):
        return RGBColor.from_string("".join(c * 2 for c in m.group(1)).upper())
    if m := re.fullmatch(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)[^)]*\)", value.strip(), re.IGNORECASE):
        return RGBColor(*(min(int(v), 255) for v in m.groups()))
    return None


def _size(value: str | None) -> Pt | None:
    if value and (m := re.fullmatch(r"(\d+(?:\.\d+)?)px", value.strip())):
        return Pt(float(m.group(1)) * 0.75)  # 1px = 0.75pt
    return None


def _set_east_asian_font(target, name: str) -> None:
    """中文字体需要单独设置 eastAsia，否则 Word 中的中文仍显示为默认字体。"""
    target.font.name = name
    rpr = target._element.get_or_add_rPr()  # 样式（w:style）和文字块（w:r）都有 rPr
    fonts = rpr.find(qn("w:rFonts"))
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        rpr.append(fonts)
    fonts.set(qn("w:eastAsia"), name)


def _shade(paragraph: Paragraph, fill: str) -> None:
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:fill"), fill)
    paragraph._p.get_or_add_pPr().append(shd)


def _bottom_border(paragraph: Paragraph) -> None:
    border = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for k, v in {"val": "single", "sz": "6", "space": "1", "color": "D0D7DE"}.items():
        bottom.set(qn(f"w:{k}"), v)
    border.append(bottom)
    paragraph._p.get_or_add_pPr().append(border)


class _DocxWriter:
    def __init__(self, title: str):
        self.doc = docx.Document()
        self.doc.core_properties.title = title
        normal = self.doc.styles["Normal"]
        _set_east_asian_font(normal, _BODY_FONT)
        normal.font.size = Pt(11)
        for i in range(1, 10):  # 标题样式默认是英文字体，中文标题也换成正文字体
            _set_east_asian_font(self.doc.styles[f"Heading {i}"], _BODY_FONT)
        _set_east_asian_font(self.doc.styles["Title"], _BODY_FONT)
        self.doc.add_heading(title, level=0)

    # ---------- 块 ----------

    def blocks(self, parent: Tag, quote: bool = False) -> None:
        """转换 parent 的子节点；连续的文字和行内标签合并为一个段落。"""
        inline: list = []

        def flush():
            if any(not isinstance(n, NavigableString) or n.strip() for n in inline):
                self.paragraph(inline, style="Quote" if quote else None)
            inline.clear()

        for node in parent.children:
            if isinstance(node, Tag) and (node.name in _BLOCK_TAGS or (node.name == "img" and not inline)):
                flush()
                self.block(node, quote)
            elif isinstance(node, (Tag, NavigableString)) and not getattr(node, "name", None) == "script":
                inline.append(node)
        flush()

    def block(self, el: Tag, quote: bool = False) -> None:
        name = el.name
        if name in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self.paragraph(el.contents, heading=int(name[1]), align_from=el)
        elif name == "div" and el.get("data-w-e-type") == "todo":
            box = el.find("input")
            mark = "☑ " if box is not None and box.has_attr("checked") else "☐ "
            self.paragraph([NavigableString(mark), *el.contents], align_from=el)
        elif name in ("p", "div"):
            if any(isinstance(c, Tag) and c.name in _BLOCK_TAGS for c in el.children):
                self.blocks(el, quote)  # 包含块级子元素的容器
            else:
                self.paragraph(el.contents, style="Quote" if quote else None, align_from=el)
        elif name in ("ul", "ol"):
            self.list(el, 1)
        elif name == "li":  # 不在列表中的列表项
            self.paragraph(el.contents)
        elif name == "blockquote":
            self.blocks(el, quote=True)
        elif name == "pre":
            self.code(el)
        elif name == "table":
            self.table(el)
        elif name == "hr":
            _bottom_border(self.doc.add_paragraph())
        elif name == "img":
            self.paragraph([el])

    def list(self, el: Tag, level: int) -> None:
        # python-docx 默认模板只有 3 级列表样式，更深的层级按第 3 级显示
        base = "List Number" if el.name == "ol" else "List Bullet"
        style = base if level == 1 else f"{base} {min(level, 3)}"
        for li in el.find_all("li", recursive=False):
            nested = [c for c in li.children if isinstance(c, Tag) and c.name in ("ul", "ol")]
            self.paragraph([c for c in li.children if c not in nested], style=style)
            for sub in nested:
                self.list(sub, level + 1)

    def code(self, el: Tag) -> None:
        p = self.doc.add_paragraph()
        _shade(p, "F6F8FA")
        lines = el.get_text().strip("\n").split("\n")
        for i, line in enumerate(lines):
            run = p.add_run(line)
            _set_east_asian_font(run, _CODE_FONT)
            run.font.size = Pt(10)
            if i < len(lines) - 1:
                run.add_break()

    def table(self, el: Tag) -> None:
        rows = [tr for tr in el.find_all("tr") if tr.find_parent("table") is el]
        if not rows:
            return
        cells = [[c for c in tr.find_all(["td", "th"], recursive=False)] for tr in rows]
        span = lambda c: max(int(c.get("colspan") or 1), 1) if str(c.get("colspan") or "1").isdigit() else 1  # noqa: E731
        width = max(sum(span(c) for c in row) for row in cells) or 1
        table = self.doc.add_table(rows=len(rows), cols=width)
        table.style = "Table Grid"
        for r, row in enumerate(cells):
            col = 0
            for c in row:
                if col >= width:
                    break
                cell = table.cell(r, col)
                n = min(span(c), width - col)
                if n > 1:  # 合并单元格只处理横向（colspan）
                    cell = cell.merge(table.cell(r, col + n - 1))
                self.runs(cell.paragraphs[0], c.contents, _Fmt(bold=c.name == "th"))
                col += n

    # ---------- 段落和行内格式 ----------

    def paragraph(self, nodes: list, style: str | None = None, heading: int = 0, align_from: Tag | None = None) -> Paragraph:
        p = self.doc.add_heading(level=heading) if heading else self.doc.add_paragraph(style=style)
        if align_from is not None and (align := _ALIGN.get((_style(align_from, "text-align") or "").lower())):
            p.alignment = align
        self.runs(p, nodes, _Fmt())
        return p

    def runs(self, p: Paragraph, nodes: list, fmt: _Fmt) -> None:
        for node in nodes:
            if isinstance(node, NavigableString):
                text = _SPACE.sub(" ", str(node))
                if text.strip() or (text and p.runs):  # 段首的空白不输出
                    self.text(p, text, fmt)
            elif isinstance(node, Tag):
                self.inline(p, node, fmt)

    def inline(self, p: Paragraph, el: Tag, fmt: _Fmt) -> None:
        name = el.name
        if name == "br":
            p.add_run().add_break()
            return
        if name == "img":
            self.image(p, el)
            return
        if name == "input":
            return
        if name in ("strong", "b"):
            fmt = replace(fmt, bold=True)
        elif name in ("em", "i"):
            fmt = replace(fmt, italic=True)
        elif name == "u":
            fmt = replace(fmt, underline=True)
        elif name in ("s", "del"):
            fmt = replace(fmt, strike=True)
        elif name == "code":
            fmt = replace(fmt, code=True)
        elif name == "sup":
            fmt = replace(fmt, sup=True)
        elif name == "sub":
            fmt = replace(fmt, sub=True)
        elif name == "a" and re.match(r"^(https?|mailto):", el.get("href", ""), re.IGNORECASE):
            fmt = replace(fmt, link=el["href"])
        fmt = replace(fmt, color=_color(_style(el, "color")) or fmt.color, size=_size(_style(el, "font-size")) or fmt.size)
        self.runs(p, el.contents, fmt)

    def text(self, p: Paragraph, text: str, fmt: _Fmt) -> None:
        if fmt.link:
            self.hyperlink(p, text, fmt)
            return
        run = p.add_run(text)
        run.bold, run.italic, run.underline = fmt.bold or None, fmt.italic or None, fmt.underline or None
        run.font.strike = fmt.strike or None
        run.font.superscript, run.font.subscript = fmt.sup or None, fmt.sub or None
        if fmt.color:
            run.font.color.rgb = fmt.color
        if fmt.size:
            run.font.size = fmt.size
        if fmt.code:
            _set_east_asian_font(run, _CODE_FONT)

    def hyperlink(self, p: Paragraph, text: str, fmt: _Fmt) -> None:
        """python-docx 没有插入超链接的接口，直接构造 w:hyperlink 元素。"""
        r_id = p.part.relate_to(fmt.link, RELATIONSHIP_TYPE.HYPERLINK, is_external=True)
        link = OxmlElement("w:hyperlink")
        link.set(qn("r:id"), r_id)
        run = OxmlElement("w:r")
        rpr = OxmlElement("w:rPr")
        color = OxmlElement("w:color")
        color.set(qn("w:val"), "0563C1")
        underline = OxmlElement("w:u")
        underline.set(qn("w:val"), "single")
        rpr.extend([color, underline])
        if fmt.bold:
            rpr.append(OxmlElement("w:b"))
        t = OxmlElement("w:t")
        t.text = text
        t.set(qn("xml:space"), "preserve")
        run.extend([rpr, t])
        link.append(run)
        p._p.append(link)

    def image(self, p: Paragraph, el: Tag) -> None:
        src = el.get("src", "")
        path = local_image(src)
        if path is None:  # 外部图片不下载，保留为链接
            if src.startswith(("http://", "https://")):
                self.text(p, f"[图片: {el.get('alt') or src}]", _Fmt(link=src))
            return
        try:
            run = p.add_run()
            shape = run.add_picture(str(path))
            if shape.width > _MAX_IMAGE_WIDTH:  # 按比例缩小到页面宽度
                shape.height = int(shape.height * _MAX_IMAGE_WIDTH / shape.width)
                shape.width = _MAX_IMAGE_WIDTH
        except Exception as e:  # 图片损坏或 python-docx 不支持的格式（如 webp）
            logger.info("导出时跳过图片 %s：%s", src, e)
            if el.get("alt"):
                self.text(p, f"[图片: {el['alt']}]", _Fmt())
