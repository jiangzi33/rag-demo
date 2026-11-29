from fastapi import APIRouter, Depends, Query
from sqlalchemy import Connection

from app.api.deps import get_current_user
from app.db.session import get_db
from app.models.document_activity import ActivityType
from app.models.user import User
from app.schemas.recent_doc import RecentDocOut
from app.schemas.user import Page, Resp
from app.services import recent_doc_service

router = APIRouter(prefix="/recent-docs", tags=["最近文档"])


@router.get("", response_model=Resp[Page[RecentDocOut]], summary="我最近浏览 / 编辑 / 评论的文档（每篇一条，按最近一次的时间倒序）")
def list_mine(
    type: ActivityType = Query(ActivityType.VIEW, description="view-浏览 edit-编辑 comment-评论"),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Connection = Depends(get_db),
):
    return Resp(data=recent_doc_service.list_mine(db, user, type, page, size))


@router.delete("/{type}", response_model=Resp[None], summary="清空我的浏览 / 编辑记录（评论记录不能清空）")
def clear(type: ActivityType, user: User = Depends(get_current_user), db: Connection = Depends(get_db)):
    recent_doc_service.clear(db, user, type)
    return Resp(message="已清空")


@router.delete("/{type}/{doc_id}", response_model=Resp[None], summary="删除一条浏览 / 编辑记录（不影响文档本身）")
def remove(type: ActivityType, doc_id: int, user: User = Depends(get_current_user), db: Connection = Depends(get_db)):
    recent_doc_service.remove(db, user, type, doc_id)
    return Resp(message="已删除")
