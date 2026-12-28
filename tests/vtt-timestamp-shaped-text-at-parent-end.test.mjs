import assert from "node:assert/strict";
import test from "node:test";

import { parseVTT } from "../app/utils/transcription-upload.ts";

test("VTT preserves a timestamp-shaped first payload line at the parent cue end", () => {
  const parsed = parseVTT(
    "WEBVTT\n\n00:00.000 --> 00:02.000\n00:03.000 --> 00:04.000\nAfter\n",
  );

  assert.deepEqual(parsed.segments, [
    { start: 0, end: 2, text: "00:03.000 --> 00:04.000 After" },
  ]);
});
