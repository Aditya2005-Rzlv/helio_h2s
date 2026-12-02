"""HELIOS agent team (Google ADK). Run with `adk web` / `adk run` from engine/, or via run_agent.py.

    root: helios ─┬─ planner      (portfolio under budget, regret across pathways, charger sizing)
                  ├─ red_team     (argues against the plan: value of information, validation limits)
                  ├─ librarian    (finds any of 7,489 public datasets and cites them)
                  ├─ news_scout   (AgentTool, Google Search grounding: live SG transport/energy news)
                  └─ shock_parser (AgentTool, structured output: news event → validated simulator shock)

Rules enforced in code, not just prompts:
  • every number in a final answer must trace to a tool result (guardrails.check_answer);
  • overclaiming language is flagged; the logit output is a modelled reallocation, never a forecast.
Requires GEMINI_API_KEY (Google AI Studio) or Vertex AI credentials to run.
"""
from __future__ import annotations

import asyncio
import random
import json
import os

from google.adk.agents import LlmAgent
from google.adk.tools import AgentTool, google_search
from functools import cached_property

from google.adk.models.google_llm import Gemini
from google.genai import Client, types

from . import tools as T
from .guardrails import check_answer
from .shock_schema import NewsEvent

MODEL_NAME = os.environ.get("HELIOS_MODEL", "gemini-3.5-flash")
# No client-side retries: the client's own backoff (2→30 s, 6 tries) hid each 429 inside a silent
# minute-long wait. HedgedGemini sees the rejection instead and retries within 1–5 s.
RETRY = types.HttpRetryOptions(attempts=1)
HEDGE_SECS = float(os.environ.get("HELIOS_HEDGE_SECS", "8"))
# Every other attempt goes to a second model in a second region: a separate capacity pool, so a
# congested gemini-3.8-flash queue on the global endpoint can't stall a whole run.
FALLBACK_MODEL = os.environ.get("HELIOS_FALLBACK_MODEL", "gemini-3.5-flash")
FALLBACK_LOCATION = os.environ.get("HELIOS_FALLBACK_LOCATION", "asia-southeast1")


class _RegionalGemini(Gemini):
    """Gemini on Vertex AI in a fixed region, whatever GOOGLE_CLOUD_LOCATION says."""

    location: str = "global"

    @cached_property
    def api_client(self) -> Client:
        return Client(
            vertexai=True,
            project=os.environ.get("GOOGLE_CLOUD_PROJECT"),
            location=self.location,
            http_options=types.HttpOptions(headers=self._tracking_headers, retry_options=self.retry_options),
        )


_FALLBACK = (
    _RegionalGemini(model=FALLBACK_MODEL, location=FALLBACK_LOCATION, retry_options=types.HttpRetryOptions(attempts=1))
    if os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("true", "1") and FALLBACK_MODEL
    else None
)
HEDGE_MAX_SECS = 240.0  # outlasts the ~2.5 min capacity stalls seen on Vertex; module-level: Gemini is a pydantic model, so class attributes become fields


class HedgedGemini(Gemini):
    """Races duplicate model calls when one is slow.

    On Vertex's shared on-demand capacity an identical small request usually answers in 2–5 s but
    sometimes queues for minutes (measured: 1.2 s, 2.0 s, 221 s, 76 s, 48 s), and occasionally every
    request stalls for ~2.5 min. A cancelled-and-resent call can land in the same queue, so slow
    attempts are kept running while fresh duplicates start at 1, 2, 3.5, 6, 9 and 13 × HEDGE_SECS;
    the first to finish wins; every second attempt (and retry) goes to FALLBACK_MODEL in
    FALLBACK_LOCATION, a separate capacity pool. Each attempt is
    buffered so only the winner's response is yielded. Fails with a clear error after HEDGE_MAX_SECS.
    """

    async def generate_content_async(self, llm_request, stream: bool = False):
        loop = asyncio.get_running_loop()
        t0 = loop.time()
        starts = [HEDGE_SECS * k for k in (0, 1, 2, 3.5, 6, 9, 13)]

        # Attempts share llm_request: ADK's preprocessing of it is idempotent and synchronous, and the
        # request holds uncopyable objects (tool locks), so it cannot be deep-copied per attempt.
        tries = 0

        async def attempt():
            nonlocal tries
            tries += 1
            if _FALLBACK is not None and tries % 2 == 0:
                # Shallow copy: only the model name differs; contents and config stay shared.
                req = llm_request.model_copy(update={"model": FALLBACK_MODEL})
                out = [r async for r in _FALLBACK.generate_content_async(req, stream)]
                print(f"[studio-model] answered by fallback {FALLBACK_MODEL}@{FALLBACK_LOCATION} (try {tries})", flush=True)
                return out
            return [r async for r in Gemini.generate_content_async(self, llm_request, stream)]

        pending: set = set()
        errors: list[BaseException] = []
        launched = retries = 0
        try:
            while True:
                now = loop.time() - t0
                while launched < len(starts) and starts[launched] <= now:
                    if launched:
                        print(f"[studio-model] hedge: no answer in {now:.0f}s, racing attempt {launched + 1}", flush=True)
                    pending.add(asyncio.ensure_future(attempt()))
                    launched += 1
                next_start = starts[launched] - now if launched < len(starts) else None
                budget = HEDGE_MAX_SECS - now
                if budget <= 0:
                    break
                wait = min(budget, next_start) if next_start is not None else budget
                if not pending:
                    # Every running attempt was turned away (usually 429: Vertex's shared capacity is
                    # full). Retry within seconds, with jitter, rather than idle until the next hedge.
                    backoff = min(2 ** min(retries, 3), 5) * random.uniform(0.7, 1.3)
                    await asyncio.sleep(max(min(wait, backoff), 0.01))
                    now = loop.time() - t0
                    if now < HEDGE_MAX_SECS and (launched >= len(starts) or starts[launched] > now):
                        retries += 1
                        print(f"[studio-model] retry {retries} after rejection at {now:.0f}s", flush=True)
                        pending.add(asyncio.ensure_future(attempt()))
                    continue
                done, pending = await asyncio.wait(pending, timeout=max(wait, 0.01), return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    exc = task.exception()
                    if exc is None:
                        for r in task.result():
                            yield r
                        return
                    code = getattr(exc, "code", None)
                    if isinstance(code, int) and 400 <= code < 500 and code != 429:
                        raise exc  # a bad request fails the same way every time; don't race it
                    errors.append(exc)
                    print(f"[studio-model] attempt rejected: {type(exc).__name__}: {str(exc)[:240]}", flush=True)
        finally:
            for task in pending:
                task.cancel()
        if errors and not pending:
            raise errors[-1]
        raise TimeoutError(f"Gemini did not answer within {HEDGE_MAX_SECS:.0f}s across {launched} parallel attempts; Vertex AI is congested, try again")


MODEL = HedgedGemini(model=MODEL_NAME, retry_options=RETRY)

HONESTY = (
    "Never state a number you did not get from a tool in this conversation. Quote tool numbers as given "
    "(round sensibly) and name the source. Mode shifts are a calibrated, modelled reallocation — never call "
    "them a forecast or a guarantee. If a tool cannot answer, say so."
)


def _remember_tool_result(tool, args, tool_context, tool_response):
    log = list(tool_context.state.get("helios_tool_results", []))
    log.append({"tool": getattr(tool, "name", str(tool)), "result": tool_response})
    tool_context.state["helios_tool_results"] = log[-30:]
    return None


def _citation_guard(callback_context, llm_response):
    """Flag unsupported numbers / overclaims in a final (non-tool-call) answer."""
    content = getattr(llm_response, "content", None)
    if not content or not content.parts:
        return None
    if any(getattr(p, "function_call", None) for p in content.parts):
        return None
    text = "".join(p.text or "" for p in content.parts if getattr(p, "text", None))
    if not text:
        return None
    results = [r["result"] for r in callback_context.state.get("helios_tool_results", [])]
    # The planner's own figures (e.g. "about S$3M") are given, not invented.
    user = getattr(callback_context, "user_content", None)
    if user and user.parts:
        results.append(" ".join(p.text or "" for p in user.parts))
    verdict = check_answer(text, results)
    callback_context.state["helios_last_guard"] = verdict
    if verdict["ok"]:
        return None
    note = "\n\n⚠ Guardrail: "
    if verdict["unsupported_numbers"]:
        note += f"could not trace {', '.join(verdict['unsupported_numbers'][:5])} to a tool result — treat as unverified. "
    if verdict["overclaims"]:
        note += f"overclaiming language removed/flagged ({', '.join(verdict['overclaims'])})."
    # Attach the note to the answer's last text part: a separate part streams as its own message and
    # the UI would show the warning in place of the answer.
    last = next((p for p in reversed(content.parts) if getattr(p, "text", None) and not getattr(p, "thought", False)), None)
    if last is not None:
        last.text = last.text + note
    else:
        content.parts.append(types.Part(text=note))
    return llm_response


common = dict(model=MODEL, after_tool_callback=_remember_tool_result, after_model_callback=_citation_guard)
# The model reasons before every turn; at the default level a three-agent answer took most of a
# minute. Low reasoning is enough for routing and for reading tool results. HELIOS_THINKING=high
# restores the default.
from google.adk.planners import BuiltInPlanner  # ADK takes the thinking setting only through a planner

common["planner"] = BuiltInPlanner(thinking_config=types.ThinkingConfig(thinking_level=os.environ.get("HELIOS_THINKING", "low")))

planner = LlmAgent(
    name="planner",
    description="Builds the investment plan: best interventions within a budget, risk attitude, robustness across Green Plan pathways, EV charger sizing.",
    instruction=(
        "You are a transport and energy planner for a Singapore district. Use list_interventions to see options, "
        "recommend_portfolio for a budget (ask for the budget if not given; default risk_aversion 0.5), "
        "pathway_regret to check robustness, size_ev_chargers for charging hubs. Explain the trade-off in plain "
        "language: what to fund, what it costs, expected net benefit, worst-case. " + HONESTY
    ),
    tools=[T.list_interventions, T.recommend_portfolio, T.pathway_regret, T.size_ev_chargers],
    **common,
)

red_team = LlmAgent(
    name="red_team",
    description="Challenges a plan: what could make it wrong, what uncertainty matters, which study to fund first.",
    instruction=(
        "You are the sceptical reviewer. For the plan under discussion, call value_of_information and "
        "model_validation. State the single uncertainty that most affects the decision, what study resolves it, "
        "what it costs and what it is worth. Name validation limits honestly (e.g. commute-based calibration, "
        "proxy study costs). Do not soften bad news. " + HONESTY
    ),
    tools=[T.value_of_information, T.model_validation, T.list_interventions, T.pathway_regret],
    **common,
)

librarian = LlmAgent(
    name="librarian",
    description="Finds Singapore government datasets relevant to a question and cites them by id and URL.",
    instruction="Use find_datasets to locate relevant public datasets. Return titles, agencies, coverage and URLs. " + HONESTY,
    tools=[T.find_datasets],
    **common,
)

news_scout = LlmAgent(
    name="news_scout",
    model=MODEL,
    description="Searches the web for recent Singapore transport, energy, heat and fuel-price news.",
    instruction=(
        "Search for news from the last 30 days that could change travel behaviour, energy prices, grid carbon or "
        "heat in Singapore (e.g. MRT line openings/closures, fuel price changes, heatwaves, ERP changes). Return up "
        "to 5 items: headline, date, URL, one-line summary. Only report what the sources say."
    ),
    tools=[google_search],  # Search grounding must be the agent's only tool
)

shock_parser = LlmAgent(
    name="shock_parser",
    model=MODEL,
    description="Converts ONE news item into a structured, validated HELIO simulator shock (or marks it irrelevant).",
    instruction=(
        "Given one news item, decide if it changes travel, energy or heat. If yes, choose exactly one shock type "
        "(heatwave, heavy_rain, oil_price_spike, pandemic, grid_carbon_spike, mrt_loop_closure, haze — haze needs psi and daysPerYear) and magnitudes "
        "justified by the article, years 2026–2036. If unsure, set relevant=false. Explain in rationale."
    ),
    output_schema=NewsEvent,
)

root_agent = LlmAgent(
    name="helios",
    description="HELIOS city decarbonisation copilot for planners.",
    instruction=(
        "You coordinate the HELIOS team for a city planner. Route: planning/budget questions → planner; "
        "'what could go wrong' / uncertainty → red_team; 'what data exists' → librarian; 'what happened in the "
        "news' → call news_scout, then shock_parser for each relevant item, then check_shock to validate before "
        "proposing it as a scenario. For accuracy questions call model_validation; for heat at a time call "
        "heat_at_hour. Finish every plan by asking red_team to challenge it. " + HONESTY
    ),
    sub_agents=[planner, red_team, librarian],
    tools=[AgentTool(agent=news_scout), AgentTool(agent=shock_parser), T.check_shock, T.model_validation, T.heat_at_hour],
    **common,
)
