"""Password-only accounts for Cipher's local PostgreSQL installation."""

from __future__ import annotations

import hashlib
import hmac
import re
from secrets import token_bytes, token_urlsafe
from time import monotonic
from uuid import uuid4

import psycopg
from anyio import CapacityLimiter, to_thread
from fastapi import HTTPException, Request, Response

from .account_auth import (SESSION_COOKIE, SESSION_TTL, AccountAuth, Session,
                           account_details, cookie_key, secret_hash)

password_workers = CapacityLimiter(2)
REMEMBER_TTL = 30 * 24 * 3600


def derive_password(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode("utf-8", errors="surrogatepass"), salt=salt,
                          n=2**17, r=8, p=1, maxmem=160 * 1024 * 1024, dklen=32)


class PostgresAuth(AccountAuth):
    kind = "postgres"

    def __init__(self, dsn: str, origin: str, migration_email: str, migration_workspace: str,
                 migration_key: str):
        super().__init__("", "", origin)
        options = psycopg.conninfo.conninfo_to_dict(dsn)
        if options.get("host") != "127.0.0.1" or options.get("hostaddr") not in (None, "127.0.0.1"):
            raise ValueError("Cipher local accounts require PostgreSQL on 127.0.0.1.")
        if migration_workspace and (
            not re.fullmatch(r"(?:[0-9a-f]{32}|account-[0-9a-f]{64})", migration_workspace)
            or not migration_email or not migration_key
        ):
            raise ValueError("Invalid existing workspace configuration.")
        self.dsn = dsn
        self.migration_email = migration_email
        self.migration_workspace = migration_workspace
        self.migration_key = migration_key

    def initialize(self):
        with psycopg.connect(self.dsn, connect_timeout=5) as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS cipher_accounts (
                    id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL,
                    workspace_id TEXT UNIQUE NOT NULL,
                    password_salt BYTEA NOT NULL, password_hash BYTEA NOT NULL
                )
            """)

            db.execute("""
                CREATE TABLE IF NOT EXISTS cipher_sessions (
                    token_hash TEXT PRIMARY KEY,
                    account_id UUID NOT NULL REFERENCES cipher_accounts(id) ON DELETE CASCADE,
                    expires_at TIMESTAMPTZ NOT NULL
                )
            """)
            db.execute("DELETE FROM cipher_sessions WHERE expires_at <= now()")

    async def session(self, request: Request) -> Session | None:
        key = cookie_key(request, SESSION_COOKIE)
        if not key or key in self.sessions:
            return await super().session(request)

        def lookup():
            with psycopg.connect(self.dsn, connect_timeout=5) as db:
                row = db.execute("""
                    SELECT a.id, a.email, a.workspace_id
                    FROM cipher_sessions s JOIN cipher_accounts a ON a.id = s.account_id
                    WHERE s.token_hash = %s AND s.expires_at > now()
                """, (key,)).fetchone()
            return self._local_session(str(row[0]), row[1], row[2]) if row else None

        return await self._run(lookup)

    async def revoke(self, key: str) -> None:
        def remove():
            with psycopg.connect(self.dsn, connect_timeout=5) as db:
                db.execute("DELETE FROM cipher_sessions WHERE token_hash = %s", (key,))

        if key and key not in self.sessions:
            await self._run(remove)
        self.sessions.pop(key, None)

    async def sign_in_local(self, request: Request, response: Response, session: Session,
                            remember: bool) -> dict:
        await self.revoke(cookie_key(request, SESSION_COOKIE))
        token = token_urlsafe(32)
        key = secret_hash(token)
        if remember:
            def save():
                with psycopg.connect(self.dsn, connect_timeout=5) as db:
                    db.execute("""
                        INSERT INTO cipher_sessions (token_hash, account_id, expires_at)
                        VALUES (%s, %s, now() + make_interval(secs => %s))
                    """, (key, session.user["id"], REMEMBER_TTL))

            await self._run(save)
        else:
            self.prune()
            self.sessions[key] = session
        response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="strict",
                            max_age=REMEMBER_TTL if remember else None, path="/")
        return {"account": account_details(session.user)}

    async def register(self, email: str, password: str, claim: str) -> Session:
        account_id = uuid4()
        workspace = "local-" + account_id.hex
        if self.migration_workspace and email == self.migration_email:
            if not hmac.compare_digest(claim.encode(), self.migration_key.encode()):
                raise HTTPException(403, "Create this account in the Cipher desktop app to open its existing workspace.")
            workspace = self.migration_workspace

        def insert():
            salt = token_bytes(16)
            digest = derive_password(password, salt)
            with psycopg.connect(self.dsn, connect_timeout=5) as db:
                return db.execute("""
                    INSERT INTO cipher_accounts VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (email) DO NOTHING RETURNING id
                """, (account_id, email, workspace, salt, digest)).fetchone()

        if not await self._run(insert):
            raise HTTPException(409, "This email already has a local account. Sign in instead.")
        return self._local_session(str(account_id), email, workspace)

    async def authenticate(self, email: str, password: str) -> Session | None:
        def read():
            with psycopg.connect(self.dsn, connect_timeout=5) as db:
                row = db.execute("""
                    SELECT id, workspace_id, password_salt, password_hash
                    FROM cipher_accounts WHERE email = %s
                """, (email,)).fetchone()
            salt, expected = row[2:] if row else (bytes(16), bytes(32))
            if hmac.compare_digest(derive_password(password, salt), expected) and row:
                return self._local_session(str(row[0]), email, row[1])
            return None

        return await self._run(read)

    def workspace_id(self, session: Session) -> str:
        return session.user["workspace_id"]

    @staticmethod
    def _local_session(account_id: str, email: str, workspace: str) -> Session:
        user = {"id": account_id, "email": email, "workspace_id": workspace}
        return Session(user, "", "", float("inf"), monotonic() + SESSION_TTL)

    @staticmethod
    async def _run(operation):
        try:
            return await to_thread.run_sync(operation, limiter=password_workers)
        except psycopg.Error as exc:
            raise HTTPException(503, "Cipher could not reach its local accounts database.") from exc
