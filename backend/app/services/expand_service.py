"""
文档扩写：编辑文档时选中一段内容，结合整篇文档由大模型扩写（流式）。

    check_access(conn, user, kb_id, body.doc_id)             # 在流式响应开始前校验写权限，错误按普通接口返回
    context, truncated = build_context(body.content, body.selection)
    events = stream_expand(client, body.title, context, truncated, body.selection, body.instruction)  # SSE 事件

- 正文用编辑器中当前的内容（可能还没保存），解析成带 Markdown 标记的纯文本作为上下文，不写库
- 全文超过 EXPAND_CONTEXT_CHARS 时，以选中片段在全文中的位置为中心截取前后文；找不到位置时取开头
- 扩写结果为 Markdown，由前端转成 HTML 预览，用户确认后替换选中内容或插入到其后
"""
import json
import logging
import re
from collections.abc import Iterator

from sqlalchemy import Connection

from app.core.config import settings
from app.models.user import User
from app.rag.html_parser import html_to_blocks
from app.rag.llm import ChatError, OpenAIChatClient
from app.services import access_service as access
from app.services.access_service import Level

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """你是企业知识库的写作助手，帮助作者扩写文档中选中的片段。
要求：
1. 结合整篇文档的主题、上下文和术语来扩写，内容要与全文一致，不要与文档其他部分矛盾，也不要重复其他章节已经写过的内容。
2. 保留原片段的核心意思和关键信息，在此基础上补充解释、细节、原因、步骤或示例，使表达更充实、完整，篇幅约为原片段的 2~3 倍。
3. 不要编造具体的数据、版本号、人名、链接等事实；文档中没有依据时，用通用、稳妥的表述。
4. 保持与文档相同的语言、语气和写作风格；原片段是列表、步骤时沿用相应的格式。
5. 只输出扩写后的内容本身，用于直接替换原片段：不要开头语和解释，不要重复文档标题，不要用代码块包裹全文。
   可以使用 Markdown（段落、列表、加粗），除非原片段包含标题，否则不要添加标题。"""

INSTRUCTION_PROMPT = "\n6. 作者的扩写要求：{instruction}。在不违背以上要求的前提下优先满足。"

_SPACE = re.compile(r"\s+")
_PROBE = 30  # 用选中片段去掉空白后的前 30 个字符定位它在全文中的位置


def check_access(conn: Connection, user: User, kb_id: int, doc_id: int | None) -> None:
    """扩写只在编辑时使用：编辑已有文档需要文档写权限，新建文档需要知识库写权限。"""
    if doc_id is None:
        access.require_kb(conn, user, kb_id, Level.WRITE)
    else:
        access.require_doc(conn, user, kb_id, doc_id, Level.WRITE)


def html_to_text(html: str) -> str:
    """正文 HTML 转成纯文本：标题加 # 标记层级，其余块沿用解析器的 Markdown 标记，块之间空一行。"""
    return "\n\n".join(
        f"{'#' * b.level} {b.text}" if b.type == "heading" else b.text for b in html_to_blocks(html)
    )


def locate(text: str, selection: str) -> int:
    """选中片段在全文中的起始位置（忽略空白差异：编辑器取出的选中文字与解析后的换行、空格不完全一致），找不到时返回 -1。"""
    probe = _SPACE.sub("", selection)[:_PROBE]
    if not probe:
        return -1
    # 去掉空白后查找，再换算回原文位置
    positions = [i for i, ch in enumerate(text) if not ch.isspace()]
    found = "".join(text[i] for i in positions).find(probe)
    return positions[found] if found >= 0 else -1


def build_context(html: str, selection: str) -> tuple[str, bool]:
    """作为上下文的全文和是否截取了一部分。"""
    text = html_to_text(html)
    limit = settings.EXPAND_CONTEXT_CHARS
    if len(text) <= limit:
        return text, False
    pos = locate(text, selection)
    if pos < 0:
        return text[:limit] + "\n\n……（后文省略）", True
    # 选中片段居中，前后各留一半；靠近开头或结尾时把剩余的额度让给另一侧
    start = max(0, min(pos + len(selection) // 2 - limit // 2, len(text) - limit))
    end = start + limit
    return ("……（前文省略）\n\n" if start else "") + text[start:end] + ("\n\n……（后文省略）" if end < len(text) else ""), True


def build_messages(title: str, context: str, truncated: bool, selection: str, instruction: str | None = None) -> list[dict]:
    system = SYSTEM_PROMPT + (INSTRUCTION_PROMPT.format(instruction=instruction) if instruction else "")
    what = "文档内容（较长，只截取了选中片段前后的部分）" if truncated else "文档全文"
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": (
            f"文档标题：《{title or '未命名文档'}》\n\n{what}：\n\n{context or '（空）'}\n\n---\n"
            f"需要扩写的片段：\n\n{selection}\n\n---\n请输出扩写后的内容。"
        )},
    ]


def _event(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


def stream_expand(
    client: OpenAIChatClient, title: str, context: str, truncated: bool, selection: str, instruction: str | None = None,
) -> Iterator[str]:
    """SSE 事件流：
    {"type": "context", "truncated": bool}   上下文是否只截取了全文的一部分
    {"type": "delta", "text": "..."}         扩写结果（Markdown）的增量文字
    {"type": "error", "message": "..."}      生成中途出错（已输出的部分保留）
    {"type": "done"}
    """
    yield _event({"type": "context", "truncated": truncated})
    try:
        for text in client.stream(build_messages(title, context, truncated, selection, instruction)):
            yield _event({"type": "delta", "text": text})
    except ChatError as e:
        logger.exception("文档扩写失败")
        yield _event({"type": "error", "message": f"扩写失败：{e}"})
        return
    yield _event({"type": "done"})
