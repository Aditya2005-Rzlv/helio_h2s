"""The HELIO shock schema (mirrors web/lib/compass/world/types.ts `Shock`) and a strict validator.

The news agent reads real news; the parser turns an event into ONE of these shocks. Anything that
doesn't validate is rejected rather than "best-guessed" into the simulator.
"""


import json
from typing import Annotated, Literal, Optional, Union

from pydantic import AfterValidator, BaseModel, Field, TypeAdapter, ValidationError


def _above(lo: float, hi: float):
    """A float in (lo, hi]. Gemini's response schema has no exclusiveMinimum (the SDK rejects
    Field(gt=...)), so the schema says minimum=lo and a validator still rejects lo itself."""

    def check(v: float) -> float:
        if v <= lo:
            raise ValueError(f"must be greater than {lo}")
        return v

    return Annotated[float, Field(ge=lo, le=hi), AfterValidator(check)]


class _Base(BaseModel):
    startYear: int = Field(..., ge=2026, le=2036)
    durationYears: int = Field(..., ge=1, le=10)


class Heatwave(_Base):
    type: Literal["heatwave"]
    severity: _above(0, 1) = Field(...)


class HeavyRain(_Base):
    type: Literal["heavy_rain"]
    severity: _above(0, 1) = Field(...)


class OilPriceSpike(_Base):
    type: Literal["oil_price_spike"]
    carCostIncreasePct: _above(0, 200) = Field(...)


class Pandemic(_Base):
    type: Literal["pandemic"]
    demandDropPct: _above(0, 95) = Field(...)
    recoveryYears: int = Field(..., ge=0, le=10)


class GridCarbonSpike(_Base):
    type: Literal["grid_carbon_spike"]
    gridFactorMultiplier: _above(1, 3) = Field(...)


class MrtLoopClosure(_Base):
    type: Literal["mrt_loop_closure"]
    mrtSpeedupPct: _above(0, 50) = Field(...)


class Haze(_Base):
    """Transboundary smoke haze. psi = typical 24-h PSI on haze days (NEA scale); daysPerYear = haze days."""

    type: Literal["haze"]
    psi: float = Field(..., ge=51, le=500)
    daysPerYear: int = Field(..., ge=1, le=180)


Shock = Union[Heatwave, HeavyRain, OilPriceSpike, Pandemic, GridCarbonSpike, MrtLoopClosure, Haze]
_ADAPTER = TypeAdapter(Shock)


class NewsEvent(BaseModel):
    """Structured output of the news agent: one event and, if relevant, its shock."""

    headline: str
    source_url: str
    date: str
    relevant: bool = Field(..., description="Does this event change travel, energy or heat in the district?")
    shock: Optional[Shock] = None
    rationale: str = Field(..., description="Why this shock and these magnitudes; cite the article.")


def validate_shock(shock_json: str) -> dict:
    try:
        obj = json.loads(shock_json) if isinstance(shock_json, str) else shock_json
        s = _ADAPTER.validate_python(obj)
        return {"valid": True, "shock": s.model_dump(), "errors": []}
    except (ValidationError, json.JSONDecodeError, TypeError) as e:
        errs = e.errors() if isinstance(e, ValidationError) else [str(e)]
        return {"valid": False, "shock": None, "errors": [str(x) for x in errs][:6]}
