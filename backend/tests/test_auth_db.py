"""Email/password sign-in alongside Google (opt-in DB suite, see conftest.py).

The rule: one account per email address, whichever way the person signs in. A password can only be
attached to an existing (Google) account through the emailed reset link, and a password that was
never proven by the inbox owner is dropped when the real owner signs in with Google.
"""
import uuid
from urllib.parse import parse_qs, urlparse

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

pytestmark = pytest.mark.usefixtures("migrated_db")


@pytest.fixture
def outbox(monkeypatch):
    """Capture emails instead of sending them, and keep the (Redis) rate limiter out of the way."""
    from app.routers import auth as auth_router
    from app.services import ratelimit

    sent: list[tuple[str, str, dict]] = []
    monkeypatch.setattr(auth_router, "_send_email_background", lambda to, tpl, **kw: sent.append((to, tpl, kw)))
    monkeypatch.setattr(auth_router, "notify_admins_background", lambda *a, **kw: 0)

    async def allow(*_a, **_kw):
        return True

    monkeypatch.setattr(ratelimit, "allow", allow)
    return sent


def _token_from(sent, template: str, key: str) -> str:
    url = [kw[key] for _to, tpl, kw in sent if tpl == template][-1]
    return parse_qs(urlparse(url).query)["token"][0]


def _seed_google_user(migrated_db, email: str) -> tuple[str, str]:
    from app.models import User, UserRole, Workspace

    engine = create_engine(migrated_db)
    try:
        with Session(engine) as s:
            u = User(email=email, password_hash="", google_id=f"g-{uuid.uuid4().hex}", email_verified=True)
            s.add(u)
            s.flush()
            s.add(UserRole(user_id=u.id, role="user"))
            ws = Workspace(owner_user_id=u.id, name="my search")
            s.add(ws)
            s.commit()
            return str(u.id), str(ws.id)
    finally:
        engine.dispose()


def _user_row(migrated_db, user_id: str):
    from app.models import User

    engine = create_engine(migrated_db)
    try:
        with Session(engine) as s:
            return s.execute(select(User).where(User.id == uuid.UUID(user_id))).scalar_one()
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_register_then_login_is_case_insensitive(client, outbox, migrated_db):
    email = f"New.Person-{uuid.uuid4().hex[:6]}@Example.com"
    res = await client.post("/api/v1/auth/register", json={"email": email, "password": "correct horse", "full_name": "N P"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["user"]["email"] == email.lower()
    assert body["user"]["workspace_id"] is None  # goes to onboarding
    assert {tpl for _to, tpl, _kw in outbox} >= {"email_verification", "welcome"}

    res = await client.post("/api/v1/auth/login", json={"email": email.upper(), "password": "correct horse"})
    assert res.status_code == 200
    assert res.json()["user"]["id"] == body["user"]["id"]

    res = await client.post("/api/v1/auth/login", json={"email": email, "password": "wrong password"})
    assert res.status_code == 401

    dup = await client.post("/api/v1/auth/register", json={"email": email.lower(), "password": "another one"})
    assert dup.status_code == 409

    # the verification link marks the email verified
    token = _token_from(outbox, "email_verification", "verification_url")
    assert (await client.post("/api/v1/auth/verify-email", json={"token": token})).status_code == 200
    assert _user_row(migrated_db, body["user"]["id"]).email_verified


@pytest.mark.asyncio
async def test_google_user_sets_a_password_and_keeps_their_account(client, outbox, migrated_db):
    email = f"googler-{uuid.uuid4().hex[:6]}@example.com"
    user_id, ws_id = _seed_google_user(migrated_db, email)

    # Registering the address can't attach a password to someone else's account...
    res = await client.post("/api/v1/auth/register", json={"email": email, "password": "hijack attempt"})
    assert res.status_code == 409
    assert "Google" in res.json()["detail"]
    # ...and password login explains what to do.
    res = await client.post("/api/v1/auth/login", json={"email": email, "password": "whatever1"})
    assert res.status_code == 401 and "Forgot password" in res.json()["detail"]

    # The inbox owner uses the reset link to set a password.
    assert (await client.post("/api/v1/auth/forgot-password", json={"email": email.upper()})).status_code == 200
    token = _token_from(outbox, "password_reset", "reset_url")
    res = await client.post("/api/v1/auth/reset-password", json={"token": token, "new_password": "my new password"})
    assert res.status_code == 200
    # single use
    res = await client.post("/api/v1/auth/reset-password", json={"token": token, "new_password": "again again"})
    assert res.status_code == 400

    res = await client.post("/api/v1/auth/login", json={"email": email, "password": "my new password"})
    assert res.status_code == 200
    user = res.json()["user"]
    assert user["id"] == user_id and user["workspace_id"] == ws_id  # same account, same data
    assert _user_row(migrated_db, user_id).google_id  # Google sign-in still linked


@pytest.mark.asyncio
async def test_password_reset_signs_out_other_sessions(client, outbox):
    email = f"reset-{uuid.uuid4().hex[:6]}@example.com"
    reg = (await client.post("/api/v1/auth/register", json={"email": email, "password": "first password"})).json()
    old_refresh = reg["refresh_token"]

    await client.post("/api/v1/auth/forgot-password", json={"email": email})
    token = _token_from(outbox, "password_reset", "reset_url")
    await client.post("/api/v1/auth/reset-password", json={"token": token, "new_password": "second password"})

    assert (await client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})).status_code == 401
    assert (await client.post("/api/v1/auth/login", json={"email": email, "password": "first password"})).status_code == 401


class _FakeGoogle:
    """Stands in for httpx.AsyncClient inside google_auth_user."""

    def __init__(self, info):
        self.info = info

    def __call__(self, *a, **kw):
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, *a, **kw):
        return _Resp({"access_token": "google-at"})

    async def get(self, *a, **kw):
        return _Resp(self.info)


class _Resp:
    status_code = 200

    def __init__(self, data):
        self._data = data
        self.text = ""

    def json(self):
        return self._data


async def _google_sign_in(monkeypatch, email, *, verified=True):
    from app.config import settings
    from app.database import get_db
    from app.main import app
    from app.services import auth as auth_service

    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "cid")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "secret")
    monkeypatch.setattr(
        auth_service.httpx, "AsyncClient",
        _FakeGoogle({"sub": f"g-{uuid.uuid4().hex}", "email": email, "name": "Real Owner", "email_verified": verified}),
    )
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    try:
        result = await auth_service.google_auth_user(db, "code")
        await db.commit()
        return result
    finally:
        await gen.aclose()


@pytest.mark.asyncio
async def test_google_sign_in_drops_an_unverified_password_on_the_same_email(client, outbox, monkeypatch):
    email = f"squatted-{uuid.uuid4().hex[:6]}@example.com"
    # Someone who doesn't own the inbox registers it with a password (never verifies)...
    reg = (await client.post("/api/v1/auth/register", json={"email": email, "password": "attacker pw"})).json()

    # ...then the real owner signs in with Google: same account, the squatter's password and sessions are gone.
    result = await _google_sign_in(monkeypatch, email.upper())
    assert result["user"]["id"] == str(reg["user"]["id"])
    assert result["is_new"] is False
    assert (await client.post("/api/v1/auth/login", json={"email": email, "password": "attacker pw"})).status_code == 401
    assert (await client.post("/api/v1/auth/refresh", json={"refresh_token": reg["refresh_token"]})).status_code == 401


@pytest.mark.asyncio
async def test_google_sign_in_keeps_a_verified_password(client, outbox, monkeypatch):
    email = f"both-{uuid.uuid4().hex[:6]}@example.com"
    reg = (await client.post("/api/v1/auth/register", json={"email": email, "password": "my password"})).json()
    token = _token_from(outbox, "email_verification", "verification_url")
    await client.post("/api/v1/auth/verify-email", json={"token": token})

    result = await _google_sign_in(monkeypatch, email)
    assert result["user"]["id"] == str(reg["user"]["id"])
    assert (await client.post("/api/v1/auth/login", json={"email": email, "password": "my password"})).status_code == 200


@pytest.mark.asyncio
async def test_unverified_google_email_is_not_linked(client, outbox, monkeypatch):
    email = f"unverified-{uuid.uuid4().hex[:6]}@example.com"
    await client.post("/api/v1/auth/register", json={"email": email, "password": "my password"})
    with pytest.raises(ValueError):
        await _google_sign_in(monkeypatch, email, verified=False)


# --------------------------------------------------------------------------- Settings: set / change password
def _bearer(user_id: str, email: str) -> dict:
    from app.services.auth import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user_id, email, 'user')}"}


@pytest.fixture
def quiet_users_router(monkeypatch, outbox):
    from app.routers import users as users_router

    monkeypatch.setattr(users_router, "send_email_background", lambda to, tpl, **kw: outbox.append((to, tpl, kw)))
    return outbox


@pytest.mark.asyncio
async def test_google_user_sets_a_password_from_settings(client, quiet_users_router, migrated_db):
    email = f"settings-{uuid.uuid4().hex[:6]}@example.com"
    user_id, ws_id = _seed_google_user(migrated_db, email)
    h = _bearer(user_id, email)

    me = (await client.get("/api/v1/users/me", headers=h)).json()
    assert me["has_password"] is False and me["google_linked"] is True

    res = await client.put("/api/v1/users/me/password", headers=h, json={"new_password": "short"})
    assert res.status_code == 422
    res = await client.put("/api/v1/users/me/password", headers=h, json={"new_password": "from settings"})
    assert res.status_code == 200, res.text
    assert res.json()["access_token"] and res.json()["refresh_token"]
    assert any(tpl == "password_changed" for _to, tpl, _kw in quiet_users_router)

    assert (await client.get("/api/v1/users/me", headers=h)).json()["has_password"] is True
    login = await client.post("/api/v1/auth/login", json={"email": email, "password": "from settings"})
    assert login.status_code == 200
    assert login.json()["user"]["id"] == user_id and login.json()["user"]["workspace_id"] == ws_id


@pytest.mark.asyncio
async def test_changing_a_password_needs_the_current_one(client, quiet_users_router):
    email = f"change-{uuid.uuid4().hex[:6]}@example.com"
    reg = (await client.post("/api/v1/auth/register", json={"email": email, "password": "old password"})).json()
    h = {"Authorization": f"Bearer {reg['access_token']}"}

    res = await client.put("/api/v1/users/me/password", headers=h, json={"new_password": "new password"})
    assert res.status_code == 400
    res = await client.put("/api/v1/users/me/password", headers=h,
                           json={"new_password": "new password", "current_password": "wrong one"})
    assert res.status_code == 400
    res = await client.put("/api/v1/users/me/password", headers=h,
                           json={"new_password": "new password", "current_password": "old password"})
    assert res.status_code == 200
    # other sessions are signed out, the returned tokens work
    assert (await client.post("/api/v1/auth/refresh", json={"refresh_token": reg["refresh_token"]})).status_code == 401
    assert (await client.post("/api/v1/auth/refresh", json={"refresh_token": res.json()["refresh_token"]})).status_code == 200
    assert (await client.post("/api/v1/auth/login", json={"email": email, "password": "new password"})).status_code == 200


@pytest.mark.asyncio
async def test_unverified_account_without_password_cannot_set_one_from_settings(client, quiet_users_router, migrated_db):
    from app.models import User

    email = f"noverify-{uuid.uuid4().hex[:6]}@example.com"
    engine = create_engine(migrated_db)
    try:
        with Session(engine) as s:
            u = User(email=email, password_hash="", email_verified=False)
            s.add(u)
            s.commit()
            user_id = str(u.id)
    finally:
        engine.dispose()
    res = await client.put("/api/v1/users/me/password", headers=_bearer(user_id, email), json={"new_password": "some password"})
    assert res.status_code == 400
