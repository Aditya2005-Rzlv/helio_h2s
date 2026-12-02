"use client";

// The flood map: a tilted deck.gl view over Esri's keyless Dark Gray Canvas, with the stored
// simulation images laid on the case bounds. With "3D water" on, the 8-bit depth image of the
// current layer is decoded in the browser and each flooded cell is drawn as a column whose height
// is the modelled depth times a stated exaggeration. Without WebGL2 the images are shown flat.

import { useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { MapView } from "@deck.gl/core";
import { BitmapLayer, GridCellLayer, ScatterplotLayer } from "@deck.gl/layers";
import { TileLayer } from "@deck.gl/geo-layers";
import { depthCells, fitZoom, rampColour, type Bounds, type DepthCell } from "./simShared";

/** Most columns drawn at once; beyond this, cells are grouped into square blocks. */
export const MAX_COLUMNS = 40_000;

export interface MapImage {
  id: string;
  url: string;
  bounds: Bounds;
  opacity?: number;
  /** True for layers on the simulation grid, which the flat view can stack without a basemap. */
  onGrid?: boolean;
}

export interface MapPoint {
  id: string;
  lng: number;
  lat: number;
  colour: [number, number, number];
  ring?: boolean;
  tooltip: string;
}

export interface ColumnsInfo {
  state: "off" | "loading" | "drawn" | "failed";
  flooded: number;
  drawn: number;
  stride: number;
}

export function hasWebGL2(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Reads an 8-bit greyscale PNG into one number per pixel times four (canvas image data). */
function readPixels(url: string): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return reject(new Error("no canvas"));
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0);
        resolve({ data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height });
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = () => reject(new Error("image failed to load"));
    img.src = url;
  });
}

export const esriTiles = (id: string, service: string, tint: number[]) =>
  new TileLayer({
    id,
    data: `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${service}/MapServer/tile/{z}/{y}/{x}`,
    minZoom: 0,
    maxZoom: 16,
    tileSize: 256,
    renderSubLayers: (props: any) => {
      const { boundingBox } = props.tile;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return new (BitmapLayer as any)(props, { data: undefined, image: props.data, bounds: [boundingBox[0][0], boundingBox[0][1], boundingBox[1][0], boundingBox[1][1]], tintColor: tint });
    },
  });

export default function FloodMap({ bounds, images, depthDataUrl, depthStep, cellM, ramp, threeD, exaggeration, points, height = 520, summary, onColumns }: {
  bounds: Bounds;
  /** Drawn in order, first at the bottom. */
  images: MapImage[];
  /** The 8-bit depth image of the layer on show; used only with `threeD`. */
  depthDataUrl: string | null;
  depthStep: number;
  cellM: [number, number];
  ramp: { depth_m: number; rgba: number[] }[];
  threeD: boolean;
  exaggeration: number;
  points: MapPoint[];
  height?: number;
  /** What the map shows, in words, for people who cannot see it. */
  summary: string;
  onColumns: (info: ColumnsInfo) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [gl, setGl] = useState<boolean | null>(null);
  const [cells, setCells] = useState<{ url: string; cells: DepthCell[]; stride: number } | null>(null);
  const home = useMemo(() => {
    const width = box.current?.clientWidth || 900;
    return { longitude: (bounds[0] + bounds[2]) / 2, latitude: (bounds[1] + bounds[3]) / 2, zoom: fitZoom(bounds, width, height) - 0.15, pitch: 48, bearing: -12, maxPitch: 75 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds[0], bounds[1], bounds[2], bounds[3], height, gl]);
  const [viewState, setViewState] = useState<any>(home);
  useEffect(() => setViewState(home), [home]);
  useEffect(() => setGl(hasWebGL2()), []);

  const wantColumns = threeD && gl === true && !!depthDataUrl;
  const report = useRef(onColumns);
  report.current = onColumns;
  useEffect(() => {
    if (!wantColumns || !depthDataUrl) {
      report.current({ state: "off", flooded: 0, drawn: 0, stride: 1 });
      return;
    }
    let stale = false;
    report.current({ state: "loading", flooded: 0, drawn: 0, stride: 1 });
    readPixels(depthDataUrl)
      .then((px) => {
        if (stale) return;
        const out = depthCells(px.data, px.width, px.height, bounds, { step: depthStep, maxCells: MAX_COLUMNS, channels: 4 });
        setCells({ url: depthDataUrl, cells: out.cells, stride: out.stride });
        report.current({ state: "drawn", flooded: out.flooded, drawn: out.cells.length, stride: out.stride });
      })
      .catch(() => {
        if (stale) return;
        setCells(null);
        report.current({ state: "failed", flooded: 0, drawn: 0, stride: 1 });
      });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantColumns, depthDataUrl, depthStep, bounds[0], bounds[1], bounds[2], bounds[3]]);

  const layers = useMemo(() => {
    const out: any[] = [esriTiles("flood-basemap", "World_Dark_Gray_Base", [105, 112, 125])];
    for (const im of images) {
      out.push(new BitmapLayer({ id: `img-${im.id}`, image: im.url, bounds: im.bounds, opacity: im.opacity ?? 1, pickable: false, textureParameters: { minFilter: "linear", magFilter: "nearest" } as any }));
    }
    if (wantColumns && cells) {
      out.push(
        new GridCellLayer<DepthCell>({
          id: "water-columns",
          data: cells.cells,
          cellSize: cellM[0] * cells.stride,
          extruded: true,
          elevationScale: exaggeration,
          getPosition: (d) => d.position,
          getElevation: (d) => d.depth,
          getFillColor: (d) => {
            const c = rampColour(ramp, d.depth);
            return [c[0], c[1], c[2], 235];
          },
          material: { ambient: 0.55, diffuse: 0.6, shininess: 24 },
          pickable: true,
        }),
      );
    }
    out.push(esriTiles("flood-basemap-labels", "World_Dark_Gray_Reference", [170, 178, 190]));
    if (points.length) {
      out.push(
        new ScatterplotLayer<MapPoint>({
          id: "points",
          data: points,
          getPosition: (d) => [d.lng, d.lat],
          getRadius: 6,
          radiusUnits: "pixels",
          filled: true,
          stroked: true,
          getFillColor: (d) => (d.ring ? [d.colour[0], d.colour[1], d.colour[2], 40] : [d.colour[0], d.colour[1], d.colour[2], 230]),
          getLineColor: (d) => (d.ring ? [d.colour[0], d.colour[1], d.colour[2], 255] : [10, 12, 16, 255]),
          lineWidthUnits: "pixels",
          getLineWidth: (d) => (d.ring ? 2 : 1),
          pickable: true,
          parameters: { depthCompare: "always" } as any,
        }),
      );
    }
    return out;
  }, [images, wantColumns, cells, cellM, exaggeration, ramp, points]);

  const aspect = ((bounds[2] - bounds[0]) * Math.cos((((bounds[1] + bounds[3]) / 2) * Math.PI) / 180)) / Math.max(bounds[3] - bounds[1], 1e-6);

  return (
    <div ref={box} role="group" aria-label={summary} className="relative overflow-hidden rounded-[6px] border border-white/10 bg-[#0b0e13]" style={{ height }}>
      {gl === true && (
        <>
          <DeckGL
            views={new MapView({ id: "flood", repeat: true })}
            viewState={viewState}
            onViewStateChange={({ viewState: v }: any) => setViewState(v)}
            controller
            layers={layers}
            onError={() => setGl(false)}
            style={{ background: "#0A0B0F" }}
            getTooltip={({ object, layer }: any) => {
              if (!object) return null;
              const text = layer?.id === "water-columns" ? `Modelled depth ${Number(object.depth).toFixed(2)} m above the ground` : object.tooltip;
              return text ? { text, style: { background: "#0b0e13", color: "#e6ebf1", fontSize: "11px", maxWidth: "280px", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "4px", padding: "6px 8px" } } : null;
            }}
            getCursor={({ isDragging }: any) => (isDragging ? "grabbing" : "grab")}
          />
          <div className="absolute left-2 top-2 flex gap-1">
            <button type="button" className="v2-btn !h-6 bg-black/60" onClick={() => setViewState({ ...home })}>Reset view</button>
            <button type="button" className="v2-btn !h-6 bg-black/60" aria-pressed={viewState.pitch < 1} data-active={viewState.pitch < 1} onClick={() => setViewState((v: any) => ({ ...v, pitch: v.pitch < 1 ? 48 : 0, bearing: v.pitch < 1 ? -12 : 0 }))}>Look straight down</button>
          </div>
          <div className="pointer-events-none absolute bottom-1 left-2 text-[9px] text-white/40">Basemap: Esri, HERE, Garmin, © OpenStreetMap contributors. Hold Ctrl (or two fingers) and drag to tilt and turn.</div>
        </>
      )}
      {gl === false && (
        <div className="flex h-full items-center justify-center p-2">
          <div className="relative max-h-full max-w-full" style={{ aspectRatio: String(aspect), height: "100%" }}>
            {images.filter((im) => im.onGrid).map((im) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={im.id} src={im.url} alt="" className="absolute inset-0 h-full w-full" style={{ opacity: im.opacity ?? 1, imageRendering: "pixelated" }} />
            ))}
          </div>
          <div className="absolute bottom-1.5 left-2 right-2 text-[10px] leading-snug text-white/50">Flat view: this browser cannot draw the 3D map, so the simulation layers are shown on their own, north at the top, without streets, the 3D water or the extra overlays.</div>
        </div>
      )}
      {gl === null && <div className="flex h-full items-center justify-center text-[12px] text-white/45">Preparing the map</div>}
    </div>
  );
}
