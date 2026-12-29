/**
 * @depends-on src/features/anatomy/anatomyTypes.ts
 * @depends-on src/features/anatomy/muscleFunctionMap.json
 * @depends-on tools/export_manifest.json（以 Z-Anatomy 實測網格名稱為準）
 */

import { AnatomyLayerId, AnatomySubLayerId, MuscleFunctionType } from './anatomyTypes';
import rawMuscleFunctionMap from './muscleFunctionMap.json';

interface MuscleFunctionMapJson {
  readonly tonic: readonly string[];
  readonly phasic: readonly string[];
}

export interface AnatomyNameInfo {
  readonly zhName: string;
  readonly baseEn: string;
  readonly side: 'r' | 'l' | null;
  readonly isTranslated: boolean;
}

const muscleFunctionMap = rawMuscleFunctionMap as MuscleFunctionMapJson;

function normalizeKey(raw: string): string {
  let text = raw.trim();
  if (text.endsWith('.r') || text.endsWith('.l') || text.endsWith('.R') || text.endsWith('.L')) {
    text = text.slice(0, -2).trim();
  }
  if (text.startsWith('(') && text.endsWith(')')) {
    text = text.slice(1, -1).trim();
  }
  return text.replace(/\s+/g, ' ').toLowerCase();
}

export function splitSideSuffix(meshName: string): { readonly baseEn: string; readonly side: 'r' | 'l' | null } {
  const trimmed = meshName.trim();
  if (trimmed.endsWith('.r') || trimmed.endsWith('.R')) {
    return { baseEn: trimmed.slice(0, -2).trim(), side: 'r' };
  }
  if (trimmed.endsWith('.l') || trimmed.endsWith('.L')) {
    return { baseEn: trimmed.slice(0, -2).trim(), side: 'l' };
  }
  return { baseEn: trimmed, side: null };
}

export function getContralateralMeshName(meshName: string): string | null {
  const { baseEn, side } = splitSideSuffix(meshName);
  if (side === null || baseEn.length === 0) {
    return null;
  }
  return `${baseEn}.${side === 'r' ? 'l' : 'r'}`;
}

export function matchesMuscleIsolateTarget(
  candidateMeshName: string,
  targetMeshName: string,
  includeContralateral: boolean,
): boolean {
  const candidateTrim = candidateMeshName.trim();
  const targetTrim = targetMeshName.trim();
  if (candidateTrim.length === 0 || targetTrim.length === 0) {
    return false;
  }
  if (candidateTrim.toLowerCase() === targetTrim.toLowerCase()) {
    return true;
  }
  if (!includeContralateral) {
    return false;
  }
  const cand = splitSideSuffix(candidateTrim);
  const tgt = splitSideSuffix(targetTrim);
  if (cand.side === null || tgt.side === null || cand.side === tgt.side) {
    return false;
  }
  return normalizeKey(cand.baseEn) === normalizeKey(tgt.baseEn);
}

const TONIC_KEY_SET = new Set<string>(muscleFunctionMap.tonic.map(normalizeKey));
const PHASIC_KEY_SET = new Set<string>(muscleFunctionMap.phasic.map(normalizeKey));

export function resolveMuscleFunction(meshName: string): MuscleFunctionType {
  const key = normalizeKey(meshName);
  if (TONIC_KEY_SET.has(key)) {
    return MuscleFunctionType.TONIC;
  }
  if (PHASIC_KEY_SET.has(key)) {
    return MuscleFunctionType.PHASIC;
  }
  return MuscleFunctionType.UNCLASSIFIED;
}

const BURSA_SHEATH_KEYWORDS = ['bursa', 'tendon sheath', 'synovial sheath', 'fibrous sheath'];
const FASCIA_SUBLAYER_KEYWORDS = [
  'fascia',
  'septum',
  'membrane',
  'aponeurosis',
  'retinaculum',
  'iliotibial tract',
  'inguinal ligament',
  'superficial transverse metatarsal ligament',
  'iliopectineal arch',
];

const SUPERFICIAL_MUSCLE_KEYS = new Set<string>(
  [
    'frontalis muscle',
    'occipitalis muscle',
    'epicranial aponeurosis',
    'temporoparietalis muscle',
    'nasalis muscle',
    'orbital part of orbicularis oculi',
    'palpebral part of orbicularis oculi',
    'orbicularis oris muscle',
    'zygomaticus major muscle',
    'zygomaticus minor muscle',
    'corrugator supercilii',
    'depressor anguli oris',
    'depressor labii inferioris',
    'levator anguli oris',
    'levator labii superioris',
    'levator nasolabialis',
    'procerus muscle',
    'risorius muscle',
    'depressor septi nasi',
    'mentalis muscle',
    'superficial part of masseter',
    'temporalis muscle',
    'platysma',
    'sternocleidomastoid muscle',
    'ascending part of trapezius muscle',
    'descending part of trapezius muscle',
    'transverse part of trapezius muscle',
    'latissimus dorsi muscle',
    'levator scapulae',
    'rhomboid major muscle',
    'rhomboid minor muscle',
    'clavicular head of pectoralis major muscle',
    'sternocostal head of pectoralis major muscle',
    'abdominal part of pectoralis major muscle',
    'rectus abdominis muscle',
    'external abdominal oblique muscle',
    'linea alba',
    'pyramidalis muscle',
    'acromial part of deltoid muscle',
    'clavicular part of deltoid muscle',
    'scapular spinal part of deltoid muscle',
    'long head of biceps brachii',
    'short head of biceps brachii',
    'lateral head of triceps brachii',
    'long head of triceps brachii',
    'superficial head of pronator teres',
    'deep head of pronator teres',
    'humeral head of flexor carpi ulnaris',
    'ulnar head of flexor carpi ulnaris',
    'flexor carpi radialis',
    'palmaris longus muscle',
    'brachioradialis muscle',
    'extensor carpi radialis longus',
    'extensor carpi radialis brevis',
    'extensor digitorum',
    'extensor digiti minimi',
    'humeral head of extensor carpi ulnaris',
    'ulnar head of extensor carpi ulnaris',
    'anconeus muscle',
    'abductor pollicis brevis',
    'abductor digiti minimi of hand',
    'superficial head of flexor pollicis brevis',
    'external anal sphincter',
    'gluteus maximus muscle',
    'tensor fasciae latae',
    'sartorius muscle',
    'rectus femoris muscle',
    'vastus lateralis muscle',
    'vastus medialis muscle',
    'pectineus muscle',
    'adductor longus',
    'gracilis muscle',
    'long head of biceps femoris',
    'semitendinosus muscle',
    'tibialis anterior muscle',
    'fibularis longus muscle',
    'lateral head of gastrocnemius',
    'medial head of gastrocnemius',
    'soleus muscle',
    'plantaris muscle',
    'calcaneal tendon',
    'abductor hallucis',
    'abductor digiti minimi of foot',
    'flexor digitorum brevis',
  ].map(normalizeKey),
);

const MIDDLE_MUSCLE_KEYS = new Set<string>(
  [
    'deep part of masseter',
    'bucinator',
    'anterior belly of digastric muscle',
    'posterior belly of digastric muscle',
    'intermediate tendon of digastric muscle',
    'mylohyoid muscle',
    'stylohyoid muscle',
    'omohyoid muscle',
    'sternohyoid muscle',
    'serratus posterior superior muscle',
    'serratus posterior inferior muscle',
    'pectoralis minor muscle',
    'serratus anterior muscle',
    'subclavius muscle',
    'external intercostal muscles',
    'internal abdominal oblique muscle',
    'supraspinatus muscle',
    'infraspinatus muscle',
    'teres minor muscle',
    'teres major muscle',
    'brachialis muscle',
    'coracobrachialis muscle',
    'medial head of triceps brachii',
    'humero-ulnar head of flexor digitorum superficialis',
    'radial head of flexor digitorum superficialis',
    'flexor digiti minimi of hand',
    'lumbrical muscles of hand',
    'gluteus medius muscle',
    'vastus intermedius muscle',
    'adductor brevis',
    'short head of biceps femoris',
    'semimembranosus muscle',
    'extensor digitorum longus',
    'tendon of extensor digitorum longus',
    'extensor hallucis longus',
    'fibularis tertius muscle',
    'fibularis brevis muscle',
    'extensor digitorum brevis',
    'extensor hallucis brevis',
    'quadratus plantae muscle',
    'lumbrical muscles of foot',
  ].map(normalizeKey),
);

export function classifyMeshSubLayer(
  parentLayerId: AnatomyLayerId,
  meshName: string,
): AnatomySubLayerId {
  const lower = meshName.toLowerCase();

  switch (parentLayerId) {
    case AnatomyLayerId.SKIN:
      return AnatomySubLayerId.SKIN;
    case AnatomyLayerId.SKELETON:
      return AnatomySubLayerId.SKELETON;
    case AnatomyLayerId.NERVES:
      return AnatomySubLayerId.NERVES;
    case AnatomyLayerId.BRAIN_SENSE:
      return AnatomySubLayerId.BRAIN_SENSE;
    case AnatomyLayerId.LIGAMENTS:
      if (lower.includes('fascia')) {
        return AnatomySubLayerId.FASCIA_INVESTING;
      }
      if (lower.includes('quadrangular membrane')) {
        return AnatomySubLayerId.JOINT_LIGAMENT;
      }
      if (FASCIA_SUBLAYER_KEYWORDS.some((kw) => lower.includes(kw))) {
        return AnatomySubLayerId.FASCIA_RETINACULUM;
      }
      return AnatomySubLayerId.JOINT_LIGAMENT;
    case AnatomyLayerId.MUSCLES: {
      if (BURSA_SHEATH_KEYWORDS.some((kw) => lower.includes(kw))) {
        return AnatomySubLayerId.BURSA_SHEATH;
      }
      if (
        lower.includes('iliotibial tract') ||
        lower.includes('plantar aponeurosis') ||
        lower.includes('inguinal ligament') ||
        lower.includes('retinaculum') ||
        lower.includes('superficial transverse metatarsal ligament')
      ) {
        return AnatomySubLayerId.FASCIA_RETINACULUM;
      }
      const key = normalizeKey(meshName);
      if (SUPERFICIAL_MUSCLE_KEYS.has(key)) {
        return AnatomySubLayerId.MUSCLE_SUPERFICIAL;
      }
      if (MIDDLE_MUSCLE_KEYS.has(key)) {
        return AnatomySubLayerId.MUSCLE_MIDDLE;
      }
      return AnatomySubLayerId.MUSCLE_DEEP;
    }
  }
}

const ORDINAL_MAP: Readonly<Record<string, string>> = {
  first: '第1',
  second: '第2',
  third: '第3',
  fourth: '第4',
  fifth: '第5',
  sixth: '第6',
  seventh: '第7',
  eighth: '第8',
  ninth: '第9',
  tenth: '第10',
  eleventh: '第11',
  twelfth: '第12',
};

const EXACT_ZH_MAP: Readonly<Record<string, string>> = {
  // === 骨骼系統 ===
  'frontal bone': '額骨',
  'parietal bone': '頂骨',
  'occipital bone': '枕骨',
  'temporal bone': '顳骨',
  'sphenoid bone': '蝶骨',
  'ethmoid bone': '篩骨',
  'nasal bone': '鼻骨',
  'lacrimal bone': '淚骨',
  'zygomatic bone': '顴骨',
  'maxilla': '上頷骨',
  'palatine bone': '腭骨',
  'inferior nasal concha bone': '下鼻甲骨',
  'vomer': '犁骨',
  'mandible': '下頷骨',
  'hyoid bone': '舌骨',
  'sinus of frontal bone': '額竇',
  'sinus of sphenoid bone': '蝶竇',
  'major alar cartilage': '鼻翼大軟骨',
  'lateral process of nasal septal cartilage': '鼻中隔軟骨外側突',
  'nasal septal cartilage': '鼻中隔軟骨',
  'thyroid cartilage': '甲狀軟骨',
  'cricoid cartilage': '環狀軟骨',
  'arytenoid cartilage': '杓狀軟骨',
  'corniculate cartilage': '小角軟骨',
  'atlas (c1)': '寰椎 (C1)',
  'axis (c2)': '樞椎 (C2)',
  'sacrum': '薦骨',
  'coccyx': '尾骨',
  'manubrium of sternum': '胸骨柄',
  'body of sternum': '胸骨體',
  'xiphoid process': '劍突',
  'clavicle': '鎖骨',
  'scapula': '肩胛骨',
  'humerus': '肱骨',
  'radius': '橈骨',
  'ulna': '尺骨',
  'scaphoid bone': '舟狀骨',
  'lunate bone': '月狀骨',
  'triquetrum bone': '三角骨',
  'pisiform bone': '豌豆骨',
  'trapezium bone': '大多角骨',
  'trapezoid bone': '小多角骨',
  'capitate bone': '頭狀骨',
  'hamate bone': '鉤狀骨',
  'hip bone': '髖骨',
  'femur': '股骨',
  'patella': '髕骨',
  'tibia': '脛骨',
  'fibula': '腓骨',
  'talus': '距骨',
  'calcaneus': '跟骨',
  'navicular bone': '足舟骨',
  'cuboid bone': '骰骨',
  'medial cuneiform bone': '內側楔狀骨',
  'intermediate cuneiform bone': '中間楔狀骨',
  'lateral cuneiform bone': '外側楔狀骨',
  'sesamoid bones of foot': '足種子骨',

  // === 肌肉系統 ===
  'frontalis muscle': '額肌',
  'occipitalis muscle': '枕肌',
  'epicranial aponeurosis': '帽狀腱膜',
  'temporoparietalis muscle': '顳頂肌',
  'nasalis muscle': '鼻肌',
  'orbital part of orbicularis oculi': '眼輪匝肌眶部',
  'palpebral part of orbicularis oculi': '眼輪匝肌瞼部',
  'orbicularis oris muscle': '口輪匝肌',
  'zygomaticus major muscle': '顴大肌',
  'zygomaticus minor muscle': '顴小肌',
  'corrugator supercilii': '皺眉肌',
  'depressor anguli oris': '降口角肌',
  'depressor labii inferioris': '降下唇肌',
  'levator anguli oris': '提口角肌',
  'levator labii superioris': '提上唇肌',
  'levator nasolabialis': '提上唇鼻翼肌',
  'procerus muscle': '降眉間肌',
  'risorius muscle': '笑肌',
  'depressor septi nasi': '降鼻中隔肌',
  'mentalis muscle': '頦肌',
  'bucinator': '頰肌',
  'superficial part of masseter': '咬肌淺部',
  'deep part of masseter': '咬肌深部',
  'medial pterygoid muscle': '翼內肌',
  'inferior head of lateral pterygoid muscle': '翼外肌下頭',
  'superior head of lateral pterygoid muscle': '翼外肌上頭',
  'temporalis muscle': '顳肌',
  'hyoglossus muscle': '舌骨舌肌',
  'genioglossus muscle': '頦舌肌',
  'sternocleidomastoid muscle': '胸鎖乳突肌',
  'anterior belly of digastric muscle': '二腹肌前腹',
  'posterior belly of digastric muscle': '二腹肌後腹',
  'intermediate tendon of digastric muscle': '二腹肌中間腱',
  'mylohyoid muscle': '下頷舌骨肌',
  'stylohyoid muscle': '莖突舌骨肌',
  'geniohyoid muscle': '頦舌骨肌',
  'omohyoid muscle': '肩胛舌骨肌',
  'sternohyoid muscle': '胸骨舌骨肌',
  'sternothyroid muscle': '胸骨甲狀肌',
  'thyrohyoid muscle': '甲狀舌骨肌',
  'platysma': '闊頸肌',
  'scalenus anterior muscle': '前斜角肌',
  'scalenus medius muscle': '中斜角肌',
  'scalenus posterior muscle': '後斜角肌',
  'longus capitis muscle': '頭長肌',
  'longus colli muscle': '頸長肌',
  'rectus anterior capitis muscle': '頭前直肌',
  'rectus lateralis capitis muscle': '頭外側直肌',
  'obliquus inferior capitis muscle': '頭下斜肌',
  'obliquus superior capitis muscle': '頭上斜肌',
  'rectus posterior major capitis muscle': '頭後大直肌',
  'rectus posterior minor capitis muscle': '頭後小直肌',
  'iliocostalis lumborum muscle': '腰髂肋肌',
  'iliocostalis thoracis muscle': '胸髂肋肌',
  'iliocostalis colli muscle': '頸髂肋肌',
  'longissimus thoracis muscle': '胸最長肌',
  'longissimus capitis muscle': '頭最長肌',
  'longissimus colli muscle': '頸最長肌',
  'spinalis capitis muscle': '頭棘肌',
  'spinalis colli muscle': '頸棘肌',
  'spinalis thoracis muscle': '胸棘肌',
  'splenius capitis muscle': '頭夾肌',
  'splenius colli muscle': '頸夾肌',
  'multifidus colli muscle': '頸多裂肌',
  'multifidus thoracis muscle': '胸多裂肌',
  'multifidus lumborum muscle': '腰多裂肌',
  'semispinalis thoracis muscle': '胸半棘肌',
  'semispinalis colli muscle': '頸半棘肌',
  'rotatores': '迴旋肌',
  'interspinales colli muscles': '頸棘間肌',
  'interspinales thoracis muscles': '胸棘間肌',
  'interspinales lumborum muscles': '腰棘間肌',
  'ascending part of trapezius muscle': '斜方肌下束',
  'descending part of trapezius muscle': '斜方肌上束',
  'transverse part of trapezius muscle': '斜方肌中束',
  'dorsal parts of lateral intertransversarii lumborum muscles': '腰外側橫突間肌背側部',
  'ventral parts of lateral intertransversarii lumborum muscles': '腰外側橫突間肌腹側部',
  'levator scapulae': '提肩胛肌',
  'rhomboid major muscle': '大菱形肌',
  'rhomboid minor muscle': '小菱形肌',
  'latissimus dorsi muscle': '闊背肌',
  'serratus posterior inferior muscle': '下後鋸肌',
  'serratus posterior superior muscle': '上後鋸肌',
  'clavicular head of pectoralis major muscle': '胸大肌鎖骨頭',
  'sternocostal head of pectoralis major muscle': '胸大肌胸肋頭',
  'abdominal part of pectoralis major muscle': '胸大肌腹部',
  'levatores longi costarum': '長提肋肌',
  'levatores breves costarum': '短提肋肌',
  'pectoralis minor muscle': '胸小肌',
  'external intercostal muscles': '肋間外肌',
  'internal intercostal muscles': '肋間內肌',
  'innermost intercostal muscles': '肋間最內肌',
  'serratus anterior muscle': '前鋸肌',
  'subclavius muscle': '鎖骨下肌',
  'transversus thoracis muscle': '胸橫肌',
  'diaphragm': '橫膈膜',
  'rectus abdominis muscle': '腹直肌',
  'external abdominal oblique muscle': '腹外斜肌',
  'internal abdominal oblique muscle': '腹內斜肌',
  'transversus abdominis muscle': '腹橫肌',
  'linea alba': '腹白線',
  'pyramidalis muscle': '錐狀肌',
  'quadratus lumborum muscle': '腰方肌',
  'coccygeus muscle': '尾骨肌',
  'iliococcygeus muscle': '髂尾肌',
  'pubo-analis muscle': '恥肛肌',
  'pubococcygeus muscle': '恥尾肌',
  'external anal sphincter': '肛門外括約肌',
  'tendinous arch of levator ani': '提肛肌腱弓',
  'acromial part of deltoid muscle': '三角肌中束（肩峰部）',
  'clavicular part of deltoid muscle': '三角肌前束（鎖骨部）',
  'scapular spinal part of deltoid muscle': '三角肌後束（肩胛岡部）',
  'subscapularis muscle': '肩胛下肌',
  'supraspinatus muscle': '棘上肌',
  'teres minor muscle': '小圓肌',
  'infraspinatus muscle': '棘下肌',
  'teres major muscle': '大圓肌',
  'long head of biceps brachii': '肱二頭肌長頭',
  'short head of biceps brachii': '肱二頭肌短頭',
  'brachialis muscle': '肱肌',
  'coracobrachialis muscle': '喙肱肌',
  'medial head of triceps brachii': '肱三頭肌內側頭',
  'lateral head of triceps brachii': '肱三頭肌外側頭',
  'long head of triceps brachii': '肱三頭肌長頭',
  'superficial head of pronator teres': '旋前圓肌淺頭',
  'deep head of pronator teres': '旋前圓肌深頭',
  'humeral head of flexor carpi ulnaris': '尺側屈腕肌肱骨頭',
  'ulnar head of flexor carpi ulnaris': '尺側屈腕肌尺骨頭',
  'humero-ulnar head of flexor digitorum superficialis': '屈指淺肌肱尺頭',
  'radial head of flexor digitorum superficialis': '屈指淺肌橈骨頭',
  'flexor carpi radialis': '橈側屈腕肌',
  'palmaris longus muscle': '掌長肌',
  'flexor digitorum profundus': '屈指深肌',
  'flexor pollicis longus': '屈拇長肌',
  'pronator quadratus': '旋前方肌',
  'extensor digitorum': '伸指肌',
  'ulnar head of extensor carpi ulnaris': '尺側伸腕肌尺骨頭',
  'humeral head of extensor carpi ulnaris': '尺側伸腕肌肱骨頭',
  'brachioradialis muscle': '肱橈肌',
  'extensor carpi radialis longus': '橈側伸腕長肌',
  'extensor carpi radialis brevis': '橈側伸腕短肌',
  'anconeus muscle': '肘肌',
  'extensor digiti minimi': '伸小指肌',
  'supinator': '旋後肌',
  'abductor pollicis longus': '外展拇長肌',
  'extensor indicis': '伸食指肌',
  'extensor pollicis brevis': '伸拇短肌',
  'extensor pollicis longus': '伸拇長肌',
  'superficial head of flexor pollicis brevis': '屈拇短肌淺頭',
  'deep head of flexor pollicis brevis': '屈拇短肌深頭',
  'oblique head of adductor pollicis': '內收拇肌斜頭',
  'transverse head of adductor pollicis': '內收拇肌橫頭',
  'abductor pollicis brevis': '外展拇短肌',
  'opponens pollicis muscle': '對掌拇肌',
  'abductor digiti minimi of hand': '手小指外展肌',
  'flexor digiti minimi of hand': '手小指短屈肌',
  'opponens digiti minimi muscle of hand': '手小指對掌肌',
  'lumbrical muscles of hand': '手蚓狀肌',
  'dorsal interossei muscles of hand': '手背側骨間肌',
  'palmar interossei muscles': '手掌側骨間肌',
  'iliacus muscle': '髂肌',
  'psoas major': '腰大肌',
  'gluteus medius muscle': '臀中肌',
  'gluteus maximus muscle': '臀大肌',
  'gluteus minimus muscle': '臀小肌',
  'tensor fasciae latae': '闊筋膜張肌',
  'piriformis muscle': '梨狀肌',
  'quadratus femoris muscle': '股方肌',
  'inferior gemellus muscle': '下孖肌',
  'superior gemellus muscle': '上孖肌',
  'obturator internus': '閉孔內肌',
  'obturator externus': '閉孔外肌',
  'rectus femoris muscle': '股直肌',
  'vastus lateralis muscle': '股外側肌',
  'vastus medialis muscle': '股內側肌',
  'vastus intermedius muscle': '股中間肌',
  'sartorius muscle': '縫匠肌',
  'adductor magnus': '內收大肌',
  'adductor longus': '內收長肌',
  'adductor brevis': '內收短肌',
  'adductor minimus': '內收小肌',
  'pectineus muscle': '恥骨肌',
  'gracilis muscle': '股薄肌',
  'long head of biceps femoris': '股二頭肌長頭',
  'short head of biceps femoris': '股二頭肌短頭',
  'semimembranosus muscle': '半膜肌',
  'semitendinosus muscle': '半腱肌',
  'extensor digitorum longus': '伸趾長肌',
  'tendon of extensor digitorum longus': '伸趾長肌腱',
  'tibialis anterior muscle': '脛前肌',
  'fibularis tertius muscle': '第三腓骨肌',
  'extensor hallucis longus': '伸拇趾長肌',
  'fibularis longus muscle': '腓骨長肌',
  'fibularis brevis muscle': '腓骨短肌',
  'lateral head of gastrocnemius': '腓腸肌外側頭',
  'medial head of gastrocnemius': '腓腸肌內側頭',
  'calcaneal tendon': '阿基里斯腱（跟腱）',
  'soleus muscle': '比目魚肌',
  'plantaris muscle': '蹠肌',
  'flexor digitorum longus': '屈趾長肌',
  'popliteus muscle': '膕肌',
  'tibialis posterior muscle': '脛後肌',
  'flexor hallucis longus': '屈拇趾長肌',
  'medial head of flexor hallucis brevis': '屈拇趾短肌內側頭',
  'lateral head of flexor hallucis brevis': '屈拇趾短肌外側頭',
  'oblique head of adductor hallucis': '內收拇趾肌斜頭',
  'transverse head of adductor hallucis': '內收拇趾肌橫頭',
  'abductor digiti minimi of foot': '小趾外展肌',
  'abductor hallucis': '拇趾外展肌',
  'extensor digitorum brevis': '伸趾短肌',
  'extensor hallucis brevis': '伸拇趾短肌',
  'dorsal interossei muscles of foot': '足背側骨間肌',
  'plantar interossei muscles': '足底側骨間肌',
  'flexor digitorum brevis': '屈趾短肌',
  'flexor digiti minimi of foot': '小趾短屈肌',
  'lumbrical muscles of foot': '足蚓狀肌',
  'opponens digiti minimi muscle of foot': '小趾對蹠肌',
  'quadratus plantae muscle': '足底方肌',

  // === 韌帶、關節囊、半月板與筋膜 ===
  'iliotibial tract': '髂脛束',
  'plantar aponeurosis': '足底筋膜（足底腱膜）',
  'inguinal ligament': '鼠蹊韌帶',
  'lateral patellar retinaculum': '髕骨外側支持帶',
  'medial patellar retinaculum': '髕骨內側支持帶',
  'superior extensor retinaculum of ankle': '踝上伸肌支持帶',
  'inferior extensor retinaculum of ankle': '踝下伸肌支持帶',
  'superior fibular retinaculum': '腓骨肌上支持帶',
  'inferior fibular retinaculum': '腓骨肌下支持帶',
  'flexor retinaculum of ankle': '踝屈肌支持帶',
  'extensor retinaculum of wrist': '腕伸肌支持帶',
  'flexor retinaculum of wrist': '腕屈肌支持帶（腕橫韌帶）',
  'superficial transverse metacarpal ligament': '掌淺橫韌帶',
  'superficial transverse metatarsal ligament': '蹠淺橫韌帶',
  'posterior layer of thoracolumbar fascia': '胸腰筋膜後層',
  'middle layer of thoracolumbar fascia': '胸腰筋膜中層',
  'anterior layer of thoracolumbar fascia': '胸腰筋膜前層',
  'superficial layer of temporal fascia': '顳筋膜淺層',
  'masseteric fascia': '咬肌筋膜',
  'superficial investing cervical fascia': '頸淺包被筋膜',
  'pectoral fascia': '胸肌筋膜',
  'clavipectoral fascia': '鎖胸筋膜',
  'investing abdominal fascia': '腹壁包被筋膜',
  'transversalis fascia': '腹橫筋膜',
  'diaphragmatic fascia': '膈筋膜',
  'iliopsoas fascia': '髂腰筋膜',
  'piriformis fascia': '梨狀肌筋膜',
  'deltoid fascia': '三角肌筋膜',
  'brachial fascia': '臂筋膜',
  'antebrachial fascia': '前臂筋膜',
  'medial intermuscular septum of arm': '臂內側肌間隔',
  'lateral intermuscular septum of arm': '臂外側肌間隔',
  'dorsal fascia of hand': '手背筋膜',
  'palmar aponeurosis': '掌腱膜',
  'fascia lata': '闊筋膜',
  'medial femoral intermuscular septum': '股內側肌間隔',
  'lateral femoral intermuscular septum': '股外側肌間隔',
  'popliteal fascia': '膕筋膜',
  'crural fascia': '小腿筋膜',
  'anterior intermuscular septum of leg': '小腿前肌間隔',
  'posterior intermuscular septum of leg': '小腿後肌間隔',
  'transverse intermuscular septum of leg': '小腿橫肌間隔',
  'iliopectineal arch': '髂恥弓',
  'supraspinous ligament': '棘上韌帶',
  'interspinous ligaments': '棘間韌帶',
  'anterior longitudinal ligament': '前縱韌帶',
  'posterior longitudinal ligament': '後縱韌帶',
  'nuchal ligament': '項韌帶',
  'intertransverse ligaments': '橫突間韌帶',
  'ligamenta flava': '黃韌帶',
  'sacrococcygeal symphysis': '薦尾聯合',
  'coraco-acromial ligament': '喙肩韌帶',
  'superior transverse scapular ligament': '肩胛上橫韌帶',
  'inferior transverse scapular ligament': '肩胛下橫韌帶',
  'trapezoid ligament': '斜方韌帶',
  'conoid ligament': '錐狀韌帶',
  'acromioclavicular ligament': '肩鎖韌帶',
  'anterior sternoclavicular ligament': '胸鎖前韌帶',
  'posterior sternoclavicular ligament': '胸鎖後韌帶',
  'costoclavicular ligament': '肋鎖韌帶',
  'interclavicular ligament': '鎖骨間韌帶',
  'superior glenohumeral ligament': '盂肱上韌帶',
  'middle glenohumeral ligament': '盂肱中韌帶',
  'inferior glenohumeral ligament': '盂肱下韌帶',
  'glenoid labrum': '肩盂唇',
  'coracohumeral ligament': '喙肱韌帶',
  'transverse humeral ligament': '肱骨橫韌帶',
  'radial collateral ligament': '肘橈側副韌帶',
  'ulnar collateral ligament': '肘尺側副韌帶',
  'annular ligament of radius': '橈骨環狀韌帶',
  'quadrate ligament': '方韌帶',
  'oblique cord': '斜索',
  'interosseous membrane of forearm': '前臂骨間膜',
  'interosseous membrane of leg': '小腿骨間膜',
  'obturator membrane': '閉孔膜',
  'sacrotuberous ligament': '薦結節韌帶',
  'sacrospinous ligament': '薦棘韌帶',
  'iliolumbar ligament': '髂腰韌帶',
  'pubic symphysis': '恥骨聯合',
  'interpubic disc': '恥骨間盤',
  'superior pubic ligament': '恥骨上韌帶',
  'inferior pubic ligament': '恥骨下韌帶',
  'anterior sacro-iliac ligament': '薦髂前韌帶',
  'posterior sacro-iliac ligament': '薦髂後韌帶',
  'interosseous sacro-iliac ligament': '薦髂骨間韌帶',
  'transverse part of iliofemoral ligament': '髂股韌帶橫部',
  'descending part of iliofemoral ligament': '髂股韌帶降部',
  'pubofemoral ligament': '恥股韌帶',
  'ischiofemoral ligament': '坐股韌帶',
  'acetabular labrum': '髖臼唇',
  'transverse acetabular ligament': '髖臼橫韌帶',
  'ligament of head of femur': '股骨頭韌帶',
  'zona orbicularis': '輪匝帶',
  'anterior cruciate ligament': '前十字韌帶 (ACL)',
  'posterior cruciate ligament': '後十字韌帶 (PCL)',
  'superficial part of tibial collateral ligament': '內側副韌帶淺層 (MCL)',
  'deep part of tibial collateral ligament': '內側副韌帶深層 (MCL)',
  'fibular collateral ligament': '外側副韌帶 (LCL)',
  'medial meniscus': '內側半月板',
  'lateral meniscus': '外側半月板',
  'transverse ligament of knee': '膝橫韌帶',
  'oblique popliteal ligament': '膕斜韌帶',
  'arcuate popliteal ligament': '膕弓狀韌帶',
  'popliteofibular ligament': '膕腓韌帶',
  'infrapatellar fat pad': '髕下脂肪墊',
  'anterior tibiofibular ligament': '脛腓前韌帶',
  'posterior tibiofibular ligament': '脛腓後韌帶',
  'transverse tibiofibular ligament': '脛腓橫韌帶',
  'anterior talofibular ligament': '前距腓韌帶 (ATFL)',
  'posterior talofibular ligament': '後距腓韌帶 (PTFL)',
  'calcaneofibular ligament': '跟腓韌帶 (CFL)',
  'posterior tibiotalar ligament': '脛距後韌帶（三角韌帶）',
  'tibiocalcaneal ligament': '脛跟韌帶（三角韌帶）',
  'tibionavicular ligament': '脛舟韌帶（三角韌帶）',
  'long plantar ligament': '足底長韌帶',
  'plantar calcaneonavicular ligament': '足底跟舟韌帶（彈簧韌帶）',
  'lateral temporomandibular ligament': '顳顎外側韌帶',
  'articular disc of temporomandibular joint': '顳顎關節盤',

  // === 神經系統（腦神經與主要周邊神經） ===
  'olfactory nerve (i)': '嗅神經 (CN I)',
  'optic nerve (ii)': '視神經 (CN II)',
  'oculomotor nerve (iii)': '動眼神經 (CN III)',
  'trochlear nerve (iv)': '滑車神經 (CN IV)',
  'trigeminal nerve (v)': '三叉神經 (CN V)',
  'ophthalmic nerve': '眼神經 (V1)',
  'maxillary nerve': '上頷神經 (V2)',
  'abducens nerve (vi)': '外展神經 (CN VI)',
  'facial nerve (vii)': '顏面神經 (CN VII)',
  'vestibulocochlear nerve (viii)': '前庭耳蝸神經 (CN VIII)',
  'glossopharyngeal nerve (ix)': '舌咽神經 (CN IX)',
  'vagus nerve (x)': '迷走神經 (CN X)',
  'accessory nerve (xi)': '副神經 (CN XI)',
  'hypoglossal nerve (xii)': '舌下神經 (CN XII)',
  'spinal dura': '脊髓硬膜',
  'cauda equina': '馬尾神經',
  'spinal ganglion': '脊神經節',
  'posterior root of spinal nerve': '脊神經後根',
  'anterior root of spinal nerve': '脊神經前根',
  'roots of brachial plexus': '臂神經叢神經根',
  'superior trunk of brachial plexus': '臂神經叢上幹',
  'middle trunk of brachial plexus': '臂神經叢中幹',
  'inferior trunk of brachial plexus': '臂神經叢下幹',
  'posterior cord of brachial plexus': '臂神經叢後索',
  'dorsal scapular nerve': '肩胛背神經',
  'long thoracic nerve': '胸長神經',
  'suprascapular nerve': '肩胛上神經',
  'subclavian nerve': '鎖骨下神經',
  'lateral pectoral nerve': '胸外側神經',
  'medial pectoral nerve': '胸內側神經',
  'superior subscapular nerve': '肩胛下上神經',
  'inferior subscapular nerve': '肩胛下下神經',
  'thoracodorsal nerve': '胸背神經',
  'axillary nerve': '腋神經',
  'musculocutaneous nerve': '肌皮神經',
  'lateral antebrachial cutaneous nerve': '前臂外側皮神經',
  'medial antebrachial cutaneous nerve': '前臂內側皮神經',
  'medial brachial cutaneous nerve': '臂內側皮神經',
  'radial nerve': '橈神經',
  'deep branch of radial nerve': '橈神經深支',
  'superficial branch of radial nerve': '橈神經淺支',
  'posterior interosseous nerve of forearm': '前臂後骨間神經 (PIN)',
  'ulnar nerve': '尺神經',
  'deep branch of ulnar nerve': '尺神經深支',
  'superficial branch of ulnar nerve': '尺神經淺支',
  'median nerve': '正中神經',
  'anterior interosseous nerve of forearm': '前臂前骨間神經 (AIN)',
  'intercostal nerves': '肋間神經',
  'iliohypogastric nerve': '髂腹下神經',
  'ilio-inguinal nerve': '髂鼠蹊神經',
  'genitofemoral nerve': '生殖股神經',
  'lateral femoral cutaneous nerve': '股外側皮神經',
  'femoral nerve': '股神經',
  'saphenous nerve': '隱神經',
  'obturator nerve': '閉孔神經',
  'superior gluteal nerve': '臀上神經',
  'nerve to piriformis muscle': '梨狀肌神經',
  'nerve to quadratus femoris muscle': '股方肌神經',
  'posterior femoral cutaneous nerve': '股後皮神經',
  'pudendal nerve': '陰部神經',
  'sciatic nerve': '坐骨神經',
  'tibial nerve': '脛神經',
  'common fibular nerve': '總腓神經',
  'superficial fibular nerve': '淺腓神經',
  'deep fibular nerve': '深腓神經',
  'sural nerve': '腓腸神經',
  'medial plantar nerve': '足底內側神經',
  'lateral plantar nerve': '足底外側神經',
  'sympathetic trunk': '交感神經幹',
  'sympathetic nerves': '交感神經',

  // === 體表分區（外觀表皮） ===
  'frontal region': '額區',
  'parietal region': '頂區',
  'occipital region': '枕區',
  'temporal region': '顳區',
  'mastoid region': '乳突區',
  'orbital region': '眶區',
  'nasal region': '鼻區',
  'oral region': '口區',
  'buccal region': '頰區',
  'zygomatic region': '顴區',
  'mental region': '頦區',
  'sternocleidomastoid region': '胸鎖乳突區',
  'lateral region of neck': '頸外側區',
  'posterior region of neck': '頸後區（項部）',
  'greater supraclavicular fossa': '鎖骨上大窩',
  'infraclavicular fossa': '鎖骨下窩',
  'presternal region': '胸骨前區',
  'pectoral region': '胸區',
  'lateral region of thorax': '胸外側區',
  'epigastric region': '上腹區',
  'umbilical region': '臍區',
  'hypochondriac region': '季肋區',
  'hypogastric region': '下腹區',
  'inguinal region': '鼠蹊區',
  'lateral region of abdomen': '腹外側區',
  'lumbar region': '腰區',
  'sacral region': '薦區',
  'scapular region': '肩胛區',
  'interscapular region': '肩胛間區',
  'infrascapular region': '肩胛下區',
  'vertebral region': '脊柱區',
  'deltoid region': '三角肌區',
  'anterior region of arm': '上臂前區',
  'posterior region of arm': '上臂後區',
  'anterior region of elbow': '肘前區',
  'posterior region of elbow': '肘後區',
  'cubital fossa': '肘窩',
  'anterior region of forearm': '前臂前區',
  'posterior region of forearm': '前臂後區',
  'anterior region of wrist': '腕前區',
  'posterior region of wrist': '腕後區',
  'palm': '手掌',
  'dorsum of hand': '手背',
  'gluteal region': '臀區',
  'gluteal fold': '臀溝',
  'hip region': '髖區',
  'anterior region of thigh': '大腿前區',
  'posterior region of thigh': '大腿後區',
  'femoral triangle': '股三角',
  'anterior region of knee': '膝前區',
  'posterior region of knee': '膝後區',
  'popliteal fossa': '膕窩',
  'anterior region of leg': '小腿前區',
  'posterior region of leg': '小腿後區',
  'anterior region of ankle': '踝前區',
  'lateral malleolus': '外踝區',
  'medial malleolus': '內踝區',
  'heel region': '足跟區',
  'dorsum of foot': '足背',
  'sole': '足底',
};

function translateByPattern(normalizedBase: string): string | null {
  // 脊椎 C3-C7 / T1-T12 / L1-L5
  const vertMatch = /^vertebra ([ctl])(\d+)$/.exec(normalizedBase);
  if (vertMatch !== null) {
    const region = vertMatch[1] === 'c' ? '頸椎' : vertMatch[1] === 't' ? '胸椎' : '腰椎';
    const num = vertMatch[2];
    return `第${num}${region} (${vertMatch[1].toUpperCase()}${num})`;
  }

  // 椎間盤與髓核
  const discMatch = /^intervertebral disc ([ctl]\d+-[ctls]\d+)$/.exec(normalizedBase);
  if (discMatch !== null) {
    return `${discMatch[1].toUpperCase()} 椎間盤`;
  }
  const nucleusMatch = /^nucleus pulposus ([ctl]\d+-[ctls]\d+)$/.exec(normalizedBase);
  if (nucleusMatch !== null) {
    return `${nucleusMatch[1].toUpperCase()} 髓核`;
  }

  // 肋骨與肋軟骨
  const ribMatch = /^([a-z]+) rib$/.exec(normalizedBase);
  if (ribMatch !== null && ORDINAL_MAP[ribMatch[1]] !== undefined) {
    return `${ORDINAL_MAP[ribMatch[1]]}肋骨`;
  }
  const costalMatch = /^costal cartilage of ([a-z]+) rib$/.exec(normalizedBase);
  if (costalMatch !== null && ORDINAL_MAP[costalMatch[1]] !== undefined) {
    return `${ORDINAL_MAP[costalMatch[1]]}肋軟骨`;
  }

  // 掌骨與蹠骨
  const metaMatch = /^([a-z]+) (metacarpal|metatarsal) bone$/.exec(normalizedBase);
  if (metaMatch !== null && ORDINAL_MAP[metaMatch[1]] !== undefined) {
    const bone = metaMatch[2] === 'metacarpal' ? '掌骨' : '蹠骨';
    return `${ORDINAL_MAP[metaMatch[1]]}${bone}`;
  }

  // 手指與腳趾指節骨
  const phalanxMatch = /^(proximal|middle|distal) phalanx of ([a-z]+) finger of (hand|foot)$/.exec(
    normalizedBase,
  );
  if (phalanxMatch !== null && ORDINAL_MAP[phalanxMatch[2]] !== undefined) {
    const seg =
      phalanxMatch[1] === 'proximal' ? '近節' : phalanxMatch[1] === 'middle' ? '中節' : '遠節';
    const limb = phalanxMatch[3] === 'hand' ? '手' : '足';
    const digit = phalanxMatch[3] === 'hand' ? '指骨' : '趾骨';
    return `${limb}${ORDINAL_MAP[phalanxMatch[2]]}${seg}${digit}`;
  }

  // 關節囊
  const capsuleMatch = /^articular capsule(?:s)? of (.+)$/.exec(normalizedBase);
  if (capsuleMatch !== null) {
    const jointMap: Readonly<Record<string, string>> = {
      'glenohumeral joint': '盂肱關節囊',
      'acromioclavicular joint': '肩鎖關節囊',
      'sternoclavicular joint': '胸鎖關節囊',
      'elbow joint': '肘關節囊',
      'radiocarpal joint': '橈腕關節囊',
      'hip joint': '髖關節囊',
      'knee joint': '膝關節囊',
      'superior tibiofibular joint': '上脛腓關節囊',
      'temporomandibular joint': '顳顎關節囊',
      'metacarpophalangeal joints': '掌指關節囊',
      'metatarsophalangeal joints': '蹠趾關節囊',
      'proximal interphalangeal joints': '近端指間關節囊',
      'distal interphalangeal joints': '遠端指間關節囊',
      'proximal interphalangeal joints of foot': '近端趾間關節囊',
      'distal interphalangeal joints of foot': '遠端趾間關節囊',
      'interphalangeal joint of great toe': '大腳趾趾間關節囊',
    };
    if (jointMap[capsuleMatch[1]] !== undefined) {
      return jointMap[capsuleMatch[1]];
    }
  }

  // 常見滑囊與腱鞘
  if (normalizedBase.includes('bursa')) {
    const bursaMap: Readonly<Record<string, string>> = {
      'subacromial bursa': '肩峰下滑囊',
      'subdeltoid bursa': '三角肌下滑囊',
      'subcutaneous acromial bursa': '肩峰皮下滑囊',
      'subcutaneous prepatellar bursa': '髕前皮下滑囊',
      'subtendinous prepatellar bursa': '髕前腱下滑囊',
      'deep infrapatellar bursa': '髕下深滑囊',
      'subcutaneous infrapatellar bursa': '髕下皮下滑囊',
      'suprapatellar bursa': '髕上滑囊',
      'anserine bursa': '鵝足滑囊',
      'trochanteric bursa of gluteus maximus muscle': '臀大肌大轉子滑囊',
      'trochanteric bursa of gluteus medius muscle': '臀中肌大轉子滑囊',
      'subcutaneous calcaneal bursa': '跟骨皮下滑囊',
      'subtendinous calcaneal bursa': '跟腱下滑囊',
      'iliopectineal bursa': '髂恥滑囊',
    };
    if (bursaMap[normalizedBase] !== undefined) {
      return bursaMap[normalizedBase];
    }
    const ofMatch = /^(?:subtendinous |subcutaneous |deep |superior |inferior )?bursa of (.+)$/.exec(
      normalizedBase,
    );
    if (ofMatch !== null && EXACT_ZH_MAP[ofMatch[1]] !== undefined) {
      return `${EXACT_ZH_MAP[ofMatch[1]]}滑囊`;
    }
  }

  const sheathMatch = /^tendon sheath of (.+)$/.exec(normalizedBase);
  if (sheathMatch !== null && EXACT_ZH_MAP[sheathMatch[1]] !== undefined) {
    return `${EXACT_ZH_MAP[sheathMatch[1]]}腱鞘`;
  }

  // 牙齒
  const toothMatch = /^(upper|lower) (.+?)(?: tooth)?$/.exec(normalizedBase);
  if (toothMatch !== null) {
    const jaw = toothMatch[1] === 'upper' ? '上排' : '下排';
    const toothTypes: Readonly<Record<string, string>> = {
      'medial incisor': '正中門齒',
      'lateral incisor': '側門齒',
      canine: '犬齒',
      'first premolar': '第一小臼齒',
      'second premolar': '第二小臼齒',
      'first molar': '第一大臼齒',
      'second molar': '第二大臼齒',
    };
    if (toothTypes[toothMatch[2]] !== undefined) {
      return `${jaw}${toothTypes[toothMatch[2]]}`;
    }
  }

  return null;
}

export function translateAnatomyName(meshName: string): AnatomyNameInfo {
  const { baseEn, side } = splitSideSuffix(meshName);
  const normalizedBase = normalizeKey(meshName);
  const sidePrefix = side === 'r' ? '右' : side === 'l' ? '左' : '';

  const exactZh = EXACT_ZH_MAP[normalizedBase];
  if (exactZh !== undefined) {
    return {
      zhName: `${sidePrefix}${exactZh}`,
      baseEn,
      side,
      isTranslated: true,
    };
  }

  const patternZh = translateByPattern(normalizedBase);
  if (patternZh !== null) {
    return {
      zhName: `${sidePrefix}${patternZh}`,
      baseEn,
      side,
      isTranslated: true,
    };
  }

  return {
    zhName: meshName,
    baseEn,
    side,
    isTranslated: false,
  };
}