import { TextStyle } from 'react-native';

export const typography: Record<string, TextStyle> = {
  largeTitle: {
    fontSize: 34,
    lineHeight: 42,
    fontWeight: 'bold',
    letterSpacing: -0.6,
  },
  title1: {
    fontSize: 28,
    lineHeight: 35,
    fontWeight: 'bold',
    letterSpacing: -0.4,
  },
  title2: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: 'bold',
    letterSpacing: -0.2,
  },
  title3: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '600',
  },
  headline: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: '600',
  },
  body: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '400',
  },
  callout: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '400',
  },
  subhead: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '400',
  },
  footnote: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400',
  },
  caption: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '400',
  },
  overline: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  metric: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '800',
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
} as const;
