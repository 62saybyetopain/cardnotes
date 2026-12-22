"""
@depends-on C:\\Users\\User\\Desktop\\代碼作品庫\\白板筆記\\cardboard\\解剖\\Z-Anatomy\\Startup.blend（唯讀輸入，絕不寫回）
@depends-on frontend/src/features/anatomy/anatomyTypes.ts（五系統檔名與層級契約）
@depends-on frontend/src/features/anatomy/AnatomyViewport.tsx（Y-up 公尺單位、共用世界原點、原始 Mesh 名稱契約）
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector


class AnatomyLayerId(str, Enum):
    SKIN = "skin"
    SKELETON = "skeleton"
    MUSCLES = "muscles"
    LIGAMENTS = "ligaments"
    NERVES = "nerves"
    BRAIN_SENSE = "brain_sense"


@dataclass(frozen=True)
class LayerExportSpec:
    layer_id: AnatomyLayerId
    filename: str
    decimate_ratio: float
    min_polys_for_decimate: int


LAYER_SPECS: tuple[LayerExportSpec, ...] = (
    LayerExportSpec(AnatomyLayerId.SKIN, "skin.glb", decimate_ratio=1.0, min_polys_for_decimate=400),
    LayerExportSpec(AnatomyLayerId.SKELETON, "skeleton.glb", decimate_ratio=0.35, min_polys_for_decimate=400),
    LayerExportSpec(AnatomyLayerId.MUSCLES, "muscles.glb", decimate_ratio=0.25, min_polys_for_decimate=400),
    LayerExportSpec(AnatomyLayerId.LIGAMENTS, "ligaments.glb", decimate_ratio=0.50, min_polys_for_decimate=400),
    LayerExportSpec(AnatomyLayerId.NERVES, "nerves.glb", decimate_ratio=0.30, min_polys_for_decimate=250),
    LayerExportSpec(AnatomyLayerId.BRAIN_SENSE, "brain_sense.glb", decimate_ratio=0.10, min_polys_for_decimate=150),
)

SPINAL_GRAY_EXACT_NAMES: set[str] = {
    "nucleus proprius",
    "intermediomedial nucleus",
    "intermediolateral nucleus",
}

PERIPHERAL_OR_SPINAL_KEYWORDS: tuple[str, ...] = (
    "nerve",
    "chorda tympani",
    "brachial plexus",
    "sympathetic trunk",
    "spinal ganglion",
    "cauda equina",
    "spinal dura",
    "spinal cord",
    "corticospinal",
    "spinothalamic",
    "spinocerebellar",
    "vestibulospinal",
    "reticulospinal",
    "rubrospinal",
    "tectospinal",
    "spinotectal",
    "fasciculus",
    "posterolateral tract",
    "spinal reticular process",
    "lateral intermediate substance",
)


def is_peripheral_or_spinal_nerve(name: str) -> bool:
    lower = name.strip().lower()
    if lower.endswith((".r", ".l")):
        lower = lower[:-2].strip()
    if lower in SPINAL_GRAY_EXACT_NAMES or lower == "central canal":
        return True
    if "nucleus" in lower or "nuclei" in lower:
        return False
    return any(kw in lower for kw in PERIPHERAL_OR_SPINAL_KEYWORDS)

TOP_LEVEL_COLLECTIONS: dict[str, str] = {
    "skeleton": "1: Skeletal system",
    "joints": "3: Joints",
    "muscles": "4: Muscular system",
    "nerves": "7: Nervous system & Sense organs",
    "skin": "9: Regions of human body",
    "bonus": "Bonus collection",
}

HELPER_SUFFIXES: tuple[str, ...] = (".g", ".j", ".i", ".t")
SUPPORTED_OBJECT_TYPES: set[str] = {"MESH", "CURVE"}
FASCIA_LIGAMENT_RECLASSIFY_KEYWORDS: tuple[str, ...] = (
    "iliotibial tract",
    "plantar aponeurosis",
    "inguinal ligament",
    "retinaculum",
    "superficial transverse metatarsal ligament",
)
FASCIA_SHEET_NAME_RE = re.compile(r"aponeurosis|fascia|retinaculum|septum|membrane|iliotibial|inguinal", re.I)
FASCIA_NO_DECIMATE_MAX_POLYS = 7000
FASCIA_LARGE_DECIMATE_RATIO = 0.30


def resolve_decimate_ratio(spec: LayerExportSpec, obj_name: str, raw_polys: int) -> tuple[float, str | None]:
    if spec.layer_id == AnatomyLayerId.LIGAMENTS and FASCIA_SHEET_NAME_RE.search(obj_name):
        return (1.0, "kept") if raw_polys <= FASCIA_NO_DECIMATE_MAX_POLYS else (FASCIA_LARGE_DECIMATE_RATIO, "reduced")
    return spec.decimate_ratio, None


def parse_cli_paths() -> tuple[Path, Path]:
    if "--" not in sys.argv:
        raise RuntimeError("命令列缺少 -- 參數，格式：-- <output_glb_dir> <manifest_json_path>")
    extra = sys.argv[sys.argv.index("--") + 1 :]
    if len(extra) < 2:
        raise RuntimeError("參數不足，請提供 <output_glb_dir> 與 <manifest_json_path>")
    return Path(extra[0]).resolve(), Path(extra[1]).resolve()


def get_required_collection(parent: bpy.types.Collection, name: str) -> bpy.types.Collection:
    for child in parent.children:
        if child.name == name:
            return child
    available = [c.name for c in parent.children]
    raise RuntimeError(f"在集合 '{parent.name}' 中找不到 '{name}'。現有子集合：{available}")


def unhide_layer_collection_tree(layer_col: bpy.types.LayerCollection) -> None:
    layer_col.exclude = False
    layer_col.hide_viewport = False
    layer_col.collection.hide_viewport = False
    for child in layer_col.children:
        unhide_layer_collection_tree(child)


def collect_objects_recursive(col: bpy.types.Collection) -> list[bpy.types.Object]:
    seen: set[int] = set()
    result: list[bpy.types.Object] = []

    def walk(c: bpy.types.Collection) -> None:
        for obj in c.objects:
            ptr = obj.as_pointer()
            if ptr not in seen:
                seen.add(ptr)
                result.append(obj)
        for child in c.children:
            walk(child)

    walk(col)
    return result


def collect_fascia_objects(bonus_col: bpy.types.Collection) -> list[bpy.types.Object]:
    muscular_bonus = get_required_collection(bonus_col, "Muscular system")
    seen: set[int] = set()
    fascia_objs: list[bpy.types.Object] = []

    def walk(c: bpy.types.Collection, inside_fascia: bool) -> None:
        is_fascia_branch = inside_fascia or ("fascia" in c.name.lower())
        if is_fascia_branch:
            for obj in c.objects:
                ptr = obj.as_pointer()
                if ptr not in seen:
                    seen.add(ptr)
                    fascia_objs.append(obj)
        for child in c.children:
            walk(child, is_fascia_branch)

    walk(muscular_bonus, False)
    return fascia_objs


def unhide_objects(objects: list[bpy.types.Object], view_layer: bpy.types.ViewLayer) -> None:
    for obj in objects:
        obj.hide_viewport = False
        if obj.name in view_layer.objects:
            obj.hide_set(False)


def evaluate_to_mesh(
    obj: bpy.types.Object,
    depsgraph: bpy.types.Depsgraph,
) -> tuple[bpy.types.Mesh | None, Matrix]:
    if obj.type not in SUPPORTED_OBJECT_TYPES:
        return None, Matrix.Identity(4)
    if obj.name.endswith("-profile"):
        return None, Matrix.Identity(4)

    obj_eval = obj.evaluated_get(depsgraph)
    try:
        mesh = bpy.data.meshes.new_from_object(
            obj_eval,
            preserve_all_data_layers=True,
            depsgraph=depsgraph,
        )
    except RuntimeError as exc:
        print(f"[WARN] 無法求值物件 '{obj.name}' ({obj.type})：{exc}")
        return None, Matrix.Identity(4)

    if len(mesh.polygons) == 0:
        bpy.data.meshes.remove(mesh)
        return None, Matrix.Identity(4)

    return mesh, obj_eval.matrix_world.copy()


def compute_shared_offset(
    skeleton_objects: list[bpy.types.Object],
    depsgraph: bpy.types.Depsgraph,
) -> tuple[Vector, dict]:
    xs: list[float] = []
    ys: list[float] = []
    zs: list[float] = []
    valid_count = 0

    for obj in skeleton_objects:
        if obj.type != "MESH" or obj.data is None or len(obj.data.polygons) == 0:
            continue
        if obj.name.endswith(HELPER_SUFFIXES):
            continue
        obj_eval = obj.evaluated_get(depsgraph)
        valid_count += 1
        for corner in obj_eval.bound_box:
            wc = obj_eval.matrix_world @ Vector(corner)
            xs.append(wc.x)
            ys.append(wc.y)
            zs.append(wc.z)

    if valid_count == 0 or not xs:
        raise RuntimeError("在 '1: Skeletal system' 中找不到任何有效骨骼網格，無法建立共用世界座標原點。")

    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    min_z, max_z = min(zs), max(zs)

    # 所有系統套用同一個平移向量：左右前後置中於 (0, 0)，腳底貼齊 Z = 0（glTF 的 Y = 0）
    offset = Vector((-(min_x + max_x) / 2.0, -(min_y + max_y) / 2.0, -min_z))
    raw_bbox = {
        "skeleton_mesh_count": valid_count,
        "min": [round(min_x, 4), round(min_y, 4), round(min_z, 4)],
        "max": [round(max_x, 4), round(max_y, 4), round(max_z, 4)],
        "size": [round(max_x - min_x, 4), round(max_y - min_y, 4), round(max_z - min_z, 4)],
    }
    return offset, raw_bbox


def reverse_mesh_faces(mesh: bpy.types.Mesh) -> None:
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
        bm.normal_update()
        bm.to_mesh(mesh)
    finally:
        bm.free()


def export_single_layer(
    spec: LayerExportSpec,
    source_objects: list[bpy.types.Object],
    shared_offset: Vector,
    export_col: bpy.types.Collection,
    output_dir: Path,
) -> dict:
    view_layer = bpy.context.view_layer
    unhide_objects(source_objects, view_layer)
    view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()

    offset_matrix = Matrix.Translation(shared_offset)
    created_objs: list[bpy.types.Object] = []
    created_meshes: list[bpy.types.Mesh] = []
    renamed_originals: list[tuple[bpy.types.Object, str]] = []

    raw_poly_total = 0
    exported_poly_total = 0
    converted_curve_count = 0
    flipped_normal_count = 0
    skipped_zero_or_non_geo = 0
    excluded_helper_meshes: list[str] = []
    exported_mesh_names: list[str] = []
    fascia_kept_count = 0
    fascia_reduced_objs: list[tuple[str, int]] = []

    out_path = output_dir / spec.filename
    out_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        for src_obj in source_objects:
            mesh, world_mat = evaluate_to_mesh(src_obj, depsgraph)
            if mesh is None:
                skipped_zero_or_non_geo += 1
                continue

            orig_name = src_obj.name
            if orig_name.endswith(HELPER_SUFFIXES):
                bpy.data.meshes.remove(mesh)
                excluded_helper_meshes.append(orig_name)
                continue

            if src_obj.type == "CURVE":
                converted_curve_count += 1

            raw_polys = len(mesh.polygons)
            raw_poly_total += raw_polys

            baked_mat = offset_matrix @ world_mat
            mesh.transform(baked_mat)
            if baked_mat.determinant() < 0.0:
                reverse_mesh_faces(mesh)
                flipped_normal_count += 1

            # 暫時改名原物件，避免新建暫存物件時被 Blender 自動加上 .001 後綴
            src_obj.name = f"__orig__{orig_name}"
            renamed_originals.append((src_obj, orig_name))

            temp_obj = bpy.data.objects.new(orig_name, mesh)
            temp_obj.matrix_world = Matrix.Identity(4)
            export_col.objects.link(temp_obj)

            target_ratio, override_kind = resolve_decimate_ratio(spec, orig_name, raw_polys)
            if override_kind == "kept":
                fascia_kept_count += 1
            elif override_kind == "reduced":
                fascia_reduced_objs.append((orig_name, raw_polys))

            if target_ratio < 1.0 and raw_polys >= spec.min_polys_for_decimate:
                effective_ratio = max(target_ratio, spec.min_polys_for_decimate / raw_polys)
                if effective_ratio < 0.999:
                    mod = temp_obj.modifiers.new(name="ExportDecimate", type="DECIMATE")
                    mod.decimate_type = "COLLAPSE"
                    mod.ratio = effective_ratio
                    mod.use_collapse_triangulate = False

            created_objs.append(temp_obj)
            created_meshes.append(mesh)
            exported_mesh_names.append(temp_obj.name)

        if not created_objs:
            raise RuntimeError(f"圖層 '{spec.layer_id.value}' 沒有任何可匯出的實體網格，中止流程。")

        view_layer.update()
        post_depsgraph = bpy.context.evaluated_depsgraph_get()
        for temp_obj in created_objs:
            eval_obj = temp_obj.evaluated_get(post_depsgraph)
            exported_poly_total += len(eval_obj.data.polygons)

        bpy.ops.object.select_all(action="DESELECT")
        for temp_obj in created_objs:
            temp_obj.select_set(True)
        view_layer.objects.active = created_objs[0]

        bpy.ops.export_scene.gltf(
            filepath=str(out_path),
            export_format="GLB",
            use_selection=True,
            export_apply=True,
            export_yup=True,
            export_texcoords=False,
            export_materials="NONE",
            export_cameras=False,
            export_lights=False,
            export_animations=False,
            export_draco_mesh_compression_enable=True,
            export_draco_mesh_compression_level=6,
            export_draco_position_quantization=14,
            export_draco_normal_quantization=10,
            export_draco_generic_quantization=12,
        )

        if not out_path.is_file() or out_path.stat().st_size == 0:
            raise RuntimeError(f"匯出完成但找不到有效檔案：{out_path}")

        size_mb = round(out_path.stat().st_size / (1024 * 1024), 2)
        print(
            f"[OK] {spec.layer_id.value:10s} -> {spec.filename:14s} | "
            f"meshes={len(created_objs):4d} (curves={converted_curve_count:3d}) | "
            f"polys={raw_poly_total:,} -> {exported_poly_total:,} | "
            f"size={size_mb:.2f} MB"
        )
        if excluded_helper_meshes:
            print(
                f"[INFO] {spec.layer_id.value} 已排除 {len(excluded_helper_meshes)} 個輔助後綴實體網格："
                f"{excluded_helper_meshes[:5]}"
            )
        if fascia_kept_count or fascia_reduced_objs:
            print(
                f"[INFO] {spec.layer_id.value} 筋膜覆寫：不減面(1.0)={fascia_kept_count} 件 | "
                f"減面({FASCIA_LARGE_DECIMATE_RATIO:.2f})={len(fascia_reduced_objs)} 件 {fascia_reduced_objs}"
            )

        return {
            "layer_id": spec.layer_id.value,
            "filename": spec.filename,
            "file_size_mb": size_mb,
            "source_object_count": len(source_objects),
            "exported_mesh_count": len(created_objs),
            "converted_curve_count": converted_curve_count,
            "flipped_normal_count": flipped_normal_count,
            "skipped_zero_or_non_geo": skipped_zero_or_non_geo,
            "raw_polygons": raw_poly_total,
            "exported_polygons": exported_poly_total,
            "decimate_ratio": spec.decimate_ratio,
            "excluded_helper_meshes": excluded_helper_meshes,
            "mesh_names": exported_mesh_names,
        }
    finally:
        for temp_obj in created_objs:
            bpy.data.objects.remove(temp_obj, do_unlink=True)
        for mesh in created_meshes:
            if mesh.users == 0:
                bpy.data.meshes.remove(mesh)
        for orig_obj, orig_name in renamed_originals:
            orig_obj.name = orig_name


def main() -> None:
    output_dir, manifest_path = parse_cli_paths()
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)

    scene = bpy.context.scene
    root_col = scene.collection

    # 確保所有集合在 ViewLayer 中皆可見，避免求值階段被排除
    unhide_layer_collection_tree(bpy.context.view_layer.layer_collection)
    bpy.context.view_layer.update()

    skeleton_col = get_required_collection(root_col, TOP_LEVEL_COLLECTIONS["skeleton"])
    joints_col = get_required_collection(root_col, TOP_LEVEL_COLLECTIONS["joints"])
    muscles_col = get_required_collection(root_col, TOP_LEVEL_COLLECTIONS["muscles"])
    nerves_col = get_required_collection(root_col, TOP_LEVEL_COLLECTIONS["nerves"])
    skin_col = get_required_collection(root_col, TOP_LEVEL_COLLECTIONS["skin"])
    bonus_col = get_required_collection(root_col, TOP_LEVEL_COLLECTIONS["bonus"])

    skeleton_objs = collect_objects_recursive(skeleton_col)
    joints_objs = collect_objects_recursive(joints_col)
    muscles_raw_objs = collect_objects_recursive(muscles_col)
    nerves_objs = collect_objects_recursive(nerves_col)
    skin_objs = collect_objects_recursive(skin_col)
    fascia_objs = collect_fascia_objects(bonus_col)

    # 將筋膜與誤置於肌肉層的髂脛束／足底筋膜／鼠蹊韌帶／支持帶統一歸位至韌帶筋膜層
    fascia_ptrs = {obj.as_pointer() for obj in fascia_objs}
    reclassified_objs: list[bpy.types.Object] = []
    muscles_objs: list[bpy.types.Object] = []
    for obj in muscles_raw_objs:
        if obj.as_pointer() in fascia_ptrs:
            continue
        lower_name = obj.name.lower()
        if any(kw in lower_name for kw in FASCIA_LIGAMENT_RECLASSIFY_KEYWORDS):
            reclassified_objs.append(obj)
            continue
        muscles_objs.append(obj)

    ligaments_seen: set[int] = set()
    ligaments_objs: list[bpy.types.Object] = []
    for obj in joints_objs + fascia_objs + reclassified_objs:
        ptr = obj.as_pointer()
        if ptr not in ligaments_seen:
            ligaments_seen.add(ptr)
            ligaments_objs.append(obj)

    peripheral_nerves_objs: list[bpy.types.Object] = []
    brain_sense_objs: list[bpy.types.Object] = []
    for obj in nerves_objs:
        if is_peripheral_or_spinal_nerve(obj.name):
            peripheral_nerves_objs.append(obj)
        else:
            brain_sense_objs.append(obj)

    layer_object_map: dict[AnatomyLayerId, list[bpy.types.Object]] = {
        AnatomyLayerId.SKIN: skin_objs,
        AnatomyLayerId.SKELETON: skeleton_objs,
        AnatomyLayerId.MUSCLES: muscles_objs,
        AnatomyLayerId.LIGAMENTS: ligaments_objs,
        AnatomyLayerId.NERVES: peripheral_nerves_objs,
        AnatomyLayerId.BRAIN_SENSE: brain_sense_objs,
    }

    unhide_objects(skeleton_objs, bpy.context.view_layer)
    bpy.context.view_layer.update()
    shared_offset, raw_skeleton_bbox = compute_shared_offset(
        skeleton_objs,
        bpy.context.evaluated_depsgraph_get(),
    )
    print(
        f"[INFO] 共用平移向量 (Blender Z-up)=["
        f"{shared_offset.x:.4f}, {shared_offset.y:.4f}, {shared_offset.z:.4f}] | "
        f"骨骼原尺寸={raw_skeleton_bbox['size']}"
    )

    export_col = bpy.data.collections.new("__ANATOMY_EXPORT__")
    root_col.children.link(export_col)

    layer_reports: list[dict] = []
    try:
        for spec in LAYER_SPECS:
            report = export_single_layer(
                spec=spec,
                source_objects=layer_object_map[spec.layer_id],
                shared_offset=shared_offset,
                export_col=export_col,
                output_dir=output_dir,
            )
            layer_reports.append(report)
    finally:
        bpy.data.collections.remove(export_col)

    manifest = {
        "blender_version": bpy.app.version_string,
        "source_blend": bpy.data.filepath,
        "draco_compressed": True,
        "stripped_texcoords_and_materials": True,
        "shared_offset_blender_z_up": [
            round(shared_offset.x, 4),
            round(shared_offset.y, 4),
            round(shared_offset.z, 4),
        ],
        "raw_skeleton_bbox_blender_z_up": raw_skeleton_bbox,
        "fascia_moved_from_muscles_count": len(fascia_objs),
        "reclassified_from_muscles": [obj.name for obj in reclassified_objs],
        "nerves_split_counts": {
            "peripheral_and_spinal": len(peripheral_nerves_objs),
            "brain_and_sense": len(brain_sense_objs),
        },
        "layers": layer_reports,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[DONE] 全部五層匯出完成，清單已寫入：{manifest_path}")


if __name__ == "__main__":
    main()