/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/anatomyCatalog.ts（使用 splitSideSuffix 解析左右側）
 * @depends-on src/features/anatomy/steccoSequences.json
 * @depends-on src/features/anatomy/steccoCcPoints.json（retro 欄位決定 CC 點屬前側線或後側線）
 * @depends-on src/features/anatomy/anatomyAcupoints.ts（驗證 CC 點的 acupointCode 都存在於穴位字典）
 */

import {
  ActiveSequenceFilter,
  AnatomySequenceDefinition,
  AnatomySequenceSegment,
  SequenceRegion,
  SequenceSide,
} from './anatomyTypes';
import { splitSideSuffix } from './anatomyCatalog';
import { findAcupointByCode } from './anatomyAcupoints';
import rawSteccoData from './steccoSequences.json';
import rawCcData from './steccoCcPoints.json';

interface SequenceJsonFile {
  readonly version: string;
  readonly sequences: readonly AnatomySequenceDefinition[];
}

export interface MeshSequenceMembership {
  readonly sequence: AnatomySequenceDefinition;
  readonly segmentCodes: readonly string[];
}

const steccoFile = rawSteccoData as SequenceJsonFile;

export interface SteccoCcPointDef {
  readonly seq: string;
  readonly seg: string;
  readonly code: string;
  readonly location?: string;
  readonly cc?: string;
  readonly acupointCode?: string;
  readonly trigger?: string;
  readonly retro?: boolean;
  readonly note?: string;
}

interface CcPointsJsonFile {
  readonly version: string;
  readonly source: string;
  readonly points: readonly SteccoCcPointDef[];
}

const ccFile = rawCcData as CcPointsJsonFile;

export const STECCO_CC_POINTS: readonly SteccoCcPointDef[] = ccFile.points;
export const STECCO_CC_SOURCE: string = ccFile.source;

// 節段內有定位描述的 CC（如頭部 CP1–CP3）依定義檔；沒有定義者退回以節段代碼為單一點位
function resolveCcCodes(seqCode: string, segCode: string, retro: boolean): readonly string[] {
  const inSegment = STECCO_CC_POINTS.filter((p) => p.seq === seqCode && p.seg === segCode);
  if (inSegment.length === 0) {
    return retro ? [] : [segCode];
  }
  return inSegment.filter((p) => (p.retro === true) === retro).map((p) => p.code);
}

export const STECCO_SEQUENCES: readonly AnatomySequenceDefinition[] = steccoFile.sequences;

const ccIdSet = new Set<string>();
const ccProblems: string[] = [];
for (const p of STECCO_CC_POINTS) {
  const ccId = `${p.seq}-${p.code}`;
  const seq = STECCO_SEQUENCES.find((s) => s.code === p.seq);
  if (seq === undefined || !seq.segments.some((g) => g.code === p.seg)) {
    ccProblems.push(`${ccId} 找不到對應的序列或節段 (seg=${p.seg})`);
  }
  if (ccIdSet.has(ccId)) {
    ccProblems.push(`${ccId} 代碼重複`);
  }
  ccIdSet.add(ccId);
  if (p.acupointCode === undefined || findAcupointByCode(p.acupointCode) === null) {
    ccProblems.push(`${ccId} 的穴位代碼 (${p.acupointCode ?? '未填'}) 不在穴位字典中`);
  }
}
if (ccProblems.length > 0) {
  throw new Error(
    `steccoCcPoints.json 與 steccoSequences.json／anatomyAcupoints.json 不一致：${ccProblems.join('；')}`,
  );
}

const STECCO_CC_BY_SEED_CODE = new Map<string, SteccoCcPointDef>();
for (const p of STECCO_CC_POINTS) {
  STECCO_CC_BY_SEED_CODE.set(`${p.seq}-${p.code}.r`, p);
  STECCO_CC_BY_SEED_CODE.set(`${p.seq}-${p.code}.l`, p);
}

export function findSteccoCcPointBySeedCode(seedCode: string): SteccoCcPointDef | null {
  return STECCO_CC_BY_SEED_CODE.get(seedCode) ?? null;
}

export function normalizeSequenceMeshKey(raw: string): string {
  const { baseEn } = splitSideSuffix(raw);
  let text = baseEn.trim();
  if (text.startsWith('(') && text.endsWith(')')) {
    text = text.slice(1, -1).trim();
  }
  return text.replace(/\s+/g, ' ').toLowerCase();
}

const SEQUENCE_BY_ID = new Map<string, AnatomySequenceDefinition>();
const SEGMENT_KEYS_BY_SEQ = new Map<
  string,
  readonly {
    readonly segment: AnatomySequenceSegment;
    readonly keySet: ReadonlySet<string>;
    readonly ccCodes: readonly string[];
    readonly retroCcCodes: readonly string[];
  }[]
>();
const MEMBERSHIPS_BY_MESH_KEY = new Map<string, MeshSequenceMembership[]>();

for (const seq of STECCO_SEQUENCES) {
  SEQUENCE_BY_ID.set(seq.id, seq);
  const segEntries = seq.segments.map((segment) => ({
    segment,
    keySet: new Set<string>(segment.meshes.map(normalizeSequenceMeshKey)),
    ccCodes: resolveCcCodes(seq.code, segment.code, false),
    retroCcCodes: resolveCcCodes(seq.code, segment.code, true),
  }));
  SEGMENT_KEYS_BY_SEQ.set(seq.id, segEntries);

  const meshToSegCodes = new Map<string, Set<string>>();
  for (const { segment, keySet } of segEntries) {
    for (const key of keySet) {
      let codeSet = meshToSegCodes.get(key);
      if (codeSet === undefined) {
        codeSet = new Set<string>();
        meshToSegCodes.set(key, codeSet);
      }
      codeSet.add(segment.code);
    }
  }

  for (const [meshKey, codeSet] of meshToSegCodes.entries()) {
    let list = MEMBERSHIPS_BY_MESH_KEY.get(meshKey);
    if (list === undefined) {
      list = [];
      MEMBERSHIPS_BY_MESH_KEY.set(meshKey, list);
    }
    list.push({
      sequence: seq,
      segmentCodes: Array.from(codeSet),
    });
  }
}

export function getSequenceById(sequenceId: string | null): AnatomySequenceDefinition | null {
  if (sequenceId === null) {
    return null;
  }
  return SEQUENCE_BY_ID.get(sequenceId) ?? null;
}

export function parseCssHexColor(cssHex: string): number {
  const cleaned = cssHex.startsWith('#') ? cssHex.slice(1) : cssHex;
  const parsed = Number.parseInt(cleaned, 16);
  return Number.isFinite(parsed) ? parsed : 0x38bdf8;
}

function matchesSide(meshSide: 'r' | 'l' | null, targetSide: SequenceSide): boolean {
  if (meshSide === null || targetSide === SequenceSide.BOTH) {
    return true;
  }
  return meshSide === targetSide;
}

function matchesRegion(
  segmentRegion: 'trunk' | 'upper' | 'lower',
  filterRegion: SequenceRegion,
): boolean {
  if (filterRegion === SequenceRegion.ALL) {
    return true;
  }
  return segmentRegion === filterRegion;
}

export function isMeshInActiveSequence(
  meshName: string,
  filter: ActiveSequenceFilter | null,
): boolean {
  if (filter === null) {
    return false;
  }
  const segEntries = SEGMENT_KEYS_BY_SEQ.get(filter.sequenceId);
  if (segEntries === undefined) {
    return false;
  }
  const { side } = splitSideSuffix(meshName);
  if (!matchesSide(side, filter.side)) {
    return false;
  }
  const key = normalizeSequenceMeshKey(meshName);
  for (const entry of segEntries) {
    if (!matchesRegion(entry.segment.region, filter.region)) {
      continue;
    }
    if (entry.keySet.has(key)) {
      return true;
    }
  }
  return false;
}

export function getActiveSegmentsForPath(
  filter: ActiveSequenceFilter,
): readonly {
  readonly region: 'trunk' | 'upper' | 'lower';
  readonly retro: boolean;
  readonly segments: readonly {
    readonly segment: AnatomySequenceSegment;
    readonly keySet: ReadonlySet<string>;
    readonly ccCodes: readonly string[];
  }[];
}[] {
  const segEntries = SEGMENT_KEYS_BY_SEQ.get(filter.sequenceId);
  if (segEntries === undefined) {
    return [];
  }
  const regions: readonly ('trunk' | 'upper' | 'lower')[] =
    filter.region === SequenceRegion.ALL ? ['trunk', 'upper', 'lower'] : [filter.region];

  return regions
    .flatMap((region) => {
      const inRegion = segEntries.filter((e) => e.segment.region === region);
      return [
        { region, retro: false, segments: inRegion },
        {
          region,
          retro: true,
          segments: inRegion
            .filter((e) => e.retroCcCodes.length > 0)
            .map((e) => ({ ...e, ccCodes: e.retroCcCodes })),
        },
      ];
    })
    .filter((branch) => branch.segments.length > 0);
}

export function findSequencesForMesh(meshName: string): readonly MeshSequenceMembership[] {
  const key = normalizeSequenceMeshKey(meshName);
  return MEMBERSHIPS_BY_MESH_KEY.get(key) ?? [];
}

export function auditSteccoSequenceCoverage(
  loadedMeshNames: ReadonlySet<string>,
): readonly string[] {
  const normalizedLoaded = new Set<string>();
  for (const name of loadedMeshNames) {
    normalizedLoaded.add(normalizeSequenceMeshKey(name));
  }

  const missing: string[] = [];
  const seen = new Set<string>();
  for (const seq of STECCO_SEQUENCES) {
    for (const seg of seq.segments) {
      for (const mesh of seg.meshes) {
        const key = normalizeSequenceMeshKey(mesh);
        if (!normalizedLoaded.has(key) && !seen.has(key)) {
          seen.add(key);
          missing.push(`${seq.code}-${seg.code}: ${mesh}`);
        }
      }
    }
  }
  return missing;
}