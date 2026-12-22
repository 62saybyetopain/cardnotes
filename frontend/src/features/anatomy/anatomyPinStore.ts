/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/anatomySequences.ts（由 Stecco 6 平面自動生成 CC 待標註種子）
 * @depends-on src/features/anatomy/anatomyCatalog.ts（左右側後綴解析）
 * @depends-on src/features/anatomy/anatomyAcupoints.ts（穴位圖層種子的位置說明由穴位字典帶入）
 * @depends-on tools/export_manifest.json（TrP 種子 meshName 對應 Z-Anatomy 原名）
 */

import {
  AnatomyLayerId,
  AnatomyPin,
  AnatomyPinUpsertWire,
  AnatomyPinWire,
  CunMeasurementRef,
  CunRulerUnitMode,
  PinLayerType,
  PinSide,
  PinStatus,
  ReferredPainLevel,
  ReferredPainSpot,
} from './anatomyTypes';
import { STECCO_CC_POINTS, STECCO_CC_SOURCE, STECCO_SEQUENCES } from './anatomySequences';
import { splitSideSuffix } from './anatomyCatalog';
import { findAcupointByCode } from './anatomyAcupoints';

export interface AnatomyPinRepository {
  loadPins(): AnatomyPin[];
  savePins(pins: readonly AnatomyPin[]): void;
  exportPinsJson(pins: readonly AnatomyPin[]): string;
  importPinsJson(rawJson: string): AnatomyPin[];
}

interface RawSeedSpec {
  readonly seedCode: string;
  readonly layerType: PinLayerType;
  readonly label: string;
  readonly side: PinSide;
  readonly anchorSystem: AnatomyLayerId;
  readonly meshName: string;
  readonly sequenceCodes: readonly string[];
  readonly localizationNote?: string;
}

const STORAGE_KEY = 'cardboard.anatomy.pins.v1';

const TRP_SEEDS: readonly RawSeedSpec[] = [
  {
    seedCode: 'TRP-UTRAP.r',
    layerType: PinLayerType.TRP,
    label: '右斜方肌上束 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Descending part of trapezius muscle.r',
    sequenceCodes: ['RE', 'LA', 'ER'],
    localizationNote: '肩峰與 C7 連線中點偏前緣；典型轉移痛沿頸後外側上達顳側與眼眶外角（問號型）。',
  },
  {
    seedCode: 'TRP-LEVSCAP.r',
    layerType: PinLayerType.TRP,
    label: '右提肩胛肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Levator scapulae.r',
    sequenceCodes: ['RE', 'LA', 'IR'],
    localizationNote: '肩胛骨上內角上方 1–2 cm 肌腹轉折處；轉移痛集中於肩頸夾角與肩胛內側緣。',
  },
  {
    seedCode: 'TRP-SCM.r',
    layerType: PinLayerType.TRP,
    label: '右胸鎖乳突肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Sternocleidomastoid muscle.r',
    sequenceCodes: ['AN', 'LA', 'IR'],
    localizationNote: '胸骨頭中段與鎖骨頭偏深處；轉移痛至眉弓、臉頰、枕部或伴隨耳鳴頭暈感。',
  },
  {
    seedCode: 'TRP-SCAL-ANT.r',
    layerType: PinLayerType.TRP,
    label: '右前斜角肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Scalenus anterior muscle.r',
    sequenceCodes: ['AN', 'IR'],
    localizationNote: '鎖骨上窩胸鎖乳突肌後緣深層；轉移痛至胸前、肩胛內側緣並沿上臂前外側延伸至拇食指。',
  },
  {
    seedCode: 'TRP-MASS.r',
    layerType: PinLayerType.TRP,
    label: '右咬肌淺部 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Superficial part of masseter.r',
    sequenceCodes: ['AN'],
    localizationNote: '顴弓下緣至下頷角肌腹中段；轉移痛至上下臼齒、下頷與眼眶下方。',
  },
  {
    seedCode: 'TRP-SUPRA.r',
    layerType: PinLayerType.TRP,
    label: '右棘上肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Supraspinatus muscle.r',
    sequenceCodes: ['LA'],
    localizationNote: '肩胛岡上方棘上窩中段；轉移痛集中於三角肌中束深處並延伸至外上髁。',
  },
  {
    seedCode: 'TRP-INFRA.r',
    layerType: PinLayerType.TRP,
    label: '右棘下肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Infraspinatus muscle.r',
    sequenceCodes: ['ER'],
    localizationNote: '肩胛岡下方棘下窩上內側；轉移痛深達肩前側並沿上臂前外側下傳至前臂橈側。',
  },
  {
    seedCode: 'TRP-SUBSCAP.r',
    layerType: PinLayerType.TRP,
    label: '右肩胛下肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Subscapularis muscle.r',
    sequenceCodes: ['IR'],
    localizationNote: '腋窩後壁深處肩胛骨肋面；轉移痛集中於肩後側與手腕背側如帶狀緊痛。',
  },
  {
    seedCode: 'TRP-PECMAJ.r',
    layerType: PinLayerType.TRP,
    label: '右胸大肌胸肋頭 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Sternocostal head of pectoralis major muscle.r',
    sequenceCodes: ['AN', 'ME'],
    localizationNote: '腋前皺襞內側胸肋部肌腹；轉移痛至前胸、上臂內側與前臂尺側至無名指小指。',
  },
  {
    seedCode: 'TRP-PECMIN.r',
    layerType: PinLayerType.TRP,
    label: '右胸小肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Pectoralis minor muscle.r',
    sequenceCodes: ['AN', 'IR'],
    localizationNote: '喙突下方偏內側胸大肌深面；轉移痛至肩前側並沿尺側下傳至無名指與小指。',
  },
  {
    seedCode: 'TRP-PRONTER.r',
    layerType: PinLayerType.TRP,
    label: '右旋前圓肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Superficial head of pronator teres.r',
    sequenceCodes: ['ME', 'IR'],
    localizationNote: '肘窩內側肱骨內上髁遠端偏外 2–3 cm；轉移痛集中於前臂掌橈側與手腕掌橈面。',
  },
  {
    seedCode: 'TRP-FCR.r',
    layerType: PinLayerType.TRP,
    label: '右橈側屈腕肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Flexor carpi radialis.r',
    sequenceCodes: ['AN', 'LA', 'ME', 'IR'],
    localizationNote: '肱骨內上髁遠端約 4 cm 偏橈側肌腹；轉移痛集中於腕掌橫紋橈側並延伸至掌面。',
  },
  {
    seedCode: 'TRP-BRACHIORAD.r',
    layerType: PinLayerType.TRP,
    label: '右肱橈肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Brachioradialis muscle.r',
    sequenceCodes: ['LA'],
    localizationNote: '肘橫紋外側偏遠端肌腹厚實處；轉移痛至肱骨外上髁與虎口拇指背側。',
  },
  {
    seedCode: 'TRP-ECRL.r',
    layerType: PinLayerType.TRP,
    label: '右橈側伸腕長肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Extensor carpi radialis longus.r',
    sequenceCodes: ['RE', 'LA', 'ER'],
    localizationNote: '外上髁遠端約 2–3 cm（手三里附近）；轉移痛集中於網球肘外上髁與手背橈側。',
  },
  {
    seedCode: 'TRP-QL.r',
    layerType: PinLayerType.TRP,
    label: '右腰方肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Quadratus lumborum muscle.r',
    sequenceCodes: ['LA'],
    localizationNote: '第 12 肋下緣與髂嵴之間豎脊肌外側緣；轉移痛至薦髂關節、下臀部與大轉子外側。',
  },
  {
    seedCode: 'TRP-GMED.r',
    layerType: PinLayerType.TRP,
    label: '右臀中肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Gluteus medius muscle.r',
    sequenceCodes: ['LA', 'IR'],
    localizationNote: '髂嵴下方偏後上側近薦髂處；轉移痛呈橫帶狀涵蓋下腰、薦骨與臀上部。',
  },
  {
    seedCode: 'TRP-GMIN.r',
    layerType: PinLayerType.TRP,
    label: '右臀小肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Gluteus minimus muscle.r',
    sequenceCodes: ['LA', 'IR'],
    localizationNote: '臀中肌深面偏前外側與後部；典型假性坐骨神經痛，轉移至大腿後外側、小腿外側至外踝。',
  },
  {
    seedCode: 'TRP-PIRI.r',
    layerType: PinLayerType.TRP,
    label: '右梨狀肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Piriformis muscle.r',
    sequenceCodes: ['ER'],
    localizationNote: '薦骨外緣至大轉子連線中點偏內；轉移痛集中於臀深部、薦髂區與大腿後側。',
  },
  {
    seedCode: 'TRP-PSOAS.r',
    layerType: PinLayerType.TRP,
    label: '右腰大肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Psoas major.r',
    sequenceCodes: ['AN'],
    localizationNote: '臍旁深層腰椎旁與腹股溝處；轉移痛沿同側腰椎呈垂直帶狀分布並波及鼠蹊前側。',
  },
  {
    seedCode: 'TRP-RFEM.r',
    layerType: PinLayerType.TRP,
    label: '右股直肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Rectus femoris muscle.r',
    sequenceCodes: ['AN'],
    localizationNote: 'AIIS 下方約 8–10 cm 大腿前側近端；轉移痛集中於髕骨前緣與膝關節深處。',
  },
  {
    seedCode: 'TRP-TFL.r',
    layerType: PinLayerType.TRP,
    label: '右闊筋膜張肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Tensor fasciae latae.r',
    sequenceCodes: ['LA', 'IR', 'ER'],
    localizationNote: 'ASIS 與大轉子連線中點；轉移痛涵蓋髖外側大轉子並沿髂脛束延伸至膝外側。',
  },
  {
    seedCode: 'TRP-BIFEM.r',
    layerType: PinLayerType.TRP,
    label: '右股二頭肌長頭 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Long head of biceps femoris.r',
    sequenceCodes: ['RE', 'ER'],
    localizationNote: '大腿後外側中下段；轉移痛集中於膕窩外側並向上下延伸至大腿後側與小腿上段。',
  },
  {
    seedCode: 'TRP-GASTRO-M.r',
    layerType: PinLayerType.TRP,
    label: '右腓腸肌內側頭 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Medial head of gastrocnemius.r',
    sequenceCodes: ['RE'],
    localizationNote: '膕窩下內側肌腹近端；轉移痛集中於足弓內側（足底筋膜區）並波及膕窩後方。',
  },
  {
    seedCode: 'TRP-SOLEUS.r',
    layerType: PinLayerType.TRP,
    label: '右比目魚肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Soleus muscle.r',
    sequenceCodes: ['RE'],
    localizationNote: '小腿中下段跟腱內側緣深處；轉移痛集中於足跟後側與足底跟骨面。',
  },
  {
    seedCode: 'TRP-TIBANT.r',
    layerType: PinLayerType.TRP,
    label: '右脛前肌 TrP1',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: 'Tibialis anterior muscle.r',
    sequenceCodes: ['AN', 'ME', 'IR'],
    localizationNote: '脛骨粗隆外側偏下肌腹上 1/3（近足三里）；轉移痛至踝前側與大腳趾背內側面。',
  },
];

const ACUPOINT_SEEDS: readonly RawSeedSpec[] = [
  {
    seedCode: 'GB20.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右風池 (GB20)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Posterior region of neck.r',
    sequenceCodes: ['RE', 'ER'],
  },
  {
    seedCode: 'GB21.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右肩井 (GB21)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Lateral region of neck.r',
    sequenceCodes: ['RE', 'LA'],
  },
  {
    seedCode: 'SI11.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右天宗 (SI11)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Scapular region.r',
    sequenceCodes: ['ER'],
  },
  {
    seedCode: 'LI15.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右肩髃 (LI15)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Deltoid region.r',
    sequenceCodes: ['LA'],
  },
  {
    seedCode: 'LI11.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右曲池 (LI11)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Anterior region of elbow.r',
    sequenceCodes: ['LA', 'RE'],
  },
  {
    seedCode: 'LI10.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右手三里 (LI10)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Posterior region of forearm.r',
    sequenceCodes: ['RE', 'LA'],
  },
  {
    seedCode: 'LI4.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右合谷 (LI4)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Dorsum of hand.r',
    sequenceCodes: ['ME'],
  },
  {
    seedCode: 'LU5.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右尺澤 (LU5)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Cubital fossa.r',
    sequenceCodes: ['AN'],
  },
  {
    seedCode: 'PC6.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右內關 (PC6)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Anterior region of forearm.r',
    sequenceCodes: ['AN', 'IR'],
  },
  {
    seedCode: 'BL23.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右腎俞 (BL23)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Lumbar region.r',
    sequenceCodes: ['RE'],
  },
  {
    seedCode: 'BL25.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右大腸俞 (BL25)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Lumbar region.r',
    sequenceCodes: ['RE'],
  },
  {
    seedCode: 'GB30.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右環跳 (GB30)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Gluteal region.r',
    sequenceCodes: ['ER'],
  },
  {
    seedCode: 'BL40.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右委中 (BL40)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Popliteal fossa.r',
    sequenceCodes: ['RE'],
  },
  {
    seedCode: 'BL57.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右承山 (BL57)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Posterior region of leg.r',
    sequenceCodes: ['RE'],
  },
  {
    seedCode: 'GB34.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右陽陵泉 (GB34)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Anterior region of leg.r',
    sequenceCodes: ['LA', 'ER'],
  },
  {
    seedCode: 'ST36.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右足三里 (ST36)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Anterior region of leg.r',
    sequenceCodes: ['AN'],
  },
  {
    seedCode: 'SP6.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右三陰交 (SP6)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Posterior region of leg.r',
    sequenceCodes: ['ME', 'IR'],
  },
  {
    seedCode: 'LR3.r',
    layerType: PinLayerType.ACUPOINT,
    label: '右太衝 (LR3)',
    side: PinSide.RIGHT,
    anchorSystem: AnatomyLayerId.SKIN,
    meshName: 'Dorsum of foot.r',
    sequenceCodes: ['AN', 'ME'],
  },
];

function buildSteccoCcSeeds(): readonly RawSeedSpec[] {
  const specs: RawSeedSpec[] = [];
  for (const seq of STECCO_SEQUENCES) {
    for (const seg of seq.segments) {
      const firstMesh = seg.meshes[0] ?? '';
      const definedCcPoints = STECCO_CC_POINTS.filter(
        (p) => p.seq === seq.code && p.seg === seg.code,
      );
      if (definedCcPoints.length > 0) {
        for (const cc of definedCcPoints) {
          specs.push({
            seedCode: `${seq.code}-${cc.code}.r`,
            layerType: PinLayerType.CC,
            label: `右 ${seq.code}-${cc.code}（${seq.nameZh.slice(0, 2)}・${seg.nameZh}）`,
            side: PinSide.RIGHT,
            anchorSystem: AnatomyLayerId.MUSCLES,
            meshName: firstMesh,
            sequenceCodes: [seq.code],
            localizationNote:
              cc.location !== undefined
                ? `Stecco FM ${seq.code} ${seq.nameZh}（${seq.planeZh}）｜${cc.code} 定位：${cc.location}（出處：${STECCO_CC_SOURCE}）`
                : `Stecco FM ${seq.code} ${seq.nameZh}（${seq.planeZh}）｜${cc.code} 尚無定位描述，位置待依教材確認。`,
          });
        }
        continue;
      }
      specs.push({
        seedCode: `${seq.code}-${seg.code}.r`,
        layerType: PinLayerType.CC,
        label: `右 ${seq.code}-${seg.code}（${seq.nameZh.slice(0, 2)}・${seg.nameZh}）`,
        side: PinSide.RIGHT,
        anchorSystem: AnatomyLayerId.MUSCLES,
        meshName: firstMesh,
        sequenceCodes: [seq.code],
        localizationNote: `Stecco FM ${seq.code} ${seq.nameZh}（${seq.planeZh}）｜${seg.nameZh}節段筋膜協調中心；關聯結構：${seg.meshes.slice(0, 3).join(', ')}。尚無定位描述，位置待依教材確認。`,
      });
    }
  }
  return specs;
}

function buildSeedNote(spec: RawSeedSpec): string {
  if (spec.layerType === PinLayerType.ACUPOINT) {
    const code = spec.seedCode.replace(/\.r$/, '');
    const acupoint = findAcupointByCode(code);
    if (acupoint === null) {
      throw new Error(`穴位字典缺少穴位圖層種子 ${spec.seedCode} 的條目 (${code})。`);
    }
    return `${acupoint.meridian}｜${acupoint.location}`;
  }
  if (spec.localizationNote === undefined) {
    throw new Error(`種子 ${spec.seedCode} 缺少 localizationNote。`);
  }
  return spec.localizationNote;
}

function buildSeedRecord(spec: RawSeedSpec): AnatomyPin {
  return {
    id: `seed:${spec.layerType}:${spec.seedCode}`,
    seedCode: spec.seedCode,
    layerType: spec.layerType,
    label: spec.label,
    side: spec.side,
    status: PinStatus.PENDING,
    position: null,
    normal: null,
    anchorSystem: spec.anchorSystem,
    meshName: spec.meshName,
    sequenceCodes: [...spec.sequenceCodes],
    referredZones: [],
    cunRef: null,
    localizationNote: buildSeedNote(spec),
    cardIds: [],
    updatedAt: '',
  };
}

export const ANATOMY_SEED_PINS: readonly AnatomyPin[] = [
  ...TRP_SEEDS.map(buildSeedRecord),
  ...ACUPOINT_SEEDS.map(buildSeedRecord),
  ...buildSteccoCcSeeds().map(buildSeedRecord),
];

function flipSideInText(text: string, targetSide: PinSide): string {
  if (targetSide === PinSide.LEFT) {
    if (text.startsWith('右')) {
      return `左${text.slice(1)}`;
    }
    return `左 ${text}`;
  }
  if (targetSide === PinSide.RIGHT) {
    if (text.startsWith('左')) {
      return `右${text.slice(1)}`;
    }
    return `右 ${text}`;
  }
  return text;
}

function flipSideSuffix(raw: string, targetSide: PinSide): string {
  const { baseEn, side } = splitSideSuffix(raw);
  if (side === null || targetSide === PinSide.MID) {
    return raw;
  }
  return `${baseEn}.${targetSide}`;
}

export function getMuscleReferredZones(
  pins: readonly AnatomyPin[],
  meshName: string,
): readonly ReferredPainSpot[] {
  if (meshName.length === 0) {
    return [];
  }
  let best: AnatomyPin | null = null;
  for (const pin of pins) {
    if (
      pin.layerType === PinLayerType.TRP &&
      pin.meshName === meshName &&
      pin.referredZones.length > 0
    ) {
      if (best === null || pin.updatedAt > best.updatedAt) {
        best = pin;
      }
    }
  }
  return best !== null ? best.referredZones : [];
}

export function getNextMuscleTrPLabel(
  pins: readonly AnatomyPin[],
  meshName: string,
  zhName: string,
): string {
  const existing = pins.filter(
    (p) => p.layerType === PinLayerType.TRP && p.meshName === meshName,
  );
  let maxNum = 0;
  for (const pin of existing) {
    const match = /TrP\s*(\d+)/i.exec(pin.label);
    if (match !== null) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  const nextNum = Math.max(maxNum, existing.length) + 1;
  return `${zhName} TrP${nextNum}`;
}

export function createMirroredPin(
  source: AnatomyPin,
  existingPins: readonly AnatomyPin[] = [],
): AnatomyPin {
  if (source.status !== PinStatus.PLACED || source.position === null) {
    throw new Error('只有已完成定位的標記點才能執行左右鏡像。');
  }
  if (source.side === PinSide.MID) {
    throw new Error('正中線點位不需左右鏡像。');
  }

  const targetSide = source.side === PinSide.RIGHT ? PinSide.LEFT : PinSide.RIGHT;
  const targetMeshName = flipSideSuffix(source.meshName, targetSide);
  const isTrP = source.layerType === PinLayerType.TRP;

  let mirroredSeedCode: string | null;
  let mirroredId: string;
  if (isTrP) {
    const suffix = Math.random().toString(36).slice(2, 8);
    mirroredSeedCode = null;
    mirroredId = `custom:${PinLayerType.TRP}:${Date.now()}:${suffix}`;
  } else {
    mirroredSeedCode =
      source.seedCode !== null ? flipSideSuffix(source.seedCode, targetSide) : null;
    if (mirroredSeedCode !== null) {
      mirroredId = `seed:${source.layerType}:${mirroredSeedCode}`;
    } else if (source.id.startsWith('mirror:')) {
      mirroredId = source.id.slice('mirror:'.length);
    } else {
      mirroredId = `mirror:${source.id}`;
    }
  }

  let mirroredLabel = flipSideInText(source.label, targetSide);
  if (isTrP && targetMeshName.length > 0) {
    const sameLabelExists = existingPins.some(
      (p) =>
        p.layerType === PinLayerType.TRP &&
        p.meshName === targetMeshName &&
        p.label === mirroredLabel,
    );
    if (sameLabelExists) {
      const baseTitle = mirroredLabel.replace(/\s*TrP\s*\d*$/i, '').trim() || mirroredLabel;
      mirroredLabel = getNextMuscleTrPLabel(existingPins, targetMeshName, baseTitle);
    }
  }

  const existingTargetZones = isTrP ? getMuscleReferredZones(existingPins, targetMeshName) : [];
  const mirroredReferred: ReferredPainSpot[] =
    existingTargetZones.length > 0
      ? existingTargetZones.map((spot) => ({ ...spot }))
      : source.referredZones.map((spot) => ({
          position: [-spot.position[0], spot.position[1], spot.position[2]],
          radius: spot.radius,
          level: spot.level,
          ...(spot.stroke_id !== undefined && spot.stroke_id !== null
            ? { stroke_id: spot.stroke_id }
            : {}),
        }));

  const mirroredNormal: readonly [number, number, number] | null =
    source.normal !== null ? [-source.normal[0], source.normal[1], source.normal[2]] : null;

  return {
    ...source,
    id: mirroredId,
    seedCode: mirroredSeedCode,
    label: mirroredLabel,
    side: targetSide,
    position: [-source.position[0], source.position[1], source.position[2]],
    normal: mirroredNormal,
    meshName: targetMeshName,
    referredZones: mirroredReferred,
    cunRef:
      source.cunRef !== null
        ? {
            ...source.cunRef,
            landmarkAPos: [
              -source.cunRef.landmarkAPos[0],
              source.cunRef.landmarkAPos[1],
              source.cunRef.landmarkAPos[2],
            ],
            landmarkBPos: [
              -source.cunRef.landmarkBPos[0],
              source.cunRef.landmarkBPos[1],
              source.cunRef.landmarkBPos[2],
            ],
          }
        : null,
    updatedAt: new Date().toISOString(),
  };
}

export function createCustomPin(params: {
  readonly layerType: PinLayerType;
  readonly label: string;
  readonly side: PinSide;
  readonly meshName?: string;
  readonly sequenceCodes?: readonly string[];
  readonly localizationNote?: string;
}): AnatomyPin {
  const now = new Date().toISOString();
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    id: `custom:${params.layerType}:${Date.now()}:${suffix}`,
    seedCode: null,
    layerType: params.layerType,
    label: params.label.trim(),
    side: params.side,
    status: PinStatus.PENDING,
    position: null,
    normal: null,
    anchorSystem: AnatomyLayerId.MUSCLES,
    meshName: params.meshName ?? '',
    sequenceCodes: params.sequenceCodes ?? [],
    referredZones: [],
    cunRef: null,
    localizationNote: params.localizationNote?.trim() ?? '',
    cardIds: [],
    updatedAt: now,
  };
}

function isValidVec3(val: unknown): val is readonly [number, number, number] {
  return (
    Array.isArray(val) &&
    val.length === 3 &&
    val.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function validatePinRecord(item: unknown, index: number): AnatomyPin {
  if (typeof item !== 'object' || item === null) {
    throw new Error(`第 ${index + 1} 筆點位格式錯誤（非物件）。`);
  }
  const rec = item as Record<string, unknown>;
  if (typeof rec.id !== 'string' || rec.id.length === 0) {
    throw new Error(`第 ${index + 1} 筆點位缺少有效 id。`);
  }
  if (
    rec.layerType !== PinLayerType.TRP &&
    rec.layerType !== PinLayerType.CC &&
    rec.layerType !== PinLayerType.ACUPOINT
  ) {
    throw new Error(`點位 ${rec.id} 的 layerType 無效：${String(rec.layerType)}`);
  }
  if (typeof rec.label !== 'string' || rec.label.length === 0) {
    throw new Error(`點位 ${rec.id} 缺少 label。`);
  }
  const status = rec.status === PinStatus.PLACED ? PinStatus.PLACED : PinStatus.PENDING;
  const position = rec.position === null || rec.position === undefined ? null : rec.position;
  if (status === PinStatus.PLACED && !isValidVec3(position)) {
    throw new Error(`已定位點位 ${rec.id} 缺少有效 3D 座標。`);
  }
  const normal = isValidVec3(rec.normal) ? rec.normal : null;

  const referredZones: ReferredPainSpot[] = [];
  if (Array.isArray(rec.referredZones)) {
    for (const spot of rec.referredZones) {
      if (typeof spot !== 'object' || spot === null) {
        continue;
      }
      const s = spot as Record<string, unknown>;
      if (
        isValidVec3(s.position) &&
        typeof s.radius === 'number' &&
        Number.isFinite(s.radius) &&
        s.radius > 0
      ) {
        const level =
          s.level === ReferredPainLevel.SPILLOVER
            ? ReferredPainLevel.SPILLOVER
            : s.level === ReferredPainLevel.ERASE
              ? ReferredPainLevel.ERASE
              : ReferredPainLevel.ESSENTIAL;
        const strokeId =
          typeof s.stroke_id === 'number' && Number.isInteger(s.stroke_id) && s.stroke_id >= 0
            ? s.stroke_id
            : undefined;
        referredZones.push({
          position: s.position,
          radius: s.radius,
          level,
          ...(strokeId !== undefined ? { stroke_id: strokeId } : {}),
        });
      }
    }
  }

  const side =
    rec.side === PinSide.LEFT
      ? PinSide.LEFT
      : rec.side === PinSide.MID
        ? PinSide.MID
        : PinSide.RIGHT;

  return {
    id: rec.id,
    seedCode: typeof rec.seedCode === 'string' ? rec.seedCode : null,
    layerType: rec.layerType,
    label: rec.label,
    side,
    status,
    position: isValidVec3(position) ? position : null,
    normal,
    anchorSystem:
      typeof rec.anchorSystem === 'string'
        ? (rec.anchorSystem as AnatomyLayerId)
        : AnatomyLayerId.MUSCLES,
    meshName: typeof rec.meshName === 'string' ? rec.meshName : '',
    sequenceCodes: Array.isArray(rec.sequenceCodes)
      ? rec.sequenceCodes.filter((c): c is string => typeof c === 'string')
      : [],
    referredZones,
    cunRef:
      typeof rec.cunRef === 'object' && rec.cunRef !== null
        ? (rec.cunRef as AnatomyPin['cunRef'])
        : null,
    localizationNote: typeof rec.localizationNote === 'string' ? rec.localizationNote : '',
    cardIds: Array.isArray(rec.cardIds)
      ? rec.cardIds.filter((c): c is string => typeof c === 'string')
      : [],
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : '',
  };
}

export function mergeWithSeedPins(stored: readonly AnatomyPin[]): AnatomyPin[] {
  const byId = new Map<string, AnatomyPin>();
  for (const seed of ANATOMY_SEED_PINS) {
    byId.set(seed.id, seed);
  }
  for (const pin of stored) {
    byId.set(pin.id, pin);
  }
  return Array.from(byId.values());
}

export function fromAnatomyPinWire(wire: AnatomyPinWire): AnatomyPin {
  const cunRef: CunMeasurementRef | null =
    wire.cun_ref !== null
      ? {
          landmarkAName: wire.cun_ref.landmark_a_name,
          landmarkAPos: wire.cun_ref.landmark_a_pos,
          landmarkBName: wire.cun_ref.landmark_b_name,
          landmarkBPos: wire.cun_ref.landmark_b_pos,
          totalCun: wire.cun_ref.total_cun,
          offsetCun: wire.cun_ref.offset_cun,
          fromEnd: wire.cun_ref.from_end,
          unitMode: wire.cun_ref.unit_mode ?? CunRulerUnitMode.RATIO,
          cmPerCun: wire.cun_ref.cm_per_cun ?? undefined,
          distanceCm: wire.cun_ref.distance_cm ?? undefined,
          ratioNumerator: wire.cun_ref.ratio_numerator ?? undefined,
          ratioDenominator: wire.cun_ref.ratio_denominator ?? undefined,
          note: wire.cun_ref.note,
        }
      : null;

  return {
    id: wire.id,
    seedCode: wire.seed_code,
    layerType: wire.layer_type,
    label: wire.label,
    side: wire.side,
    status: wire.status,
    position: wire.position,
    normal: wire.normal,
    anchorSystem: wire.anchor_system,
    meshName: wire.mesh_name,
    sequenceCodes: [...wire.sequence_codes],
    referredZones: wire.referred_zones.map((s) => ({
      position: s.position,
      radius: s.radius,
      level: s.level,
      ...(s.stroke_id !== undefined && s.stroke_id !== null ? { stroke_id: s.stroke_id } : {}),
    })),
    cunRef,
    localizationNote: wire.localization_note,
    cardIds: [...wire.card_ids],
    updatedAt: wire.updated_at,
  };
}

export function toAnatomyPinUpsertWire(
  pin: AnatomyPin,
  includeCardIds = true,
): AnatomyPinUpsertWire {
  return {
    seed_code: pin.seedCode,
    layer_type: pin.layerType,
    label: pin.label,
    side: pin.side,
    status: pin.status,
    position: pin.position,
    normal: pin.normal,
    anchor_system: pin.anchorSystem,
    mesh_name: pin.meshName,
    sequence_codes: [...pin.sequenceCodes],
    referred_zones: pin.referredZones.map((s) => ({
      position: s.position,
      radius: s.radius,
      level: s.level,
      ...(s.stroke_id !== undefined && s.stroke_id !== null ? { stroke_id: s.stroke_id } : {}),
    })),
    cun_ref:
      pin.cunRef !== null
        ? {
            landmark_a_name: pin.cunRef.landmarkAName,
            landmark_a_pos: pin.cunRef.landmarkAPos,
            landmark_b_name: pin.cunRef.landmarkBName,
            landmark_b_pos: pin.cunRef.landmarkBPos,
            total_cun: pin.cunRef.totalCun,
            offset_cun: pin.cunRef.offsetCun,
            from_end: pin.cunRef.fromEnd,
            unit_mode: pin.cunRef.unitMode ?? CunRulerUnitMode.RATIO,
            cm_per_cun: pin.cunRef.cmPerCun ?? null,
            distance_cm: pin.cunRef.distanceCm ?? null,
            ratio_numerator: pin.cunRef.ratioNumerator ?? null,
            ratio_denominator: pin.cunRef.ratioDenominator ?? null,
            note: pin.cunRef.note,
          }
        : null,
    localization_note: pin.localizationNote,
    ...(includeCardIds ? { card_ids: [...pin.cardIds] } : {}),
  };
}

export function toAnatomyPinWire(pin: AnatomyPin): AnatomyPinWire {
  return {
    id: pin.id,
    ...toAnatomyPinUpsertWire(pin, true),
    card_ids: [...pin.cardIds],
    updated_at: pin.updatedAt || new Date().toISOString(),
  };
}

export function loadLegacyLocalStoragePins(): AnatomyPin[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map((item, idx) => validatePinRecord(item, idx))
      .filter(
        (p) =>
          p.status === PinStatus.PLACED ||
          p.seedCode === null ||
          p.referredZones.length > 0 ||
          p.cardIds.length > 0,
      );
  } catch {
    return [];
  }
}

export function clearLegacyLocalStoragePins(): void {
  window.localStorage.removeItem(STORAGE_KEY);
}

export class LocalStorageAnatomyPinRepository implements AnatomyPinRepository {
  loadPins(): AnatomyPin[] {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw === null) {
        return [...ANATOMY_SEED_PINS];
      }
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw new Error('localStorage 中的 anatomy pins 資料不是陣列。');
      }
      const validated = parsed.map((item, idx) => validatePinRecord(item, idx));
      return mergeWithSeedPins(validated);
    } catch (error) {
      console.error('[AnatomyPinStore] 讀取本地點位資料失敗，退回預設種子清單：', error);
      return [...ANATOMY_SEED_PINS];
    }
  }

  savePins(pins: readonly AnatomyPin[]): void {
    // 只持久化「已定位」、「自訂點位」或「含筆記／痛區」的資料，避免重複塞入未動過的種子
    const toPersist = pins.filter(
      (p) =>
        p.status === PinStatus.PLACED ||
        p.seedCode === null ||
        p.referredZones.length > 0 ||
        p.cardIds.length > 0,
    );
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(toPersist));
  }

  exportPinsJson(pins: readonly AnatomyPin[]): string {
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      pins: pins.filter(
        (p) =>
          p.status === PinStatus.PLACED ||
          p.seedCode === null ||
          p.referredZones.length > 0 ||
          p.cardIds.length > 0,
      ),
    };
    return JSON.stringify(payload, null, 2);
  }

  importPinsJson(rawJson: string): AnatomyPin[] {
    const parsed: unknown = JSON.parse(rawJson);
    const list: unknown =
      typeof parsed === 'object' &&
      parsed !== null &&
      Array.isArray((parsed as Record<string, unknown>).pins)
        ? (parsed as Record<string, unknown>).pins
        : parsed;

    if (!Array.isArray(list)) {
      throw new Error('匯入檔格式不符：預期包含 pins 陣列。');
    }
    const validated = list.map((item, idx) => validatePinRecord(item, idx));
    return mergeWithSeedPins(validated);
  }
}

export const localPinRepository: AnatomyPinRepository = new LocalStorageAnatomyPinRepository();