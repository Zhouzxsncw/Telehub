from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from ..auth import AuthUser, create_access_token, get_current_user, verify_password
from ..db import SessionLocal
from ..models import User
from ..schemas import LoginRequest, LoginResponse, UserInfo

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/login", response_model=LoginResponse)
async def login(req: LoginRequest) -> LoginResponse:
    username = req.username.strip()
    if not username or not req.password:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_CREDENTIALS", "message": "请输入账号与密码"},
        )
    with SessionLocal() as db:
        user = db.execute(select(User).where(User.username == username)).scalar_one_or_none()
        if user is None or not verify_password(req.password, user.password_hash):
            raise HTTPException(
                status_code=401,
                detail={"code": "INVALID_CREDENTIALS", "message": "账号或密码不正确"},
            )
        auth_user = AuthUser(id=user.id, username=user.username, role=user.role)
        token = create_access_token(auth_user)
        return LoginResponse(
            token=token,
            user=UserInfo(id=user.id, username=user.username, role=user.role.value),
        )


@router.get("/me", response_model=UserInfo)
async def me(user: AuthUser = Depends(get_current_user)) -> UserInfo:
    return UserInfo(id=user.id, username=user.username, role=user.role.value)
