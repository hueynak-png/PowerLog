import React from 'react';
import { Circle, G, Line, Path, Polygon, Rect } from 'react-native-svg';

import type { MedalDesignSpec, MedalPalette } from './medalThemes';

export interface MedalFrontDetailProps {
  spec: MedalDesignSpec;
  palette: MedalPalette;
  is3d: boolean;
  unlocked: boolean;
  enamelFill: string;
  rimSpecularFill: string;
}

const RAD = Math.PI / 180;

const round2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

function polar(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = angleDeg * RAD;
  return { x: round2(cx + r * Math.sin(rad)), y: round2(cy - r * Math.cos(rad)) };
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const s = polar(cx, cy, r, startDeg);
  const e = polar(cx, cy, r, endDeg);
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`;
}

function diamondPoints(cx: number, cy: number, rx: number, ry: number): string {
  return `${round2(cx)},${round2(cy - ry)} ${round2(cx + rx)},${round2(cy)} ${round2(cx)},${round2(cy + ry)} ${round2(cx - rx)},${round2(cy)}`;
}

const HEX_OUTER: Array<[number, number]> = [
  [100, 6],
  [182, 53],
  [182, 147],
  [100, 194],
  [18, 147],
  [18, 53],
];

const HEX_INNER: Array<[number, number]> = [
  [100, 21],
  [168, 60],
  [168, 140],
  [100, 179],
  [32, 140],
  [32, 60],
];

const STAR_VERTS: Array<[number, number]> = [
  [100, 6],
  [136, 20],
  [168, 32],
  [180, 64],
  [194, 100],
  [180, 136],
  [168, 168],
  [136, 180],
  [100, 194],
  [64, 180],
  [32, 168],
  [20, 136],
  [6, 100],
  [20, 64],
  [32, 32],
  [64, 20],
];

/**
 * Renders bespoke CNC-machined metallic front relief per silhouette.
 * Uses directional top-left specular catch-lights + bottom-right cast shadows
 * so every groove, facet, and recess reads as solid milled metal.
 */
export function MedalFrontDetail({
  spec,
  palette,
  is3d,
  unlocked,
  enamelFill,
  rimSpecularFill,
}: MedalFrontDetailProps): React.ReactElement {
  const shadowOpacity = unlocked ? 0.62 : 0.4;
  const lightOpacity = unlocked ? 0.42 : 0.22;
  const markerFill = unlocked ? palette.accent : palette.inkSecondary;

  /* ---------------------------------------------------------------- plate - */
  if (spec.silhouette === 'plate') {
    const plateCount = clamp(Math.round(spec.plateCount ?? spec.pips), 1, 5);
    const markerAngles =
      plateCount === 1
        ? [0]
        : Array.from({ length: plateCount }, (_, i) => -36 + (72 * i) / (plateCount - 1));

    return (
      <G>
        {/* Lathe-turned micro-grooves on outer machined flange */}
        {is3d ? (
          <>
            <Circle cx={100} cy={100} r={89} fill="none" stroke="#000000" strokeWidth={0.75} strokeOpacity={0.22} />
            <Circle cx={100} cy={100} r={85} fill="none" stroke={palette.bevelLight} strokeWidth={0.75} strokeOpacity={0.24} />
            <Circle cx={100} cy={100} r={81} fill="none" stroke="#000000" strokeWidth={0.85} strokeOpacity={0.28} />
          </>
        ) : (
          <Circle cx={100} cy={100} r={85} fill="none" stroke={palette.bevelLight} strokeWidth={1} strokeOpacity={0.25} />
        )}

        {/* Stepped CNC ridge dropping into deep calibrated enamel dish */}
        <Circle cx={100} cy={100} r={77.5} fill="none" stroke="#000000" strokeWidth={2.4} strokeOpacity={shadowOpacity} />
        <Circle cx={100} cy={100} r={75.5} fill={enamelFill} stroke={rimSpecularFill} strokeWidth={is3d ? 1.8 : 1.5} />

        {/* Subtle recessed inner catch-light on bottom-right dish edge */}
        <Path
          d={arcPath(100, 100, 73.5, 110, 200)}
          fill="none"
          stroke={palette.bevelLight}
          strokeWidth={1.1}
          strokeOpacity={lightOpacity}
          strokeLinecap="round"
        />

        {/* Sculpted IPF plate side grip channels (left & right recessed arcs) */}
        <G>
          {[
            [52, 128],
            [232, 308],
          ].map(([start, end], idx) => (
            <G key={`grip-${idx}`}>
              <Path
                d={arcPath(100, 100, 64, start, end)}
                fill="none"
                stroke="#000000"
                strokeWidth={is3d ? 5.2 : 4.2}
                strokeOpacity={0.48}
                strokeLinecap="round"
              />
              <Path
                d={arcPath(100, 100, 64, start, end)}
                fill="none"
                stroke={palette.bevelLight}
                strokeWidth={is3d ? 1.1 : 0.9}
                strokeOpacity={unlocked ? 0.34 : 0.16}
                strokeLinecap="round"
              />
            </G>
          ))}
        </G>

        {/* Central Olympic 50mm machined hub collar ring */}
        <Circle cx={100} cy={100} r={49.5} fill="none" stroke="#000000" strokeWidth={2} strokeOpacity={0.45} />
        <Circle cx={100} cy={100} r={48} fill="none" stroke={rimSpecularFill} strokeWidth={is3d ? 1.5 : 1.2} strokeOpacity={0.75} />

        {/* Calibrated plate count diamond pips along top arc */}
        {markerAngles.map((deg, idx) => {
          const p = polar(100, 100, 63, deg);
          const s = is3d ? 3.2 : 2.8;
          return (
            <G key={`plate-pip-${idx}`}>
              <Polygon points={diamondPoints(p.x, p.y + 1, s, s)} fill="#000000" fillOpacity={0.55} />
              <Polygon points={diamondPoints(p.x, p.y, s, s)} fill={markerFill} />
            </G>
          );
        })}
      </G>
    );
  }

  /* --------------------------------------------------------------- shield - */
  if (spec.silhouette === 'shield') {
    return (
      <G>
        {/* Stepped double-bevel inner shield frame */}
        <Polygon
          points="100,17 166,38 166,112 100,180 34,112 34,38"
          fill="none"
          stroke="#000000"
          strokeWidth={2.4}
          strokeOpacity={shadowOpacity}
        />
        <Polygon
          points="100,20 163,40 163,110 100,176 37,110 37,40"
          fill={enamelFill}
          stroke={rimSpecularFill}
          strokeWidth={is3d ? 1.8 : 1.5}
        />

        {/* Miniature calibrated SBD barbell crest at top */}
        <G>
          {/* Drop shadow */}
          <Line x1={65} y1={54.5} x2={135} y2={54.5} stroke="#000000" strokeWidth={2.6} strokeOpacity={0.55} strokeLinecap="round" />
          {/* Main bar */}
          <Line x1={65} y1={53} x2={135} y2={53} stroke={palette.bevelLight} strokeWidth={2.2} strokeOpacity={unlocked ? 0.9 : 0.55} strokeLinecap="round" />
          {/* Left & right 3-plate stacks */}
          {[72, 76.5, 81, 119, 123.5, 128].map((x, idx) => {
            const halfH = idx === 2 || idx === 3 ? 7.5 : idx === 1 || idx === 4 ? 6.2 : 4.8;
            return (
              <G key={`bar-plate-${idx}`}>
                <Line x1={x} y1={54 - halfH} x2={x} y2={54 + halfH} stroke="#000000" strokeWidth={2.4} strokeOpacity={0.5} strokeLinecap="round" />
                <Line x1={x} y1={53 - halfH} x2={x} y2={53 + halfH} stroke={markerFill} strokeWidth={2} strokeLinecap="round" />
              </G>
            );
          })}
        </G>

        {/* Machined corner rivets */}
        {[
          [49, 49],
          [151, 49],
        ].map(([cx, cy], idx) => (
          <G key={`rivet-${idx}`}>
            <Circle cx={cx} cy={cy + 0.8} r={2.6} fill="#000000" fillOpacity={0.5} />
            <Circle cx={cx} cy={cy} r={2.4} fill={palette.faceLight} stroke={palette.bevelDark} strokeWidth={0.8} />
          </G>
        ))}

        {/* Bottom chevron accent */}
        <Path
          d="M 80 156 L 100 166 L 120 156"
          fill="none"
          stroke={palette.bevelLight}
          strokeWidth={1.3}
          strokeOpacity={lightOpacity}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </G>
    );
  }

  /* ------------------------------------------------------------------ hex - */
  if (spec.silhouette === 'hex') {
    // 6 explicit directional CNC metallic bevel facets around the hexagonal perimeter
    const facetFills = [
      { fill: palette.bevelLight, opacity: unlocked ? 0.34 : 0.16 }, // top-right
      { fill: palette.faceMid, opacity: unlocked ? 0.14 : 0.08 }, // right
      { fill: '#000000', opacity: unlocked ? 0.42 : 0.28 }, // bottom-right (deep shadow)
      { fill: '#000000', opacity: unlocked ? 0.32 : 0.22 }, // bottom-left
      { fill: palette.faceLight, opacity: unlocked ? 0.22 : 0.12 }, // left
      { fill: palette.bevelLight, opacity: unlocked ? 0.48 : 0.24 }, // top-left (brightest specular)
    ];

    return (
      <G>
        {HEX_OUTER.map((pt, i) => {
          const next = (i + 1) % 6;
          const pts = `${pt[0]},${pt[1]} ${HEX_OUTER[next][0]},${HEX_OUTER[next][1]} ${HEX_INNER[next][0]},${HEX_INNER[next][1]} ${HEX_INNER[i][0]},${HEX_INNER[i][1]}`;
          return (
            <Polygon
              key={`hex-facet-${i}`}
              points={pts}
              fill={facetFills[i].fill}
              fillOpacity={facetFills[i].opacity}
              stroke="#000000"
              strokeWidth={0.6}
              strokeOpacity={0.22}
            />
          );
        })}

        {/* Recessed dark hexagonal core */}
        <Polygon
          points={HEX_INNER.map((p) => `${p[0]},${p[1]}`).join(' ')}
          fill={enamelFill}
          stroke="#000000"
          strokeWidth={2.2}
          strokeOpacity={shadowOpacity}
        />
        <Polygon
          points="100,24 165,62 165,138 100,176 35,138 35,62"
          fill="none"
          stroke={rimSpecularFill}
          strokeWidth={1.3}
          strokeOpacity={0.65}
        />

        {/* Fulcrum balance wing bars */}
        <Line x1={42} y1={100} x2={56} y2={100} stroke={markerFill} strokeWidth={2.2} strokeLinecap="round" strokeOpacity={0.8} />
        <Line x1={144} y1={100} x2={158} y2={100} stroke={markerFill} strokeWidth={2.2} strokeLinecap="round" strokeOpacity={0.8} />

        {/* Apex engraved diamond */}
        <Polygon points={diamondPoints(100, 39, 4.2, 4.2)} fill="#000000" fillOpacity={0.5} />
        <Polygon points={diamondPoints(100, 38, 4, 4)} fill={markerFill} />
      </G>
    );
  }

  /* ----------------------------------------------------------------- star - */
  if (spec.silhouette === 'star') {
    const innerRingPts = STAR_VERTS.map((_, i) => polar(100, 100, 72, (360 * i) / 16));
    const compassTicks = Array.from({ length: 12 }, (_, i) => {
      const deg = i * 30;
      const isCardinal = i % 3 === 0;
      const a = polar(100, 100, isCardinal ? 55 : 59, deg);
      const b = polar(100, 100, 64, deg);
      return { a, b, isCardinal };
    });

    return (
      <G>
        {/* 16 alternating bright/dark triangular order-star facets */}
        {STAR_VERTS.map((v, i) => {
          const next = (i + 1) % 16;
          const p1 = innerRingPts[i];
          const p2 = innerRingPts[next];
          const pts = `${v[0]},${v[1]} ${STAR_VERTS[next][0]},${STAR_VERTS[next][1]} ${p2.x},${p2.y} ${p1.x},${p1.y}`;
          const bright = i % 2 === 0;
          return (
            <Polygon
              key={`star-facet-${i}`}
              points={pts}
              fill={bright ? palette.bevelLight : '#000000'}
              fillOpacity={bright ? (unlocked ? 0.34 : 0.16) : unlocked ? 0.36 : 0.24}
              stroke="#000000"
              strokeWidth={0.5}
              strokeOpacity={0.2}
            />
          );
        })}

        {/* Raised collar ring & deep recessed dial */}
        <Circle cx={100} cy={100} r={70} fill="none" stroke="#000000" strokeWidth={2.2} strokeOpacity={shadowOpacity} />
        <Circle cx={100} cy={100} r={67.5} fill={enamelFill} stroke={rimSpecularFill} strokeWidth={1.8} />

        {/* 12 precision compass dial indices */}
        {compassTicks.map((tick, idx) => (
          <Line
            key={`compass-${idx}`}
            x1={tick.a.x}
            y1={tick.a.y}
            x2={tick.b.x}
            y2={tick.b.y}
            stroke={tick.isCardinal ? markerFill : palette.inkSecondary}
            strokeWidth={tick.isCardinal ? 2 : 1.1}
            strokeOpacity={tick.isCardinal ? 0.9 : 0.45}
            strokeLinecap="round"
          />
        ))}
      </G>
    );
  }

  /* ----------------------------------------------------------------- coin - */
  if (spec.silhouette === 'coin') {
    const toothCount = is3d ? 48 : 24;
    const teeth = Array.from({ length: toothCount }, (_, i) => {
      const deg = (360 * i) / toothCount;
      const a = polar(100, 100, 84.5, deg);
      const b = polar(100, 100, 91.5, deg);
      return { a, b, bright: i % 2 === 0 };
    });

    return (
      <G>
        {/* Minted coin-reeding teeth around outer rim */}
        {teeth.map((t, idx) => (
          <Line
            key={`reed-${idx}`}
            x1={t.a.x}
            y1={t.a.y}
            x2={t.b.x}
            y2={t.b.y}
            stroke={t.bright ? palette.bevelLight : '#000000'}
            strokeWidth={is3d ? 1.3 : 1.5}
            strokeOpacity={t.bright ? (unlocked ? 0.52 : 0.22) : 0.44}
            strokeLinecap="round"
          />
        ))}

        {/* Raised proof bezel dropping into deep dark mirror field */}
        <Circle cx={100} cy={100} r={79} fill="none" stroke="#000000" strokeWidth={2.2} strokeOpacity={shadowOpacity} />
        <Circle cx={100} cy={100} r={76.5} fill={enamelFill} stroke={rimSpecularFill} strokeWidth={1.8} />
        <Circle cx={100} cy={100} r={67} fill="none" stroke={palette.bevelLight} strokeWidth={0.9} strokeOpacity={0.22} />

        {/* Subtle left & right tally framing arcs */}
        <Path d={arcPath(100, 100, 61, 62, 118)} fill="none" stroke={markerFill} strokeWidth={1.8} strokeOpacity={0.55} strokeLinecap="round" />
        <Path d={arcPath(100, 100, 61, 242, 298)} fill="none" stroke={markerFill} strokeWidth={1.8} strokeOpacity={0.55} strokeLinecap="round" />
      </G>
    );
  }

  /* ---------------------------------------------------------------- ingot - */
  if (spec.silhouette === 'ingot') {
    const bolts: Array<[number, number]> = [
      [56, 40],
      [144, 40],
      [56, 160],
      [144, 160],
    ];

    return (
      <G>
        {/* Terraced outer bevel ledge */}
        <Polygon
          points="49,19 151,19 181,49 181,151 151,181 49,181 19,151 19,49"
          fill="none"
          stroke="#000000"
          strokeWidth={2.2}
          strokeOpacity={shadowOpacity}
        />
        <Polygon
          points="51,21 149,21 179,51 179,149 149,179 51,179 21,149 21,51"
          fill="none"
          stroke={rimSpecularFill}
          strokeWidth={1.6}
        />

        {/* Deep recessed forged iron central plate */}
        <Polygon
          points="56,28 144,28 172,56 172,144 144,172 56,172 28,144 28,56"
          fill={enamelFill}
          stroke="#000000"
          strokeWidth={1.8}
          strokeOpacity={0.55}
        />

        {/* 4 countersunk machined corner bolts */}
        {bolts.map(([cx, cy], idx) => (
          <G key={`bolt-${idx}`}>
            <Circle cx={cx} cy={cy + 0.8} r={4.2} fill="#000000" fillOpacity={0.55} />
            <Circle cx={cx} cy={cy} r={3.6} fill={palette.faceMid} stroke={palette.bevelLight} strokeWidth={0.9} strokeOpacity={0.7} />
            <Line x1={cx - 1.8} y1={cy} x2={cx + 1.8} y2={cy} stroke="#000000" strokeWidth={1} strokeOpacity={0.65} />
          </G>
        ))}

        {/* Industrial grip hash marks top & bottom */}
        {is3d ? (
          <G opacity={0.45}>
            {[86, 93, 100, 107, 114].map((x) => (
              <React.Fragment key={`hash-${x}`}>
                <Rect x={x - 1.2} y={36} width={2.4} height={5} rx={1} fill={palette.bevelLight} />
                <Rect x={x - 1.2} y={159} width={2.4} height={5} rx={1} fill={palette.bevelLight} />
              </React.Fragment>
            ))}
          </G>
        ) : null}
      </G>
    );
  }

  /* ----------------------------------------------------------------- ring - */
  const indexCount = is3d ? 24 : 12;
  const indices = Array.from({ length: indexCount }, (_, i) => {
    const deg = (360 * i) / indexCount;
    const isCardinal = deg % 90 === 0;
    const a = polar(100, 100, isCardinal ? 78 : 81, deg);
    const b = polar(100, 100, 88, deg);
    return { a, b, isCardinal, deg };
  });

  return (
    <G>
      {/* Precision chronograph bezel indices */}
      {indices.map((idx, i) =>
        idx.deg === 0 ? null : (
          <Line
            key={`chrono-${i}`}
            x1={idx.a.x}
            y1={idx.a.y}
            x2={idx.b.x}
            y2={idx.b.y}
            stroke={idx.isCardinal ? palette.bevelLight : '#000000'}
            strokeWidth={idx.isCardinal ? 2.4 : 1.3}
            strokeOpacity={idx.isCardinal ? (unlocked ? 0.85 : 0.45) : 0.48}
            strokeLinecap="round"
          />
        ),
      )}

      {/* 12-o'clock engraved index triangle */}
      <Polygon points="100,19 95.5,10 104.5,10" fill={markerFill} />

      {/* Deep brushed chronometer dial */}
      <Circle cx={100} cy={100} r={74.5} fill="none" stroke="#000000" strokeWidth={2.4} strokeOpacity={shadowOpacity} />
      <Circle cx={100} cy={100} r={72.5} fill={enamelFill} stroke={rimSpecularFill} strokeWidth={1.8} />
      <Circle cx={100} cy={100} r={62} fill="none" stroke={palette.bevelLight} strokeWidth={0.9} strokeOpacity={0.22} />
    </G>
  );
}
