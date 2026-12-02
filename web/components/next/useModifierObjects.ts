"use client";

// deck.gl layers for the plan's 3D objects (feature: objects3d). Replaces the flat orange marks
// when the switch is on; FlowMap keeps the old marks when it is off.

import { useMemo } from "react";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { PathLayer, PolygonLayer, TextLayer } from "@deck.gl/layers";
import { Geometry } from "@luma.gl/engine";
import type { WorldModifier } from "@/lib/compass/world/types";
import { buildScene } from "@/lib/next/sceneObjects";
import { objectMesh, MESH_KEYS, type MeshKey } from "@/lib/next/objectMeshes";

let geoms: Record<string, Geometry> | null = null;
function geometries(): Record<MeshKey, Geometry> {
  if (!geoms) {
    geoms = {};
    for (const k of MESH_KEYS) {
      const m = objectMesh(k);
      geoms[k] = new Geometry({
        topology: "triangle-list",
        attributes: {
          positions: { size: 3, value: new Float32Array(m.p) },
          normals: { size: 3, value: new Float32Array(m.n) },
          colors: { size: 3, value: new Float32Array(m.c) },
          texCoords: { size: 2, value: new Float32Array((m.p.length / 3) * 2) },
        },
      });
    }
  }
  return geoms as Record<MeshKey, Geometry>;
}

/** Objects are true to scale when zoomed right in (zoom ≥ 17.8); enlarged, and said so in the legend, further out —
 *  the moving vehicles are always drawn 3–6× life size, so true-size street furniture would vanish beside them. */
export function objectBoost(zoom: number): number {
  const b = Math.pow(2, 17.8 - zoom);
  return Math.round(Math.max(1, Math.min(3.5, b)) * 4) / 4;
}

export function useModifierObjects(opts: {
  enabled: boolean;
  modifiers: WorldModifier[];
  year: number;
  zoom: number;
  colourBlind?: boolean;
  selectedId?: string | null;
  showLabels?: boolean;
}) {
  const { enabled, modifiers, year, colourBlind, selectedId, showLabels } = opts;
  const boost = objectBoost(opts.zoom);
  const scene = useMemo(() => (enabled ? buildScene(modifiers, { year, colourBlind }) : null), [enabled, modifiers, year, colourBlind]);

  return useMemo(() => {
    if (!scene) return [];
    const g = geometries();
    const byMesh = new Map<MeshKey, typeof scene.instances>();
    for (const i of scene.instances) byMesh.set(i.mesh, [...(byMesh.get(i.mesh) ?? []), i]);
    const label = (id: string) => modifiers.find((m) => m.id === id)?.label ?? "";
    const sel = (id: string) => (selectedId && id === selectedId ? 1 : 0);
    return [
      new PolygonLayer({
        id: "obj-areas",
        data: scene.surfaces.filter((s) => s.type === "area").map((s) => ({ ...s, label: label(s.modId) })),
        getPolygon: (d: any) => d.polygon,
        getFillColor: (d: any) => d.color,
        getLineColor: (d: any) => (sel(d.modId) ? [255, 244, 212, 255] : [d.color[0], d.color[1], d.color[2], 230]),
        getLineWidth: (d: any) => (sel(d.modId) ? 3 : 1.5),
        lineWidthUnits: "meters",
        lineWidthMinPixels: 1,
        stroked: true,
        filled: true,
        pickable: true,
        updateTriggers: { getLineColor: selectedId, getLineWidth: selectedId },
      }),
      new PathLayer({
        id: "obj-strips",
        data: scene.surfaces.filter((s) => s.type === "strip").map((s) => ({ ...s, label: label(s.modId) })),
        getPath: (d: any) => d.path,
        getColor: (d: any) => d.color,
        getWidth: (d: any) => d.widthM,
        widthUnits: "meters",
        widthMinPixels: 1.5,
        capRounded: true,
        jointRounded: true,
        pickable: true,
      }),
      new PathLayer({
        id: "obj-planned",
        data: scene.outlines,
        getPath: (d: any) => d.path,
        getColor: (d: any) => d.color,
        getWidth: 2,
        widthUnits: "pixels",
        pickable: true,
      }),
      ...[...byMesh.entries()].map(
        ([key, data]) =>
          new SimpleMeshLayer({
            id: `obj-${key}`,
            data,
            mesh: g[key],
            getPosition: (d: any) => [d.pos[0], d.pos[1], d.z * boost],
            getOrientation: (d: any) => [0, -d.heading, 0],
            getColor: [255, 255, 255, 255],
            // Only free-standing objects are enlarged; modules along a line keep their length so they still join up.
            getScale: (d: any) => (d.scale[1] !== d.scale[0] ? [d.scale[0] * boost, d.scale[1], d.scale[2] * boost] : [d.scale[0] * boost, d.scale[1] * boost, d.scale[2] * boost]),
            _lighting: "pbr",
            pickable: true,
            updateTriggers: { getScale: boost, getPosition: boost },
          } as any)
      ),
      ...(showLabels
        ? [
            new TextLayer({
              id: "obj-labels",
              data: scene.summary.map((s) => {
                const m = modifiers.find((x) => x.id === s.modId)!;
                const gm = m.geometry;
                const p = gm.type === "Point" ? gm.coordinates : gm.type === "LineString" ? gm.coordinates[Math.floor(gm.coordinates.length / 2)] : gm.coordinates[0][0];
                return { p, text: s.built ? m.label : `${m.label} (planned ${m.metadata.builtYear})` };
              }),
              getPosition: (d: any) => [d.p[0], d.p[1], 26],
              getText: (d: any) => d.text,
              getSize: 11,
              getColor: [255, 244, 212, 235],
              background: true,
              getBackgroundColor: [11, 14, 19, 200],
              backgroundPadding: [5, 3],
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              characterSet: "auto",
            } as any),
          ]
        : []),
    ];
  }, [scene, boost, selectedId, showLabels, modifiers]);
}
