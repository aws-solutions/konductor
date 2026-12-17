// SPDX-License-Identifier: Apache-2.0
import { otherMode } from '../theme/mode';
import { LOGO_DATA_URI, type ThemeMode } from '../theme/tokens';
import { viewTabId } from './ModeSwitch';

/** The id of the top bar, which the page layout reads to sit below it. */
export const TOP_BAR_ID = 'wf-top-bar';

/** A place in the workflow shell. */
export type ShellPlace = 'library' | 'canvas' | 'runs';

/** The product bar with its places, the project folder and the theme control. */
export function TopBar({
  mode,
  project,
  place,
  placesLocked = false,
  onPlace,
  onToggle,
}: {
  mode: ThemeMode;
  /** Holds the places still while the session root moves. */
  placesLocked?: boolean;
  /** The project folder the session names, shown read-only. */
  project?: string;
  place: ShellPlace;
  onPlace: (place: ShellPlace) => void;
  onToggle: () => void;
}) {
  return (
    <header id={TOP_BAR_ID} className="wf-top-bar">
      <div className="wf-brand">
        <img src={LOGO_DATA_URI} alt="" />
        <span>Konductor</span>
      </div>
      <nav className="wf-places" aria-label="Places">
        <button
          type="button"
          disabled={placesLocked}
          id={viewTabId('library')}
          aria-current={place === 'library' ? 'page' : undefined}
          onClick={() => onPlace('library')}
        >
          Library
        </button>
        <button
          type="button"
          disabled={placesLocked}
          aria-current={place === 'canvas' ? 'page' : undefined}
          onClick={() => onPlace('canvas')}
        >
          Canvas
        </button>
        <button
          type="button"
          disabled={placesLocked}
          id={viewTabId('runs')}
          aria-current={place === 'runs' ? 'page' : undefined}
          onClick={() => onPlace('runs')}
        >
          Runs
        </button>
      </nav>
      {project !== undefined && (
        <p className="wf-project" title={project}>
          Project: <span>{project}</span>
        </p>
      )}
      <button
        type="button"
        className="wf-theme-toggle"
        aria-label={`Theme: ${mode}. Switch to ${otherMode(mode)}`}
        onClick={onToggle}
      >
        Theme: {mode}
      </button>
    </header>
  );
}
