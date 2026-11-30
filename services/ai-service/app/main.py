"""App factory. Run with: uvicorn app.main:app --host 0.0.0.0 --port 8001"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import cache

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app import schemas, security
from app.agents import ComplexityAnalyzer, ProblemGenerator
from app.config import Settings, get_settings
from app.errors import AIErrorCode, AIServiceError, error_response, request_id_of
from app.llm_client import LLMClient, RetryPolicy
from app.llm_client.gemini import GeminiClient
from app.llm_client.mock import MockLLMClient
from app.llm_client.openrouter import OpenRouterClient

log = logging.getLogger("algobloom.ai")


def _default_llm(settings: Settings) -> LLMClient:
    if settings.mock_ai:
        return MockLLMClient()
    if settings.llm_provider == "openrouter":
        assert settings.openrouter_api_key is not None  # enforced by Settings validation
        return OpenRouterClient(
            settings.openrouter_api_key.get_secret_value(),
            settings.openrouter_model,
            max_output_tokens=settings.gemini_max_output_tokens,
        )
    assert settings.gemini_api_key is not None  # enforced by Settings validation
    return GeminiClient(
        settings.gemini_api_key.get_secret_value(),
        settings.gemini_model,
        base_url=settings.gemini_base_url,
        thinking_level=settings.gemini_thinking_level,
        max_output_tokens=settings.gemini_max_output_tokens,
    )


def create_app(
    settings: Settings | None = None,
    llm: LLMClient | None = None,
    policy: RetryPolicy | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    owns_llm = llm is None  # only close clients this app created
    llm = llm or _default_llm(settings)
    policy = policy or RetryPolicy(max_retries=settings.max_retries, base_backoff_ms=settings.base_backoff_ms)
    schemas.preload()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        aclose = getattr(llm, "aclose", None)
        if owns_llm and aclose is not None:
            await aclose()

    app = FastAPI(
        lifespan=lifespan,
        title="AlgoBloom AI Pedagogical Service",
        version="0.1.0",
        # The contract is services/ai-service/openapi.yaml; no generated docs on an internal port.
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.settings = settings
    app.state.problem_generator = ProblemGenerator(llm, policy, settings.generate_deadline_ms)
    app.state.complexity_analyzer = ComplexityAnalyzer(
        llm, policy, settings.analyze_deadline_ms, review_hints=settings.hint_review
    )

    @app.exception_handler(AIServiceError)
    async def _ai_error(request: Request, exc: AIServiceError) -> JSONResponse:
        return error_response(exc, request_id_of(request))

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error request_id=%s", request_id_of(request))
        return error_response(
            AIServiceError(AIErrorCode.INTERNAL_ERROR, "An unexpected internal error occurred."),
            request_id_of(request),
        )

    from app.routes import ai, health

    app.include_router(health.router)
    app.include_router(ai.router)
    security.install(app, settings.internal_api_key.get_secret_value())
    log.info("ai-service ready mock_ai=%s model=%s", settings.mock_ai, llm.model_version)
    return app


@cache
def _app_from_env() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    try:
        return create_app()
    except Exception:
        # Exit code 3 is uvicorn's "startup failure": its multi-worker supervisor stops instead of
        # respawning the worker forever. (app.preflight normally catches config errors earlier.)
        log.exception("ai-service failed to start")
        raise SystemExit(3) from None


def __getattr__(name: str) -> FastAPI:
    # Lazy module attribute so `uvicorn app.main:app` builds the app (once) from the environment,
    # while tests import create_app without needing INTERNAL_API_KEY set.
    if name == "app":
        return _app_from_env()
    raise AttributeError(name)
