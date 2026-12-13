from __future__ import annotations

import base64
import hashlib
import os
from copy import deepcopy
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from dtp.api import account_auth
from dtp.api.server import app


ORIGIN = "http://127.0.0.1:48152"
PROJECT = "https://cipher-fixture.supabase.co"
ORIGIN_HEADER = {"Origin": ORIGIN}


@pytest.mark.skipif(not os.getenv("CIPHER_TEST_POSTGRES_DSN"), reason="Needs a local test database")
def test_remember_local_sign_in(monkeypatch, tmp_path):
    import psycopg

    dsn = os.environ["CIPHER_TEST_POSTGRES_DSN"]
    monkeypatch.setenv("CIPHER_POSTGRES_DSN", dsn)
    monkeypatch.setenv("CIPHER_AUTH_ORIGIN", ORIGIN)
    monkeypatch.setenv("CIPHER_WORKSPACE_DIR", str(tmp_path))
    credentials = {"email": f"{uuid4().hex}@example.test", "password": uuid4().hex}
    account_auth.configured_auth().initialize()
    cookie = account_auth.SESSION_COOKIE
    try:
        with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 51300), headers=ORIGIN_HEADER) as browser:
            def restart():
                account_auth.create_postgres_service.cache_clear()
                return browser.get("/api/auth/session").json()["account"]

            signed = browser.post("/api/auth/signup", json={**credentials, "remember": True})
            signed.raise_for_status()
            assert "Max-Age=2592000" in signed.headers["set-cookie"]
            assert restart()["email"] == credentials["email"]
            old = browser.cookies[cookie]
            browser.post("/api/auth/logout").raise_for_status()
            browser.cookies.set(cookie, old, domain="127.0.0.1", path="/")
            assert restart() is None
            once = browser.post("/api/auth/password", json=credentials)
            once.raise_for_status()
            assert "Max-Age" not in once.headers["set-cookie"]
            assert browser.get("/api/auth/session").json()["account"]
            assert restart() is None
            browser.post("/api/auth/password", json={**credentials, "remember": True}).raise_for_status()
            assert restart()["email"] == credentials["email"]
            with psycopg.connect(dsn) as db:
                db.execute("UPDATE cipher_sessions SET expires_at = now() WHERE token_hash = %s",
                           (account_auth.secret_hash(browser.cookies[cookie]),))
            assert restart() is None
    finally:
        account_auth.create_postgres_service.cache_clear()
        with psycopg.connect(dsn) as db:
            db.execute("DELETE FROM cipher_accounts WHERE email = %s", (credentials["email"],))


class FakeProvider:
    def __init__(self):
        self.users = {}
        self.tokens = {}
        self.codes = {}
        self.email_issued = {}
        self.passwords = {}
        self.pkce_verified = 0
        self.last_logout = None

    def user(self, email, provider="email"):
        if email not in self.users:
            self.users[email] = {
                "id": str(uuid4()), "email": email, "user_metadata": {"full_name": "Ada Lovelace"}, "identities": [],
            }
            self.connect(email, provider)
        return self.users[email]

    def connect(self, email, provider):
        identity = {"identity_id": str(uuid4()), "provider": provider, "identity_data": {"email": email}}
        self.users[email]["identities"].append(identity)
        return identity

    def issue_tokens(self, email):
        access, refresh = str(uuid4()), str(uuid4())
        self.tokens.update({access: email, refresh: email})
        return {"access_token": access, "refresh_token": refresh, "expires_in": 3600}

    def issue_browser_code(self, location, email):
        query = parse_qs(urlsplit(location).query)
        self.user(email, query["provider"][0])
        code = str(uuid4())
        self.codes[code] = (email, query["code_challenge"][0])
        return query["redirect_to"][0] + "?" + urlencode({"code": code})

    async def request(self, method, path, *, body=None, access_token=None):
        parsed = urlsplit(path)
        email = self.tokens.get(access_token)
        if method == "POST" and parsed.path in {"/otp", "/signup", "/recover", "/resend"}:
            address = body["email"]
            assert not parsed.query and "code_challenge" not in body
            if parsed.path == "/signup":
                self.user(address)
                self.passwords[address] = body["password"]
            if parsed.path == "/otp":
                assert not body["create_user"]
            if address not in self.users:
                raise HTTPException(400)
            self.email_issued[address] = "recovery" if parsed.path == "/recover" else "email"
            return {}
        if (method, parsed.path) == ("POST", "/verify"):
            if self.email_issued.get(body["email"]) != body["type"] or body["token"] != "123456":
                raise HTTPException(400)
            del self.email_issued[body["email"]]
            return self.issue_tokens(body["email"])
        if (method, parsed.path) == ("POST", "/token"):
            if parsed.query == "grant_type=password":
                if body["password"] != self.passwords.get(body["email"]):
                    raise HTTPException(400)
                return self.issue_tokens(body["email"])
            if parsed.query == "grant_type=refresh_token":
                if body["refresh_token"] not in self.tokens:
                    raise HTTPException(400)
                return self.issue_tokens(self.tokens.pop(body["refresh_token"]))
            expected_email, expected_challenge = self.codes.pop(body["auth_code"], (None, None))
            challenge = base64.urlsafe_b64encode(hashlib.sha256(body["code_verifier"].encode()).digest()).decode().rstrip("=")
            if challenge != expected_challenge:
                raise HTTPException(400)
            self.pkce_verified += 1
            return self.issue_tokens(expected_email)
        if not email:
            raise HTTPException(400)
        if (method, parsed.path) == ("GET", "/user"):
            return deepcopy(self.users[email])
        if (method, parsed.path) == ("PUT", "/user"):
            self.passwords[email] = body["password"]
            return deepcopy(self.users[email])
        if (method, parsed.path) == ("GET", "/user/identities/authorize"):
            query = parse_qs(parsed.query)
            assert query["skip_http_redirect"] == ["true"]
            host = account_auth.SOCIAL_HOSTS[query["provider"][0]]
            return {"url": f"https://{host}/authorize?{parsed.query}"}
        if method == "DELETE" and parsed.path.startswith("/user/identities/"):
            identities = self.users[email]["identities"]
            self.users[email]["identities"] = [
                identity for identity in identities if identity["identity_id"] != parsed.path.rsplit("/", 1)[-1]
            ]
            return {}
        if (method, parsed.path) == ("POST", "/logout"):
            self.last_logout = email
            return {}
        raise AssertionError((method, path))


@pytest.fixture
def managed(monkeypatch, tmp_path):
    monkeypatch.delenv("CIPHER_WORKSPACE_USERS", raising=False)
    monkeypatch.setenv("CIPHER_SUPABASE_URL", PROJECT)
    monkeypatch.setenv("CIPHER_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture")
    monkeypatch.setenv("CIPHER_AUTH_ORIGIN", ORIGIN)
    monkeypatch.setenv("CIPHER_WORKSPACE_DIR", str(tmp_path))
    monkeypatch.setenv("DTP_AGENT_PROVIDER", "keyword")
    account_auth.create_service.cache_clear()
    service = account_auth.configured_auth()
    provider = FakeProvider()
    monkeypatch.setattr(service, "provider_request", provider.request)
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 51300), headers=ORIGIN_HEADER) as client:
        yield client, provider, service
    account_auth.create_service.cache_clear()


def email_login(client, email):
    assert client.post("/api/auth/signup", json={"email": email, "password": "initial fixture password"}).status_code == 200
    return client.post("/api/auth/email/verify", json={"email": email, "code": "123456"})


def oauth_start(client, provider, connect=False):
    response = client.post("/api/auth/oauth", json={"provider": provider, "connect": connect})
    assert response.status_code == 200, response.text
    return response.json()


def test_password_login_reuses_the_verified_email_account(managed):
    client, provider, _ = managed
    email = "ada@example.com"
    password = "fixture password"
    assert client.put("/api/auth/password", json={"password": password}).status_code == 401
    assert email_login(client, email).status_code == 200
    account = client.get("/api/auth/session").json()["account"]
    assert client.put("/api/auth/password", json={"password": password},
                      headers={"Origin": "https://other.example"}).status_code == 403
    assert client.put("/api/auth/password", json={"password": password}).json() == {"updated": True}
    assert client.post("/api/auth/logout").status_code == 200
    assert client.post("/api/auth/password", json={"email": email, "password": "incorrect"}).status_code == 401
    assert client.post("/api/auth/password", json={"email": email, "password": password}).status_code == 200
    assert client.get("/api/auth/session").json()["account"] == account
    assert not provider.email_issued


def test_email_session_enforces_account_isolation_and_revocation(managed):
    client, provider, service = managed
    client.cookies.set("cipher_workspace", "a" * 32)
    assert client.get("/").status_code == 200
    assert client.get("/api/auth/session").json() == {"enabled": True, "account": None}
    assert client.get("/api/status").status_code == 401
    assert client.post("/api/auth/email", headers={"Origin": "https://other.example"},
                       json={"email": "ada@example.com"}).status_code == 403
    assert client.post("/api/auth/email/verify", json={"email": "ada@example.com", "code": "000000"}).status_code == 401
    response = email_login(client, "ADA@example.com")
    assert response.status_code == 200, response.text
    assert response.json()["account"]["email"] == "ada@example.com"
    assert set(response.json()) == {"account"}
    assert "HttpOnly" in response.headers["set-cookie"] and "SameSite=strict" in response.headers["set-cookie"]
    assert client.put("/api/preferences", json={"display_name": "First account"}).status_code == 200
    identity_cookie = client.cookies.get(account_auth.SESSION_COOKIE)
    next(iter(service.sessions.values())).access_expiry = 0
    assert client.get("/api/preferences").json()["display_name"] == "First account"
    assert client.post("/api/auth/logout", json={}).status_code == 200
    assert provider.last_logout == "ada@example.com"
    assert client.get("/api/status").status_code == 401
    client.cookies.set(account_auth.SESSION_COOKIE, identity_cookie)
    assert client.get("/api/status").status_code == 401
    assert email_login(client, "grace@example.com").status_code == 200
    assert client.get("/api/preferences").json()["display_name"] == "Ada Lovelace"
    assert client.post("/api/auth/logout", json={}).status_code == 200
    assert email_login(client, "ada@example.com").status_code == 200
    assert client.get("/api/preferences").json()["display_name"] == "First account"


def test_signup_login_code_and_password_recovery(managed):
    client, provider, _ = managed
    email = "ada@example.com"
    verify = {"email": email, "code": "123456"}
    assert client.post("/api/auth/email", json={"email": email}).json() == {"sent": True}
    assert email not in provider.users
    assert client.post("/api/auth/email/verify", json=verify).status_code == 401
    assert email_login(client, email).status_code == 200
    account = client.get("/api/auth/session").json()["account"]
    client.post("/api/auth/logout").raise_for_status()
    assert client.post("/api/auth/email", json={"email": email}).json() == {"sent": True}
    client.post("/api/auth/email/verify", json=verify).raise_for_status()
    client.post("/api/auth/logout").raise_for_status()
    client.post("/api/auth/recovery", json={"email": email}).raise_for_status()
    assert client.post("/api/auth/email/verify", json=verify).status_code == 401
    reset = {**verify, "password": "new fixture password"}
    assert client.post("/api/auth/recovery/verify", json=reset).json() == {"updated": True}
    assert client.post("/api/auth/recovery/verify", json=reset).status_code == 401
    assert client.get("/api/auth/session").json()["account"] is None
    client.post("/api/auth/password", json={"email": email, "password": reset["password"]}).raise_for_status()
    assert client.get("/api/auth/session").json()["account"] == account
    assert provider.pkce_verified == 0


@pytest.mark.parametrize("social", ["google", "apple"])
def test_social_login_pkce_is_bound_to_the_original_browser(managed, social):
    client, provider, _ = managed
    flow = oauth_start(client, social)
    complete = f"/api/auth/oauth/{flow['id']}/complete"
    assert client.post(complete, json={}).json() == {"pending": True}
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 51301), headers=ORIGIN_HEADER) as browser:
        destination = browser.get(flow["url"], follow_redirects=False).headers["location"]
        assert parse_qs(urlsplit(destination).query)["code_challenge_method"] == ["s256"]
        callback = provider.issue_browser_code(destination, "social@example.com")
        response = browser.get(callback, follow_redirects=False)
        assert response.status_code == 200
        assert "<h1>Sign-in verified</h1>" in response.text
        assert response.headers["referrer-policy"] == "no-referrer"
        assert "default-src 'none'; style-src 'sha256-" in response.headers["content-security-policy"]
        assert "cipher_account" not in response.headers.get("set-cookie", "")
        reused = browser.get(callback, follow_redirects=False)
        assert reused.status_code == 409
        assert "Return to Cipher to start again" in reused.text
        assert browser.post(complete, json={}).status_code == 404
    response = client.post(complete, json={})
    assert response.json()["account"]["identities"][0]["provider"] == social
    assert provider.pkce_verified == 1
    assert client.get("/api/status").status_code == 200
    assert client.post(complete, json={}).status_code == 404


def test_link_and_disconnect_keep_the_same_workspace(managed):
    client, provider, _ = managed
    assert email_login(client, "ada@example.com").status_code == 200
    assert client.put("/api/preferences", json={"display_name": "Same workspace"}).status_code == 200
    flow = oauth_start(client, "apple", connect=True)
    identity = provider.connect("ada@example.com", "apple")
    start = client.get(flow["url"], follow_redirects=False).headers["location"]
    callback = provider.issue_browser_code(start, "ada@example.com")
    assert client.get(callback).status_code == 200
    response = client.post(f"/api/auth/oauth/{flow['id']}/complete", json={})
    assert [item["provider"] for item in response.json()["account"]["identities"]] == ["email", "apple"]
    assert client.get("/api/preferences").json()["display_name"] == "Same workspace"
    assert client.delete("/api/auth/connections/" + str(uuid4())).status_code == 404
    assert client.delete("/api/auth/connections/" + identity["identity_id"]).status_code == 200
    assert [item["provider"] for item in client.get("/api/auth/connections").json()["account"]["identities"]] == ["email"]


def test_link_rejects_account_switch_and_cancellation(managed):
    client, provider, _ = managed
    assert email_login(client, "ada@example.com").status_code == 200
    flow = oauth_start(client, "google", connect=True)
    start = client.get(flow["url"], follow_redirects=False).headers["location"]
    rejected = client.get(provider.issue_browser_code(start, "other@example.com"))
    assert rejected.status_code == 400
    assert "Return to Cipher and try signing in again" in rejected.text
    assert client.post(f"/api/auth/oauth/{flow['id']}/complete", json={}).status_code == 400
    assert client.get("/api/auth/session").json()["account"]["email"] == "ada@example.com"
    cancelled = oauth_start(client, "google", connect=True)
    assert client.delete(f"/api/auth/oauth/{cancelled['id']}").status_code == 200
    assert client.get(cancelled["url"], follow_redirects=False).status_code == 404


def test_last_social_method_cannot_be_removed(managed):
    client, provider, _ = managed
    flow = oauth_start(client, "google")
    start = client.get(flow["url"], follow_redirects=False).headers["location"]
    assert client.get(provider.issue_browser_code(start, "social@example.com")).status_code == 200
    identity = client.post(f"/api/auth/oauth/{flow['id']}/complete", json={}).json()["account"]["identities"][0]
    assert client.delete("/api/auth/connections/" + identity["id"]).status_code == 409


def test_partial_configuration_fails_closed(monkeypatch):
    monkeypatch.delenv("CIPHER_SUPABASE_URL", raising=False)
    monkeypatch.setenv("CIPHER_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture")
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 51300)) as client:
        assert client.get("/api/status").status_code == 503
