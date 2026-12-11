import { InkLayer } from './ink-layer.js';
import { parseInkML } from './inkml.js';
import { clusterStrokes, renderStrokesToPNG, strokesBounds } from './render.js';

const SAMPLE_INKML = `<?xml version="1.0" encoding="utf-8"?>
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
  <inkml:definitions>
    <inkml:context xml:id="ctx">
      <inkml:inkSource xml:id="src">
        <inkml:traceFormat>
          <inkml:channel name="X" type="integer" max="32767" units="himetric"/>
          <inkml:channel name="Y" type="integer" max="32767" units="himetric"/>
          <inkml:channel name="F" type="integer" max="32767" units="dev"/>
        </inkml:traceFormat>
        <inkml:channelProperties>
          <inkml:channelProperty channel="X" name="resolution" value="1" units="1/himetric"/>
          <inkml:channelProperty channel="Y" name="resolution" value="1" units="1/himetric"/>
          <inkml:channelProperty channel="F" name="resolution" value="1" units="1/dev"/>
        </inkml:channelProperties>
      </inkml:inkSource>
    </inkml:context>
    <inkml:brush xml:id="penBlue">
      <inkml:brushProperty name="width" value="0.08" units="cm"/>
      <inkml:brushProperty name="color" value="#1a5fb4"/>
      <inkml:brushProperty name="transparency" value="0"/>
      <inkml:brushProperty name="tip" value="ellipse"/>
    </inkml:brush>
    <inkml:brush xml:id="hlYellow">
      <inkml:brushProperty name="width" value="0.55" units="cm"/>
      <inkml:brushProperty name="color" value="#ffe600"/>
      <inkml:brushProperty name="transparency" value="0"/>
      <inkml:brushProperty name="rasterOp" value="maskPen"/>
    </inkml:brush>
  </inkml:definitions>
  <inkml:traceGroup contextRef="#ctx">
    <inkml:trace xml:id="hl0" brushRef="#hlYellow">
      2200 7200 16000, '600 '0 '0, '600 '20 '0, '600 '-10 '0, '600 '0 '0, '600 '10 '0
    </inkml:trace>
    <inkml:trace xml:id="st0" brushRef="#penBlue">
      2200 7200 8000, '250 '-500 '4000, '250 '500 '2000, '250 '-450 '1000, '250 '450 '-1000, '250 '-400 '-2000, '250 '400 '-3000
    </inkml:trace>
    <inkml:trace xml:id="st1" brushRef="#penBlue">
      6500 7000 14000, '350 '0 '2000, '0 '450 '2000, '-350 '0 '0, '0 '-450 '-2000
    </inkml:trace>
  </inkml:traceGroup>
</inkml:ink>`;

const scroller = document.getElementById('scroller');
const host = document.getElementById('page-host');
const widthInput = document.getElementById('width-input');
const widthValue = document.getElementById('width-value');
const btnUndo = document.getElementById('btn-undo');
const btnRedo = document.getElementById('btn-redo');
const toggleTextEdit = document.getElementById('toggle-text-edit');
const btnInkML = document.getElementById('btn-inkml');
const btnExport = document.getElementById('btn-export');
const exportPanel = document.getElementById('export-panel');
const exportGrid = document.getElementById('export-grid');
const btnCloseExport = document.getElementById('btn-close-export');
const statusText = document.getElementById('status-text');
const toolButtons = Array.from(document.querySelectorAll('[data-tool]'));

let currentPreset = 'pen-black';
const presetWidths = {
  'pen-black': 2.5,
  'pen-blue': 2.5,
  'pen-red': 2.5,
  highlighter: 18,
  eraser: 12,
};

const ink = new InkLayer(host, {
  scroller,
  onChange: () => syncUiState(),
});

function syncUiState() {
  btnUndo.disabled = !ink.canUndo();
  btnRedo.disabled = !ink.canRedo();
  const count = ink.getStrokes().length;
  const dirty = ink.isDirty() ? ' (geändert)' : '';
  statusText.textContent = `${count} ${count === 1 ? 'Strich' : 'Striche'}${dirty}`;
}

function applyToolPreset(preset) {
  currentPreset = preset;
  for (const btn of toolButtons) {
    btn.classList.toggle('active', btn.dataset.tool === preset);
  }

  const width = presetWidths[preset] ?? 2.5;
  widthInput.value = String(width);
  widthValue.textContent = `${width} px`;

  switch (preset) {
    case 'pen-black':
      ink.setTool({ kind: 'pen', color: '#000000', width });
      break;
    case 'pen-blue':
      ink.setTool({ kind: 'pen', color: '#1a5fb4', width });
      break;
    case 'pen-red':
      ink.setTool({ kind: 'pen', color: '#c01c28', width });
      break;
    case 'highlighter':
      ink.setTool({ kind: 'highlighter', color: '#ffe600', width });
      break;
    case 'eraser':
      ink.setTool({ kind: 'eraser', color: '#000000', width });
      break;
  }
}

for (const btn of toolButtons) {
  btn.addEventListener('click', () => applyToolPreset(btn.dataset.tool));
}

widthInput.addEventListener('input', () => {
  const width = Number(widthInput.value);
  presetWidths[currentPreset] = width;
  widthValue.textContent = `${width} px`;
  const tool = ink.getTool();
  ink.setTool({ ...tool, width });
});

btnUndo.addEventListener('click', () => {
  ink.undo();
  syncUiState();
});

btnRedo.addEventListener('click', () => {
  ink.redo();
  syncUiState();
});

toggleTextEdit.addEventListener('change', () => {
  ink.setEnabled(!toggleTextEdit.checked);
});

btnInkML.addEventListener('click', () => {
  const parsed = parseInkML(SAMPLE_INKML);
  ink.setStrokes(parsed);
  syncUiState();
});

let exportUrls = [];
function clearExportImages() {
  for (const url of exportUrls) URL.revokeObjectURL(url);
  exportUrls = [];
  exportGrid.textContent = '';
}

btnExport.addEventListener('click', async () => {
  clearExportImages();
  const strokes = ink.getStrokes();
  const groups = clusterStrokes(strokes, 24);
  if (groups.length === 0) {
    exportGrid.textContent = 'Keine Striche vorhanden.';
    exportPanel.classList.add('open');
    return;
  }

  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const bounds = strokesBounds(group, 6);
    const blob = await renderStrokesToPNG(group, bounds, 2);
    const url = URL.createObjectURL(blob);
    exportUrls.push(url);

    const card = document.createElement('div');
    card.className = 'export-card';
    const img = document.createElement('img');
    img.src = url;
    img.alt = `Gruppe ${i + 1}`;
    const caption = document.createElement('div');
    caption.textContent = `Gruppe ${i + 1} (${group.length} Striche, ${Math.round(bounds.width)}×${Math.round(bounds.height)})`;
    card.appendChild(img);
    card.appendChild(caption);
    exportGrid.appendChild(card);
  }
  exportPanel.classList.add('open');
});

btnCloseExport.addEventListener('click', () => {
  exportPanel.classList.remove('open');
  clearExportImages();
});

applyToolPreset('pen-black');
syncUiState();
