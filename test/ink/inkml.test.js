import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInkML } from '../../src/renderer/ink/inkml.js';

function approx(actual, expected, eps = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

test('parseInkML: absolute values, himetric conversion, pressure normalization, and brush', () => {
  const xml = `
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
  <inkml:definitions>
    <inkml:context xml:id="ctx1">
      <inkml:inkSource xml:id="src1">
        <inkml:traceFormat>
          <inkml:channel name="X" type="integer" max="32767" units="himetric"/>
          <inkml:channel name="Y" type="integer" max="32767" units="himetric"/>
          <inkml:channel name="F" type="integer" max="1000" units="dev"/>
        </inkml:traceFormat>
      </inkml:inkSource>
    </inkml:context>
    <inkml:brush xml:id="br1">
      <inkml:brushProperty name="width" value="0.05291" units="cm"/>
      <inkml:brushProperty name="color" value="#1A2B3C"/>
      <inkml:brushProperty name="transparency" value="0"/>
      <inkml:brushProperty name="tip" value="ellipse"/>
    </inkml:brush>
  </inkml:definitions>
  <inkml:traceGroup>
    <inkml:trace xml:id="t0" contextRef="#ctx1" brushRef="#br1">2540 5080 500, 5080 2540 1000</inkml:trace>
  </inkml:traceGroup>
</inkml:ink>`;

  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 1);
  const s = strokes[0];
  assert.equal(s.source, 'inkml');
  assert.equal(s.kind, 'pen');
  assert.equal(s.color, '#1a2b3c');
  assert.equal(s.opacity, 1);
  approx(s.width, (0.05291 / 2.54) * 96, 1e-3);
  assert.equal(s.points.length, 2);
  approx(s.points[0].x, 96);
  approx(s.points[0].y, 192);
  approx(s.points[0].p, 0.5);
  approx(s.points[1].x, 192);
  approx(s.points[1].y, 96);
  approx(s.points[1].p, 1);
});

test('parseInkML: first difference (\'), second difference ("), sticky mode, and ! reset', () => {
  const xml = `
<ink xmlns="http://www.w3.org/2003/InkML">
  <definitions>
    <context id="ctx">
      <traceFormat>
        <channel name="X" type="decimal" units="px"/>
        <channel name="Y" type="decimal" units="px"/>
      </traceFormat>
    </context>
  </definitions>
  <trace contextRef="#ctx">
    10 100, '5 '10, 3 5, "2 "-4, 1 -2, !50 !60, '10 '10
  </trace>
</ink>`;

  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 1);
  const pts = strokes[0].points;
  assert.equal(pts.length, 7);

  // p0: !10, !100
  assert.deepEqual([pts[0].x, pts[0].y], [10, 100]);
  // p1: '5, '10 -> x=15 (dx=5), y=110 (dy=10)
  assert.deepEqual([pts[1].x, pts[1].y], [15, 110]);
  // p2 (sticky '): 3, 5 -> x=18 (dx=3), y=115 (dy=5)
  assert.deepEqual([pts[2].x, pts[2].y], [18, 115]);
  // p3: "2, "-4 -> dx=3+2=5 -> x=23; dy=5-4=1 -> y=116
  assert.deepEqual([pts[3].x, pts[3].y], [23, 116]);
  // p4 (sticky "): 1, -2 -> dx=5+1=6 -> x=29; dy=1-2=-1 -> y=115
  assert.deepEqual([pts[4].x, pts[4].y], [29, 115]);
  // p5: !50, !60 -> x=50, y=60
  assert.deepEqual([pts[5].x, pts[5].y], [50, 60]);
  // p6: '10, '10 -> x=60, y=70
  assert.deepEqual([pts[6].x, pts[6].y], [60, 70]);
});

test('parseInkML: per-channel sticky prefix independence', () => {
  const xml = `
<ink>
  <definitions>
    <context id="ctx">
      <traceFormat>
        <channel name="X" units="px"/>
        <channel name="Y" units="px"/>
      </traceFormat>
    </context>
  </definitions>
  <trace contextRef="#ctx">10 20, '5 '10, !100 5</trace>
</ink>`;
  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 1);
  // X resets to !100, Y stays in sticky ' mode (20 + 10 + 5 = 35)
  assert.deepEqual(
    strokes[0].points.map(({ x, y }) => [x, y]),
    [[10, 20], [15, 30], [100, 35]],
  );
});

test('parseInkML: concatenated values without spaces (\'12-3, \'3\'2\'0, 1.5.25, 1e2-5)', () => {
  const xml = `
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
  <inkml:definitions>
    <inkml:context xml:id="c">
      <inkml:traceFormat>
        <inkml:channel name="X" type="decimal" units="px"/>
        <inkml:channel name="Y" type="decimal" units="px"/>
        <inkml:channel name="F" type="decimal" max="100" units="dev"/>
      </inkml:traceFormat>
    </inkml:context>
  </inkml:definitions>
  <inkml:trace contextRef="#c">100 200 50, '12-3'10, '3'2'0, !1.5.25 80, !1e2-5 100</inkml:trace>
</inkml:ink>`;

  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 1);
  const pts = strokes[0].points;
  assert.equal(pts.length, 5);

  assert.deepEqual([pts[0].x, pts[0].y, pts[0].p], [100, 200, 0.5]);
  // '12, sticky !? Wait: Y had no prefix on sample 1 so Y uses sticky '!' -> -3! F has '10 -> 50+10=60
  assert.deepEqual([pts[1].x, pts[1].y, pts[1].p], [112, -3, 0.6]);
  // '3 '2 '0 -> x=115, y=-1, f=60
  assert.deepEqual([pts[2].x, pts[2].y, pts[2].p], [115, -1, 0.6]);
  // !1.5, .25 (sticky ' on Y -> -1 + 0.25 = -0.75), 80 (sticky ' on F -> 60+80=140 clamped 1)
  approx(pts[3].x, 1.5);
  approx(pts[3].y, -0.75);
  approx(pts[3].p, 1);
  // !1e2 (=100), -5 (sticky ' on Y -> -0.75 - 5 = -5.75), 100
  approx(pts[4].x, 100);
  approx(pts[4].y, -5.75);
});

test('parseInkML: unit conversion (cm, mm, in, dev+resolution) and missing F channel', () => {
  const xml = `
<ink>
  <definitions>
    <context id="cmCtx">
      <traceFormat>
        <channel name="X" units="cm"/>
        <channel name="Y" units="mm"/>
      </traceFormat>
    </context>
    <context id="inCtx">
      <traceFormat>
        <channel name="X" units="in"/>
        <channel name="Y" units="in"/>
      </traceFormat>
    </context>
    <context id="devCtx">
      <inkSource id="devSrc">
        <traceFormat>
          <channel name="X" units="dev"/>
          <channel name="Y" units="dev"/>
        </traceFormat>
        <channelProperties>
          <channelProperty channel="X" name="resolution" value="100" units="1/in"/>
          <channelProperty channel="Y" name="resolution" value="10" units="1/mm"/>
        </channelProperties>
      </inkSource>
    </context>
  </definitions>
  <trace contextRef="#cmCtx">2.54 25.4</trace>
  <trace contextRef="#inCtx">1 2</trace>
  <trace contextRef="#devCtx">200 254</trace>
</ink>`;

  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 3);

  approx(strokes[0].points[0].x, 96);
  approx(strokes[0].points[0].y, 96);
  assert.equal(strokes[0].points[0].p, 0.5);

  approx(strokes[1].points[0].x, 96);
  approx(strokes[1].points[0].y, 192);
  assert.equal(strokes[1].points[0].p, 0.5);

  // dev: 200 / (100/in) = 2 in = 192 px; 254 / (10/mm) = 25.4 mm = 96 px
  approx(strokes[2].points[0].x, 192);
  approx(strokes[2].points[0].y, 96);
});

test('parseInkML: highlighter (maskPen), transparency, and nested traceGroup inheritance', () => {
  const xml = `
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
  <inkml:definitions>
    <inkml:context xml:id="c0">
      <inkml:traceFormat>
        <inkml:channel name="X" units="px"/>
        <inkml:channel name="Y" units="px"/>
      </inkml:traceFormat>
    </inkml:context>
    <inkml:brush xml:id="hl">
      <inkml:brushProperty name="width" value="24" units="px"/>
      <inkml:brushProperty name="color" value="#FFE600"/>
      <inkml:brushProperty name="transparency" value="0"/>
      <inkml:brushProperty name="rasterOp" value="maskPen"/>
    </inkml:brush>
    <inkml:brush xml:id="semi">
      <inkml:brushProperty name="width" value="5" units="mm"/>
      <inkml:brushProperty name="color" value="#FF0000"/>
      <inkml:brushProperty name="transparency" value="128"/>
    </inkml:brush>
  </inkml:definitions>
  <inkml:traceGroup contextRef="#c0" brushRef="#hl">
    <inkml:trace>10 20, 30 40</inkml:trace>
    <inkml:trace brushRef="#semi">50 60</inkml:trace>
  </inkml:traceGroup>
</inkml:ink>`;

  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 2);

  assert.equal(strokes[0].kind, 'highlighter');
  assert.equal(strokes[0].color, '#ffe600');
  assert.equal(strokes[0].width, 24);
  assert.equal(strokes[0].opacity, 0.35);

  assert.equal(strokes[1].kind, 'pen');
  assert.equal(strokes[1].color, '#ff0000');
  approx(strokes[1].width, (5 / 25.4) * 96);
  approx(strokes[1].opacity, 1 - 128 / 255);
});

test('parseInkML: unknown elements and broken traces are skipped without throwing', () => {
  const xml = `
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
  <inkml:customUnknown foo="bar"><nested/></inkml:customUnknown>
  <inkml:definitions>
    <inkml:context xml:id="c0">
      <inkml:traceFormat>
        <inkml:channel name="X" units="px"/>
        <inkml:channel name="Y" units="px"/>
      </inkml:traceFormat>
    </inkml:context>
  </inkml:definitions>
  <inkml:trace contextRef="#c0">broken xyz !!!</inkml:trace>
  <inkml:trace contextRef="#c0">10</inkml:trace>
  <inkml:trace contextRef="#c0"></inkml:trace>
  <inkml:trace contextRef="#c0">10 20, 30 40</inkml:trace>
</inkml:ink>`;

  const strokes = parseInkML(xml);
  assert.equal(strokes.length, 1);
  assert.deepEqual(
    strokes[0].points.map(({ x, y }) => [x, y]),
    [[10, 20], [30, 40]],
  );

  assert.deepEqual(parseInkML(''), []);
  assert.deepEqual(parseInkML('not xml at all <<<'), []);
  assert.deepEqual(parseInkML(null), []);
});
