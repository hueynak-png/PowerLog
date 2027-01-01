import React from 'react';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';

export type NavIconName =
  | 'index'
  | 'program'
  | 'form-check'
  | 'analytics'
  | 'calendar'
  | 'settings'
  | 'review'
  | 'recovery'
  | 'search'
  | 'collapse'
  | 'expand'
  | 'achievements'
  | 'pin'
  | 'timer'
  | 'play'
  | 'close';

export interface NavIconProps {
  name: NavIconName | string;
  color: string;
  size?: number;
  focused?: boolean;
  strokeWidth?: number;
}

const GEAR_OUTLINE_PATH =
  'M9.6 4.7 9.85 2.75 Q11 2.45 12.15 2.75 L12.4 4.7 14.1 5.4 15.9 4.4 Q16.95 5.05 17.6 6.1 L16.6 7.9 17.3 9.6 19.25 9.85 Q19.55 11 19.25 12.15 L17.3 12.4 16.6 14.1 17.6 15.9 Q16.95 16.95 15.9 17.6 L14.1 16.6 12.4 17.3 12.15 19.25 Q11 19.55 9.85 19.25 L9.6 17.3 7.9 16.6 6.1 17.6 Q5.05 16.95 4.4 15.9 L5.4 14.1 4.7 12.4 2.75 12.15 Q2.45 11 2.75 9.85 L4.7 9.6 5.4 7.9 4.4 6.1 Q5.05 5.05 6.1 4.4 L7.9 5.4 Z';

const GEAR_FILLED_PATH = `${GEAR_OUTLINE_PATH} M11 7.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 1 0 0-6.4Z`;

/**
 * Unified monochrome 22x22 navigation icon set.
 * - Tab icons ('index', 'program', 'form-check', 'analytics', 'calendar', 'settings')
 *   mirror the Apple HIG dual-state vectors: solid silhouette when focused, crisp
 *   outline (configurable strokeWidth, default 1.75) when unfocused.
 * - Utility icons ('review', 'recovery', 'search', 'collapse', 'expand') are linear,
 *   monochrome and use the same stroke language.
 */
export function NavIcon({
  name,
  color,
  size = 20,
  focused = false,
  strokeWidth = 1.75,
}: NavIconProps) {
  const outline = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none' as const,
  };

  let content: React.ReactNode;

  switch (name) {
    case 'index':
      // Today / Home — house outline vs solid filled house with doorway cutout
      content = focused ? (
        <Path
          d="M10.35 3.1a1 1 0 0 1 1.3 0l7.5 6.45a.95.95 0 0 1-.62 1.67h-.83v6.68a1.6 1.6 0 0 1-1.6 1.6h-2.8v-5.3a1.3 1.3 0 0 0-1.3-1.3h-2a1.3 1.3 0 0 0-1.3 1.3v5.3H5.9a1.6 1.6 0 0 1-1.6-1.6v-6.68h-.83a.95.95 0 0 1-.62-1.67l7.5-6.45Z"
          fill={color}
        />
      ) : (
        <>
          <Path
            d="M3.2 10.2 11 3.4l7.8 6.8v7.6a1.6 1.6 0 0 1-1.6 1.6H4.8a1.6 1.6 0 0 1-1.6-1.6v-7.6Z"
            {...outline}
          />
          <Path
            d="M8.6 19.4v-5.2a1.4 1.4 0 0 1 1.4-1.4h2a1.4 1.4 0 0 1 1.4 1.4v5.2"
            {...outline}
          />
        </>
      );
      break;

    case 'program':
      // Program — structured training clipboard outline vs solid filled with negative-space rows
      content = focused ? (
        <>
          <Rect x={7.5} y={2.0} width={7} height={2.5} rx={1.25} fill={color} />
          <Path
            d="M5.9 5.1h10.2a2.3 2.3 0 0 1 2.3 2.3v10a2.3 2.3 0 0 1-2.3 2.3H5.9a2.3 2.3 0 0 1-2.3-2.3v-10a2.3 2.3 0 0 1 2.3-2.3ZM7.8 8.9a.8.8 0 1 0 0 1.6h6.4a.8.8 0 1 0 0-1.6H7.8Zm0 3.2a.8.8 0 1 0 0 1.6h6.4a.8.8 0 1 0 0-1.6H7.8Zm0 3.2a.8.8 0 1 0 0 1.6h3.9a.8.8 0 1 0 0-1.6H7.8Z"
            fill={color}
            fillRule="evenodd"
          />
        </>
      ) : (
        <>
          <Path
            d="M7.7 4.2H5.8a2 2 0 0 0-2 2v11.2a2 2 0 0 0 2 2h10.4a2 2 0 0 0 2-2V6.2a2 2 0 0 0-2-2h-1.9"
            {...outline}
          />
          <Rect x={7.7} y={2.4} width={6.6} height={3.2} rx={1.4} {...outline} />
          <Line x1={7.3} y1={9.6} x2={14.7} y2={9.6} {...outline} />
          <Line x1={7.3} y1={12.8} x2={14.7} y2={12.8} {...outline} />
          <Line x1={7.3} y1={16.0} x2={12.1} y2={16.0} {...outline} />
        </>
      );
      break;

    case 'form-check':
      // VBT Form Check — viewfinder + velocity waveform outline vs solid filled lens
      content = focused ? (
        <Path
          d="M4.6 5.2h12.8a2.4 2.4 0 0 1 2.4 2.4v6.8a2.4 2.4 0 0 1-2.4 2.4H4.6a2.4 2.4 0 0 1-2.4-2.4V7.6a2.4 2.4 0 0 1 2.4-2.4Zm6.8 2.4a.75.75 0 0 0-.67.42l-1.95 3.9a.75.75 0 0 0 .67 1.08h1.15l-.55 2.05a.75.75 0 0 0 1.38.57l2.25-3.95a.75.75 0 0 0-.65-1.12h-1.22l.55-2.02a.75.75 0 0 0-.96-.93Z"
          fill={color}
          fillRule="evenodd"
        />
      ) : (
        <>
          <Path d="M3.2 7.4V5.8a2.2 2.2 0 0 1 2.2-2.2h2.0" {...outline} />
          <Path d="M18.8 7.4V5.8a2.2 2.2 0 0 0-2.2-2.2h-2.0" {...outline} />
          <Path d="M3.2 14.6v1.6a2.2 2.2 0 0 0 2.2 2.2h2.0" {...outline} />
          <Path d="M18.8 14.6v1.6a2.2 2.2 0 0 1-2.2 2.2h-2.0" {...outline} />
          <Path d="M11.8 6.8 8.7 11.4h2.5l-.9 3.8 3.2-4.8h-2.4l.7-3.6Z" {...outline} />
        </>
      );
      break;

    case 'analytics':
      // Analytics — 3-bar ascending strength chart outline vs solid filled bars
      content = focused ? (
        <>
          <Rect x={2.8} y={11.8} width={4.6} height={7.6} rx={1.6} fill={color} />
          <Rect x={8.7} y={7.6} width={4.6} height={11.8} rx={1.6} fill={color} />
          <Rect x={14.6} y={2.8} width={4.6} height={16.6} rx={1.6} fill={color} />
        </>
      ) : (
        <>
          <Rect x={3.2} y={12.4} width={4.1} height={6.8} rx={1.4} {...outline} />
          <Rect x={8.95} y={8.2} width={4.1} height={11.0} rx={1.4} {...outline} />
          <Rect x={14.7} y={3.2} width={4.1} height={16.0} rx={1.4} {...outline} />
        </>
      );
      break;

    case 'calendar':
      // Calendar — grid outline vs solid filled calendar with header slot & date badge cutouts
      content = focused ? (
        <>
          <Rect x={6.4} y={2.2} width={1.9} height={3.5} rx={0.95} fill={color} />
          <Rect x={13.7} y={2.2} width={1.9} height={3.5} rx={0.95} fill={color} />
          <Path
            d="M5.7 4.6h10.6a2.8 2.8 0 0 1 2.8 2.8v9.2a2.8 2.8 0 0 1-2.8 2.8H5.7a2.8 2.8 0 0 1-2.8-2.8V7.4a2.8 2.8 0 0 1 2.8-2.8Zm-.25 3.8a.65.65 0 1 0 0 1.3h11.1a.65.65 0 1 0 0-1.3H5.45Zm4.45 3.2a1.2 1.2 0 0 0-1.2 1.2v2.2a1.2 1.2 0 0 0 1.2 1.2h2.2a1.2 1.2 0 0 0 1.2-1.2v-2.2a1.2 1.2 0 0 0-1.2-1.2H9.9Z"
            fill={color}
            fillRule="evenodd"
          />
        </>
      ) : (
        <>
          <Rect x={3.1} y={4.7} width={15.8} height={14.4} rx={2.6} {...outline} />
          <Line x1={3.1} y1={9.0} x2={18.9} y2={9.0} {...outline} />
          <Line x1={7.3} y1={2.7} x2={7.3} y2={5.9} {...outline} />
          <Line x1={14.7} y1={2.7} x2={14.7} y2={5.9} {...outline} />
          <Rect x={8.8} y={11.7} width={4.4} height={4.4} rx={1.1} {...outline} />
        </>
      );
      break;

    case 'settings':
      // Settings — Apple HIG gear outline vs solid filled gear with circular center cutout
      content = focused ? (
        <Path d={GEAR_FILLED_PATH} fill={color} fillRule="evenodd" />
      ) : (
        <>
          <Path d={GEAR_OUTLINE_PATH} {...outline} />
          <Circle cx={11} cy={11} r={2.8} {...outline} />
        </>
      );
      break;

    case 'review':
      // Review — geometric 4-point sparkle with a subtle ascending insight line accent
      content = (
        <>
          <Path
            d="M9.4 3.8c.5 2.7 1.4 3.6 4.1 4.1 -2.7 .5 -3.6 1.4 -4.1 4.1 -.5 -2.7 -1.4 -3.6 -4.1 -4.1 2.7 -.5 3.6 -1.4 4.1 -4.1Z"
            {...outline}
          />
          <Path d="M11.8 18.4 14.3 15.5 16.4 17.1 18.6 13.8" {...outline} />
        </>
      );
      break;

    case 'recovery':
      // Recovery — cloud outline with a subtle check stroke inside
      content = (
        <>
          <Path
            d="M6.5 17 H15.4 A3.2 3.2 0 0 0 14.8 11.4 A4.2 4.2 0 0 0 7.4 9.9 A3.8 3.8 0 0 0 6.5 17 Z"
            {...outline}
          />
          <Path d="M9.7 13.6 11.4 15.3 14.5 11.8" {...outline} />
        </>
      );
      break;

    case 'achievements':
      // Achievements — geometric trophy / milestone cup in linear outline style
      content = (
        <>
          <Path d="M7.2 3.8h7.6v3.6a3.8 3.8 0 0 1-7.6 0V3.8Z" {...outline} />
          <Path d="M7.2 5H5.1a1.6 1.6 0 0 0 0 3.2h2.1" {...outline} />
          <Path d="M14.8 5h2.1a1.6 1.6 0 0 1 0 3.2h-2.1" {...outline} />
          <Path d="M11 11.2v3.6" {...outline} />
          <Path d="M7.8 18.2h6.4" {...outline} />
          <Path d="M9.2 14.8h3.6l.6 3.4H8.6l.6-3.4Z" {...outline} />
        </>
      );
      break;

    case 'pin':
      // Pin — minimal bookmark / target flag, solid when focused, linear when not
      content = focused ? (
        <Path
          d="M6.5 3.8h9a1 1 0 0 1 1 1v13.4l-5.5-3.4-5.5 3.4V4.8a1 1 0 0 1 1-1Z"
          fill={color}
        />
      ) : (
        <Path
          d="M6.5 3.8h9a1 1 0 0 1 1 1v13.4l-5.5-3.4-5.5 3.4V4.8a1 1 0 0 1 1-1Z"
          {...outline}
        />
      );
      break;

    case 'search':
      // Search — crisp magnifying glass
      content = (
        <>
          <Circle cx={9.7} cy={9.7} r={5.9} {...outline} />
          <Line x1={14.4} y1={14.4} x2={18.4} y2={18.4} {...outline} />
        </>
      );
      break;

    case 'collapse':
      // Collapse — double left chevron (sidebar collapse)
      content = (
        <>
          <Path d="M13.8 6.1 8.9 11l4.9 4.9" {...outline} />
          <Path d="M9.3 6.1 4.4 11l4.9 4.9" {...outline} />
        </>
      );
      break;

    case 'expand':
      // Expand — double right chevron (sidebar expand)
      content = (
        <>
          <Path d="M8.2 6.1 13.1 11l-4.9 4.9" {...outline} />
          <Path d="M12.7 6.1 17.6 11l-4.9 4.9" {...outline} />
        </>
      );
      break;

    case 'timer':
      // Stopwatch / rest timer outline
      content = (
        <>
          <Line x1={8.6} y1={2.8} x2={13.4} y2={2.8} {...outline} />
          <Line x1={11} y1={2.8} x2={11} y2={5.0} {...outline} />
          <Circle cx={11} cy={12.2} r={6.8} {...outline} />
          <Path d="M11 8.8v3.6l2.4 1.6" {...outline} />
        </>
      );
      break;

    case 'play':
      // Active workout / resume play triangle
      content = focused ? (
        <Path d="M7.2 5.2 17.2 11 7.2 16.8V5.2Z" fill={color} />
      ) : (
        <Path d="M7.4 5.4 16.8 11 7.4 16.6V5.4Z" {...outline} />
      );
      break;

    case 'close':
      // Dismiss / close X
      content = (
        <>
          <Line x1={6.2} y1={6.2} x2={15.8} y2={15.8} {...outline} />
          <Line x1={15.8} y1={6.2} x2={6.2} y2={15.8} {...outline} />
        </>
      );
      break;

    default:
      // Fallback — crisp ring vs filled dot for unknown names
      content = focused ? (
        <Circle cx={11} cy={11} r={7.6} fill={color} />
      ) : (
        <Circle cx={11} cy={11} r={7.4} {...outline} />
      );
      break;
  }

  return (
    <Svg width={size} height={size} viewBox="0 0 22 22">
      {content}
    </Svg>
  );
}
