const variationPrefix = '[IronBase Variation: ';
const restPrefix = '[IronBase Rest: ';

const marker = (prefix: string, value: string): string => `${prefix}${value}]`;

const splitMarkers = (value?: string): { markers: string[]; notes?: string } => {
  if (!value) return { markers: [] };
  const markers: string[] = [];
  const notes: string[] = [];
  for (const line of value.split('\n')) {
    if (line.startsWith(variationPrefix) || line.startsWith(restPrefix)) markers.push(line);
    else notes.push(line);
  }
  const plain = notes.join('\n').trim();
  return { markers, ...(plain ? { notes: plain } : {}) };
};

const metadataNotes = (markers: string[], notes?: string): string | undefined => {
  const value = [...markers, notes?.trim()].filter((part): part is string => Boolean(part)).join('\n');
  return value || undefined;
};

export const encodeImportedExerciseNotes = (variation?: string, notes?: string): string | undefined =>
  metadataNotes(variation?.trim() ? [marker(variationPrefix, variation.trim())] : [], notes);

export const decodeImportedExerciseNotes = (value?: string): { variation?: string; notes?: string } => {
  const { markers, notes } = splitMarkers(value);
  const variation = markers.find((line) => line.startsWith(variationPrefix))?.slice(variationPrefix.length, -1).trim();
  return { ...(variation ? { variation } : {}), ...(notes ? { notes } : {}) };
};

export const encodeImportedSetNotes = (restSeconds?: number, notes?: string): string | undefined =>
  metadataNotes(restSeconds === undefined ? [] : [marker(restPrefix, `${restSeconds}s`)], notes);

export const decodeImportedSetNotes = (value?: string): { restSeconds?: number; notes?: string } => {
  const { markers, notes } = splitMarkers(value);
  const rest = markers.find((line) => line.startsWith(restPrefix))?.slice(restPrefix.length, -1).trim();
  const match = rest?.match(/^(\d+)s$/);
  const restSeconds = match ? Number(match[1]) : undefined;
  return { ...(restSeconds === undefined ? {} : { restSeconds }), ...(notes ? { notes } : {}) };
};
