import React from 'react';
import Svg, {
  Circle,
  Defs,
  G,
  Line,
  LinearGradient,
  Polygon,
  Stop,
  Text as SvgText,
} from 'react-native-svg';

import { MedalFrontDetail } from './medalFrontDetails';
import { resolveMedalPalette } from './medalThemes';
import type { MedalDesignSpec, MedalSilhouette } from './medalThemes';

export interface AchievementMedalArtProps {
  spec: MedalDesignSpec;
  unlocked: boolean;
  side?: 'front' | 'back';
  mode?: 'flat' | '3d';
  size?: number;
  isDark?: boolean;
  achievedDate?: string | null;
  formattedValue?: string;
  progressPct?: number;
  verifiedLabel?: string;
  lockedLabel?: string;
  uidPrefix?: string;
}

type PolySilhouette = 'hex' | 'shield' | 'ingot';

const POLY_GEOMETRY: Record<PolySilhouette, { outer: string; inner: string }> = {
  hex: {
    outer: '100,6 182,53 182,147 100,194 18,147 18,53',
    inner: '100,18 171,59 171,141 100,182 29,141 29,59',
  },
  shield: {
    outer: '100,6 176,30 176,116 100,194 24,116 24,30',
    inner: '100,18 166,39 166,112 100,180 34,112 34,39',
  },
  ingot: {
    outer: '44,10 156,10 190,44 190,156 156,190 44,190 10,156 10,44',
    inner: '51,21 149,21 179,51 179,149 149,179 51,179 21,149 21,51',
  },
};

const STAR_OUTER =
  '100,6 136,20 168,32 180,64 194,100 180,136 168,168 136,180 100,194 64,180 32,168 20,136 6,100 20,64 32,32 64,20';

function MedalBodyShape({
  silhouette,
  inset,
  fill = 'none',
  stroke,
  strokeWidth,
  strokeOpacity,
}: {
  silhouette: MedalSilhouette;
  inset: boolean;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  strokeOpacity?: number;
}): React.ReactElement {
  if (silhouette === 'plate' || silhouette === 'coin' || silhouette === 'ring') {
    return (
      <Circle
        cx={100}
        cy={100}
        r={inset ? 83 : 94}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeOpacity={strokeOpacity}
      />
    );
  }

  if (silhouette === 'star') {
    if (inset) {
      return (
        <Circle
          cx={100}
          cy={100}
          r={73}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeOpacity={strokeOpacity}
        />
      );
    }
    return (
      <Polygon
        points={STAR_OUTER}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeOpacity={strokeOpacity}
      />
    );
  }

  const geometry = POLY_GEOMETRY[silhouette];
  return (
    <Polygon
      points={inset ? geometry.inner : geometry.outer}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeOpacity={strokeOpacity}
    />
  );
}

function centerFontSize(label: string, is3d: boolean): number {
  const len = label.length;
  if (is3d) {
    if (len <= 2) return 48;
    if (len === 3) return 42;
    return 33;
  }
  if (len <= 2) return 52;
  if (len === 3) return 46;
  return 36;
}

export function AchievementMedalArt({
  spec,
  unlocked,
  side = 'front',
  mode = 'flat',
  size = 56,
  isDark = false,
  achievedDate = null,
  formattedValue,
  progressPct = 0,
  verifiedLabel = 'VERIFIED',
  lockedLabel = 'IN PROGRESS',
  uidPrefix = 'm',
}: AchievementMedalArtProps): React.ReactElement {
  const is3d = mode === '3d';
  const palette = resolveMedalPalette(spec, unlocked, isDark);
  const safePrefix = uidPrefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'm';
  const gid = (name: string) => `medal-${safePrefix}-${spec.id}-${side}-${mode}-${name}`;

  const faceGradId = gid('face');
  const rimSpecId = gid('rimspec');
  const enamelGradId = gid('enamel');
  const backPlaqueId = gid('backplaque');
  const textMetalId = gid('textmetal');

  const pipCount = Math.min(5, Math.max(1, Math.round(spec.pips)));
  const pipSpacing = is3d ? 11.5 : 10;
  const pipStartX = 100 - ((pipCount - 1) * pipSpacing) / 2;
  const pipY = is3d ? 150 : 148;

  const backStatus = unlocked ? verifiedLabel : lockedLabel;
  const backMain = unlocked
    ? (formattedValue ?? spec.centerLabel)
    : `${Math.round(Math.min(100, Math.max(0, progressPct)))}%`;
  const backSub = unlocked ? (achievedDate ?? '—') : (formattedValue ?? spec.centerLabel);

  const labelFontSize = centerFontSize(spec.centerLabel, is3d);
  const labelY = is3d ? 105 : 109;
  const showSubLabel = is3d || size >= 56;
  const darkEnamelFloor = unlocked ? '#05080F' : isDark ? '#0A0E17' : '#B7C2D4';

  return (
    <Svg width={size} height={size} viewBox="0 0 200 200" accessibilityElementsHidden>
      <Defs>
        {/* 7-stop anodized brushed metallic sheen */}
        <LinearGradient id={faceGradId} x1="12%" y1="6%" x2="88%" y2="94%">
          <Stop offset="0%" stopColor={palette.faceMid} />
          <Stop offset="18%" stopColor={palette.bevelLight} />
          <Stop offset="34%" stopColor={palette.faceLight} />
          <Stop offset="54%" stopColor={palette.faceMid} />
          <Stop offset="74%" stopColor={palette.faceDark} />
          <Stop offset="88%" stopColor={palette.faceLight} />
          <Stop offset="100%" stopColor={palette.bevelDark} />
        </LinearGradient>

        {/* Directional top-left catch-light / bottom-right shadow bevel stroke */}
        <LinearGradient id={rimSpecId} x1="14%" y1="10%" x2="86%" y2="90%">
          <Stop offset="0%" stopColor={palette.bevelLight} stopOpacity={unlocked ? 0.96 : 0.6} />
          <Stop offset="42%" stopColor={palette.bevelLight} stopOpacity={0.18} />
          <Stop offset="58%" stopColor="#000000" stopOpacity={0.16} />
          <Stop offset="100%" stopColor="#000000" stopOpacity={unlocked ? 0.78 : 0.45} />
        </LinearGradient>

        {/* Deep machined brushed dark enamel front dial (no milky radial glare) */}
        <LinearGradient id={enamelGradId} x1="18%" y1="8%" x2="82%" y2="92%">
          <Stop offset="0%" stopColor={palette.enamelStroke} />
          <Stop offset="36%" stopColor={palette.enamelBg} />
          <Stop offset="100%" stopColor={darkEnamelFloor} />
        </LinearGradient>

        {/* Uniform deep dark caseback plaque for AAA back-face legibility */}
        <LinearGradient id={backPlaqueId} x1="15%" y1="10%" x2="85%" y2="90%">
          <Stop offset="0%" stopColor={palette.enamelStroke} stopOpacity={unlocked ? 0.92 : 1} />
          <Stop offset="45%" stopColor={palette.enamelBg} />
          <Stop offset="100%" stopColor="#090D16" />
        </LinearGradient>

        {/* Vertical metallic foil gradient for stamped front numerals */}
        <LinearGradient id={textMetalId} x1="0%" y1="0%" x2="0%" y2="100%">
          <Stop offset="0%" stopColor={unlocked ? '#FFFFFF' : palette.inkPrimary} />
          <Stop offset="52%" stopColor={palette.inkPrimary} />
          <Stop offset="100%" stopColor={palette.inkSecondary} />
        </LinearGradient>
      </Defs>

      <G>
        {/* Solid CNC machined metallic body */}
        <MedalBodyShape
          silhouette={spec.silhouette}
          inset={false}
          fill={`url(#${faceGradId})`}
          stroke={palette.bevelDark}
          strokeWidth={is3d ? 2.2 : 1.5}
          strokeOpacity={unlocked ? 0.92 : 0.72}
        />

        {/* Crisp outer chamfered specular edge */}
        <MedalBodyShape
          silhouette={spec.silhouette}
          inset={false}
          fill="none"
          stroke={`url(#${rimSpecId})`}
          strokeWidth={is3d ? 2.6 : 1.8}
        />

        {side === 'front' ? (
          <G>
            <MedalFrontDetail
              spec={spec}
              palette={palette}
              is3d={is3d}
              unlocked={unlocked}
              enamelFill={`url(#${enamelGradId})`}
              rimSpecularFill={`url(#${rimSpecId})`}
            />

            {/* Chiseled metallic centerpiece numeral (shadow + foil fill) */}
            <SvgText
              x={100}
              y={labelY + (is3d ? 2.2 : 1.6)}
              textAnchor="middle"
              fontSize={labelFontSize}
              fontWeight="800"
              fill="#000000"
              fillOpacity={unlocked ? 0.68 : 0.35}
            >
              {spec.centerLabel}
            </SvgText>
            <SvgText
              x={100}
              y={labelY}
              textAnchor="middle"
              fontSize={labelFontSize}
              fontWeight="800"
              fill={`url(#${textMetalId})`}
            >
              {spec.centerLabel}
            </SvgText>

            {/* Engraved sub-label */}
            {showSubLabel ? (
              <G>
                <SvgText
                  x={100}
                  y={131}
                  textAnchor="middle"
                  fontSize={is3d ? 12 : 10.5}
                  fontWeight="700"
                  letterSpacing={2.2}
                  fill="#000000"
                  fillOpacity={0.55}
                >
                  {spec.subLabel}
                </SvgText>
                <SvgText
                  x={100}
                  y={130}
                  textAnchor="middle"
                  fontSize={is3d ? 12 : 10.5}
                  fontWeight="700"
                  letterSpacing={2.2}
                  fill={unlocked ? palette.accent : palette.inkSecondary}
                >
                  {spec.subLabel}
                </SvgText>
              </G>
            ) : null}

            {/* Machined tier diamond pips */}
            {Array.from({ length: pipCount }, (_, i) => {
              const cx = pipStartX + i * pipSpacing;
              const r = is3d ? 2.8 : 2.3;
              const pts = `${cx},${pipY - r} ${cx + r},${pipY} ${cx},${pipY + r} ${cx - r},${pipY}`;
              const shadowPts = `${cx},${pipY - r + 1} ${cx + r},${pipY + 1} ${cx},${pipY + r + 1} ${cx - r},${pipY + 1}`;
              return (
                <G key={`pip-${i}`}>
                  <Polygon points={shadowPts} fill="#000000" fillOpacity={0.55} />
                  <Polygon
                    points={pts}
                    fill={unlocked ? palette.accent : palette.inkSecondary}
                    fillOpacity={unlocked ? 0.95 : 0.6}
                  />
                </G>
              );
            })}
          </G>
        ) : (
          <G>
            {/* Recessed dark brushed-enamel caseback plaque for AAA contrast */}
            <MedalBodyShape
              silhouette={spec.silhouette}
              inset={true}
              fill={`url(#${backPlaqueId})`}
              stroke={palette.bevelLight}
              strokeWidth={1.25}
              strokeOpacity={unlocked ? 0.35 : 0.2}
            />

            {spec.silhouette === 'plate' ||
            spec.silhouette === 'coin' ||
            spec.silhouette === 'ring' ||
            spec.silhouette === 'star' ? (
              <Circle
                cx={100}
                cy={100}
                r={spec.silhouette === 'star' ? 66 : 75}
                fill="none"
                stroke={palette.bevelLight}
                strokeWidth={0.9}
                strokeOpacity={unlocked ? 0.22 : 0.14}
              />
            ) : null}

            <SvgText
              x={100}
              y={54}
              textAnchor="middle"
              fontSize={11.5}
              fontWeight="700"
              letterSpacing={3.2}
              fill={unlocked ? '#CBD5E1' : palette.inkSecondary}
            >
              IRONBASE
            </SvgText>
            <Line
              x1={66}
              y1={64}
              x2={134}
              y2={64}
              stroke={unlocked ? '#94A3B8' : palette.inkSecondary}
              strokeWidth={1}
              strokeOpacity={0.4}
            />

            <SvgText
              x={100}
              y={86}
              textAnchor="middle"
              fontSize={11.5}
              fontWeight="700"
              letterSpacing={2.2}
              fill={unlocked ? palette.accent : '#94A3B8'}
            >
              {backStatus}
            </SvgText>

            <SvgText
              x={100}
              y={116}
              textAnchor="middle"
              fontSize={24}
              fontWeight="700"
              fill={unlocked ? '#FFFFFF' : '#E2E8F0'}
            >
              {backMain}
            </SvgText>

            <SvgText
              x={100}
              y={137}
              textAnchor="middle"
              fontSize={12.5}
              fontWeight="600"
              fill={unlocked ? '#E2E8F0' : '#94A3B8'}
            >
              {backSub}
            </SvgText>

            <Line
              x1={68}
              y1={150}
              x2={132}
              y2={150}
              stroke={unlocked ? '#94A3B8' : palette.inkSecondary}
              strokeWidth={1}
              strokeOpacity={0.4}
            />

            <SvgText
              x={100}
              y={166}
              textAnchor="middle"
              fontSize={11}
              fontWeight="600"
              letterSpacing={1.8}
              fill={unlocked ? '#CBD5E1' : '#94A3B8'}
            >
              {spec.code}
            </SvgText>
          </G>
        )}
      </G>
    </Svg>
  );
}

export default AchievementMedalArt;
