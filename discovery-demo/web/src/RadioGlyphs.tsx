import { REFRESH_ARROW_PATH, REFRESH_ARROW_STROKE } from './icons';

/** RADIO-UI-011: Radio uses the same refresh arrow as Quick picks and Search. */
export const RADIO_REFRESH_RING = { cx: 12, cy: 12, r: 8, sweep: 330 } as const;
export const RADIO_REFRESH_PATHS = [REFRESH_ARROW_PATH] as const;
export const RADIO_REFRESH_ORIGIN = '50% 50%';

export function RadioRefreshGlyph({ size = 16, className = 'radio-refresh__icon' }: { size?: number; className?: string }) {
  return (
    <svg className={`glyph glyph--stroke ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={REFRESH_ARROW_STROKE} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={{ transformOrigin: RADIO_REFRESH_ORIGIN }}>
      {RADIO_REFRESH_PATHS.map(d => <path key={d} d={d} />)}
    </svg>
  );
}
