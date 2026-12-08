"""
TeleHub v2.0 统一用户鉴权模块（标准库 scrypt 密码哈希 + HMAC-SHA256 JWT，零额外加密依赖）
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass
from typing import Optional

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select

from .config import settings
from .db import SessionLocal
from .models import User, UserRole


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode((data + pad).encode("ascii"))


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored_hash.split("$", 2)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


@dataclass(frozen=True)
class AuthUser:
    id: int
    username: str
    role: UserRole


def create_access_token(user: AuthUser) -> str:
    now = int(time.time())
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload = _b64url_encode(
        json.dumps(
            {
                "sub": str(user.id),
                "username": user.username,
                "role": user.role.value,
                "iat": now,
                "exp": now + settings.auth_token_ttl_sec,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = hmac.new(settings.auth_secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64url_encode(sig)}"


def decode_access_token(token: str) -> Optional[AuthUser]:
    try:
        parts = token.strip().split(".")
        if len(parts) != 3:
            return None
        header_b64, payload_b64, sig_b64 = parts
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = hmac.new(
            settings.auth_secret.encode("utf-8"), signing_input, hashlib.sha256
        ).digest()
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(actual_sig, expected_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        uid = int(payload["sub"])
        username = str(payload["username"])
        role = UserRole(str(payload["role"]))
        return AuthUser(id=uid, username=username, role=role)
    except Exception:
        return None


def extract_token_from_request(request: Request) -> Optional[str]:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip() or None
    cookie_token = request.cookies.get("telehub_token")
    if cookie_token:
        return cookie_token.strip() or None
    query_token = request.query_params.get("token")
    if query_token:
        return query_token.strip() or None
    return None


def resolve_user_from_token(token: Optional[str]) -> Optional[AuthUser]:
    if not token:
        return None
    parsed = decode_access_token(token)
    if parsed is None:
        return None
    with SessionLocal() as db:
        user = db.execute(select(User).where(User.id == parsed.id)).scalar_one_or_none()
        if user is None:
            return None
        return AuthUser(id=user.id, username=user.username, role=user.role)


def get_optional_user(request: Request) -> Optional[AuthUser]:
    return resolve_user_from_token(extract_token_from_request(request))


def get_current_user(user: Optional[AuthUser] = Depends(get_optional_user)) -> AuthUser:
    if user is None:
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED", "message": "未登录或登录凭证已过期，请重新登录"},
        )
    return user


def require_non_viewer(user: AuthUser = Depends(get_current_user)) -> AuthUser:
    if user.role == UserRole.VIEWER:
        raise HTTPException(
            status_code=403,
            detail={"code": "FORBIDDEN", "message": "只读账号无权执行控制或资源占用操作"},
        )
    return user


def require_admin(user: AuthUser = Depends(get_current_user)) -> AuthUser:
    if user.role != UserRole.ADMIN:
        raise HTTPException(
            status_code=403,
            detail={"code": "ADMIN_REQUIRED", "message": "该操作仅限管理员执行"},
        )
    return user
