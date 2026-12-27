import { CategoryStrip } from './CategoryStrip';
import { useId } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { TypeIcon } from './TypeFilter';
import { SearchField, matchesQuery } from './SearchField';
import './profile-filter.css';

export { matchesQuery, foldQuery } from './SearchField';

/**
 * PROFILE-FILTER-001 (owner, 2026-12-06): "similar to search can we add a search bar and icon select menu in the profile
 * tab". The same search box as the Search tab, and under it the same row of icon toggles, naming the kinds of thing
 * the Profile shows. Nothing chosen shows every card; a chosen kind shows only its cards; typed words narrow every list
 * to the rows that carry them (an artist, a song, a genre, a parameter) and hide a card that has nothing left.
 * PROFILE-ICONS-001: every card's heading carries its kind's icon too, so a card and the icon that shows it match.
 */
export const PROFILE_SECTIONS = ['taste', 'artists', 'albums', 'songs', 'algorithm', 'activity'] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export const SECTION_LABEL: Record<ProfileSection, { name: string; tip: string; empty: string }> = {
  taste: { name: 'Taste', tip: 'Show only your listening taste and the taste map', empty: 'Nothing learned yet. Finishing, skipping, liking or saving a song all teach it.' },
  artists: { name: 'Artists', tip: 'Show only artists: your starred artists and artist scores', empty: 'No artists yet. Star an artist on its page, or play, like or skip songs and their artists gather scores.' },
  albums: { name: 'Albums', tip: 'Show only album scores', empty: 'No albums scored yet. An album counts once you play two or more of its songs.' },
  songs: { name: 'Songs', tip: 'Show only songs: starting songs, song scores and what you played', empty: 'No songs yet. Add a starting song on Discover, or play one.' },
  algorithm: { name: 'Algorithm', tip: 'Show only the algorithm: its values, the formula and the last run', empty: 'No algorithm data to show.' },
  activity: { name: 'Activity', tip: 'Show only what was recorded: counts, recent events and the raw data', empty: 'No events recorded yet.' },
};

export function SectionIcon({ section, size = 20 }: { section: ProfileSection; size?: number }) {
  switch (section) {
    case 'artists': return <TypeIcon type="artists" size={size + 1} />;
    case 'albums': return <TypeIcon type="albums" size={size + 1} />;
    case 'songs': return <TypeIcon type="singles" size={size + 1} />;
    case 'taste': return <Glyph name="note" size={size} />;
    case 'algorithm': return <Glyph name="gear" size={size} />;
    // A list of lines, not the kit's clock-with-arrow: that one reads as "refresh" (the owner asked why there was one).
    default: return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" />
      </svg>
    );
  }
}

/** PROFILE-ICONS-001: the small icon tile at the start of a card's heading row. */
export function CardIcon({ section }: { section: ProfileSection }) {
  return <span className="card__icon" aria-hidden="true"><SectionIcon section={section} size={16} /></span>;
}

/** Toggle one section in a selection set (returns a new set). */
export function toggleSection(set: ReadonlySet<ProfileSection>, s: ProfileSection): Set<ProfileSection> {
  const next = new Set(set);
  if (next.has(s)) next.delete(s); else next.add(s);
  return next;
}

export function ProfileFilter({ home, query, onQuery, selected, onToggle, onReset }: {
  home?: React.ReactNode;
  onReset?: () => void;
  query: string;
  onQuery: (q: string) => void;
  selected: ReadonlySet<ProfileSection>;
  onToggle: (s: ProfileSection) => void;
}) {
  const id = useId();
  return (
    <div className="settings algorithm-tools">
      <div className="pfilter snav">
      <div className="settings-toolbar">
      {home}
      <h1 aria-label="My Algorithm"><button type="button" aria-label="Show default algorithm view" className="page-title-reset" title="Show default algorithm view" onClick={event => {
        const strip = event.currentTarget.closest('.snav')?.querySelector('.snav__menu ul');
        if (strip) strip.scrollLeft = 0;
        onReset?.();
      }}>My Algorithm</button></h1>
      <SearchField id={`${id}-q`} label="Search your algorithm" placeholder="Search your algorithm" value={query} onChange={onQuery} className="pfilter__form snav__search" />
      </div>
      <CategoryStrip label="Show only" group>
        {PROFILE_SECTIONS.map((s) => {
          const on = selected.has(s);
          return (
            <li key={s}><button type="button" className="snav__tile" data-section={s} aria-pressed={on}
              aria-label={on ? `${SECTION_LABEL[s].name}: showing only these. Tap again to show everything` : `${SECTION_LABEL[s].name}: ${SECTION_LABEL[s].tip.toLowerCase()}`}
              title={on ? `${SECTION_LABEL[s].name} — tap again to show everything` : SECTION_LABEL[s].tip} onClick={() => onToggle(s)}>
              <SectionIcon section={s} /><span>{SECTION_LABEL[s].name}</span>
            </button></li>
          );
        })}
      </CategoryStrip>
      </div>
    </div>
  );
}
