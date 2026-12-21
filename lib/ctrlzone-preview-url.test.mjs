import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  ctrlZoneFloatFrameUrl,
  ctrlZonePipHostScriptUrl,
  isCtrlZonePreviewUrl,
  withPiWebHostBridge,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./ctrlzone-preview-url.ts");

test("only addresses under /api/intel/web are treated as the Ctrl-Zone console", () => {
  assert.equal(isCtrlZonePreviewUrl("http://127.0.0.1:3200/api/intel/web/"), true);
  assert.equal(isCtrlZonePreviewUrl("http://127.0.0.1:3200/api/intel/web/list"), true);
  assert.equal(isCtrlZonePreviewUrl("http://127.0.0.1:5173/"), false);
  assert.equal(isCtrlZonePreviewUrl("javascript:alert(1)"), false);
  assert.equal(isCtrlZonePreviewUrl(""), false);
});

test("the preview iframe gets the pi-web host flag without losing its query", () => {
  assert.equal(
    withPiWebHostBridge("http://127.0.0.1:3200/api/intel/web/?x=1"),
    "http://127.0.0.1:3200/api/intel/web/?x=1&piwebHost=1",
  );
  assert.equal(withPiWebHostBridge("http://127.0.0.1:5173/"), "http://127.0.0.1:5173/");
});

test("the float iframe and PiP host script keep the preview origin", () => {
  assert.equal(
    ctrlZoneFloatFrameUrl("http://192.168.1.6:3200/api/intel/web/"),
    "http://192.168.1.6:3200/api/intel/web/float.html",
  );
  assert.equal(
    ctrlZonePipHostScriptUrl("http://localhost:3200/api/intel/web/"),
    "http://localhost:3200/api/intel/web/js/piweb-host.js",
  );
  assert.equal(ctrlZoneFloatFrameUrl("http://localhost:5173/"), null);
  assert.equal(ctrlZonePipHostScriptUrl("not a url"), null);
});
