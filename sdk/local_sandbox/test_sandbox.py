"""Run with python -m unittest discover -s sdk/local_sandbox."""
import base64
import gzip
import io
import tarfile
import unittest
import zipfile

from aiohttp.test_utils import AioHTTPTestCase

from telehub_server import API, HERE, Sandbox, Scene, load_bindings, mj
from scene import load_package

ORIGIN = "http://localhost:3000"
XML = (HERE / "demo.xml").read_bytes()


def package(path="scene.xml", content=XML):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(path, content)
    return out.getvalue()


class PackageTests(unittest.TestCase):
    def test_archives(self):
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w") as tar:
            info = tarfile.TarInfo("sub/scene.xml")
            info.size = len(XML)
            tar.addfile(info, io.BytesIO(XML))
        for data in (gzip.compress(out.getvalue()), package()):
            scene = Scene(load_package(data))
            self.assertEqual(len(base64.b64decode(scene.frame()["transforms"])), len(scene.ids)*48)

    def test_escape(self):
        with self.assertRaises(ValueError):
            load_package(package("../scene.xml"))
        with self.assertRaises(ValueError):
            load_package(package(content=b'<mujoco><include file="/etc/passwd"/></mujoco>'))


class ProtocolTests(AioHTTPTestCase):
    async def get_application(self):
        self.sandbox = Sandbox(Scene(mj.MjModel.from_xml_string(XML.decode())), load_bindings(HERE / "deploy.yaml"))
        return self.sandbox.app([ORIGIN])

    async def receive(self, kind):
        while True:
            msg = await self.ws.receive_json(timeout=3)
            if msg["type"] == kind:
                return msg

    async def connect(self):
        self.ws = await self.client.ws_connect(API+"/ws", origin=ORIGIN)
        await self.ws.send_json(dict(type="hello", version=1))
        self.manifest = await self.receive("manifest")
        self.session = self.manifest["session"]

    async def test_control(self):
        await self.connect()
        await self.receive("state")
        msg = dict(type="input", session=self.session, device="keyboard", phase="down", code="KeyP", seq=2)
        await self.ws.send_json(msg)
        await self.ws.send_json(msg | dict(seq=1, code="KeyX"))
        state = await self.receive("state")
        self.assertTrue(state["running"])
        self.assertEqual(state["ack"], 2)
        await self.ws.send_json(dict(type="release_all", session=self.session))
        self.assertFalse((await self.receive("state"))["running"])
        await self.ws.close()

    async def test_access_and_upload(self):
        await self.connect()
        headers = {"Origin": ORIGIN, "Authorization": "Bearer " + self.session}
        path = API+"/geometry/"+self.manifest["revision"]
        self.assertEqual((await self.client.get(path)).status, 403)
        self.assertEqual((await self.client.get(path, headers={"Origin": ORIGIN})).status, 401)
        self.assertEqual((await self.client.get(path, headers=headers)).status, 200)
        original = self.sandbox.scene
        bad = await self.client.post(API+"/scenes", headers=headers, data=package("../dir"))
        self.assertEqual(bad.status, 400)
        self.assertIs(original, self.sandbox.scene)
        good = await self.client.post(API+"/scenes", headers=headers, data=package(content=XML.replace(b".095", b".15")))
        self.assertEqual(good.status, 200)
        self.assertNotEqual((await self.receive("manifest"))["revision"], self.manifest["revision"])
        await self.ws.close()
