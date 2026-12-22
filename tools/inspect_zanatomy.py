"""
@depends-on Z-Anatomy 原始 .blend 檔（只讀，不會修改或覆寫原始檔）
用途：輸出 Blender 版本、單位比例、整體邊界框與 Collection 樹狀摘要，供正式拆檔腳本使用。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def resolve_output_path() -> Path:
    if "--" in sys.argv:
        extra_args = sys.argv[sys.argv.index("--") + 1 :]
        if extra_args:
            return Path(extra_args[0]).resolve()
    if not bpy.data.filepath:
        raise RuntimeError(
            "無法決定報告輸出路徑：目前未載入 .blend 檔，且命令列未透過 -- 指定輸出檔案。"
        )
    return Path(bpy.data.filepath).resolve().parent / "zanatomy_report.json"


def summarize_collection(col: bpy.types.Collection) -> dict:
    direct_meshes = [obj for obj in col.objects if obj.type == "MESH" and obj.data is not None]
    return {
        "name": col.name,
        "direct_object_count": len(col.objects),
        "direct_mesh_count": len(direct_meshes),
        "direct_poly_count": sum(len(obj.data.polygons) for obj in direct_meshes),
        "sample_mesh_names": [obj.name for obj in direct_meshes[:8]],
        "children": [summarize_collection(child) for child in col.children],
    }


def compute_world_bbox(meshes: list[bpy.types.Object]) -> dict | None:
    if not meshes:
        return None
    xs: list[float] = []
    ys: list[float] = []
    zs: list[float] = []
    for obj in meshes:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            xs.append(wc.x)
            ys.append(wc.y)
            zs.append(wc.z)
    return {
        "min": [round(min(xs), 4), round(min(ys), 4), round(min(zs), 4)],
        "max": [round(max(xs), 4), round(max(ys), 4), round(max(zs), 4)],
        "size": [
            round(max(xs) - min(xs), 4),
            round(max(ys) - min(ys), 4),
            round(max(zs) - min(zs), 4),
        ],
    }


def main() -> None:
    output_path = resolve_output_path()
    output_path.parent.mkdir(parents=True, exist_ok=True)

    all_meshes = [obj for obj in bpy.data.objects if obj.type == "MESH" and obj.data is not None]
    if not all_meshes:
        raise RuntimeError(
            f"在 {bpy.data.filepath or '<unsaved>'} 中找不到任何 MESH 物件，請確認是否選錯 .blend 檔。"
        )

    bbox = compute_world_bbox(all_meshes)
    report = {
        "blender_version": bpy.app.version_string,
        "blend_file": bpy.data.filepath,
        "total_objects": len(bpy.data.objects),
        "total_meshes": len(all_meshes),
        "total_polygons": sum(len(obj.data.polygons) for obj in all_meshes),
        "scene_unit_system": bpy.context.scene.unit_settings.system,
        "scene_scale_length": bpy.context.scene.unit_settings.scale_length,
        "world_bbox_blender_z_up": bbox,
        "collection_tree": summarize_collection(bpy.context.scene.collection),
    }

    output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[OK] 報告已寫入：{output_path}")
    print(
        f"[INFO] Blender={report['blender_version']} | "
        f"網格數={report['total_meshes']} | 總面數={report['total_polygons']}"
    )
    if bbox is not None:
        print(f"[INFO] 世界座標尺寸 (X,Y,Z)={bbox['size']} | min={bbox['min']} | max={bbox['max']}")


if __name__ == "__main__":
    main()