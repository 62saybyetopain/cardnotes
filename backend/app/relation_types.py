# 卡片連結 relation_type 的唯一定義處。
# @depends-on 知識庫的 RELATION_TAXONOMY（前 14 項與其逐字同文；改動時兩邊一起改）
# @depends-on .schemas (RelationType 列舉的值必須等於 RELATION_TYPE_KEYS)
# @depends-on schema.sql／db.py (links 的 CHECK 清單與對稱類型的 CHECK)
# @depends-on 前端 types.ts (RelationType 聯集、RELATION_LABELS、RELATION_COLORS)
# 以上四處的一致性由 test_relation_contract.py 檢查。

RELATION_TAXONOMY: dict[str, dict] = {
    "依賴": {"is_tension": False, "category": "dependency"},
    "延伸": {"is_tension": False, "category": "hierarchy"},
    "包含": {"is_tension": False, "category": "hierarchy"},
    "類比": {"is_tension": False, "category": "similarity"},
    "互補": {"is_tension": False, "category": "complementary"},
    "應用於": {"is_tension": False, "category": "application"},
    "導致": {"is_tension": False, "category": "causality"},
    "改善": {"is_tension": False, "category": "enhancement"},  # 新增：正向介入與優化
    "張力": {"is_tension": True, "category": "tension"},       # 權衡 (Trade-off)、拮抗或競爭關係
    "取代": {"is_tension": True, "category": "tension"},
    "限制": {"is_tension": True, "category": "tension"},        # 語意收斂為「病理性」限制，與下方「保護性限制」為手足詞條
    "鄰接": {"is_tension": False, "category": "spatial"},       # 新增：空間鄰接，刻意獨立 category，不落入「包含」的階層遞移規則群組
    "指標於": {"is_tension": False, "category": "evidential"},  # 新增：evidential category 是 1.3 Rule B 阻斷條件的查詢依據，防止診斷證據被複合偽裝成因果鏈
    "保護性限制": {"is_tension": False, "category": "compensatory"},  # 新增：is_tension=False 是本次假設值，未經你確認——若下游任何邏輯用 is_tension 篩「所有負向抑制」而非僅「衝突/病理性抑制」，此值需要你重新指定
}

# 只存在於 cardnote 的擴充類型（知識庫沒有）。
# 支持／反駁：論證立場，獨立成一組（category=stance），不與上面的結構關係混用。
# 實例：保留舊的 instance_of，category 刻意獨立，不落入 hierarchy 的遞移規則群組；是否併入「包含」尚未決定。
CARDNOTE_EXTENSIONS: dict[str, dict] = {
    "支持": {"is_tension": False, "category": "stance"},
    "反駁": {"is_tension": False, "category": "stance"},
    "實例": {"is_tension": False, "category": "instantiation"},
}

CARD_RELATION_TYPES: dict[str, dict] = {**RELATION_TAXONOMY, **CARDNOTE_EXTENSIONS}
RELATION_TYPE_KEYS: tuple[str, ...] = tuple(CARD_RELATION_TYPES)

# 無方向的類型：(A, B) 與 (B, A) 是同一條連結。資料庫以 source_id < target_id 為唯一寫法。
SYMMETRIC_TYPES: frozenset[str] = frozenset({"類比", "互補", "鄰接", "張力"})

# 舊值 → 新值。舊版前端快取、舊版 iPad 匯出封包仍會送舊值，入口一律先轉換。
LEGACY_RELATION_MAP: dict[str, str] = {
    "support": "支持",
    "refute": "反駁",
    "influence": "導致",
    "instance_of": "實例",
    "applied_to": "應用於",
    "extend": "延伸",
}
# 「可能影響」轉成「導致」會把語氣變強，所以舊的 influence 一律降為待驗證假說。
LEGACY_FORCE_HYPOTHESIS: frozenset[str] = frozenset({"influence"})


def canonical_endpoints(relation_type: str, source_id: str, target_id: str) -> tuple[str, str]:
    """對稱類型固定成 source_id < target_id；有方向的類型原樣返回。"""
    if relation_type in SYMMETRIC_TYPES and source_id > target_id:
        return target_id, source_id
    return source_id, target_id
