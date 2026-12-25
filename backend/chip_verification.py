"""Pure functions for chip-level verification evidence."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Callable, Iterable


KINDS = ("process", "dispersion", "thermal", "power", "3d")


def _dump(value: Any) -> Any:
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json")
    return value


def _geometry_version(config: Any) -> str:
    design = _dump(config.design if hasattr(config, "design") else config.get("design", {}))
    payload = json.dumps(design, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(payload.encode()).hexdigest()


def _design_version(config: Any) -> Any:
    if hasattr(config, "designVersion"):
        return config.designVersion
    if isinstance(config, dict):
        return config.get("designVersion", config.get("revision"))
    return None


def _config_value(config: Any, name: str, default: Any = None) -> Any:
    value = getattr(config, name, default) if not isinstance(config, dict) else config.get(name, default)
    return _dump(value)


def _requested_wavelengths(config: Any) -> list[float]:
    test = _config_value(config, "test", {}) or {}
    values = list(test.get("wavelengths", [])) if isinstance(test, dict) else []
    center = test.get("centerNm") if isinstance(test, dict) else None
    if center is not None:
        values.append(center)
    return sorted(set(values))


def _package_value(package: Any, name: str, default: Any = None) -> Any:
    return getattr(package, name, default) if not isinstance(package, dict) else package.get(name, default)


def _result_wavelengths(package: Any) -> list[float]:
    values = _package_value(package, "wavelengths", []) or []
    result = _package_value(package, "result", {}) or {}
    if isinstance(result, dict):
        values = result.get("wavelengths", result.get("wavelengthsNm", values))
    return sorted(set(values or []))


def _empty_report(expected: list[float], geometry: str, design: Any) -> dict:
    return {
        "status": "missing",
        "designVersion": design,
        "geometryVersion": geometry,
        "requestedNm": expected,
        "coveredNm": [],
        "missingNm": expected,
        "staleNm": [],
        "reasons": ["缺少验证证据"],
        "manufacturingSignoff": False,
    }


def validate_evidence(package: Any, config: Any) -> dict:
    """Validate one externally supplied evidence package against a chip config.

    Coverage is determined only from declared wavelengths and matching versions.
    A result can describe evidence, but it never grants manufacturing sign-off.
    """
    expected = _requested_wavelengths(config)
    geometry = _geometry_version(config)
    design = _design_version(config)
    required = ("designVersion", "geometryVersion", "conditions", "source", "result", "units",
                "wavelengths", "modelVersion")
    missing = [field for field in required if _package_value(package, field, None) is None]
    if missing:
        report = _empty_report(expected, geometry, design)
        report["reasons"] = [f"缺少字段: {', '.join(missing)}"]
        report["missingFields"] = missing
        return report

    supplied = _result_wavelengths(package)
    covered = sorted(set(expected) & set(supplied))
    missing_wavelengths = sorted(set(expected) - set(supplied))
    stale_reasons = []
    package_design = _package_value(package, "designVersion")
    if design is not None and package_design != design:
        stale_reasons.append("设计版本已变更")
    if _package_value(package, "geometryVersion") != geometry:
        stale_reasons.append("几何版本已变更")
    config_model_versions = _config_value(config, "modelVersions", None)
    package_model = _package_value(package, "modelVersion")
    if config_model_versions is not None:
        allowed = set(config_model_versions.values()) if isinstance(config_model_versions, dict) else set(config_model_versions)
        if package_model not in allowed:
            stale_reasons.append("模型版本已变更")

    if stale_reasons:
        status = "stale"
        valid_covered, stale_wavelengths = [], sorted(set(supplied) & set(expected))
    elif not covered:
        status = "missing"
        valid_covered, stale_wavelengths = [], []
    elif set(covered) != set(expected):
        status = "partial"
        valid_covered, stale_wavelengths = covered, []
    else:
        status = "valid"
        valid_covered, stale_wavelengths = covered, []

    reasons = list(stale_reasons)
    if status == "partial":
        reasons.append("仅覆盖部分请求波长")
    if status == "missing" and not stale_reasons:
        reasons.append("没有覆盖请求波长")
    reasons.append("证据不足以进行制造签核")
    return {
        "status": status,
        "designVersion": design,
        "geometryVersion": geometry,
        "requestedNm": expected,
        "coveredNm": valid_covered,
        "missingNm": missing_wavelengths,
        "staleNm": stale_wavelengths,
        "suppliedNm": supplied,
        "source": _package_value(package, "source"),
        "units": _package_value(package, "units"),
        "modelVersion": package_model,
        "reasons": reasons,
        "manufacturingSignoff": False,
    }


def compare_external(reference: Any, external: Any, tolerance: float = 1e-9) -> dict:
    """Compare two result payloads while preserving per-field traceability."""
    ref = _dump(reference) or {}
    ext = _dump(external) or {}
    if not isinstance(ref, dict) or not isinstance(ext, dict):
        raise ValueError("外部结果必须为对象")
    keys = sorted(set(ref) | set(ext))
    differences = {}
    for key in keys:
        if key not in ref or key not in ext:
            differences[key] = {"reference": ref.get(key), "external": ext.get(key)}
            continue
        a, b = ref[key], ext[key]
        if isinstance(a, (int, float)) and isinstance(b, (int, float)):
            delta = abs(a - b)
            if delta > tolerance:
                differences[key] = {"reference": a, "external": b, "difference": delta}
        elif a != b:
            differences[key] = {"reference": a, "external": b}
    return {"status": "valid" if not differences else "mismatch", "tolerance": tolerance,
            "differences": differences, "manufacturingSignoff": False}


def process_corners(config: Any, corners: Iterable[Any], solver: Callable[..., Any] | None = None) -> dict:
    """Run explicitly parameterized process corners.

    A solver must be supplied for computation. The function never promotes 2-D
    output to a 3-D manufacturing conclusion.
    """
    requested = list(corners)
    results = []
    for corner in requested:
        if solver is None:
            results.append({"corner": _dump(corner), "status": "missing", "result": None,
                            "reasons": ["未提供工艺角求解器"]})
            continue
        value = solver(config, corner)
        results.append({"corner": _dump(corner), "status": "valid", "result": _dump(value),
                        "reasons": []})
    return {"corners": results, "requested": len(requested),
            "completed": sum(row["status"] == "valid" for row in results),
            "status": "valid" if results and all(row["status"] == "valid" for row in results) else
                      "partial" if any(row["status"] == "valid" for row in results) else "missing",
            "manufacturingSignoff": False,
            "threeD": {"status": "missing", "reasons": ["未提供独立三维验证结果"]}}


def attach_chip_verifications(app) -> None:
    """Attach verification endpoints without changing the existing chip router."""
    from fastapi import APIRouter

    router = APIRouter(prefix="/api/chips")

    @router.post("/verifications")
    def verify(body: dict):
        return validate_evidence(body.get("package", body), body["config"])

    app.include_router(router)
