/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/anatomyAcupoints.ts
 * @depends-on src/features/anatomy/anatomySequences.ts
 * @depends-on src/features/anatomy/anatomyCatalog.ts
 */

import { AnatomyPin, PinLayerType } from './anatomyTypes';
import { findAcupointByCode } from './anatomyAcupoints';
import {
  STECCO_CC_SOURCE,
  SteccoCcPointDef,
  findSteccoCcPointBySeedCode,
} from './anatomySequences';
import { splitSideSuffix, translateAnatomyName } from './anatomyCatalog';

export interface PinAcupointInfo {
  readonly code: string;
  readonly name: string;
  readonly meridian: string;
  readonly location: string;
  readonly reviewed: boolean;
}

export interface PinReferenceDetails {
  readonly ccPoint: SteccoCcPointDef | null;
  readonly ccSource: string | null;
  readonly acupoint: PinAcupointInfo | null;
  readonly extraNote: string;
}

export function resolvePinReferenceDetails(pin: AnatomyPin): PinReferenceDetails {
  const trimmedNote = pin.localizationNote.trim();

  if (pin.layerType === PinLayerType.CC) {
    const ccPoint =
      pin.seedCode !== null ? findSteccoCcPointBySeedCode(pin.seedCode) : null;
    const acupointCode = ccPoint?.acupointCode ?? null;
    const acupointDef =
      acupointCode !== null ? findAcupointByCode(acupointCode) : null;
    const acupoint: PinAcupointInfo | null =
      acupointCode !== null && acupointDef !== null
        ? {
            code: acupointCode,
            name: acupointDef.name,
            meridian: acupointDef.meridian,
            location: acupointDef.location,
            reviewed: acupointDef.reviewed,
          }
        : null;
    const isSyntheticCcNote =
      ccPoint !== null && trimmedNote.startsWith(`Stecco FM ${ccPoint.seq} `);

    return {
      ccPoint,
      ccSource: ccPoint !== null ? STECCO_CC_SOURCE : null,
      acupoint,
      extraNote: isSyntheticCcNote ? '' : trimmedNote,
    };
  }

  if (pin.layerType === PinLayerType.ACUPOINT) {
    const acupointCode =
      pin.seedCode !== null ? splitSideSuffix(pin.seedCode).baseEn : null;
    const acupointDef =
      acupointCode !== null ? findAcupointByCode(acupointCode) : null;
    const acupoint: PinAcupointInfo | null =
      acupointCode !== null && acupointDef !== null
        ? {
            code: acupointCode,
            name: acupointDef.name,
            meridian: acupointDef.meridian,
            location: acupointDef.location,
            reviewed: acupointDef.reviewed,
          }
        : null;
    const isSyntheticAcupointNote =
      acupointDef !== null &&
      trimmedNote === `${acupointDef.meridian}｜${acupointDef.location}`;

    return {
      ccPoint: null,
      ccSource: null,
      acupoint,
      extraNote: isSyntheticAcupointNote ? '' : trimmedNote,
    };
  }

  return {
    ccPoint: null,
    ccSource: null,
    acupoint: null,
    extraNote: trimmedNote,
  };
}

export function buildAnatomyMeshCardQuery(meshName: string): string {
  const info = translateAnatomyName(meshName);
  let q = info.isTranslated ? info.zhName : info.baseEn;
  if (info.isTranslated && info.side !== null && (q.startsWith('右') || q.startsWith('左'))) {
    q = q.slice(1);
  }
  q = q.replace(/[（(][^）)]*[）)]/g, '').trim();
  return q || info.baseEn;
}

export function buildPinCardQuery(pin: AnatomyPin): string {
  const details = resolvePinReferenceDetails(pin);
  if (pin.layerType === PinLayerType.ACUPOINT) {
    if (details.acupoint !== null) {
      return details.acupoint.name;
    }
    let cleaned = pin.label.replace(/[（(][^）)]*[）)]/g, '').trim();
    if (cleaned.startsWith('右') || cleaned.startsWith('左')) {
      cleaned = cleaned.slice(1).trim();
    }
    return cleaned;
  }
  if (pin.meshName.length > 0) {
    return buildAnatomyMeshCardQuery(pin.meshName);
  }
  if (details.acupoint !== null) {
    return details.acupoint.name;
  }
  return '';
}