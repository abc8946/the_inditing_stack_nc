import { describe, expect, it } from "vitest";
import {
  clampSplitterExtra,
  computeLayoutMetrics,
} from "../src/ui/formal/layout/layoutController";

describe("formal layout metrics", () => {
  it("uses the 270px standard scene", () => {
    const metrics = computeLayoutMetrics({ height: 270, width: 1200 });
    expect(metrics).toMatchObject({
      baseHeight: 270,
      scale: 1,
      editorHeight: 105,
      splitterHeight: 8,
      panelHeight: 157,
      density: "normal",
      tight: false,
      supported: true,
    });
  });

  it("clamps the splitter to a 2:1 editor and a 76px panel", () => {
    const max = computeLayoutMetrics({
      height: 270,
      width: 1200,
      splitterExtra: 1000,
    });
    expect(max).toMatchObject({
      editorHeight: 175,
      panelHeight: 87,
      density: "compact",
    });

    const min = computeLayoutMetrics({
      height: 270,
      width: 1200,
      splitterExtra: -1000,
    });
    expect(min).toMatchObject({ editorHeight: 96, panelHeight: 166 });
    expect(clampSplitterExtra(270, 1000)).toBe(70);
    expect(clampSplitterExtra(270, -1000)).toBe(-9);
  });

  it("uses the 200px compact scene and still protects the panel floor", () => {
    const metrics = computeLayoutMetrics({ height: 200, width: 1200 });
    expect(metrics).toMatchObject({
      baseHeight: 200,
      editorHeight: 105,
      panelHeight: 87,
      density: "compact",
      tight: false,
    });
    const max = computeLayoutMetrics({
      height: 200,
      width: 1200,
      splitterExtra: 1000,
    });
    expect(max).toMatchObject({ editorHeight: 116, panelHeight: 76, tight: true });
  });

  it("uses the 180px minimum complete layout", () => {
    const metrics = computeLayoutMetrics({ height: 180, width: 1200 });
    expect(metrics).toMatchObject({
      baseHeight: 180,
      scale: 1,
      editorHeight: 96,
      panelHeight: 76,
      density: "compact",
      tight: true,
      supported: true,
    });
  });

  it("scales a frozen 180px layout below 180", () => {
    const metrics = computeLayoutMetrics({ height: 160, width: 1200 });
    expect(metrics).toMatchObject({
      baseHeight: 180,
      scale: 160 / 180,
      editorHeight: 96,
      panelHeight: 76,
      density: "compact",
      tight: true,
      supported: true,
    });
    expect(metrics.scale * metrics.baseHeight).toBeCloseTo(160);
  });

  it("limits unsupported heights to an 0.85 scale", () => {
    const metrics = computeLayoutMetrics({ height: 140, width: 1200 });
    expect(metrics).toMatchObject({
      baseHeight: 180,
      scale: 0.85,
      supported: false,
    });
    expect(computeLayoutMetrics({ height: 153, width: 1200 }).supported).toBe(true);
  });

  it("scales the whole layout below the 760px width baseline", () => {
    const metrics = computeLayoutMetrics({ height: 270, width: 600 });
    expect(metrics).toMatchObject({
      scale: 600 / 760,
      editorHeight: 105,
      splitterHeight: 8,
      density: "normal",
      tight: false,
    });
    expect(metrics.baseHeight).toBeCloseTo(270 / (600 / 760));
    expect(metrics.scale * metrics.baseHeight).toBeCloseTo(270);
    expect(metrics.panelHeight).toBeCloseTo(metrics.baseHeight - 8 - 105);
  });

  it("uses the width baseline as the logical width when scaling", () => {
    const metrics = computeLayoutMetrics({ height: 270, width: 760 });
    expect(metrics).toMatchObject({ scale: 1, baseHeight: 270 });
    const narrow = computeLayoutMetrics({ height: 270, width: 500 });
    expect(narrow.scale).toBeCloseTo(500 / 760);
    expect(narrow.viewportWidth / narrow.scale).toBeCloseTo(760);
  });

  it("takes the smaller of height and width scaling constraints", () => {
    const both = computeLayoutMetrics({ height: 160, width: 500 });
    expect(both.scale).toBeCloseTo(500 / 760);
    expect(both.baseHeight).toBeCloseTo(160 / (500 / 760));
    expect(both.scale * both.baseHeight).toBeCloseTo(160);
  });
});
