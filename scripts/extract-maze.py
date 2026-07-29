#!/usr/bin/env python3
"""Trace the supplied maze blueprint onto its 0/60/120-degree lattice.

The source is unusually clean: every wall is one or more unit edges on a
triangular lattice.  This script classifies those edges from image pixels,
refines the four source-lattice fit parameters against the antialiased ink,
and writes the compact authoritative TypeScript dataset used by the game.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import cv2
import numpy as np


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SOURCE = REPOSITORY_ROOT / "artifacts" / "maze-blueprint.png"
DEFAULT_OUTPUT = REPOSITORY_ROOT / "src" / "maze" / "generatedMaze.ts"
DEFAULT_PREVIEW = REPOSITORY_ROOT / "artifacts" / "maze-trace-overlay.png"

BLACK_THRESHOLD = 128
EDGE_SUPPORT_THRESHOLD = 0.80
MAZE_DIAMETER_METERS = 220.0
SQRT3_OVER_TWO = math.sqrt(3.0) / 2.0


@dataclass(frozen=True)
class LatticeFit:
    origin_x: float
    origin_y: float
    pitch_x: float
    pitch_y: float


@dataclass(frozen=True, order=True)
class LatticeEdge:
    row: int
    column: int
    direction: str


# A loose seed measured from the visible repeated spacing. Pixel analysis below
# refines all four values; it does not decide wall occupancy from these values.
INITIAL_FIT = LatticeFit(557.0, 24.5, 28.0, 24.27)

DIRECTION_ORDER = {"h": 0, "downRight": 1, "downLeft": 2}
DIRECTION_DELTAS = {
    "h": (0, 1),
    "downRight": (1, 0),
    "downLeft": (1, -1),
}


def lattice_vertex(fit: LatticeFit, row: int, column: int) -> np.ndarray:
    return np.array(
        [
            fit.origin_x + fit.pitch_x * (column + row / 2.0),
            fit.origin_y + fit.pitch_y * row,
        ],
        dtype=np.float64,
    )


def edge_points(fit: LatticeFit, edge: LatticeEdge) -> tuple[np.ndarray, np.ndarray]:
    delta_row, delta_column = DIRECTION_DELTAS[edge.direction]
    return (
        lattice_vertex(fit, edge.row, edge.column),
        lattice_vertex(fit, edge.row + delta_row, edge.column + delta_column),
    )


def edge_support(gray: np.ndarray, a: np.ndarray, b: np.ndarray) -> float:
    """Fraction of an edge interior supported by source ink.

    Endpoint pixels are deliberately omitted so an adjacent edge touching the
    same lattice vertex cannot create a false wall.
    """

    height, width = gray.shape
    supported = 0
    samples = np.linspace(0.12, 0.88, 24)
    for t in samples:
        x, y = a * (1.0 - t) + b * t
        pixel_x, pixel_y = int(round(x)), int(round(y))
        x0, x1 = max(0, pixel_x - 1), min(width, pixel_x + 2)
        y0, y1 = max(0, pixel_y - 1), min(height, pixel_y + 2)
        supported += int(np.min(gray[y0:y1, x0:x1]) < BLACK_THRESHOLD)
    return supported / len(samples)


def extract_edges(gray: np.ndarray, fit: LatticeFit) -> list[LatticeEdge]:
    height, width = gray.shape
    first_row = math.floor(-fit.origin_y / fit.pitch_y) - 1
    final_row = math.ceil((height - fit.origin_y) / fit.pitch_y) + 1
    column_span = math.ceil(width / fit.pitch_x) + final_row + 4
    found: list[LatticeEdge] = []

    for row in range(first_row, final_row + 1):
        for column in range(-column_span, column_span + 1):
            for direction in ("h", "downRight", "downLeft"):
                edge = LatticeEdge(row, column, direction)
                a, b = edge_points(fit, edge)
                if (
                    min(a[0], b[0]) < 0
                    or max(a[0], b[0]) >= width
                    or min(a[1], b[1]) < 0
                    or max(a[1], b[1]) >= height
                ):
                    continue
                if edge_support(gray, a, b) >= EDGE_SUPPORT_THRESHOLD:
                    found.append(edge)

    return sorted(
        set(found),
        key=lambda edge: (edge.row, edge.column, DIRECTION_ORDER[edge.direction]),
    )


def refine_fit(
    gray: np.ndarray, fit: LatticeFit, edges: Iterable[LatticeEdge]
) -> tuple[LatticeFit, np.ndarray]:
    """Least-squares fit of the lattice centreline to antialiased source ink."""

    height, width = gray.shape
    design_rows: list[list[float]] = []
    observations: list[float] = []

    for edge in edges:
        a, b = edge_points(fit, edge)
        vector = b - a
        normal = np.array([-vector[1], vector[0]]) / np.linalg.norm(vector)

        for t in (0.25, 0.5, 0.75):
            predicted = a * (1.0 - t) + b * t
            center_x, center_y = int(round(predicted[0])), int(round(predicted[1]))
            radius = 4
            if (
                center_x - radius < 0
                or center_x + radius >= width
                or center_y - radius < 0
                or center_y + radius >= height
            ):
                continue

            pixel_x, pixel_y = np.meshgrid(
                np.arange(center_x - radius, center_x + radius + 1),
                np.arange(center_y - radius, center_y + radius + 1),
            )
            weights = 255.0 - gray[
                center_y - radius : center_y + radius + 1,
                center_x - radius : center_x + radius + 1,
            ].astype(np.float64)
            perpendicular = (
                (pixel_x - predicted[0]) * normal[0]
                + (pixel_y - predicted[1]) * normal[1]
            )
            weights[np.abs(perpendicular) > 3.0] = 0.0
            weight_sum = float(np.sum(weights))
            if weight_sum == 0.0:
                continue

            actual_projection = float(
                np.sum(weights * (normal[0] * pixel_x + normal[1] * pixel_y))
                / weight_sum
            )

            if edge.direction == "h":
                lattice_x = edge.column + edge.row / 2.0 + t
                lattice_y = float(edge.row)
            elif edge.direction == "downRight":
                lattice_x = edge.column + edge.row / 2.0 + t / 2.0
                lattice_y = edge.row + t
            else:
                lattice_x = edge.column + edge.row / 2.0 - t / 2.0
                lattice_y = edge.row + t

            design_rows.append(
                [
                    normal[0],
                    normal[1],
                    normal[0] * lattice_x,
                    normal[1] * lattice_y,
                ]
            )
            observations.append(actual_projection)

    design = np.asarray(design_rows, dtype=np.float64)
    observed = np.asarray(observations, dtype=np.float64)
    solution, _, _, _ = np.linalg.lstsq(design, observed, rcond=None)
    residuals = design @ solution - observed
    return LatticeFit(*map(float, solution)), residuals


def trace(gray: np.ndarray) -> tuple[LatticeFit, list[LatticeEdge], np.ndarray]:
    fit = INITIAL_FIT
    residuals = np.array([], dtype=np.float64)
    for _ in range(2):
        edges = extract_edges(gray, fit)
        fit, residuals = refine_fit(gray, fit, edges)
    edges = extract_edges(gray, fit)
    fit, residuals = refine_fit(gray, fit, edges)
    final_edges = extract_edges(gray, fit)
    if len(final_edges) != len(edges):
        raise RuntimeError("The fitted trace did not converge to a stable edge set.")
    return fit, final_edges, residuals


def all_endpoint_pixels(
    fit: LatticeFit, edges: Iterable[LatticeEdge]
) -> np.ndarray:
    return np.concatenate([edge_points(fit, edge) for edge in edges], axis=0)


def render_trace(
    shape: tuple[int, int], fit: LatticeFit, edges: Iterable[LatticeEdge]
) -> np.ndarray:
    rendered = np.full(shape, 255, dtype=np.uint8)
    for edge in edges:
        a, b = edge_points(fit, edge)
        cv2.line(
            rendered,
            tuple(np.round(a).astype(int)),
            tuple(np.round(b).astype(int)),
            0,
            3,
            cv2.LINE_AA,
        )
    return rendered


def raster_metrics(gray: np.ndarray, rendered: np.ndarray) -> tuple[float, float]:
    reference = gray < BLACK_THRESHOLD
    # The source has a roughly four-pixel antialiased stroke. Thresholding the
    # three-pixel OpenCV preview at 64 best compares its solid ink footprint.
    vector = rendered < 64
    intersection = int(np.count_nonzero(reference & vector))
    union = int(np.count_nonzero(reference | vector))
    coverage = intersection / int(np.count_nonzero(reference))
    iou = intersection / union
    return coverage, iou


def distance_to_segment(point: np.ndarray, a: np.ndarray, b: np.ndarray) -> float:
    vector = b - a
    t = float(np.clip(np.dot(point - a, vector) / np.dot(vector, vector), 0.0, 1.0))
    return float(np.linalg.norm(point - (a + vector * t)))


def world_transform(
    fit: LatticeFit, endpoints: np.ndarray
) -> tuple[np.ndarray, float, float, float]:
    source_min = np.min(endpoints, axis=0)
    source_max = np.max(endpoints, axis=0)
    source_center = (source_min + source_max) / 2.0

    regular_width = (source_max[0] - source_min[0]) / fit.pitch_x
    regular_depth = (
        (source_max[1] - source_min[1]) / fit.pitch_y * SQRT3_OVER_TWO
    )
    edge_meters = MAZE_DIAMETER_METERS / max(regular_width, regular_depth)
    return source_center, edge_meters, regular_width, regular_depth


def image_to_world(
    point: np.ndarray,
    fit: LatticeFit,
    source_center: np.ndarray,
    edge_meters: float,
) -> np.ndarray:
    return np.array(
        [
            (point[0] - source_center[0]) / fit.pitch_x * edge_meters,
            (point[1] - source_center[1])
            / fit.pitch_y
            * SQRT3_OVER_TWO
            * edge_meters,
        ]
    )


def fmt(value: float, digits: int = 6) -> str:
    if abs(value) < 0.5 * 10 ** (-digits):
        value = 0.0
    return f"{value:.{digits}f}"


def make_typescript(
    source_path: Path,
    source_sha256: str,
    gray: np.ndarray,
    fit: LatticeFit,
    edges: list[LatticeEdge],
    residuals: np.ndarray,
    coverage: float,
    iou: float,
) -> tuple[str, dict[str, object]]:
    endpoints = all_endpoint_pixels(fit, edges)
    source_center, edge_meters, regular_width, regular_depth = world_transform(
        fit, endpoints
    )

    world_segments: list[tuple[np.ndarray, np.ndarray]] = []
    for edge in edges:
        image_a, image_b = edge_points(fit, edge)
        world_segments.append(
            (
                image_to_world(image_a, fit, source_center, edge_meters),
                image_to_world(image_b, fit, source_center, edge_meters),
            )
        )
    world_endpoints = np.concatenate(world_segments, axis=0)
    minimum = np.min(world_endpoints, axis=0)
    maximum = np.max(world_endpoints, axis=0)
    world_width, world_depth = maximum - minimum

    center = np.array([0.0, 0.0])
    clearance = min(
        distance_to_segment(center, a, b) for a, b in world_segments
    )
    rmse = float(np.sqrt(np.mean(residuals**2)))
    p95 = float(np.quantile(np.abs(residuals), 0.95))

    edge_lines = []
    for edge in edges:
        edge_lines.append(
            "  { "
            f"row: {edge.row}, column: {edge.column}, direction: '{edge.direction}'"
            " },"
        )

    source_height, source_width = gray.shape
    source_min = np.min(endpoints, axis=0)
    source_max = np.max(endpoints, axis=0)

    text = f"""// Generated by scripts/extract-maze.py from the authoritative blueprint.
// Do not hand-edit wall occupancy; rerun the extractor instead.

import type {{
  MazeBounds,
  MazeImagePoint,
  MazeImageWallSegment,
  MazeLatticeEdge,
  MazeMapPoint,
  MazePoint,
  MazeSourceMetadata,
  MazeWallSegment,
}} from './MazeData';

const SQRT3_OVER_TWO = Math.sqrt(3) / 2;
const SOURCE_ORIGIN_X = {fmt(fit.origin_x)};
const SOURCE_ORIGIN_Y = {fmt(fit.origin_y)};
const SOURCE_PITCH_X = {fmt(fit.pitch_x)};
const SOURCE_PITCH_Y = {fmt(fit.pitch_y)};
const SOURCE_CENTER_X = {fmt(source_center[0])};
const SOURCE_CENTER_Y = {fmt(source_center[1])};
const WORLD_EDGE_METERS = {fmt(edge_meters, 9)};

export const MAZE_DIAMETER_METERS = {fmt(MAZE_DIAMETER_METERS, 1)};

export const MAZE_LATTICE_EDGES: readonly MazeLatticeEdge[] = Object.freeze([
{chr(10).join(edge_lines)}
]);

function latticeVertex(row: number, column: number): MazeImagePoint {{
  return {{
    x: SOURCE_ORIGIN_X + SOURCE_PITCH_X * (column + row / 2),
    y: SOURCE_ORIGIN_Y + SOURCE_PITCH_Y * row,
  }};
}}

function latticeEdgeEnd(edge: MazeLatticeEdge): MazeImagePoint {{
  switch (edge.direction) {{
    case 'h':
      return latticeVertex(edge.row, edge.column + 1);
    case 'downRight':
      return latticeVertex(edge.row + 1, edge.column);
    case 'downLeft':
      return latticeVertex(edge.row + 1, edge.column - 1);
  }}
}}

export function imageToWorld(point: MazeImagePoint): MazePoint {{
  return {{
    x: ((point.x - SOURCE_CENTER_X) / SOURCE_PITCH_X) * WORLD_EDGE_METERS,
    z:
      ((point.y - SOURCE_CENTER_Y) / SOURCE_PITCH_Y) *
      SQRT3_OVER_TWO *
      WORLD_EDGE_METERS,
  }};
}}

export function worldToImage(point: MazePoint): MazeImagePoint {{
  return {{
    x: SOURCE_CENTER_X + (point.x / WORLD_EDGE_METERS) * SOURCE_PITCH_X,
    y:
      SOURCE_CENTER_Y +
      (point.z / (SQRT3_OVER_TWO * WORLD_EDGE_METERS)) * SOURCE_PITCH_Y,
  }};
}}

export const MAZE_IMAGE_WALLS: readonly MazeImageWallSegment[] = Object.freeze(
  MAZE_LATTICE_EDGES.map((edge, index) => ({{
    id: `wall-${{String(index + 1).padStart(4, '0')}}`,
    a: latticeVertex(edge.row, edge.column),
    b: latticeEdgeEnd(edge),
  }})),
);

export const MAZE_WALLS: readonly MazeWallSegment[] = Object.freeze(
  MAZE_IMAGE_WALLS.map((wall) => ({{
    id: wall.id,
    a: imageToWorld(wall.a),
    b: imageToWorld(wall.b),
  }})),
);

export const MAZE_BOUNDS: MazeBounds = Object.freeze({{
  minX: {fmt(minimum[0])},
  maxX: {fmt(maximum[0])},
  minZ: {fmt(minimum[1])},
  maxZ: {fmt(maximum[1])},
  width: {fmt(world_width)},
  depth: {fmt(world_depth)},
}});

export function worldToMapNormalized(point: MazePoint): MazeMapPoint {{
  return {{
    u: (point.x - MAZE_BOUNDS.minX) / MAZE_BOUNDS.width,
    v: (point.z - MAZE_BOUNDS.minZ) / MAZE_BOUNDS.depth,
  }};
}}

export function mapNormalizedToWorld(point: MazeMapPoint): MazePoint {{
  return {{
    x: MAZE_BOUNDS.minX + point.u * MAZE_BOUNDS.width,
    z: MAZE_BOUNDS.minZ + point.v * MAZE_BOUNDS.depth,
  }};
}}

export const MAZE_SOURCE: MazeSourceMetadata = Object.freeze({{
  fileName: {json.dumps(source_path.name)},
  sha256: {json.dumps(source_sha256)},
  pixelWidth: {source_width},
  pixelHeight: {source_height},
  blackThreshold: {BLACK_THRESHOLD},
  lattice: {{
    originX: {fmt(fit.origin_x)},
    originY: {fmt(fit.origin_y)},
    horizontalPitch: {fmt(fit.pitch_x)},
    rowPitch: {fmt(fit.pitch_y)},
    sourceCenterX: {fmt(source_center[0])},
    sourceCenterY: {fmt(source_center[1])},
    snappedWorldAnglesDegrees: [0, 60, 120] as const,
  }},
  trace: {{
    segmentCount: {len(edges)},
    perpendicularRmsePixels: {fmt(rmse)},
    perpendicularP95Pixels: {fmt(p95)},
    darkPixelCoverage: {fmt(coverage)},
    rasterIntersectionOverUnion: {fmt(iou)},
    centralClearanceMeters: {fmt(clearance)},
  }},
}});
"""

    report: dict[str, object] = {
        "segments": len(edges),
        "sourceBoundsPixels": {
            "minX": round(float(source_min[0]), 6),
            "maxX": round(float(source_max[0]), 6),
            "minY": round(float(source_min[1]), 6),
            "maxY": round(float(source_max[1]), 6),
        },
        "worldBoundsMeters": {
            "minX": round(float(minimum[0]), 6),
            "maxX": round(float(maximum[0]), 6),
            "minZ": round(float(minimum[1]), 6),
            "maxZ": round(float(maximum[1]), 6),
            "width": round(float(world_width), 6),
            "depth": round(float(world_depth), 6),
        },
        "fit": {
            "originX": round(fit.origin_x, 6),
            "originY": round(fit.origin_y, 6),
            "pitchX": round(fit.pitch_x, 6),
            "pitchY": round(fit.pitch_y, 6),
            "perpendicularRmsePixels": round(rmse, 6),
            "perpendicularP95Pixels": round(p95, 6),
            "darkPixelCoverage": round(coverage, 6),
            "rasterIntersectionOverUnion": round(iou, 6),
        },
        "regularLatticeExtentEdges": {
            "width": round(float(regular_width), 6),
            "depth": round(float(regular_depth), 6),
        },
        "worldEdgeMeters": round(edge_meters, 9),
        "centralClearanceMeters": round(clearance, 6),
    }
    return text, report


def write_preview(
    preview_path: Path,
    gray: np.ndarray,
    rendered: np.ndarray,
    fit: LatticeFit,
    edges: Iterable[LatticeEdge],
) -> None:
    reference = gray < BLACK_THRESHOLD
    vector = rendered < 64

    overlay = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    overlay = cv2.addWeighted(
        overlay, 0.52, np.full_like(overlay, 255), 0.48, 0.0
    )
    for edge in edges:
        a, b = edge_points(fit, edge)
        cv2.line(
            overlay,
            tuple(np.round(a).astype(int)),
            tuple(np.round(b).astype(int)),
            (35, 70, 235),
            1,
            cv2.LINE_AA,
        )

    comparison = np.full_like(overlay, 255)
    comparison[reference & vector] = (35, 35, 35)
    comparison[reference & ~vector] = (180, 40, 210)  # missing: magenta
    comparison[~reference & vector] = (220, 180, 30)  # extra: cyan

    cv2.putText(
        overlay,
        "reference + snapped centrelines",
        (22, 42),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.8,
        (40, 40, 190),
        2,
        cv2.LINE_AA,
    )
    cv2.putText(
        comparison,
        "raster fit: dark=match  magenta=miss  cyan=extra",
        (22, 42),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.7,
        (60, 60, 60),
        2,
        cv2.LINE_AA,
    )
    preview_path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(preview_path), np.concatenate([overlay, comparison], axis=1))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--preview", type=Path, default=DEFAULT_PREVIEW)
    arguments = parser.parse_args()

    source_bytes = arguments.source.read_bytes()
    gray = cv2.imdecode(np.frombuffer(source_bytes, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        raise RuntimeError(f"Could not decode maze source: {arguments.source}")

    fit, edges, residuals = trace(gray)
    rendered = render_trace(gray.shape, fit, edges)
    coverage, iou = raster_metrics(gray, rendered)
    typescript, report = make_typescript(
        arguments.source,
        hashlib.sha256(source_bytes).hexdigest(),
        gray,
        fit,
        edges,
        residuals,
        coverage,
        iou,
    )

    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(typescript, encoding="utf-8", newline="\n")
    write_preview(arguments.preview, gray, rendered, fit, edges)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
