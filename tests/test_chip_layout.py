from pathlib import Path

import pytest

from engine.chip_layout import back_annotate, drc, export_gds, layout, lvs, read_gds
from engine.chip_templates import template


def test_benes_layout_uses_physical_routes_and_rules(tmp_path):
    config = template("benes")
    chip = layout(config)
    assert chip["geometryVersion"] == "teaching-layout-0.1"
    assert chip["units"] == "um"
    assert chip["ruleVersion"] == "teaching-0.1"
    assert len(chip["instances"]) == 30
    assert len(chip["routes"]) == 32
    assert chip["stats"]["totalLengthUm"] > 0
    assert chip["stats"]["connectedRouteCount"] == len(chip["routes"])
    assert all(route["points"] and route["lengthUm"] > 0 for route in chip["routes"])
    assert chip["lvs"]["passed"]
    result = export_gds(chip, tmp_path / "chip.gds")
    restored = read_gds(result["path"])
    assert restored["verified"]
    assert restored["units"] == "um"
    assert restored["metadata"]["layers"] == chip["layers"]
    assert restored["metadata"]["stats"] == chip["stats"]
    assert restored["metadata"]["routes"][0]["points"] == chip["routes"][0]["points"]


def test_drc_locates_open_spacing_and_bend_violations():
    chip = layout(template("benes"))
    open_route = chip["routes"][0]
    open_route["connected"] = False
    open_route["points"] = []
    close_route = chip["routes"][1]
    close_route["spacingUm"] = 0.25
    bend_route = chip["routes"][2]
    bend_route["bendCount"] = 1
    bend_route["bendRadiusUm"] = 1.0
    violations = drc(chip)
    assert {item["code"] for item in violations} >= {"OPEN", "SPACING", "BEND_RADIUS"}
    assert any(item["route"] == open_route["id"] for item in violations if item["code"] == "OPEN")
    assert any(item["route"] == close_route["id"] for item in violations if item["code"] == "SPACING")
    assert any(item["route"] == bend_route["id"] for item in violations if item["code"] == "BEND_RADIUS")


def test_lvs_finds_missing_physical_connection_and_back_annotation():
    config = template("benes")
    chip = layout(config)
    removed = chip["routes"].pop()
    report = lvs(chip, config.design)
    assert not report["passed"]
    assert removed["id"] in report["missing"]
    annotated = back_annotate(config, layout(config))
    assert annotated.design.layout["geometryVersion"] == "teaching-layout-0.1"
    assert annotated.design.layout["backAnnotatedFrom"] == {}
    links = [link for circuit in annotated.design.circuits for link in circuit.links]
    assert any(link.lengthUm > 0 for link in links)
    assert all(link.neff > 0 for link in links)


def test_export_gds_readback_without_metadata_reports_unverified(tmp_path):
    import gdstk

    path = Path(tmp_path) / "plain.gds"
    lib = gdstk.Library(unit=1e-6, precision=1e-9)
    cell = lib.new_cell("plain")
    cell.add(gdstk.rectangle((0, 0), (1, 1), layer=7))
    lib.write_gds(str(path))
    restored = read_gds(path)
    assert not restored["verified"]
    assert 7 in restored["layers"]
