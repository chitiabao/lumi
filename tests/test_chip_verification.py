import pytest

from backend.chip_verification import attach_chip_verifications, compare_external, process_corners, validate_evidence
from schema.chip import ChipConfig


@pytest.fixture
def config():
    return ChipConfig(format="chip-v1", name="verification", test={"centerNm": 1550, "wavelengths": [1540, 1550, 1560]}, design={
        "root": "root", "circuits": [], "models": [], "layout": {"width": 500}
    })


def package(config, wavelengths=(1540, 1550, 1560), geometry=None, design=None):
    report_geometry = validate_evidence({"designVersion": "d1", "geometryVersion": "x", "conditions": {},
                                         "source": "fixture", "result": {"wavelengths": []}, "units": {},
                                         "wavelengths": [], "modelVersion": "m1"}, config)["geometryVersion"]
    return {
        "designVersion": design or "d1",
        "geometryVersion": geometry or report_geometry,
        "conditions": {"corner": "TT", "temperatureK": 300},
        "source": "fixture/run-1",
        "result": {"wavelengths": list(wavelengths), "transmission": [0.9] * len(wavelengths)},
        "units": {"transmission": "1"},
        "wavelengths": list(wavelengths),
        "modelVersion": "m1",
    }


def test_missing_partial_and_valid(config):
    missing = validate_evidence({}, config)
    assert missing["status"] == "missing"
    assert missing["manufacturingSignoff"] is False

    partial = validate_evidence(package(config, (1550,)), config)
    assert partial["status"] == "partial"
    assert partial["coveredNm"] == [1550]
    assert partial["missingNm"] == [1540, 1560]

    valid = validate_evidence(package(config), config)
    assert valid["status"] == "valid"
    assert valid["coveredNm"] == [1540, 1550, 1560]
    assert valid["manufacturingSignoff"] is False


def test_stale_geometry_and_compare(config):
    stale = validate_evidence(package(config, geometry="wrong"), config)
    assert stale["status"] == "stale"
    assert stale["coveredNm"] == []
    assert "几何版本已变更" in stale["reasons"]

    comparison = compare_external({"lossDb": 1.0, "wavelengthNm": 1550}, {"lossDb": 1.1, "wavelengthNm": 1550}, tolerance=0.01)
    assert comparison["status"] == "mismatch"
    assert comparison["differences"]["lossDb"]["difference"] == pytest.approx(0.1)


def test_process_corners_requires_explicit_solver(config):
    missing = process_corners(config, ["FF", "SS"])
    assert missing["status"] == "missing"
    assert missing["threeD"]["status"] == "missing"

    scanned = process_corners(config, ["FF", "SS"], lambda cfg, corner: {"corner": corner, "kind": "process"})
    assert scanned["status"] == "valid"
    assert scanned["completed"] == 2
    assert scanned["manufacturingSignoff"] is False
    assert scanned["threeD"]["status"] == "missing"


def test_attach_function_is_independent():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    attach_chip_verifications(app)
    response = TestClient(app).post("/api/chips/verifications", json={"config": {
        "format": "chip-v1", "name": "verification", "design": {"root": "root", "circuits": [], "models": []},
        "test": {"centerNm": 1550, "wavelengths": [1550]}
    }, "package": {}})
    assert response.status_code == 200
    assert response.json()["status"] == "missing"
