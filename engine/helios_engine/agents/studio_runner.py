"""Stream an Agent Studio run as events (FastAPI SSE and the CLI share this).

Sessions persist for the life of the process (InMemorySessionService), or in Agent Platform
when AGENT_ENGINE_ID is set (VertexAiSessionService), so follow-up messages edit the same plan.

    HELIOS_MODEL=openai/gemma-4-26b OPENAI_API_BASE=http://127.0.0.1:8081/v1 OPENAI_API_KEY=x \\
      .venv/bin/python -m helios_engine.agents.studio_runner "Shade the walk to Tampines MRT, test it in today's haze"
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time
import uuid
from typing import AsyncIterator

APP = "helios_studio"
USER = "planner"
_runner = None


def studio_ready() -> tuple[bool, str]:
    m = os.environ.get("HELIOS_MODEL", "gemini-3.5-flash")
    if m.startswith(("openai/", "litellm/")):
        return (bool(os.environ.get("OPENAI_API_BASE")), "set OPENAI_API_BASE for the OpenAI-compatible model")
    ok = bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or os.environ.get("GOOGLE_GENAI_USE_VERTEXAI"))
    return ok, "set GEMINI_API_KEY (Google AI Studio) or Vertex AI env vars"


def _get_runner():
    global _runner
    if _runner is None:
        if os.environ.get("GEMINI_API_KEY") and not os.environ.get("GOOGLE_API_KEY"):
            os.environ["GOOGLE_API_KEY"] = os.environ["GEMINI_API_KEY"]
        from google.adk.runners import Runner

        from .studio import root_agent

        engine_id = os.environ.get("AGENT_ENGINE_ID")
        if engine_id:
            from google.adk.sessions import VertexAiSessionService

            sessions = VertexAiSessionService(project=os.environ["GOOGLE_CLOUD_PROJECT"], location=os.environ.get("GOOGLE_CLOUD_LOCATION", "us-central1"), agent_engine_id=engine_id)
        else:
            from google.adk.sessions import InMemorySessionService

            sessions = InMemorySessionService()
        _runner = Runner(agent=root_agent, app_name=APP, session_service=sessions)
    return _runner


def _summ(x, n: int = 600) -> str:
    s = json.dumps(x, ensure_ascii=False, default=str)
    return s if len(s) <= n else s[:n] + "…"


async def stream(message: str, session_id: str | None = None, plan: dict | None = None, scenario: dict | None = None) -> AsyncIterator[dict]:
    from google.genai import types

    sid = session_id or str(uuid.uuid4())
    # The planner's own words are screened before any agent runs; context added below is ours.
    from . import armor

    verdict = await asyncio.to_thread(armor.screen, message)
    if verdict["state"] == "blocked":
        yield {"type": "start", "session_id": sid}
        yield {"type": "screen", **verdict}
        yield {"type": "error", "message": armor.blocked_message(verdict)}
        yield {"type": "done", "seconds": 0.0}
        return
    runner = _get_runner()
    sc = scenario or {}
    conditions = {"pathway": sc.get("pathway") or "target_achieved", "ev_displacement": sc.get("evDisplacement") or "base"}
    # The map is the source of truth for incidents when a turn starts: a shock toggled there since the
    # last run (or kept from an earlier one) must be the shock the agents simulate and talk about.
    if scenario is not None:
        conditions["shocks"] = [x for x in (sc.get("shocks") or []) if isinstance(x, dict) and x.get("type")]
    existing = await runner.session_service.get_session(app_name=APP, user_id=USER, session_id=sid)
    if existing and any(existing.state.get(k) != v for k, v in conditions.items()):
        from google.adk.events import Event, EventActions

        await runner.session_service.append_event(existing, Event(author="user", actions=EventActions(state_delta=conditions)))
    if not existing:
        # New here (first turn, or a follow-up that reached a different instance): carry over the
        # plan the browser already shows so tools don't answer "No plan yet".
        # Start from the incidents already on the map, so a Studio run doesn't silently drop them.
        state = {"shocks": list((plan or {}).get("shocks") or []), **conditions}
        if plan and plan.get("area") and plan.get("change_ids"):
            state.update({"plan_area": plan["area"], "plan_ids": list(plan["change_ids"])})
            if session_id:
                message = f"{message}\n(Context: the current plan is area {plan['area']} with changes {', '.join(plan['change_ids'])}; continue from it.)"
        await runner.session_service.create_session(app_name=APP, user_id=USER, session_id=sid, state=state)
    shocks_now = conditions.get("shocks")
    if shocks_now:
        named = ", ".join(f"{x['type']} from {x.get('startYear', '?')}" for x in shocks_now)
        message = f"{message}\n(Shocks already on the map and kept in this scenario: {named}. They stay unless the planner asks to remove them.)"
    elif shocks_now is not None:
        message = f"{message}\n(No shocks are on the map.)"
    t0 = time.time()
    yield {"type": "start", "session_id": sid}
    yield {"type": "screen", **verdict}
    msg = types.Content(role="user", parts=[types.Part(text=message)])
    try:
        async for ev in runner.run_async(user_id=USER, session_id=sid, new_message=msg):
            for p in (ev.content.parts if ev.content else []) or []:
                if getattr(p, "function_call", None):
                    yield {"type": "call", "agent": ev.author, "tool": p.function_call.name, "args": dict(p.function_call.args or {}), "t": round(time.time() - t0, 1)}
                elif getattr(p, "function_response", None):
                    resp = p.function_response.response
                    err = resp.get("error") if isinstance(resp, dict) else None
                    yield {"type": "result", "agent": ev.author, "tool": p.function_response.name, "ok": not err, "summary": err or _summ(resp), "t": round(time.time() - t0, 1)}
                elif getattr(p, "text", None) and not getattr(p, "thought", False):
                    yield {"type": "say", "agent": ev.author, "text": p.text, "t": round(time.time() - t0, 1)}
    except Exception as e:  # noqa: BLE001
        yield {"type": "error", "message": f"{type(e).__name__}: {e}"}
    sess = await runner.session_service.get_session(app_name=APP, user_id=USER, session_id=sid)
    st = sess.state if sess else {}
    yield {
        "type": "plan",
        "area": st.get("plan_area"),
        "change_ids": st.get("plan_ids", []),
        "shocks": st.get("shocks", []),
        "guard": st.get("helios_last_guard"),
    }
    yield {"type": "done", "seconds": round(time.time() - t0, 1)}


async def _cli(q: str):
    async for e in stream(q):
        if e["type"] == "call":
            print(f"  [{e['agent']}] → {e['tool']}({json.dumps(e['args'])[:120]})")
        elif e["type"] == "result":
            print(f"  [{e['agent']}] ← {e['tool']} {'ok' if e['ok'] else 'ERROR ' + e['summary']}")
        elif e["type"] == "say":
            print(f"\n[{e['agent']}] {e['text']}\n")
        else:
            print(e)


if __name__ == "__main__":
    asyncio.run(_cli(" ".join(sys.argv[1:]) or "We have S$5M for Tampines. Make the walk to the MRT cooler and test it against today's haze."))
