from fastapi import APIRouter, Request

router = APIRouter()


@router.get("/health")
async def health(request: Request) -> dict[str, object]:
    # Liveness only: no configuration, model name or secrets are exposed.
    return {"status": "ok", "service": "algobloom-ai-service", "mock_ai": request.app.state.settings.mock_ai}
