/**
 * Minimal, DOM-free InkML parser (W3C InkML 2011) for OneNote / InkML strokes.
 * Works identically in Node.js (tests) and Chromium renderer (no DOMParser).
 */

const PX_PER_INCH = 96;
const MM_PER_INCH = 25.4;

function decodeXmlEntities(str) {
  if (!str || !str.includes('&')) return str;
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (m, entity) => {
    switch (entity) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        if (entity.startsWith('#x')) {
          const cp = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
        }
        if (entity.startsWith('#')) {
          const cp = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
        }
        return m;
      }
    }
  });
}

function localName(name) {
  const idx = name.indexOf(':');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

/**
 * Lightweight tolerant XML parser producing an element tree:
 * { name, rawName, attrs, children, text }
 */
function parseXmlTree(xmlString) {
  const root = { name: '#root', rawName: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let s = typeof xmlString === 'string' ? xmlString : '';
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);

  const len = s.length;
  let i = 0;

  while (i < len) {
    const lt = s.indexOf('<', i);
    if (lt === -1) {
      const tail = s.slice(i);
      if (tail) stack[stack.length - 1].text += decodeXmlEntities(tail);
      break;
    }

    if (lt > i) {
      stack[stack.length - 1].text += decodeXmlEntities(s.slice(i, lt));
    }

    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      const content = end === -1 ? s.slice(lt + 9) : s.slice(lt + 9, end);
      stack[stack.length - 1].text += content;
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    if (s.startsWith('<!', lt)) {
      const end = s.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    if (s[lt + 1] === '/') {
      const gt = s.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeName = localName(s.slice(lt + 2, gt).trim());
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].name === closeName) {
          stack.length = k;
          break;
        }
      }
      i = gt + 1;
      continue;
    }

    // Opening or self-closing tag
    let pos = lt + 1;
    while (pos < len && !/[\s/>]/.test(s[pos])) pos++;
    const rawName = s.slice(lt + 1, pos);
    if (!rawName) {
      i = lt + 1;
      continue;
    }

    const attrs = {};
    let selfClosing = false;
    while (pos < len) {
      while (pos < len && /\s/.test(s[pos])) pos++;
      if (pos >= len) break;
      if (s[pos] === '/') {
        selfClosing = true;
        pos++;
        if (s[pos] === '>') pos++;
        break;
      }
      if (s[pos] === '>') {
        pos++;
        break;
      }

      const nameStart = pos;
      while (pos < len && !/[\s=/>]/.test(s[pos])) pos++;
      const attrName = s.slice(nameStart, pos);
      while (pos < len && /\s/.test(s[pos])) pos++;

      let attrVal = '';
      if (s[pos] === '=') {
        pos++;
        while (pos < len && /\s/.test(s[pos])) pos++;
        const quote = s[pos];
        if (quote === '"' || quote === "'") {
          pos++;
          const valStart = pos;
          const valEnd = s.indexOf(quote, pos);
          if (valEnd === -1) {
            attrVal = decodeXmlEntities(s.slice(valStart));
            pos = len;
          } else {
            attrVal = decodeXmlEntities(s.slice(valStart, valEnd));
            pos = valEnd + 1;
          }
        } else {
          const valStart = pos;
          while (pos < len && !/[\s/>]/.test(s[pos])) pos++;
          attrVal = decodeXmlEntities(s.slice(valStart, pos));
        }
      }
      if (attrName) {
        attrs[attrName] = attrVal;
        const ln = localName(attrName);
        if (!(ln in attrs)) attrs[ln] = attrVal;
      }
    }

    const node = {
      name: localName(rawName),
      rawName,
      attrs,
      children: [],
      text: '',
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
    i = pos;
  }

  return root;
}

function getId(node) {
  return node.attrs['xml:id'] ?? node.attrs.id ?? '';
}

function stripHash(ref) {
  if (!ref) return '';
  return ref.startsWith('#') ? ref.slice(1) : ref;
}

function toCssPx(value, units, resolution = null, defaultUnit = 'px') {
  if (!Number.isFinite(value)) return NaN;
  const u = (units || defaultUnit || 'px').trim().toLowerCase();
  switch (u) {
    case 'himetric':
      return (value / 2540) * PX_PER_INCH;
    case 'cm':
      return (value / (MM_PER_INCH / 10)) * PX_PER_INCH;
    case 'mm':
      return (value / MM_PER_INCH) * PX_PER_INCH;
    case 'in':
      return value * PX_PER_INCH;
    case 'm':
      return ((value * 1000) / MM_PER_INCH) * PX_PER_INCH;
    case 'pt':
      return (value * PX_PER_INCH) / 72;
    case 'px':
      return value;
    case 'dev': {
      if (resolution && Number.isFinite(resolution.value) && resolution.value > 0 && resolution.units) {
        const resUnit = resolution.units.trim().toLowerCase();
        if (resUnit.startsWith('1/')) {
          const baseUnit = resUnit.slice(2).trim();
          if (baseUnit !== 'dev') {
            return toCssPx(value / resolution.value, baseUnit, null, 'px');
          }
        }
      }
      return value;
    }
    default:
      return value;
  }
}

function toMs(value, units) {
  if (!Number.isFinite(value)) return 0;
  const u = (units || 'ms').trim().toLowerCase();
  switch (u) {
    case 's':
    case 'sec':
      return value * 1000;
    case 'us':
      return value / 1000;
    case 'ms':
    default:
      return value;
  }
}

function normalizeColor(raw) {
  if (!raw || typeof raw !== 'string') return { color: '#000000', alpha: null };
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) {
    return { color: s.toLowerCase(), alpha: null };
  }
  if (/^#[0-9a-fA-F]{8}$/.test(s)) {
    const a = Number.parseInt(s.slice(1, 3), 16) / 255;
    return { color: `#${s.slice(3).toLowerCase()}`, alpha: a };
  }
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1], g = s[2], b = s[3];
    return { color: `#${r}${r}${g}${g}${b}${b}`.toLowerCase(), alpha: null };
  }
  return { color: '#000000', alpha: null };
}

function parseTraceFormatNode(node) {
  const channels = [];
  for (const child of node.children) {
    if (child.name !== 'channel') continue;
    const chName = (child.attrs.name || '').trim();
    if (!chName) continue;
    const min = child.attrs.min !== undefined ? Number(child.attrs.min) : null;
    const max = child.attrs.max !== undefined ? Number(child.attrs.max) : null;
    channels.push({
      name: chName.toUpperCase(),
      type: (child.attrs.type || 'decimal').trim().toLowerCase(),
      units: (child.attrs.units || '').trim(),
      min: Number.isFinite(min) ? min : null,
      max: Number.isFinite(max) ? max : null,
      resolution: null,
    });
  }
  return channels;
}

function parseChannelPropertiesNode(node) {
  const props = new Map();
  for (const child of node.children) {
    if (child.name !== 'channelProperty') continue;
    const ch = (child.attrs.channel || '').trim().toUpperCase();
    const propName = (child.attrs.name || '').trim().toLowerCase();
    const val = Number(child.attrs.value);
    const units = (child.attrs.units || '').trim();
    if (!ch || !propName) continue;
    if (!props.has(ch)) props.set(ch, {});
    props.get(ch)[propName] = { value: val, units };
  }
  return props;
}

function applyChannelProperties(channels, propsMap) {
  if (!propsMap || propsMap.size === 0) return channels;
  return channels.map((ch) => {
    const p = propsMap.get(ch.name);
    if (!p || !p.resolution) return ch;
    return { ...ch, resolution: p.resolution };
  });
}

function parseBrushNode(node) {
  let width = null;
  let height = null;
  let color = '#000000';
  let colorAlpha = null;
  let transparency = null;
  let rasterOp = '';
  let tip = 'ellipse';

  for (const child of node.children) {
    if (child.name !== 'brushProperty') continue;
    const name = (child.attrs.name || '').trim().toLowerCase();
    const value = (child.attrs.value || '').trim();
    const units = (child.attrs.units || '').trim();

    if (name === 'width') {
      const num = Number(value);
      if (Number.isFinite(num) && num > 0) {
        width = toCssPx(num, units, null, 'px');
      }
    } else if (name === 'height') {
      const num = Number(value);
      if (Number.isFinite(num) && num > 0) {
        height = toCssPx(num, units, null, 'px');
      }
    } else if (name === 'color') {
      const norm = normalizeColor(value);
      color = norm.color;
      colorAlpha = norm.alpha;
    } else if (name === 'transparency') {
      const num = Number(value);
      if (Number.isFinite(num)) {
        transparency = Math.max(0, Math.min(255, num));
      }
    } else if (name === 'rasterop') {
      rasterOp = value.toLowerCase();
    } else if (name === 'tip') {
      tip = value.toLowerCase() || 'ellipse';
    }
  }

  const isHighlighter = rasterOp === 'maskpen';
  const kind = isHighlighter ? 'highlighter' : 'pen';
  let opacity = isHighlighter ? 0.35 : 1;
  if (transparency !== null) {
    if (isHighlighter) {
      if (transparency > 0) {
        opacity = Math.max(0, Math.min(1, 1 - transparency / 255));
      }
    } else {
      opacity = Math.max(0, Math.min(1, 1 - transparency / 255));
    }
  } else if (colorAlpha !== null) {
    opacity = Math.max(0, Math.min(1, colorAlpha));
  }

  const finalWidth = width ?? height ?? 2;
  return {
    kind,
    color,
    width: Number.isFinite(finalWidth) && finalWidth > 0 ? finalWidth : 2,
    opacity,
    tip,
  };
}

/**
 * Tokenizes a single sample (text between commas) per W3C InkML 2011 §6.
 * Handles concatenated tokens like `'12-3`, `'3'2'0`, `1.2.3`, `1e-3-2`.
 */
function tokenizeSample(sampleStr) {
  const tokens = [];
  const len = sampleStr.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(sampleStr[i])) i++;
    if (i >= len) break;

    let prefix = null;
    if (sampleStr[i] === '!' || sampleStr[i] === "'" || sampleStr[i] === '"') {
      prefix = sampleStr[i];
      i++;
      while (i < len && /\s/.test(sampleStr[i])) i++;
      if (i >= len) return null;
    }

    if (sampleStr[i] === '*' || sampleStr[i] === '?') {
      i++;
      tokens.push({ prefix, wildcard: true, value: 0 });
      continue;
    }

    if (sampleStr[i] === 'T' || sampleStr[i] === 'F') {
      const boolVal = sampleStr[i] === 'T' ? 1 : 0;
      i++;
      tokens.push({ prefix, wildcard: false, value: boolVal });
      continue;
    }

    const numStart = i;
    if (sampleStr[i] === '+' || sampleStr[i] === '-') {
      i++;
    }

    let hasDigit = false;
    while (i < len && sampleStr[i] >= '0' && sampleStr[i] <= '9') {
      hasDigit = true;
      i++;
    }

    if (i < len && sampleStr[i] === '.') {
      i++;
      while (i < len && sampleStr[i] >= '0' && sampleStr[i] <= '9') {
        hasDigit = true;
        i++;
      }
    }

    if (!hasDigit) return null;

    if (i < len && (sampleStr[i] === 'e' || sampleStr[i] === 'E')) {
      let expPos = i + 1;
      if (expPos < len && (sampleStr[expPos] === '+' || sampleStr[expPos] === '-')) {
        expPos++;
      }
      if (expPos < len && sampleStr[expPos] >= '0' && sampleStr[expPos] <= '9') {
        i = expPos;
        while (i < len && sampleStr[i] >= '0' && sampleStr[i] <= '9') i++;
      }
    }

    const num = Number(sampleStr.slice(numStart, i));
    if (!Number.isFinite(num)) return null;
    tokens.push({ prefix, wildcard: false, value: num });
  }

  return tokens;
}

function parseTracePoints(traceText, channels) {
  if (!traceText || !channels || channels.length === 0) return null;

  const xIdx = channels.findIndex((c) => c.name === 'X');
  const yIdx = channels.findIndex((c) => c.name === 'Y');
  const fIdx = channels.findIndex((c) => c.name === 'F');
  const tIdx = channels.findIndex((c) => c.name === 'T');

  if (xIdx === -1 || yIdx === -1) return null;

  const rawSamples = traceText.split(',');
  const chCount = channels.length;
  const modes = new Array(chCount).fill('!');
  const lastVals = new Array(chCount).fill(0);
  const lastDiffs = new Array(chCount).fill(0);

  const points = [];
  let sampleIdx = 0;

  for (const rawSample of rawSamples) {
    const trimmed = rawSample.trim();
    if (!trimmed) continue;

    const tokens = tokenizeSample(trimmed);
    if (!tokens || tokens.length === 0) return null;

    const count = Math.min(tokens.length, chCount);
    for (let c = 0; c < count; c++) {
      const tok = tokens[c];
      if (tok.wildcard) {
        lastDiffs[c] = 0;
        continue;
      }

      if (tok.prefix !== null) {
        modes[c] = tok.prefix;
      }

      let val;
      if (sampleIdx === 0) {
        val = tok.value;
        lastDiffs[c] = modes[c] === '!' ? 0 : tok.value;
      } else if (modes[c] === '!') {
        val = tok.value;
        lastDiffs[c] = val - lastVals[c];
      } else if (modes[c] === "'") {
        lastDiffs[c] = tok.value;
        val = lastVals[c] + lastDiffs[c];
      } else {
        // Second difference (")
        lastDiffs[c] = lastDiffs[c] + tok.value;
        val = lastVals[c] + lastDiffs[c];
      }
      lastVals[c] = val;
    }

    if (count <= Math.max(xIdx, yIdx)) {
      return null;
    }

    const xCh = channels[xIdx];
    const yCh = channels[yIdx];
    const x = toCssPx(lastVals[xIdx], xCh.units, xCh.resolution, 'px');
    const y = toCssPx(lastVals[yIdx], yCh.units, yCh.resolution, 'px');
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    let p = 0.5;
    if (fIdx !== -1 && fIdx < count) {
      const fCh = channels[fIdx];
      const fVal = lastVals[fIdx];
      if (fCh.max !== null && fCh.max > 0) {
        const min = fCh.min !== null ? fCh.min : 0;
        const span = fCh.max - min;
        p = span > 0 ? (fVal - min) / span : 0.5;
        p = Math.max(0, Math.min(1, p));
      }
    }

    let t = 0;
    if (tIdx !== -1 && tIdx < count) {
      t = toMs(lastVals[tIdx], channels[tIdx].units);
    }

    points.push({ x, y, p, t });
    sampleIdx++;
  }

  return points.length > 0 ? points : null;
}

const DEFAULT_CHANNELS = [
  { name: 'X', type: 'decimal', units: 'px', min: null, max: null, resolution: null },
  { name: 'Y', type: 'decimal', units: 'px', min: null, max: null, resolution: null },
];

const DEFAULT_BRUSH = {
  kind: 'pen',
  color: '#000000',
  width: 2,
  opacity: 1,
  tip: 'ellipse',
};

/**
 * Parses an InkML XML string into an array of Stroke objects with CSS-px coordinates (96 dpi).
 * Unknown elements are ignored; broken/malformed traces are skipped instead of throwing.
 *
 * @param {string} xmlString
 * @returns {Array<object>}
 */
export function parseInkML(xmlString) {
  if (typeof xmlString !== 'string' || !xmlString.trim()) return [];

  let tree;
  try {
    tree = parseXmlTree(xmlString);
  } catch {
    return [];
  }

  const traceFormats = new Map();
  const inkSources = new Map();
  const contexts = new Map();
  const brushes = new Map();

  function collectDefinitions(node) {
    if (node.name === 'traceFormat') {
      const id = getId(node);
      const channels = parseTraceFormatNode(node);
      if (id && channels.length > 0) {
        traceFormats.set(id, channels);
      }
    } else if (node.name === 'inkSource') {
      const id = getId(node);
      const tfNode = node.children.find((c) => c.name === 'traceFormat');
      const cpNode = node.children.find((c) => c.name === 'channelProperties');
      const tfRef = stripHash(node.attrs.traceFormatRef);
      const channels = tfNode ? parseTraceFormatNode(tfNode) : null;
      const props = cpNode ? parseChannelPropertiesNode(cpNode) : null;
      if (id) {
        inkSources.set(id, { channels, tfRef, props });
      }
    } else if (node.name === 'context') {
      const id = getId(node);
      const ctxData = parseContextNode(node);
      if (id) contexts.set(id, ctxData);
    } else if (node.name === 'brush') {
      const id = getId(node);
      const brush = parseBrushNode(node);
      if (id) brushes.set(id, brush);
    }

    for (const child of node.children) {
      collectDefinitions(child);
    }
  }

  function parseContextNode(node) {
    const ctxRef = stripHash(node.attrs.contextRef);
    const inkSrcRef = stripHash(node.attrs.inkSourceRef);
    const tfRef = stripHash(node.attrs.traceFormatRef);
    const brushRef = stripHash(node.attrs.brushRef);

    const inkSrcNode = node.children.find((c) => c.name === 'inkSource');
    const tfNode = node.children.find((c) => c.name === 'traceFormat');
    const brushNode = node.children.find((c) => c.name === 'brush');

    let channels = null;
    if (inkSrcNode) {
      const innerTf = inkSrcNode.children.find((c) => c.name === 'traceFormat');
      const innerCp = inkSrcNode.children.find((c) => c.name === 'channelProperties');
      const innerTfRef = stripHash(inkSrcNode.attrs.traceFormatRef);
      const base = innerTf ? parseTraceFormatNode(innerTf) : (innerTfRef ? traceFormats.get(innerTfRef) : null);
      if (base) {
        channels = innerCp ? applyChannelProperties(base, parseChannelPropertiesNode(innerCp)) : base;
      }
    } else if (tfNode) {
      channels = parseTraceFormatNode(tfNode);
    }

    return {
      ctxRef,
      inkSrcRef,
      tfRef,
      brushRef,
      channels,
      inlineBrush: brushNode ? parseBrushNode(brushNode) : null,
    };
  }

  collectDefinitions(tree);

  function resolveChannels(ctxId, seen = new Set()) {
    if (!ctxId || seen.has(ctxId)) return null;
    seen.add(ctxId);
    const ctx = contexts.get(ctxId);
    if (!ctx) return null;
    if (ctx.channels && ctx.channels.length > 0) return ctx.channels;
    if (ctx.inkSrcRef) {
      const src = inkSources.get(ctx.inkSrcRef);
      if (src) {
        const base = src.channels || (src.tfRef ? traceFormats.get(src.tfRef) : null);
        if (base) return src.props ? applyChannelProperties(base, src.props) : base;
      }
    }
    if (ctx.tfRef && traceFormats.has(ctx.tfRef)) {
      return traceFormats.get(ctx.tfRef);
    }
    if (ctx.ctxRef) {
      return resolveChannels(ctx.ctxRef, seen);
    }
    return null;
  }

  function resolveContextBrush(ctxId, seen = new Set()) {
    if (!ctxId || seen.has(ctxId)) return null;
    seen.add(ctxId);
    const ctx = contexts.get(ctxId);
    if (!ctx) return null;
    if (ctx.inlineBrush) return ctx.inlineBrush;
    if (ctx.brushRef && brushes.has(ctx.brushRef)) return brushes.get(ctx.brushRef);
    if (ctx.ctxRef) return resolveContextBrush(ctx.ctxRef, seen);
    return null;
  }

  const strokes = [];

  function walkTraces(node, inheritedContextRef, inheritedBrushRef) {
    let currentCtxRef = inheritedContextRef;
    let currentBrushRef = inheritedBrushRef;

    if (node.name === 'traceGroup' || node.name === 'trace') {
      if (node.attrs.contextRef) currentCtxRef = stripHash(node.attrs.contextRef);
      if (node.attrs.brushRef) currentBrushRef = stripHash(node.attrs.brushRef);
    }

    if (node.name === 'trace') {
      try {
        const channels = resolveChannels(currentCtxRef) || DEFAULT_CHANNELS;
        const brush =
          (currentBrushRef && brushes.get(currentBrushRef)) ||
          resolveContextBrush(currentCtxRef) ||
          DEFAULT_BRUSH;

        const points = parseTracePoints(node.text, channels);
        if (points && points.length > 0) {
          strokes.push({
            id: globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `inkml-${strokes.length}`,
            kind: brush.kind,
            color: brush.color,
            width: brush.width,
            opacity: brush.opacity,
            points,
            source: 'inkml',
          });
        }
      } catch {
        // Broken trace skipped intentionally
      }
      return;
    }

    for (const child of node.children) {
      walkTraces(child, currentCtxRef, currentBrushRef);
    }
  }

  walkTraces(tree, '', '');
  return strokes;
}
