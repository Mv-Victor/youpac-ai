import assert from "node:assert/strict";
import test from "node:test";

import { parseVTT } from "../app/utils/transcription-upload.ts";

test("VTT keeps timestamp-shaped text after ordinary cue text", () => {
  const parsed = parseVTT(
    "WEBVTT\n\n00:00.000 --> 00:05.000\nHello\n00:01.000 --> 00:02.000\nworld\n",
  );

  assert.deepEqual(parsed.segments, [
    { start: 0, end: 5, text: "Hello 00:01.000 --> 00:02.000 world" },
  ]);
});
