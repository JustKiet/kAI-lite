"""Who can see and manage a document.

Ported from agensus `document_repo.py::_visibility_predicate` and the
upload-scope rules of `features/media/ingestion/controller.py`. agensus
resolved PROJECT/CONVERSATION visibility with subqueries into tables this
service does not have; here the rule is local, because the scope check at
upload (conversation-service: "does the caller own this project or
conversation?") guarantees the uploader owns the scope:

    PERSONAL / PROJECT / CONVERSATION — the owner only
    GROUP — members of that group
    ORG   — members of that organization

Two agensus gaps are closed: a PROJECT or CONVERSATION upload never checked
that the scope was the caller's, and an org admin could edit or delete any
user's PERSONAL document. Managing now requires being able to see it first.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from sqlalchemy import and_, or_
from sqlalchemy.sql.elements import ColumnElement

from knowledge_service.identity import PrincipalRecord
from knowledge_service.types import Document, ScopeType


@dataclass(frozen=True)
class Viewer:
    user_id: str
    organization_id: str | None = None
    group_ids: tuple[str, ...] = ()
    is_org_admin: bool = False
    admin_group_ids: tuple[str, ...] = field(default=())

    @classmethod
    def of(cls, principal: PrincipalRecord) -> "Viewer":
        groups = principal.groups or ()
        return cls(
            user_id=principal.user_id,
            organization_id=principal.organization_id,
            group_ids=tuple(group.group_id for group in groups),
            is_org_admin=principal.org_role == "ORG_ADMIN",
            admin_group_ids=tuple(group.group_id for group in groups if group.role == "GROUP_ADMIN"),
        )


_OWNER_ONLY = (ScopeType.PERSONAL, ScopeType.PROJECT, ScopeType.CONVERSATION)


def visibility_predicate(model, viewer: Viewer) -> ColumnElement[bool]:
    """SQL predicate over a documents table/model with owner_user_id,
    scope_type and scope_id columns."""
    clauses: list[ColumnElement[bool]] = [
        and_(model.owner_user_id == viewer.user_id, model.scope_type.in_([s.value for s in _OWNER_ONLY]))
    ]
    if viewer.organization_id:
        clauses.append(and_(model.scope_type == ScopeType.ORG.value, model.scope_id == viewer.organization_id))
    if viewer.group_ids:
        clauses.append(and_(model.scope_type == ScopeType.GROUP.value, model.scope_id.in_(viewer.group_ids)))
    return or_(*clauses)


def can_see(document: Document, viewer: Viewer) -> bool:
    if document.scope_type in _OWNER_ONLY:
        return document.owner_user_id == viewer.user_id
    if document.scope_type == ScopeType.ORG:
        return bool(viewer.organization_id) and document.scope_id == viewer.organization_id
    return document.scope_id in viewer.group_ids


def can_manage(document: Document, viewer: Viewer) -> bool:
    """Delete it or edit its chunks. Assumes `can_see` already held."""
    if document.owner_user_id == viewer.user_id:
        return True
    if document.scope_type == ScopeType.ORG:
        return viewer.is_org_admin
    if document.scope_type == ScopeType.GROUP:
        return viewer.is_org_admin or document.scope_id in viewer.admin_group_ids
    return False


def can_upload_to(scope_type: ScopeType, scope_id: str | None, viewer: Viewer) -> str | None:
    """None when allowed; otherwise why not. PROJECT / CONVERSATION ownership
    is checked separately, against conversation-service."""
    if scope_type == ScopeType.ORG:
        if not viewer.is_org_admin:
            return "Only organization admins can add organization documents."
        if not viewer.organization_id or (scope_id and scope_id != viewer.organization_id):
            return "You can only add documents to your own organization."
    elif scope_type == ScopeType.GROUP:
        if not scope_id:
            return "A group id is required for group documents."
        if not (viewer.is_org_admin and scope_id in viewer.group_ids) and scope_id not in viewer.admin_group_ids:
            return "Only that group's admins can add group documents."
    elif scope_type in (ScopeType.PROJECT, ScopeType.CONVERSATION) and not scope_id:
        return f"A {scope_type.value.lower()} id is required."
    return None
