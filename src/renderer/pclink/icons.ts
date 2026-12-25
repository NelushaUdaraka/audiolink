const icon = (size: number, body: string, stroke = 1.75): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const GAMEPAD =
  '<path d="M7.5 6h9a4.5 4.5 0 014.4 3.6l1 5a2.7 2.7 0 01-4.7 2.3L15.5 15h-7l-1.7 1.9a2.7 2.7 0 01-4.7-2.3l1-5A4.5 4.5 0 017.5 6z"/><path d="M8 8.8v3.4M6.3 10.5h3.4M15 9.2h.01M17.2 11.6h.01"/>';
const CAST = '<path d="M3 8V6a2 2 0 012-2h14a2 2 0 012 2v12a2 2 0 01-2 2h-5M3 12a8 8 0 018 8M3 16a4 4 0 014 4M3 20h.01"/>';
const SPEAKER = '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4zM15.5 9a4 4 0 010 6M18 6.5a8 8 0 010 11"/>';
const MIC = '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v3"/>';
const APP = '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17"/>';
const NETWORK = '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>';

export const roleIcons = { gaming: icon(32, GAMEPAD, 1.5), streaming: icon(32, CAST, 1.5) };
export const speakerIcon = icon(16, SPEAKER);
export const micIcon = icon(16, MIC);
export const appIcon = icon(16, APP);
export const networkIcon = icon(16, NETWORK);
export const pcIcon = icon(24, NETWORK, 1.5);
