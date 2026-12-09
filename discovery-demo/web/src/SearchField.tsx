import { Glyph } from '@now-playing/aqua-ui/icons';

/**
 * One search field for a page's own content (the Profile, an artist's discography): the Search tab's bar, with its
 * magnifier, placeholder, Escape-to-clear and the clear button that appears while there is text. The list follows the
 * typing; `onSubmit` is for a field that also does something on Enter (Your artists adds the artist named).
 */
export function SearchField({ id, label, placeholder, value, onChange, onSubmit, className = '' }: {
  id: string;
  /** Read by screen readers; the placeholder is what is seen. */
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  className?: string;
}) {
  return (
    <form className={`search__form${value ? ' has-text' : ''}${className ? ` ${className}` : ''}`} role="search" onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      <label className="sr" htmlFor={id}>{label}</label>
      <span className="search__field">
        <span className="search__icon" aria-hidden="true"><Glyph name="search" size={16} /></span>
        <input id={id} className="field" type="search" inputMode="search" enterKeyHint="search" value={value} maxLength={200}
          placeholder={placeholder} autoComplete="off" spellCheck={false} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.preventDefault(); onChange(''); } }} />
        {value && (
          <button className="search__clear" type="button" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => { onChange(''); document.getElementById(id)?.focus(); }}>
            <Glyph name="close" size={14} />
          </button>
        )}
      </span>
    </form>
  );
}

/** Words typed, folded for matching: case, accents and punctuation do not matter. */
export const foldQuery = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** True when every typed word occurs somewhere in the given texts. An empty query matches everything. */
export function matchesQuery(q: string, ...texts: (string | null | undefined)[]): boolean {
  const words = foldQuery(q).split(' ').filter(Boolean);
  if (!words.length) return true;
  const hay = ` ${texts.map((t) => foldQuery(t ?? '')).join(' ')} `;
  return words.every((w) => hay.includes(w));
}
