// Cargo's train, in the colors of the app icon. It always stands on a track
// that runs off both sides of the page.
const wheel = (x, r = 5) => `<circle cx="${x}" cy="${59 - r}" r="${r}" class="t-steel"/><circle cx="${x}" cy="${59 - r}" r="${r * 0.4}" class="t-cab"/>`;

const engine = `<g>
  <path d="M19 12h14l-3 14h-8z" class="t-steel"/><rect x="17" y="8" width="18" height="6" rx="2" class="t-boiler"/>
  <path d="M20 26h42v24H20a8 12 0 0 1 0-24z" class="t-boiler"/>
  <path d="M34 26h3v24h-3zM47 26h3v24h-3z" class="t-copper"/>
  <path d="M60 14h26v36H60z" class="t-cab"/><rect x="57" y="10" width="32" height="5" rx="2" class="t-roof"/>
  <rect x="65" y="20" width="15" height="12" rx="2" class="t-glass"/>
  <path d="M4 58l12-13v13z" class="t-cab"/><rect x="14" y="47" width="74" height="4" rx="2" class="t-steel"/>
  ${wheel(25)}${wheel(39)}${wheel(58, 7)}${wheel(76, 7)}
  <path d="M34 53h12l10 2h20" class="t-rod"/>
</g>`;

const carriage = x => `<g transform="translate(${x} 0)">
  <path d="M-8 49h8" class="t-link"/>
  <rect x="0" y="18" width="70" height="32" rx="4" class="t-cab"/><path d="M0 20h70v17H0z" class="t-cream"/><rect x="-2" y="15" width="74" height="5" rx="2.500" class="t-boiler"/>
  ${[6, 22, 38, 54].map(w => `<rect x="${w}" y="24" width="10" height="10" rx="2" class="t-glass"/>`).join('')}
  ${wheel(14)}${wheel(56)}
</g>`;

const signal = '<g><path d="M-22 59V16" class="t-post"/><rect x="-28" y="4" width="12" height="22" rx="6" class="t-boiler"/><circle cx="-22" cy="10" r="3.500" class="t-stop"/><circle cx="-22" cy="20" r="3.500" class="t-steel"/></g>';

// kind: 'home', 'error' (held at a red signal) or 'crash' (off the rails)
module.exports = (kind = 'home') => {
  const holder = document.createElement('div');
  holder.className = 'track';
  holder.innerHTML = `<svg viewBox="-20 0 292 60" width="292" height="60" aria-hidden="true">
    ${kind == 'error' ? signal : ''}${engine}${carriage(96)}
    ${kind == 'crash' ? `<g transform="rotate(9 176 58) translate(4 -3)">${carriage(176)}</g>` : carriage(176)}
  </svg>`;
  return holder;
};
