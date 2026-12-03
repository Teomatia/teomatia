import logging
import os

import httpx

from app.config import IS_PRODUCTION

# Cloudflare Turnstile, the bot check in front of POST /api/run (the endpoint that spends model credits; /api/voice
# only accepts lessons signed by it). The page gets the site key in window.TUTOR_CONFIG (app/main.py) and sends one
# token per lesson, which Cloudflare redeems once, within 5 minutes, for this server's secret.
# Without TURNSTILE_SECRET_KEY the check is off in local development and rejects every lesson in production.

logger = logging.getLogger('TeomatiaTurnstile')

SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
# Public: it only works on the hostnames of the widget in the Cloudflare dashboard (teomatia.com, tutorgebra.com)
DEFAULT_SITE_KEY = "0x4AAAAAAGXJCiy2jYtUDoe5"
MAX_TOKEN_CHARS = 2048  # Cloudflare's limit for a token
VERIFY_TIMEOUT_SECONDS = 10


# Read on use, not at import: app/main.py loads .env after importing the routers
def _secret() -> str:
    return os.environ.get("TURNSTILE_SECRET_KEY", "").strip()


def turnstile_enabled() -> bool:
    """On when the secret is set, and always in production."""
    return bool(_secret()) or IS_PRODUCTION


def turnstile_site_key() -> str:
    """The key the page renders the widget with; '' when the check is off (the page then shows no widget)."""
    if not turnstile_enabled():
        return ""
    return os.environ.get("TURNSTILE_SITE_KEY", "").strip() or DEFAULT_SITE_KEY


async def verify_turnstile(token, client_ip: str) -> bool:
    """Whether Cloudflare accepts the token. Fails closed: no secret in production, a malformed token or
    Cloudflare not answering all reject the lesson (a bot must never get through to the paid models)."""
    if not turnstile_enabled():
        return True
    secret = _secret()
    if not secret:
        logger.error("TURNSTILE_SECRET_KEY is not set in production: every lesson is rejected until it is")
        return False
    if not isinstance(token, str) or not token or len(token) > MAX_TOKEN_CHARS:
        logger.warning(f"Missing or malformed Turnstile token from IP {client_ip}")
        return False

    data = {"secret": secret, "response": token}
    if client_ip and client_ip != "unknown":
        data["remoteip"] = client_ip
    try:
        async with httpx.AsyncClient(timeout=VERIFY_TIMEOUT_SECONDS) as client:
            response = await client.post(SITEVERIFY_URL, data=data)
        result = response.json()
    except (httpx.HTTPError, ValueError) as err:
        logger.warning(f"Could not reach Turnstile's siteverify ({err.__class__.__name__}): the lesson is rejected")
        return False

    if isinstance(result, dict) and result.get("success") is True:
        return True
    error_codes = result.get("error-codes") if isinstance(result, dict) else None
    logger.warning(f"Turnstile rejected the token from IP {client_ip}: {error_codes}")
    return False
