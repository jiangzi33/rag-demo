from fastapi import APIRouter, Depends
from sqlalchemy import Connection

from app.api.deps import get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.comment import CommentIn, CommentListOut, CommentOut
from app.schemas.user import Resp
from app.services import comment_service

router = APIRouter(prefix="/knowledge-bases/{kb_id}/documents/{doc_id}/comments", tags=["评论"])


@router.get("", response_model=Resp[CommentListOut], summary="文档的评论区（顶层评论按时间倒序，回复按时间正序，需要读权限）")
def list_comments(kb_id: int, doc_id: int, user: User = Depends(get_current_user), db: Connection = Depends(get_db)):
    return Resp(data=comment_service.list_by_doc(db, user, kb_id, doc_id))


@router.post("", response_model=Resp[CommentOut], summary="发表评论 / 划词评论 / 回复（需要读权限）")
def create(kb_id: int, doc_id: int, body: CommentIn, user: User = Depends(get_current_user), db: Connection = Depends(get_db)):
    return Resp(data=comment_service.create(db, user, kb_id, doc_id, body))


@router.delete("/{comment_id}", response_model=Resp[None], summary="删除评论（本人或文档管理者；删除顶层评论会一并删除其回复）")
def delete(kb_id: int, doc_id: int, comment_id: int, user: User = Depends(get_current_user), db: Connection = Depends(get_db)):
    comment_service.delete(db, user, kb_id, doc_id, comment_id)
    return Resp(message="删除成功")
