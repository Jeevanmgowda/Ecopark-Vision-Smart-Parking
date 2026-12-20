"""Supabase Auth for the API: verify the bearer token, then check site membership (RLS-scoped)."""
import threading
import time

import httpx
from fastapi import Depends, HTTPException, Request

from . import settings

_cache = {}  # token -> (expires, member)
_lock = threading.Lock()
_http = httpx.Client(timeout=10)


def user_headers(token):
    return {"apikey": settings.SUPABASE_PUBLISHABLE_KEY, "Authorization": f"Bearer {token}"}


def member_for(token, bypass_cache: bool = False):
    """Return {'id','email','name','role','site_id'} or None. Cached for 60 s per token unless bypass_cache=True."""
    if not token:
        return None
    now = time.time()
    if not bypass_cache:
        with _lock:
            hit = _cache.get(token)
            if hit and hit[0] > now:
                return hit[1]
    r = _http.get(f"{settings.SUPABASE_URL}/auth/v1/user", headers=user_headers(token))
    if r.status_code != 200:
        if bypass_cache:
            with _lock:
                _cache.pop(token, None)
        return None
    u = r.json()
    # runs as the user: RLS only returns their own membership rows
    r = _http.get(f"{settings.SUPABASE_URL}/rest/v1/site_members", headers=user_headers(token), params={
        "select": "role,site_id,sites!inner(code)", "user_id": f"eq.{u['id']}", "sites.code": f"eq.{settings.SITE_CODE}"})
    rows = r.json() if r.status_code == 200 else []
    member = None
    if rows and rows[0].get("role") in ("owner", "staff"):
        meta = u.get("user_metadata") or {}
        member = {"id": u["id"], "email": u.get("email"), "name": meta.get("full_name") or u.get("email"),
                  "role": rows[0]["role"], "site_id": rows[0]["site_id"], "token": token}
    with _lock:
        if len(_cache) > 500:
            _cache.clear()
        _cache[token] = (now + 60, member)
    return member


def member_cache_invalidate(user_id: str):
    """Remove all cached tokens belonging to user_id."""
    with _lock:
        stale = [tok for tok, (_, m) in _cache.items() if m and m.get("id") == user_id]
        for tok in stale:
            _cache.pop(tok, None)


def member_cache_clear():
    with _lock:
        _cache.clear()


def _token(request: Request):
    h = request.headers.get("authorization", "")
    if h.lower().startswith("bearer "):
        return h[7:]
    return None


def require_member(request: Request):
    m = member_for(_token(request))
    if not m:
        raise HTTPException(401, "authentication required")
    return m


def require_owner(m=Depends(require_member)):
    if m["role"] != "owner":
        raise HTTPException(403, "owner role required")
    return m
