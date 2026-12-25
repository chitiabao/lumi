"""Teaching photonic-chip layout, extraction, DRC/LVS, and back annotation."""

from __future__ import annotations

import base64
import copy
import json
import math
from pathlib import Path
from typing import Any

import gdstk
from shapely.geometry import LineString, Point

from schema.chip import ChipConfig, ChipDesign, Circuit


_RULES = {
    "teaching-0.1": {
        "minWidthUm": 0.5,
        "minSpacingUm": 1.0,
        "minBendRadiusUm": 5.0,
        "layers": {"waveguide": 1, "ports": 10, "instances": 20},
        "units": "um",
        "source": "lumi teaching rules, illustrative only",
    }
}
_META_PREFIX = "LUMI_LAYOUT "


def _value(config: Any, name: str, default=None):
    if isinstance(config, dict):
        return config.get(name, default)
    return getattr(config, name, default)


def _as_design(config: Any) -> ChipDesign:
    if isinstance(config, ChipDesign):
        return config
    design = _value(config, "design")
    return ChipDesign.model_validate(design) if isinstance(design, dict) else design


def _rule(rule_version: str) -> dict:
    if rule_version not in _RULES:
        raise ValueError(f"未知教学规则版本: {rule_version}")
    return copy.deepcopy(_RULES[rule_version])


def _port_xy(origin, side: str, index: int, width=40.0, height=20.0):
    x, y = origin
    if side == "in":
        return [x, y + height * (index + 1) / 3], "west"
    return [x + width, y + height * (index + 1) / 3], "east"


def _model_maps(design):
    return {item.id: item for item in [*design.models, *design.circuits]}


def _route_points(source, target):
    sx, sy = source
    tx, ty = target
    if abs(sy - ty) < 1e-9:
        return [[sx, sy], [tx, ty]]
    mx = (sx + tx) / 2
    return [[sx, sy], [mx, sy], [mx, ty], [tx, ty]]


def _path_metrics(points, bend_radius):
    length = sum(math.dist(a, b) for a, b in zip(points, points[1:]))
    bends = max(0, len(points) - 2)
    bend_length = bends * math.pi * bend_radius / 2
    return length, bends, bend_length


def _endpoint_parts(endpoint: str):
    bits = endpoint.split(".")
    return ".".join(bits[:-1]), bits[-1]


def layout(config, positions=None, rule_version="teaching-0.1") -> dict:
    rules = _rule(rule_version)
    design = _as_design(config)
    definitions = _model_maps(design)
    root = definitions.get(design.root)
    if not isinstance(root, Circuit):
        raise ValueError("设计缺少根电路")
    positions = positions or {}
    instances = []
    routes = []
    endpoint_map = {}
    instance_map = {}
    serial = 0

    def place_circuit(circuit, prefix, origin, scale=1.0):
        nonlocal serial
        for i, inst in enumerate(circuit.instances):
            path = f"{prefix}.{inst.id}" if prefix else inst.id
            pos = positions.get(path, positions.get(inst.id, [origin[0] + (i % 3) * 80, origin[1] + (i // 3) * 60]))
            if isinstance(pos, dict):
                pos = [pos["x"], pos["y"]]
            child = definitions.get(inst.ref)
            if child is None:
                continue
            port_defs = child.ports
            inst_record = {"id": path, "ref": inst.ref, "name": inst.name, "position": list(pos),
                           "ports": {}, "layer": rules["layers"]["instances"]}
            instance_map[path] = inst_record
            instances.append(inst_record)
            for pidx, port in enumerate(port_defs):
                side = port.direction
                xy, orientation = _port_xy(pos, side, pidx, 40 * scale, 20 * scale)
                endpoint_map[f"{path}.{port.id}"] = xy
                inst_record["ports"][port.id] = {"position": xy, "direction": side, "orientation": orientation}
            serial += 1
            if isinstance(child, Circuit):
                place_circuit(child, path, pos, scale * 0.7)

    place_circuit(root, "", [0.0, 0.0])

    def add_circuit_routes(circuit, prefix):
        for link in circuit.links:
            source_name = f"{prefix}.{link.source}" if prefix else link.source
            target_name = f"{prefix}.{link.target}" if prefix else link.target
            source = endpoint_map.get(source_name)
            target = endpoint_map.get(target_name)
            if source is None or target is None:
                points = []
                connected = False
            else:
                points = _route_points(source, target)
                connected = True
            route_id = f"{prefix + '.' if prefix else ''}{link.id}"
            length, bends, bend_length = _path_metrics(points, rules["minBendRadiusUm"]) if points else (0.0, 0, 0.0)
            routes.append({"id": route_id, "source": source_name, "target": target_name,
                           "points": points, "connected": connected, "lengthUm": length,
                           "bendCount": bends, "bendRadiusUm": rules["minBendRadiusUm"],
                           "bendLengthUm": bend_length, "crossings": 0, "spacingUm": None,
                           "neff": link.neff, "lossDb": link.lossDb,
                           "layer": rules["layers"]["waveguide"]})
        for inst in circuit.instances:
            child = definitions.get(inst.ref)
            if isinstance(child, Circuit):
                child_prefix = f"{prefix}.{inst.id}" if prefix else inst.id
                add_circuit_routes(child, child_prefix)

    add_circuit_routes(root, "")
    lines = [(r, LineString(r["points"])) for r in routes if r["connected"] and len(r["points"]) > 1]
    for i, (route, line) in enumerate(lines):
        distances = []
        for other, other_line in lines[i + 1:]:
            if route["source"] in (other["source"], other["target"]) or route["target"] in (other["source"], other["target"]):
                continue
            distance = line.distance(other_line)
            distances.append(distance)
            if line.crosses(other_line):
                route["crossings"] += 1
                other["crossings"] += 1
        if distances:
            route["spacingUm"] = min(distances)

    result = {
        "geometryVersion": "teaching-layout-0.1",
        "ruleVersion": rule_version,
        "instances": instances,
        "routes": routes,
        "stats": {},
        "violations": [],
        "lvs": {},
        "layers": rules["layers"],
        "units": rules["units"],
        "source": rules["source"],
        "unverified": ["PDK器件几何、制造工艺角和流片签核未覆盖"],
    }
    result["stats"] = {
        "instanceCount": len(instances), "routeCount": len(routes),
        "connectedRouteCount": sum(r["connected"] for r in routes),
        "totalLengthUm": sum(r["lengthUm"] for r in routes),
        "totalBendCount": sum(r["bendCount"] for r in routes),
        "totalBendLengthUm": sum(r["bendLengthUm"] for r in routes),
        "crossingCount": sum(r["crossings"] for r in routes) // 2,
        "minSpacingUm": min((r["spacingUm"] for r in routes if r["spacingUm"] is not None), default=None),
    }
    result["violations"] = drc(result)
    result["lvs"] = lvs(result, design)
    return result


def drc(chip_layout) -> list:
    rule_version = chip_layout.get("ruleVersion", "teaching-0.1")
    rules = _rule(rule_version)
    violations = []
    for route in chip_layout.get("routes", []):
        rid = route.get("id")
        if not route.get("connected") or len(route.get("points", [])) < 2:
            violations.append({"code": "OPEN", "message": "波导断路", "route": rid,
                               "location": route.get("points", [])[:1]})
        if route.get("bendCount", 0) and route.get("bendRadiusUm", 0) < rules["minBendRadiusUm"]:
            violations.append({"code": "BEND_RADIUS", "message": "弯曲半径小于教学规则", "route": rid,
                               "valueUm": route.get("bendRadiusUm"), "requiredUm": rules["minBendRadiusUm"]})
        if route.get("spacingUm") is not None and route["spacingUm"] < rules["minSpacingUm"]:
            violations.append({"code": "SPACING", "message": "波导间距不足", "route": rid,
                               "valueUm": route["spacingUm"], "requiredUm": rules["minSpacingUm"]})
        if route.get("crossings", 0):
            violations.append({"code": "CROSSING", "message": "波导发生交叉", "route": rid,
                               "count": route["crossings"]})
    return violations


def lvs(chip_layout, design) -> dict:
    design = _as_design(design)
    expected = []
    definitions = _model_maps(design)
    root = definitions.get(design.root)
    if isinstance(root, Circuit):
        def collect(circuit, prefix):
            for link in circuit.links:
                expected.append(f"{prefix + '.' if prefix else ''}{link.id}")
            for inst in circuit.instances:
                child = definitions.get(inst.ref)
                if isinstance(child, Circuit):
                    collect(child, f"{prefix + '.' if prefix else ''}{inst.id}")
        collect(root, "")
    actual = {r.get("id") for r in chip_layout.get("routes", [])}
    missing = sorted(set(expected) - actual)
    extra = sorted(actual - set(expected))
    open_routes = sorted(r["id"] for r in chip_layout.get("routes", []) if not r.get("connected"))
    return {"passed": not missing and not extra and not open_routes,
            "expectedRoutes": len(expected), "extractedRoutes": len(actual),
            "missing": missing, "extra": extra, "open": open_routes,
            "source": "geometric endpoint extraction"}


def _encode_metadata(data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode()


def export_gds(chip_layout, path) -> dict:
    path = Path(path)
    lib = gdstk.Library(unit=1e-6, precision=1e-9)
    cell = lib.new_cell("LUMI_CHIP")
    waveguide_layer = int(chip_layout.get("layers", {}).get("waveguide", 1))
    for route in chip_layout.get("routes", []):
        points = route.get("points", [])
        if len(points) > 1:
            cell.add(gdstk.FlexPath(points, 0.5, layer=waveguide_layer, datatype=0))
        for point in points[:1]:
            cell.add(gdstk.Label(route.get("id", "port"), point, layer=int(chip_layout.get("layers", {}).get("ports", 10))))
    metadata = _META_PREFIX + _encode_metadata(chip_layout)
    cell.add(gdstk.Label(metadata, (0.0, -1000.0), layer=999, texttype=99))
    lib.write_gds(str(path))
    return {"path": str(path), "format": "GDSII", "geometryVersion": chip_layout.get("geometryVersion"),
            "layers": chip_layout.get("layers", {}), "units": chip_layout.get("units", "um"),
            "routeCount": len(chip_layout.get("routes", []))}


def read_gds(path) -> dict:
    lib = gdstk.read_gds(str(path))
    metadata = None
    layers = set()
    labels = []
    polygons = 0
    for cell in lib.cells:
        polygons += len(cell.polygons) + len(cell.paths)
        for item in cell.labels:
            labels.append(item.text)
            if item.text.startswith(_META_PREFIX):
                try:
                    metadata = json.loads(base64.urlsafe_b64decode(item.text[len(_META_PREFIX):]).decode())
                except (ValueError, UnicodeDecodeError):
                    pass
        for item in cell.polygons:
            layers.add(item.layer)
        for item in cell.paths:
            layers.add(item.layer)
    if metadata is None:
        return {"format": "GDSII", "cells": len(lib.cells), "layers": sorted(layers), "labels": labels,
                "polygons": polygons, "metadata": None, "verified": False}
    return {"format": "GDSII", "cells": len(lib.cells), "layers": sorted(layers), "labels": labels,
            "polygons": polygons, "metadata": metadata, "verified": True,
            "units": metadata.get("units"), "ports": [r.get("source") for r in metadata.get("routes", [])]}


def back_annotate(config, chip_layout) -> ChipConfig:
    cfg = config if isinstance(config, ChipConfig) else ChipConfig.model_validate(config)
    updated = cfg.model_copy(deep=True)
    route_map = {r["id"]: r for r in chip_layout.get("routes", [])}
    for circuit in updated.design.circuits:
        for link in circuit.links:
            route = route_map.get(link.id)
            if route is None:
                route = route_map.get(f"{circuit.id}.{link.id}")
            if route is not None:
                link.lengthUm = float(route.get("lengthUm", link.lengthUm))
                link.neff = float(route.get("neff", link.neff))
                link.lossDb = float(route.get("lossDb", link.lossDb))
    old_layout = copy.deepcopy(updated.design.layout)
    updated.design.layout = {"backAnnotatedFrom": old_layout, "geometryVersion": chip_layout.get("geometryVersion"),
                             "actualRoutes": copy.deepcopy(chip_layout.get("routes", [])),
                             "source": "physical-layout-back-annotation"}
    return updated
