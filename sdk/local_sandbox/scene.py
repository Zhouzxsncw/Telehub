"""MuJoCo scene loader and read-only snapshots for TeleHub."""
import base64
import hashlib
import io
import json
import os
import stat
import tarfile
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import mujoco as mj
import numpy as np
from PIL import Image

MB = 1024 * 1024


def _env_int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


VIEW_WIDTH = _env_int("TELEHUB_VIEW_WIDTH", 1280)
VIEW_HEIGHT = _env_int("TELEHUB_VIEW_HEIGHT", 720)
VIEW_QUALITY = max(10, min(95, _env_int("TELEHUB_VIEW_QUALITY", 88)))


def relative(name):
    if not name or Path(name).is_absolute() or ".." in Path(name).parts or ":" in name or "\\" in name:
        raise ValueError("场景路径必须位于包内")
    return Path(name)


def members(blob):
    if zipfile.is_zipfile(blob):
        with zipfile.ZipFile(blob) as archive:
            for item in archive.infolist():
                if stat.S_ISLNK(item.external_attr >> 16):
                    raise ValueError("禁止符号链接")
                if not item.is_dir():
                    yield item.filename, item.file_size, archive.open(item)
    else:
        # Bound the entire tar stream, including metadata and padding.
        import gzip
        blob.seek(0)
        with gzip.GzipFile(fileobj=blob) as source:
            data = source.read(210 * MB + 1)
        if len(data) > 210 * MB:
            raise ValueError("tar 解压体积过大")
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
            for item in archive:
                if item.isdir():
                    continue
                if not item.isfile() or item.sparse:
                    raise ValueError("只允许普通文件")
                yield item.name, item.size, archive.extractfile(item)


def add_g1(entry, robot_zip):
    """Insert SDK G1 before room objects so free-joint addresses stay stable."""
    room = ET.parse(entry)
    world = room.find("worldbody")
    if world is None or room.find("actuator") is not None or room.find("include") is not None:
        return
    compiler = room.find("compiler")
    if compiler is None:
        compiler = ET.Element("compiler")
        room.getroot().insert(0, compiler)
    if compiler.get("meshdir") or compiler.get("assetdir"):
        raise ValueError("纯环境请将 mesh 路径写入 file 属性")
    compiler.set("angle", "radian")
    with zipfile.ZipFile(robot_zip) as archive:
        robot = ET.fromstring(archive.read("mujoco/unitree_g1/g1_29dof_with_hand.xml"))
        for mesh in robot.iter("mesh"):
            if not mesh.get("file"):
                continue
            name = Path(mesh.get("file")).name
            path = entry.parent / ("g1_" + name)
            with path.open("xb") as dst:
                dst.write(archive.read("urdf/unitree/G1/meshes/" + name))
            mesh.set("file", path.name)
    for part in robot:
        if part.tag == "worldbody":
            world[:0] = list(part)
        elif part.tag != "compiler":
            room.getroot().append(part)
    room.write(entry, encoding="utf-8")


def load_package(data, robot_zip=None):
    if len(data) > 50 * MB:
        raise ValueError("场景包超过 50 MiB")
    with tempfile.TemporaryDirectory() as root:
        total = 0
        xml = []
        for index, (name, size, src) in enumerate(members(io.BytesIO(data))):
            total += size
            if index >= 4096 or total > 200 * MB:
                raise ValueError("场景解压限制为 4096 文件、200 MiB")
            path = Path(root) / relative(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            with src, path.open("xb") as dst:
                dst.write(src.read(size))
            if path.suffix.lower() != ".xml":
                continue
            xml.append(path)
            text = path.read_text(encoding="utf-8")
            if "<!" in text.replace("<!--", ""):
                raise ValueError("禁止 XML 实体及外部声明")
            tree = ET.fromstring(text)
            for node in tree.iter():
                if node.tag in ("plugin", "extension", "model"):
                    raise ValueError("上传场景不允许外部模型或插件")
                for key, value in node.attrib.items():
                    if key.endswith(("file", "dir")) or key.startswith("file"):
                        ref = Path(value)
                        if ref.is_absolute() or ":" in value or "\\" in value or not (path.parent / ref).resolve().is_relative_to(root):
                            raise ValueError("XML 资源路径越界")
                        if node.tag == "include" and ref.suffix.lower() != ".xml":
                            raise ValueError("include 仅支持 XML")
        entries = [p for p in xml if p.name == "scene.xml"] or [p for p in xml if p.name == "scene_43dof.xml"] or xml
        if len(entries) != 1:
            raise ValueError("请提供唯一的 scene.xml 或单个 XML")
        if robot_zip:
            add_g1(entries[0], robot_zip)
        return mj.MjModel.from_xml_path(str(entries[0]))


def encoded(array, dtype):
    return base64.b64encode(array.astype(dtype).tobytes()).decode("ascii")


class Scene:
    def __init__(self, model):
        self.model = m = model
        m.vis.global_.offwidth = max(int(m.vis.global_.offwidth), VIEW_WIDTH)
        m.vis.global_.offheight = max(int(m.vis.global_.offheight), VIEW_HEIGHT)
        self.data = mj.MjData(m)
        self.renderer = None
        mj.mj_forward(m, self.data)
        geoms, meshes, ids, mapping = [], [], [], {}
        kinds = ("plane", None, "sphere", "capsule", "ellipsoid", "cylinder", "box", "mesh")
        for i in range(m.ngeom):
            t = m.geom_type[i]
            if t >= len(kinds) or not kinds[t]:
                raise ValueError("当前三维视图不支持此几何类型")
            material = m.geom_matid[i]
            rgba = m.mat_rgba[material] if material >= 0 else m.geom_rgba[i]
            if rgba[3] <= 0 or m.geom_group[i] > 2:
                continue
            mesh = -1
            if kinds[t] == "mesh":
                j = m.geom_dataid[i]
                if j not in mapping:
                    v, f = m.mesh_vertadr[j], m.mesh_faceadr[j]
                    mapping[j] = len(meshes)
                    meshes.append(dict(positions=encoded(m.mesh_vert[v:v+m.mesh_vertnum[j]], "<f4"),
                                       triangles=encoded(m.mesh_face[f:f+m.mesh_facenum[j]], "<u4")))
                mesh = mapping[j]
            ids.append(i)
            geoms.append(dict(kind=kinds[t], size=m.geom_size[i].tolist(), rgba=rgba.tolist(), mesh=mesh))
        if not ids:
            raise ValueError("没有可见几何")
        self.ids = ids
        self.assets = json.dumps(dict(geoms=geoms, meshes=meshes, nq=m.nq), separators=(",", ":")).encode()
        self.revision = hashlib.sha256(self.assets).hexdigest()

    def frame(self):
        d = self.data
        matrices = np.concatenate((d.geom_xpos[self.ids], d.geom_xmat[self.ids]), axis=1)
        return dict(type="frame", revision=self.revision, time=d.time, qpos=d.qpos.tolist(),
                    transforms=encoded(matrices, "<f4"))

    def free_camera_defaults(self):
        cam = mj.MjvCamera()
        mj.mjv_defaultFreeCamera(self.model, cam)
        return {
            "lookat": [float(v) for v in cam.lookat],
            "distance": float(cam.distance),
            "azimuth": float(cam.azimuth),
            "elevation": float(cam.elevation),
        }

    def free_jpeg(self, query):
        cam = mj.MjvCamera()
        mj.mjv_defaultFreeCamera(self.model, cam)
        try:
            cam.azimuth = float(query.get("az", cam.azimuth))
            cam.elevation = max(-89.0, min(89.0, float(query.get("el", cam.elevation))))
            cam.distance = max(0.2, min(50.0, float(query.get("dist", cam.distance))))
            cam.lookat[:] = [
                float(query.get("lx", cam.lookat[0])),
                float(query.get("ly", cam.lookat[1])),
                float(query.get("lz", cam.lookat[2])),
            ]
        except (TypeError, ValueError):
            pass
        return self.jpeg(cam)

    def rgb(self, camera=-1):
        if self.renderer is None:
            self.renderer = mj.Renderer(self.model, height=VIEW_HEIGHT, width=VIEW_WIDTH)
        self.renderer.update_scene(self.data, camera=camera)
        return self.renderer.render()

    def jpeg(self, camera=-1):
        out = io.BytesIO()
        Image.fromarray(self.rgb(camera)).save(out, "JPEG", quality=VIEW_QUALITY)
        return out.getvalue()

    def close(self):
        if self.renderer is not None:
            self.renderer.close()
            self.renderer = None
