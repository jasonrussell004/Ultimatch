/**
 * Tactile Ultimatch Card DOM & SVG Renderer
 * Includes colorblind-accessible geometric symbols and secondary color-mix badges.
 */
import { COLOR_META } from './engine.js';

const SHAPE_SVGS = {
  // Primary colors
  square: '<rect x="3" y="3" width="18" height="18" rx="3" fill="currentColor"/>',
  triangle: '<path d="M12 2.5L22 20.5H2L12 2.5Z" fill="currentColor"/>',
  circle: '<circle cx="12" cy="12" r="9.5" fill="currentColor"/>',
  // Secondary colors
  diamond: '<path d="M12 2L22 12L12 22L2 12L12 2Z" fill="currentColor"/>',
  hexagon: '<path d="M12 2L20.7 7V17L12 22L3.3 17V7L12 2Z" fill="currentColor"/>',
  star: '<path d="M12 2.2L14.9 8.6L21.8 9.3L16.6 14L18.1 20.8L12 17.3L5.9 20.8L7.4 14L2.2 9.3L9.1 8.6L12 2.2Z" fill="currentColor"/>',
};

function renderShapeSvg(symbol, className) {
  const path = SHAPE_SVGS[symbol] || SHAPE_SVGS.circle;
  return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
}

function renderCornerMixBadge(mixFrom) {
  if (!mixFrom) return '';
  const [c1, c2] = mixFrom;
  return `
    <span class="corner-mix" aria-hidden="true">
      <span class="mix-mini-dot sw-${c1}"></span>
      <span class="mix-plus">+</span>
      <span class="mix-mini-dot sw-${c2}"></span>
    </span>
  `;
}

/**
 * Create the HTML markup for the faceup front of an Ultimatch card.
 */
export function renderCardFaceMarkup(card) {
  const meta = COLOR_META[card.color];
  const cornerContent = `
    <span class="corner-badge">
      <span>${card.number}</span>
      ${renderShapeSvg(meta.symbol, 'corner-shape')}
    </span>
    ${renderCornerMixBadge(meta.mixFrom)}
  `;

  return `
    <div class="card-face card-color-${card.color}">
      <div class="card-inner">
        ${renderShapeSvg(meta.symbol, 'card-watermark')}
        <div class="card-corner card-corner-tl">${cornerContent}</div>
        <span class="card-number">${card.number}</span>
        <div class="card-corner card-corner-br">${cornerContent}</div>
      </div>
    </div>
  `;
}

/**
 * Create the HTML markup for the facedown back of an Ultimatch card.
 */
export function renderCardBackMarkup() {
  return `
    <div class="card-back">
      <div class="card-back-inner">
        <span class="card-back-crest">ULTIMATCH</span>
      </div>
    </div>
  `;
}

/**
 * Build a human-readable accessible description of a card.
 */
export function describeCard(card) {
  const meta = COLOR_META[card.color];
  if (meta.mixFrom) {
    const p1 = COLOR_META[meta.mixFrom[0]].name;
    const p2 = COLOR_META[meta.mixFrom[1]].name;
    return `${meta.name} ${card.number} (${p1} plus ${p2})`;
  }
  return `${meta.name} ${card.number}`;
}
