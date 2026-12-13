"""Cipher's local session and browser handoff for Supabase Auth."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from asyncio import Lock
from dataclasses import dataclass, field
from functools import lru_cache
from secrets import token_urlsafe
from time import monotonic
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request as URLRequest, build_opener
from uuid import UUID

from anyio import to_thread
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, SecretStr

from .sign_in_page import callback_page

router = APIRouter(prefix="/api/auth", include_in_schema=False)
SESSION_COOKIE = "cipher_account"
BROWSER_COOKIE = "cipher_auth_flow"
FLOW_TTL = 600
SESSION_TTL = 12 * 3600
SOCIAL_HOSTS = {"google": "accounts.google.com", "apple": "appleid.apple.com"}
SIGN_IN_METHODS = {"email", *SOCIAL_HOSTS}
FLOW_ID = re.compile(r"[A-Za-z0-9_-]{43}")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass
class Session:
    user: dict
    access_token: str = field(repr=False)
    refresh_token: str = field(repr=False)
    access_expiry: float
    expiry: float
    lock: Lock = field(default_factory=Lock, repr=False)


@dataclass
class ConnectionFlow:
    browser: str
    verifier: str = field(repr=False)
    destination: str
    provider: str
    expiry: float
    session_id: str | None = field(repr=False)
    state: str = "pending"
    result: Session | None = None


def secret_hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def cookie_key(request: Request, name: str) -> str:
    token = request.cookies.get(name, "")
    return secret_hash(token) if FLOW_ID.fullmatch(token) else ""


def user_id(user: dict) -> str:
    try:
        if user.get("is_anonymous"):
            raise ValueError
        return str(UUID(user["id"]))
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise HTTPException(401, "Cipher could not verify this account.") from exc


def account_details(user: dict) -> dict:
    identities = []
    for identity in user.get("identities") or []:
        provider, identifier = identity.get("provider"), identity.get("identity_id")
        if provider in SIGN_IN_METHODS and isinstance(identifier, str):
            identities.append({
                "id": identifier, "provider": provider,
                "email": (identity.get("identity_data") or {}).get("email"),
            })
    email = user.get("email") or ""
    metadata = user.get("user_metadata") or {}
    name = next((value.strip()[:80] for value in (metadata.get("full_name"), metadata.get("name"), email.split("@")[0])
                 if isinstance(value, str) and value.strip()), "")
    return {"email": email, "name": name, "identities": identities}


class AccountAuth:
    kind = "supabase"

    def __init__(self, project_url: str, publishable_key: str, origin: str):
        self.project_url = project_url
        self.origin = origin
        self.key = publishable_key
        self.sessions: dict[str, Session] = {}
        self.flows: dict[str, ConnectionFlow] = {}
        self.attempts: dict[tuple[str, str], tuple[float, int]] = {}

    async def provider_request(self, method: str, path: str, *, body: dict | None = None,
                               access_token: str | None = None) -> dict:
        def fetch():
            headers = {"apikey": self.key, "Accept": "application/json"}
            if body is not None:
                headers["Content-Type"] = "application/json"
            if access_token:
                headers["Authorization"] = "Bearer " + access_token
            request = URLRequest(self.project_url + "/auth/v1" + path, method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else None)
            try:
                with build_opener(NoRedirect()).open(request, timeout=12) as reply:
                    payload = reply.read(1024 * 1024 + 1)
                    if len(payload) > 1024 * 1024:
                        raise ValueError("Unexpected response size")
                    data = json.loads(payload) if payload else {}
                    if not isinstance(data, dict):
                        raise ValueError("Unexpected response type")
                    return data
            except HTTPError as exc:
                if exc.code == 429:
                    raise HTTPException(429, "Too many authentication attempts. Try again later.") from exc
                if exc.code in {400, 401, 403, 404, 409, 422}:
                    raise HTTPException(400, "The sign-in provider rejected this request.") from exc
                raise HTTPException(502, "The sign-in provider is unavailable. Try again.") from exc
            except (OSError, URLError, ValueError) as exc:
                raise HTTPException(502, "The sign-in provider is unavailable. Try again.") from exc

        return await to_thread.run_sync(fetch)

    def prune(self) -> None:
        now = monotonic()
        self.sessions = {key: value for key, value in self.sessions.items() if value.expiry > now}
        self.flows = {key: value for key, value in self.flows.items() if value.expiry > now}
        self.attempts = {key: value for key, value in self.attempts.items() if value[0] > now}

    def throttle(self, kind: str, value: str, limit: int, duration: int) -> None:
        self.prune()
        key = (kind, secret_hash(value))
        reset, count = self.attempts.get(key, (monotonic() + duration, 0))
        if count >= limit:
            raise HTTPException(429, "Too many authentication attempts. Try again later.")
        self.attempts[key] = (reset, count + 1)

    def workspace_id(self, session: Session) -> str:
        return "account-" + secret_hash(self.project_url + ":" + user_id(session.user))

    async def verify_tokens(self, payload: dict) -> Session:
        try:
            access_token = payload["access_token"]
            refresh_token = payload["refresh_token"]
            expires = max(1, min(int(payload["expires_in"]), SESSION_TTL))
            if not isinstance(access_token, str) or not isinstance(refresh_token, str) or not access_token or not refresh_token:
                raise ValueError
        except (KeyError, ValueError, TypeError, OverflowError) as exc:
            raise HTTPException(502, "The sign-in provider did not return a valid session.") from exc
        user = await self.provider_request("GET", "/user", access_token=access_token)
        user_id(user)
        now = monotonic()
        return Session(user, access_token, refresh_token, now + expires, now + SESSION_TTL)

    async def session(self, request: Request) -> Session | None:
        key = cookie_key(request, SESSION_COOKIE)
        session = self.sessions.get(key)
        if session is None:
            return None
        async with session.lock:
            if self.sessions.get(key) is not session or session.expiry <= monotonic():
                return None
            if session.access_expiry <= monotonic() + 20:
                try:
                    data = await self.provider_request(
                        "POST", "/token?grant_type=refresh_token", body={"refresh_token": session.refresh_token},
                    )
                    renewed = await self.verify_tokens(data)
                    if user_id(renewed.user) != user_id(session.user):
                        raise HTTPException(401)
                except HTTPException as exc:
                    if exc.status_code not in {400, 401}:
                        raise
                    self.sessions.pop(key, None)
                    return None
                if self.sessions.get(key) is not session:
                    return None
                session.user = renewed.user
                session.access_token = renewed.access_token
                session.refresh_token = renewed.refresh_token
                session.access_expiry = renewed.access_expiry
            return session

    def sign_in(self, request: Request, response: Response, session: Session) -> dict:
        self.prune()
        self.sessions.pop(cookie_key(request, SESSION_COOKIE), None)
        token = token_urlsafe(32)
        self.sessions[secret_hash(token)] = session
        response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="strict",
                            max_age=SESSION_TTL, path="/")
        return {"account": account_details(session.user)}


@lru_cache(maxsize=1)
def create_service(url: str, key: str, origin: str) -> AccountAuth:
    project = urlsplit(url)
    native = urlsplit(origin)
    if (project.scheme != "https" or not project.hostname or project.username or project.password or
            project.path or project.query or project.fragment or any(char.isspace() for char in url)):
        raise ValueError("CIPHER_SUPABASE_URL must be a project HTTPS origin.")
    if not key.startswith("sb_publishable_") or any(char.isspace() for char in key):
        raise ValueError("Set CIPHER_SUPABASE_PUBLISHABLE_KEY to the project's publishable key.")
    if (native.scheme != "http" or native.hostname != "127.0.0.1" or not native.port or
            origin != f"http://127.0.0.1:{native.port}"):
        raise ValueError("CIPHER_AUTH_ORIGIN must be an HTTP address on 127.0.0.1 with an explicit port.")
    return AccountAuth(url, key, origin)


@lru_cache(maxsize=1)
def create_postgres_service(dsn: str, origin: str, email: str, workspace: str, key: str) -> AccountAuth:
    from .postgres_auth import PostgresAuth

    port = urlsplit(origin).port
    if not port or origin != f"http://127.0.0.1:{port}":
        raise ValueError("Local PostgreSQL accounts require a loopback Cipher origin.")
    return PostgresAuth(dsn, origin, email, workspace, key)


def configured_auth() -> AccountAuth | None:
    dsn = os.environ.get("CIPHER_POSTGRES_DSN", "")
    if dsn:
        return create_postgres_service(
            dsn, os.environ.get("CIPHER_AUTH_ORIGIN", "http://127.0.0.1:48152"),
            os.environ.get("CIPHER_MIGRATION_EMAIL", "").lower(),
            os.environ.get("CIPHER_MIGRATION_WORKSPACE", ""),
            os.environ.get("CIPHER_MIGRATION_KEY", ""),
        )
    url = os.environ.get("CIPHER_SUPABASE_URL", "").strip().rstrip("/")
    key = os.environ.get("CIPHER_SUPABASE_PUBLISHABLE_KEY", "").strip()
    origin = os.environ.get("CIPHER_AUTH_ORIGIN", "").strip().rstrip("/")
    if not (url or key or origin):
        return None
    if os.environ.get("CIPHER_WORKSPACE_USERS"):
        raise ValueError("Use either Cipher account sign-in or shared-workspace Basic authentication.")
    return create_service(url, key, origin or "http://127.0.0.1:48152")


def require_auth(request: Request, *, write: bool = False, email_delivery: bool = False) -> AccountAuth:
    service = getattr(request.state, "account_auth", None)
    if service is None:
        raise HTTPException(404, "Account sign-in is disabled.")
    if email_delivery and service.kind == "postgres":
        raise HTTPException(404, "This installation uses local password sign-in.")
    if write and request.headers.get("origin") != service.origin:
        raise HTTPException(403, "Request origin does not match Cipher.")
    return service


async def require_session(service: AccountAuth, request: Request) -> Session:
    session = await service.session(request)
    if session is None:
        raise HTTPException(401, "Sign in to continue.")
    return session


class EmailRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


class CodeRequest(EmailRequest):
    code: str = Field(pattern=r"^[0-9]{6,10}$")


class PasswordRequest(BaseModel):
    password: SecretStr


class PasswordSignInRequest(PasswordRequest, EmailRequest):
    remember: bool = False


class SignupRequest(PasswordSignInRequest):
    workspace_claim: str = Field(default="", max_length=128, repr=False)


class PasswordResetRequest(PasswordRequest, CodeRequest):
    pass


class OAuthRequest(BaseModel):
    provider: Literal["google", "apple"]
    connect: bool = False


def prepare_browser_flow(service: AccountAuth, request: Request, response: Response, provider: str,
                         *, session_id: str | None = None):
    flow_id, verifier = token_urlsafe(32), token_urlsafe(64)
    browser_token = request.cookies.get(BROWSER_COOKIE, "")
    if not FLOW_ID.fullmatch(browser_token):
        browser_token = token_urlsafe(32)
    response.set_cookie(BROWSER_COOKIE, browser_token, httponly=True, samesite="strict",
                        max_age=FLOW_TTL, path="/api/auth")
    flow = ConnectionFlow(secret_hash(browser_token), verifier, "", provider,
                          monotonic() + FLOW_TTL, session_id)
    parameters = {
        "redirect_to": f"{service.origin}/api/auth/callback/{flow_id}",
        "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("="),
        "code_challenge_method": "s256",
    }
    return flow_id, flow, parameters


@router.get("/session")
async def auth_status(request: Request):
    service = getattr(request.state, "account_auth", None)
    session = await service.session(request) if service else None
    result = {"enabled": service is not None, "account": account_details(session.user) if session else None}
    if service and service.kind == "postgres":
        result["method"] = "password"
    return result


@router.post("/password")
async def password_sign_in(payload: PasswordSignInRequest, request: Request, response: Response):
    service = require_auth(request, write=True)
    email = payload.email.lower()
    service.throttle("password-attempts", request.client.host, 30, 300)
    service.throttle("password-address", email, 8, 300)
    password = payload.password.get_secret_value()
    message = "Email or password is incorrect. You can sign in by email to set a password."
    if not password or len(password) > 256:
        raise HTTPException(401, message)
    if service.kind == "postgres":
        session = await service.authenticate(email, password)
        if session is None:
            raise HTTPException(401, "Email or password is incorrect.")
        return await service.sign_in_local(request, response, session, payload.remember)
    try:
        result = await service.provider_request("POST", "/token?grant_type=password",
                                                body={"email": email, "password": password})
    except HTTPException as exc:
        if exc.status_code == 400:
            raise HTTPException(401, message) from exc
        raise
    session = await service.verify_tokens(result)
    return service.sign_in(request, response, session)


@router.put("/password")
async def set_password(payload: PasswordRequest, request: Request):
    service = require_auth(request, write=True, email_delivery=True)
    session = await require_session(service, request)
    service.throttle("password-updates", user_id(session.user), 8, 300)
    await update_password(service, session, new_password(payload))
    return {"updated": True}


def new_password(payload: PasswordRequest) -> str:
    password = payload.password.get_secret_value()
    if len(password) < 8 or len(password.encode("utf-8", errors="surrogatepass")) > 72:
        raise HTTPException(400, "Use at least 8 characters and at most 72 UTF-8 bytes.")
    return password


async def update_password(service: AccountAuth, session: Session, password: str):
    try:
        await service.provider_request("PUT", "/user", body={"password": password},
                                       access_token=session.access_token)
    except HTTPException as exc:
        if exc.status_code == 400:
            raise HTTPException(400, "Supabase declined the password update. Try a stronger password and request a fresh code if needed.") from exc
        raise


async def send_code(service: AccountAuth, request: Request, path: str, body: dict, *, private: bool = True):
    service.throttle("email-sends", request.client.host, 10, 600)
    service.throttle("email-address", body["email"], 4, 600)
    try:
        await service.provider_request("POST", path, body=body)
    except HTTPException as exc:
        if exc.status_code != 400:
            raise
        if not private:
            raise HTTPException(400, "Could not start sign-up. Check your email and password or try signing in.") from exc
    return {"sent": True}


@router.post("/email")
async def send_email(payload: EmailRequest, request: Request):
    return await send_code(require_auth(request, write=True, email_delivery=True), request, "/otp", {
        "email": payload.email.lower(), "create_user": False,
    })


@router.post("/signup")
async def start_signup(payload: SignupRequest, request: Request, response: Response):
    service = require_auth(request, write=True)
    if service.kind == "postgres":
        service.throttle("local-signups", request.client.host, 8, 600)
        session = await service.register(payload.email.lower(), new_password(payload), payload.workspace_claim)
        return await service.sign_in_local(request, response, session, payload.remember)
    return await send_code(service, request, "/signup", {
        "email": payload.email.lower(), "password": new_password(payload),
    }, private=False)


@router.post("/signup/resend")
async def resend_signup(payload: EmailRequest, request: Request):
    return await send_code(require_auth(request, write=True, email_delivery=True), request, "/resend", {
        "email": payload.email.lower(), "type": "signup",
    })


@router.post("/recovery")
async def start_recovery(payload: EmailRequest, request: Request):
    return await send_code(require_auth(request, write=True, email_delivery=True), request, "/recover", {"email": payload.email.lower()})


async def session_from_code(service: AccountAuth, payload: CodeRequest, request: Request, kind: str) -> Session:
    email = payload.email.lower()
    service.throttle("verify-attempts", request.client.host, 30, 300)
    service.throttle("verify-address", email, 8, 300)
    try:
        result = await service.provider_request("POST", "/verify", body={
            "email": email, "token": payload.code, "type": kind,
        })
    except HTTPException as exc:
        if exc.status_code == 400:
            raise HTTPException(401, "The email code is invalid or expired.") from exc
        raise
    return await service.verify_tokens(result)


@router.post("/email/verify")
async def verify_code(payload: CodeRequest, request: Request, response: Response):
    service = require_auth(request, write=True, email_delivery=True)
    session = await session_from_code(service, payload, request, "email")
    return service.sign_in(request, response, session)


@router.post("/recovery/verify")
async def reset_password(payload: PasswordResetRequest, request: Request):
    service = require_auth(request, write=True, email_delivery=True)
    password = new_password(payload)
    session = await session_from_code(service, payload, request, "recovery")
    await update_password(service, session, password)
    return {"updated": True}


@router.post("/oauth")
async def begin_oauth(payload: OAuthRequest, request: Request, response: Response):
    service = require_auth(request, write=True, email_delivery=True)
    service.throttle("oauth-starts", request.client.host, 20, FLOW_TTL)
    session = await service.session(request)
    if payload.connect != bool(session):
        raise HTTPException(409, "The sign-in state changed. Reopen the account menu and try again.")
    flow_id, flow, parameters = prepare_browser_flow(
        service, request, response, payload.provider,
        session_id=cookie_key(request, SESSION_COOKIE) if session else None,
    )
    parameters["provider"] = payload.provider
    if session:
        result = await service.provider_request(
            "GET", "/user/identities/authorize?" + urlencode({**parameters, "skip_http_redirect": "true"}),
            access_token=session.access_token,
        )
        destination = result.get("url", "")
        if not isinstance(destination, str):
            raise HTTPException(502, "The provider did not return a sign-in URL.")
        target = urlsplit(destination)
        if target.scheme != "https" or target.netloc != SOCIAL_HOSTS[payload.provider]:
            raise HTTPException(502, "The provider did not return a supported sign-in URL.")
    else:
        destination = service.project_url + "/auth/v1/authorize?" + urlencode(parameters)
    flow.destination = destination
    service.flows[flow_id] = flow
    return {"id": flow_id, "url": f"{service.origin}/api/auth/browser/{flow_id}"}


@router.get("/browser/{flow_id}")
async def open_oauth_browser(flow_id: str, request: Request):
    service = require_auth(request)
    service.prune()
    flow = service.flows.get(flow_id)
    if flow is None or flow.state != "pending" or not flow.destination:
        raise HTTPException(404, "Start a new sign-in from Cipher.")
    return RedirectResponse(flow.destination, status_code=303, headers={"Referrer-Policy": "no-referrer"})


@router.get("/callback/{flow_id}")
async def finish_oauth(flow_id: str, request: Request, code: str = "", error: str = ""):
    service = require_auth(request)
    service.prune()
    flow = service.flows.get(flow_id)
    if flow is None or flow.state != "pending":
        return callback_page(409)
    flow.state = "exchanging"
    original = service.sessions.get(flow.session_id) if flow.session_id else None
    if error or not code or len(code) > 1024 or (flow.session_id and original is None):
        flow.state = "failed"
        return callback_page(400)
    try:
        data = await service.provider_request("POST", "/token?grant_type=pkce", body={
            "auth_code": code, "code_verifier": flow.verifier,
        })
        result = await service.verify_tokens(data)
        account = account_details(result.user)
        matches = any(identity["provider"] == flow.provider for identity in account["identities"])
        if not matches or (original is not None and user_id(result.user) != user_id(original.user)):
            raise HTTPException(401)
        flow.result, flow.state = result, "ready"
        return callback_page()
    except HTTPException:
        flow.state = "failed"
        return callback_page(400)
    finally:
        flow.verifier = ""
        flow.destination = ""


@router.post("/oauth/{flow_id}/complete")
async def complete_oauth(flow_id: str, request: Request, response: Response):
    service = require_auth(request, write=True)
    service.prune()
    flow = service.flows.get(flow_id)
    if flow is None or flow.browser != cookie_key(request, BROWSER_COOKIE):
        raise HTTPException(404, "This sign-in attempt has expired.")
    current = await service.session(request)
    if service.flows.get(flow_id) is not flow:
        raise HTTPException(409, "This sign-in attempt was already used.")
    if (flow.session_id and (not current or flow.session_id != cookie_key(request, SESSION_COOKIE))) or (
        not flow.session_id and current
    ):
        raise HTTPException(409, "Your Cipher session changed. Start a new sign-in.")
    if flow.state == "failed":
        service.flows.pop(flow_id)
        raise HTTPException(400, "The provider did not complete sign-in. Try again.")
    if flow.result is None:
        return {"pending": True}
    service.flows.pop(flow_id)
    if current:
        async with current.lock:
            if service.sessions.get(flow.session_id) is not current:
                raise HTTPException(401, "Sign in to continue.")
            current.user = flow.result.user
            current.access_token = flow.result.access_token
            current.refresh_token = flow.result.refresh_token
            current.access_expiry = flow.result.access_expiry
        return {"account": account_details(current.user)}
    return service.sign_in(request, response, flow.result)


@router.delete("/oauth/{flow_id}")
async def cancel_oauth(flow_id: str, request: Request):
    service = require_auth(request, write=True)
    flow = service.flows.get(flow_id)
    if flow and flow.browser == cookie_key(request, BROWSER_COOKIE):
        service.flows.pop(flow_id)
    return {"cancelled": True}


@router.get("/connections")
async def list_connections(request: Request):
    service = require_auth(request, email_delivery=True)
    session = await require_session(service, request)
    session.user = await service.provider_request("GET", "/user", access_token=session.access_token)
    return {"account": account_details(session.user)}


@router.delete("/connections/{identity_id}")
async def disconnect_identity(identity_id: UUID, request: Request):
    service = require_auth(request, write=True, email_delivery=True)
    session = await require_session(service, request)
    async with session.lock:
        user = await service.provider_request("GET", "/user", access_token=session.access_token)
        identities = account_details(user)["identities"]
        match = next((item for item in identities if item["id"] == str(identity_id) and item["provider"] in SOCIAL_HOSTS), None)
        if match is None:
            raise HTTPException(404, "This connection does not belong to your account.")
        if len(identities) <= 1:
            raise HTTPException(409, "Connect another sign-in method before disconnecting this one.")
        await service.provider_request("DELETE", f"/user/identities/{identity_id}", access_token=session.access_token)
        session.user = await service.provider_request("GET", "/user", access_token=session.access_token)
    return {"account": account_details(session.user)}


@router.post("/logout")
async def log_out(request: Request, response: Response):
    service = require_auth(request, write=True)
    key = cookie_key(request, SESSION_COOKIE)
    if service.kind == "postgres":
        await service.revoke(key)
    session = service.sessions.pop(key, None)
    browser = cookie_key(request, BROWSER_COOKIE)
    service.flows = {id_: flow for id_, flow in service.flows.items() if flow.browser != browser and flow.session_id != key}
    response.delete_cookie(SESSION_COOKIE)
    response.delete_cookie(BROWSER_COOKIE, path="/api/auth")
    if session is not None and session.access_token:
        try:
            await service.provider_request("POST", "/logout?scope=local", access_token=session.access_token)
        except HTTPException:
            pass
    return {"signed_out": True}
