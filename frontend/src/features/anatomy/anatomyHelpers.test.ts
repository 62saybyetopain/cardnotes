import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  AnatomyLayerId,
  PIN_LAYER_META,
  PinLayerType,
  SKIN_BRONZE_SLIDER_VALUE,
  SKIN_FULL_SLIDER_VALUE,
  SKIN_RAYCAST_OPACITY_THRESHOLD,
} from './anatomyTypes';
import {
  getContralateralMeshName,
  matchesMuscleIsolateTarget,
} from './anatomyCatalog';
import {
  isBronzeEyeballMeshName,
  isHairMeshName,
  isSkinBronze,
  toSkinOpacity,
} from './anatomySkinAppearance';
import {
  type PinMarkerResources,
  syncPinMarkerMaterialMode,
} from './anatomyPinVisuals';

describe('anatomySkinAppearance 銅人與毛髮／眼球辨識', () => {
  it('將表皮 raycast 門檻對齊滿不透明門檻 0.95', () => {
    expect(SKIN_FULL_SLIDER_VALUE).toBe(0.95);
    expect(SKIN_RAYCAST_OPACITY_THRESHOLD).toBe(SKIN_FULL_SLIDER_VALUE);
    expect(toSkinOpacity(0.9)).toBeLessThan(0.99);
    expect(toSkinOpacity(SKIN_FULL_SLIDER_VALUE)).toBe(1);
    expect(isSkinBronze(SKIN_FULL_SLIDER_VALUE)).toBe(false);
    expect(isSkinBronze(SKIN_BRONZE_SLIDER_VALUE)).toBe(true);
  });

  it('僅辨識 BRAIN_SENSE 圖層中的眼球相關網格並排除神經／眼肌／耳部', () => {
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Eyeball.r')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Cornea.l')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Sclera.r')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Iris.l')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Lens.r')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Retina.l')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Vitreous body.r')).toBe(true);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Eye.r')).toBe(true);

    expect(isBronzeEyeballMeshName(AnatomyLayerId.MUSCLES, 'Eyeball.r')).toBe(false);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Optic nerve (II).r')).toBe(false);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Lacrimal gland.r')).toBe(false);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Cochlea.r')).toBe(false);
    expect(
      isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Orbital part of orbicularis oculi.r'),
    ).toBe(false);
    expect(isBronzeEyeballMeshName(AnatomyLayerId.BRAIN_SENSE, 'Eyelid.r')).toBe(false);
  });

  it('辨識常見毛髮網格名稱且不誤判肌肉與部位', () => {
    expect(isHairMeshName('Hair')).toBe(true);
    expect(isHairMeshName('Scalp hair')).toBe(true);
    expect(isHairMeshName('Eyebrow.r')).toBe(true);
    expect(isHairMeshName('Eyelashes.l')).toBe(true);
    expect(isHairMeshName('Beard')).toBe(true);
    expect(isHairMeshName('Wig')).toBe(true);

    expect(isHairMeshName('Parietal region')).toBe(false);
    expect(isHairMeshName('Frontalis muscle.r')).toBe(false);
    expect(isHairMeshName('Epicranial aponeurosis')).toBe(false);
    expect(isHairMeshName('Chair')).toBe(false);
  });
});

describe('anatomyCatalog 左右對側肌配對', () => {
  it('產生對側名稱並支援含對側比對', () => {
    expect(getContralateralMeshName('Rectus femoris muscle.r')).toBe('Rectus femoris muscle.l');
    expect(getContralateralMeshName('Rectus femoris muscle.L')).toBe('Rectus femoris muscle.r');
    expect(getContralateralMeshName('Diaphragm')).toBeNull();

    expect(
      matchesMuscleIsolateTarget('Rectus femoris muscle.l', 'Rectus femoris muscle.r', false),
    ).toBe(false);
    expect(
      matchesMuscleIsolateTarget('Rectus femoris muscle.l', 'Rectus femoris muscle.r', true),
    ).toBe(true);
    expect(
      matchesMuscleIsolateTarget(' rectus femoris muscle.r ', 'Rectus femoris muscle.R', false),
    ).toBe(true);
    expect(matchesMuscleIsolateTarget('Sartorius muscle.l', 'Rectus femoris muscle.r', true)).toBe(
      false,
    );
  });
});

describe('anatomyPinVisuals 標記偏移與銅人置頂切換', () => {
  it('使用調整後的法向偏移量', () => {
    expect(PIN_LAYER_META[PinLayerType.TRP].normalOffset).toBe(0.0028);
    expect(PIN_LAYER_META[PinLayerType.CC].normalOffset).toBe(0.0034);
    expect(PIN_LAYER_META[PinLayerType.ACUPOINT].normalOffset).toBe(0.004);
  });

  it('在銅人與非銅人狀態間切換 depthTest 與 side（含 halo）', () => {
    const trpMat = new THREE.MeshBasicMaterial({ depthTest: true, side: THREE.DoubleSide });
    const haloMat = new THREE.MeshBasicMaterial({ depthTest: true, side: THREE.DoubleSide });
    const resources: PinMarkerResources = {
      planeGeometry: new THREE.PlaneGeometry(1, 1),
      textures: new Map(),
      materials: new Map([['trp:normal', trpMat]]),
      haloTexture: new THREE.CanvasTexture({} as HTMLCanvasElement),
      haloMaterial: haloMat,
      dispose: () => {},
    };

    syncPinMarkerMaterialMode(resources, true);
    expect(trpMat.depthTest).toBe(false);
    expect(trpMat.side).toBe(THREE.FrontSide);
    expect(haloMat.depthTest).toBe(false);
    expect(haloMat.side).toBe(THREE.FrontSide);

    syncPinMarkerMaterialMode(resources, false);
    expect(trpMat.depthTest).toBe(true);
    expect(trpMat.side).toBe(THREE.DoubleSide);
    expect(haloMat.depthTest).toBe(true);
    expect(haloMat.side).toBe(THREE.DoubleSide);

    trpMat.dispose();
    haloMat.dispose();
    resources.planeGeometry.dispose();
  });
});
