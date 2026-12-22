/**
 * @depends-on src/features/anatomy/anatomyAcupoints.json
 */

import rawAcupointData from './anatomyAcupoints.json';

export interface AcupointDef {
  readonly name: string;
  readonly meridian: string;
  readonly location: string;
  readonly reviewed: boolean;
}

interface AcupointJsonFile {
  readonly version: string;
  readonly source: string;
  readonly acupoints: Readonly<Record<string, AcupointDef>>;
}

const acupointFile = rawAcupointData as AcupointJsonFile;

const ACUPOINT_BY_CODE = new Map<string, AcupointDef>(Object.entries(acupointFile.acupoints));

export function findAcupointByCode(code: string): AcupointDef | null {
  return ACUPOINT_BY_CODE.get(code) ?? null;
}